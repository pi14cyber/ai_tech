#!/usr/bin/env node
// Сторож блокирующих ошибок агентских сессий. Слушает turn/end (его передаёт
// dsh-sessions.js --следить), отбирает программные ошибки, которые завершили
// ход агенту, и автоматически заводит дедуплицированную заявку ремонтнику.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const REPAIR_PY = path.join(REPO_ROOT, 'kit', 'checks', 'tests', 'repair.py');
const STATE_REL = path.join('hub', '.state', 'session-errors', 'seen.json');

export function parseBlockingTurnError(frame) {
  if (!frame || frame.type !== 'turn/end') return null;
  const reason = frame.data?.reason;
  if (!reason || typeof reason !== 'object') return null;
  const kind = String(reason.kind || '').toLowerCase();
  if (kind !== 'error') return null;
  const err = reason.error && typeof reason.error === 'object' ? reason.error : {};
  const message = String(err.message || err.code || reason.message || reason.detail || '').trim() || 'ход завершился ошибкой';
  const stack = String(err.stack || reason.stack || '').trim();
  const code = String(err.code || err.name || '').trim();
  return { kind: 'error', message, stack, code, sessionId: String(frame.sessionId || ''), at: Number(frame.time) || null };
}

/**
 * Только исправимые программные ошибки, реально обрывающие ход. Сеть и квоты
 * ремонтник не починит, а неверная команда — ошибка пользователя, не дефект.
 * Поэтому здесь явный whitelist, а не «всё, кроме известных исключений».
 */
export function isBlockingProgramError(info) {
  if (!info || info.kind !== 'error') return false;
  const code = String(info.code || '').trim().toUpperCase();
  const text = `${info.code || ''} ${info.message || ''}`.trim();
  if (!text) return false;
  // Не дефект кода: лимиты/биллинг/сеть/авторизация/контекст провайдера.
  if (['TIMEOUT', 'RATE_LIMIT', 'QUOTA', 'AUTH', 'PI_AI_ERROR', 'NO_ADAPTER', 'INVALID_REQUEST'].includes(code)) return false;
  if (/(?:429|rate[ _-]?limit|quota|insufficient balance|context length|token limit|timeout|timed out|connect timeout|ECONNRESET|ECONNREFUSED|ENOTFOUND|fetch failed|network|connection|disconnect|socket|stream ended|unauthor|authentication|workspace access denied|subscription|401|403|402|overloaded|unavailable|aborted|cancel)/i.test(text)) return false;
  // Неверная команда/аргументы — повод поправить пользователя, а не звать ремонтника.
  if (/(?:invalid command|unknown command|unknown slash|command not found|command not recognized|incorrect usage|invalid option|unrecognized option|usage:|неизвестная команда|неверная команда|недопустимая команда|команда не найдена|неизвестный параметр)/i.test(text)) return false;
  // Явные программные классы, включая реальные DSH-ошибки без stack.
  if (code === 'MODEL_SWITCH_COMPACTION_FAILED') return true;
  if (/(?:prompt variable|compaction failed|format v4|producer-owned|has no value for this assembly|no pressure budget|TypeError|ReferenceError|RangeError|SyntaxError|EvalError|URIError|AggregateError|Cannot read propert|Cannot set propert|is not defined|is not a function|invariant|assertion failed|unhandled|panic|ENOENT|EPERM|EACCES)/i.test(text)) return true;
  return Boolean(info.stack && /^\s+at\s/m.test(info.stack));
}

export function errorSignature(info) {
  const firstFrame = String(info.stack || '').split('\n').find((x) => /^\s+at\s/.test(x)) || '';
  const normalized = `${String(info.code || '').trim()}\n${String(info.message || '').replace(/\s+/g, ' ').trim()}\n${firstFrame.replace(/\s+/g, ' ').trim()}`;
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 20);
}

function readState(root) {
  try { return JSON.parse(fs.readFileSync(path.join(root, STATE_REL), 'utf8')); } catch { return { version: 1, seen: {} }; }
}
function writeState(root, state) {
  const file = path.join(root, STATE_REL);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}
const firstLine = (s, n = 140) => String(s || '').split(/\r?\n/)[0].replace(/\s+/g, ' ').trim().slice(0, n);
const shortId = (sid) => String(sid || '').replace(/^session-/, '').slice(0, 8);
const ACTIVE_TICKET = new Set(['queued', 'triaged', 'working', 'verifying']);
function ticketStatus(root, id) {
  try { return String(JSON.parse(fs.readFileSync(path.join(root, 'hub', '.state', 'repair', 'tickets', `${id}.json`), 'utf8')).status || ''); } catch { return ''; }
}

function defaultSubmitTicket(root, info, frame, signature) {
  const title = `Блокирующая ошибка хода ${shortId(info.sessionId)}: ${firstLine(info.message, 105)}`;
  const symptom = [
    `DSH turn/end reason=error в сессии ${info.sessionId}.`,
    `Сообщение: ${info.message}`,
    info.code ? `Код/имя: ${info.code}` : '',
    info.stack ? `Стек:\n${info.stack.slice(0, 5000)}` : '',
    `Сигнатура сторожa: ${signature}. Ошибка блокирует продолжение агентского потока.`,
  ].filter(Boolean).join('\n');
  const evidence = [
    `session-error-watch: turn/end reason=error`,
    `sessionId=${info.sessionId}`,
    `at=${info.at ? new Date(info.at).toISOString() : 'unknown'}`,
    `signature=${signature}`,
    info.message,
  ].join('\n');
  const placeholder = 'python -X utf8 -c "print(\'session-error-watch: нужна воспроизводимая регрессионная проверка\')"';
  const args = ['-X', 'utf8', REPAIR_PY, 'подать', '--json',
    '--заголовок', title, '--симптом', symptom,
    '--ожидание', 'Причина блокирующей ошибки устранена; агентский поток сессии больше не обрывается этой ошибкой; ремонт подтверждён воспроизводимой проверкой.',
    '--проверка', placeholder, '--доказательство', evidence, '--сервис', 'session-error-watch'];
  const r = spawnSync('python', args, { cwd: root, encoding: 'utf8', timeout: 30000, windowsHide: true, env: { ...process.env, AI_TECH_ROOT: root } });
  if (r.status !== 0) throw new Error(`repair.py подать: код ${r.status}: ${(r.stderr || r.stdout || '').slice(-800)}`);
  let ticket = null;
  try { ticket = JSON.parse(String(r.stdout || '').trim()); } catch { /* fallback ниже */ }
  if (!ticket?.id) ticket = { id: (String(r.stdout || '').match(/rep_\d+/) || [])[0] };
  if (!ticket.id) throw new Error('repair.py подать не вернул id заявки');
  return ticket;
}

/** Обработать один turn/end. Повторная та же сигнатура не создаёт новую заявку. */
export async function handleBlockingTurnError(root, frame, deps = {}) {
  const info = parseBlockingTurnError(frame);
  if (!info) return { skipped: 'not-turn-end-error' };
  if (!isBlockingProgramError(info)) return { skipped: 'not-blocking-program-error', message: info.message };
  const signature = errorSignature(info);
  const state = readState(root);
  const known = state.seen?.[signature];
  if (known) {
    known.count = (Number(known.count) || 1) + 1;
    known.lastAt = info.at || Date.now();
    if (info.sessionId && !(known.sessions || []).includes(info.sessionId)) known.sessions = [...(known.sessions || []), info.sessionId];
    writeState(root, state);
    if (known.ticketId && ACTIVE_TICKET.has(ticketStatus(root, known.ticketId))) {
      deps.log?.({ event: 'blocking_error_duplicate', signature, ticketId: known.ticketId, sessionId: info.sessionId });
      return { duplicate: true, signature, ticketId: known.ticketId, info };
    }
    // Заявка уже закрыта/не активна, а ошибка повторилась — это регрессия или
    // неполный ремонт. Не подавляем навсегда: заводим новую заявку.
  }
  let ticket = null;
  try {
    ticket = deps.submitTicket ? await deps.submitTicket(info, frame, signature) : defaultSubmitTicket(root, info, frame, signature);
  } catch (error) {
    writeState(root, state);
    deps.log?.({ event: 'blocking_error_ticket_failed', signature, sessionId: info.sessionId, error: String(error?.message || error) });
    return { error: String(error?.message || error), signature, info };
  }
  state.seen = state.seen || {};
  state.seen[signature] = {
    ticketId: ticket?.id || null, signature, at: info.at || Date.now(), lastAt: info.at || Date.now(),
    count: 1, sessions: info.sessionId ? [info.sessionId] : [],
    message: firstLine(info.message, 240), code: info.code || '',
  };
  writeState(root, state);
  deps.log?.({ event: 'blocking_error_ticket_created', signature, ticketId: ticket?.id || null, sessionId: info.sessionId, message: firstLine(info.message, 200) });
  return { created: true, ticketId: ticket?.id || null, signature, info };
}
