#!/usr/bin/env node
// Сторож блокирующих ошибок агентских сессий. Слушает turn/end (его передаёт
// dsh-sessions.js --следить), отбирает программные ошибки, которые завершили
// ход агенту, и автоматически заводит дедуплицированную заявку ремонтнику.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const N = require('../../inbox/src/research/inbox-notify.js');

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const REPAIR_PY = path.join(REPO_ROOT, 'kit', 'checks', 'tests', 'repair.py');
const LAST_REQUEST_PY = path.join(REPO_ROOT, 'kit', 'operator', 'tools', 'session-last-request.py');
const STATE_REL = path.join('hub', '.state', 'session-errors', 'seen.json');
const RETRY_STATE_REL = path.join('hub', '.state', 'session-errors', 'retry-queue.json');
export const RETRY_DELAYS_MS = [10, 30, 100, 300].map((m) => m * 60_000);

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

/** Классификация turn/end error: repair — дефект кода, retry — сеть/лимит, ignore — не наш случай. */
export function errorDisposition(info) {
  if (!info || info.kind !== 'error') return 'ignore';
  const code = String(info.code || '').trim().toUpperCase();
  const text = `${info.code || ''} ${info.message || ''}`.trim();
  if (!text) return 'ignore';
  if (['TIMEOUT', 'RATE_LIMIT'].includes(code)) return 'retry';
  // Не дефект кода: квоты, биллинг, авторизация, конфигурация провайдера.
  if (['QUOTA', 'AUTH', 'PI_AI_ERROR', 'NO_ADAPTER', 'INVALID_REQUEST'].includes(code)) return 'ignore';
  // Неверная команда/аргументы — повод поправить пользователя, а не звать ремонтника.
  if (/(?:invalid command|unknown command|unknown slash|command not found|command not recognized|incorrect usage|invalid usage|invalid option|unrecognized option|usage:|неизвестная команда|неверная команда|недопустимая команда|команда не найдена|неизвестный параметр)/i.test(text)) return 'ignore';
  // Квоты и баланс — не лечится кодом и не лечится ожиданием.
  if (/(?:quota|insufficient balance|credit balance|too low to access|баланс|квота|лимит[а-я]* исчерпан|429)/i.test(text)) return 'ignore';
  // Авторизация/конфигурация провайдера — не задача ремонтника.
  if (/(?:unauthor|authentication|invalid credential|api key|workspace access denied|subscription|403|401|no adapter|unknown provider|model[^.\n]*(?:not found|unavailable))/i.test(text)) return 'ignore';
  // Потеря связи/модель недоступна/5xx/таймаут — повтор по таймеру, не ремонт.
  if (/(?:timed? ?out|timeout|connect timeout|ECONNRESET|ECONNREFUSED|ENOTFOUND|fetch failed|network|connection|disconnect|socket|stream ended|LLM request failed|status code\s*5\d\d|503|502|504|overloaded|unavailable|соединени|связ[ьи].*модел|потеря.*связ)/i.test(text)) return 'retry';
  // Явные программные классы, включая реальные DSH-ошибки без stack.
  if (code === 'MODEL_SWITCH_COMPACTION_FAILED') return 'repair';
  if (/(?:prompt variable|compaction failed|format v4|producer-owned|has no value for this assembly|no pressure budget|TypeError|ReferenceError|RangeError|SyntaxError|EvalError|URIError|AggregateError|Cannot read propert|Cannot set propert|is not defined|is not a function|invariant|assertion failed|unhandled|panic|ENOENT|EPERM|EACCES)/i.test(text)) return 'repair';
  return 'ignore';
}

export function isBlockingProgramError(info) {
  return errorDisposition(info) === 'repair';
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

function readRetryState(root) {
  try { return JSON.parse(fs.readFileSync(path.join(root, RETRY_STATE_REL), 'utf8')); } catch { return { version: 1, entries: {} }; }
}
function writeRetryState(root, state) {
  const file = path.join(root, RETRY_STATE_REL);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}
function lastUserRequest(root, sessionId) {
  const r = spawnSync('python', ['-X', 'utf8', LAST_REQUEST_PY, String(sessionId || '')], {
    cwd: root, encoding: 'utf8', timeout: 30000, windowsHide: true, env: { ...process.env, AI_TECH_ROOT: root },
  });
  if (r.status !== 0) return '';
  try { return String(JSON.parse(String(r.stdout || '').trim()).text || '').trim(); } catch { return ''; }
}

/** Запланировать повтор пользовательского запроса после сетевого/временного сбоя. */
async function scheduleNetworkRetry(root, info, signature, deps = {}) {
  const now = Number.isFinite(Number(deps.now)) ? Number(deps.now) : Date.now();
  const state = readRetryState(root);
  state.entries = state.entries || {};
  // Одна сессия — одна активная серия повторов. Разные тексты сетевых ошибок
  // (timeout, 503, ECONNRESET) не должны запускать параллельные таймеры.
  const key = String(info.sessionId);
  const existing = state.entries[key];
  if (existing && existing.status === 'pending') {
    existing.lastErrorAt = now;
    existing.error = firstLine(info.message, 240);
    writeRetryState(root, state);
    deps.log?.({ event: 'network_retry_already_scheduled', sessionId: info.sessionId, signature, nextAt: existing.nextAt });
    return { retryScheduled: true, duplicate: true, nextAt: existing.nextAt, key, info };
  }
  if (existing && existing.status === 'exhausted') {
    // Четыре попытки уже исчерпаны. Следующий сетевой сбой не должен
    // запускать новый цикл; только успешный ход сбрасывает exhausted → resolved.
    deps.log?.({ event: 'network_retry_exhausted_skip', sessionId: info.sessionId, signature });
    return { skipped: 'retries-exhausted', key, info };
  }
  let message = '';
  try {
    message = String((deps.lastUserRequest ? await deps.lastUserRequest(info.sessionId) : lastUserRequest(root, info.sessionId)) || '').trim();
  } catch { message = ''; }
  if (!message) {
    deps.log?.({ event: 'network_retry_no_request', sessionId: info.sessionId, signature, message: firstLine(info.message, 200) });
    return { skipped: 'no-user-request', info };
  }
  state.entries[key] = {
    key, sessionId: info.sessionId, signature, message,
    attempts: 0, nextAt: now + RETRY_DELAYS_MS[0], createdAt: now, lastErrorAt: now,
    error: firstLine(info.message, 240), status: 'pending',
  };
  writeRetryState(root, state);
  deps.log?.({ event: 'network_retry_scheduled', sessionId: info.sessionId, signature, nextAt: state.entries[key].nextAt });
  return { retryScheduled: true, nextAt: state.entries[key].nextAt, key, info };
}

/**
 * Разослать просроченные повторы. Вызывается периодически session-watch.
 * После попытки интервалы идут 10 → 30 → 100 → 300 минут; потом exhausted.
 */
export async function processRetryQueue(root, deps = {}) {
  const now = Number.isFinite(Number(deps.now)) ? Number(deps.now) : Date.now();
  const state = readRetryState(root);
  const entries = Object.values(state.entries || {});
  if (!entries.length) return { checked: 0, sent: 0 };
  let sessions = deps.getSessions ? await deps.getSessions() : null;
  if (!sessions) {
    try {
      const r = await N.запросJson(`${N.ПО_УМОЛЧАНИЮ.busUrl}/sessions`, { токен: N.токенШины(), timeoutMs: 4000 });
      sessions = r.данные?.sessions || [];
    } catch { sessions = []; }
  }
  const byId = new Map((sessions || []).map((s) => [String(s.id), s]));
  let sent = 0;
  for (const e of entries) {
    if (e.status !== 'pending' || Number(e.nextAt) > now) continue;
    if (byId.get(String(e.sessionId))?.running) continue;
    let res = null;
    try {
      res = deps.sendRetry
        ? await deps.sendRetry(e.sessionId, e.message, e)
        : await N.отправитьВШину(N.ПО_УМОЛЧАНИЮ.busUrl, e.sessionId, e.message, { токен: N.токенШины(), timeoutMs: 10000 });
    } catch (error) { res = { ok: false, error: String(error?.message || error) }; }
    if (!res?.ok) {
      e.lastError = res?.error || 'send failed';
      e.nextAt = now + 5 * 60_000;
      deps.log?.({ event: 'network_retry_send_failed', sessionId: e.sessionId, signature: e.signature, error: e.lastError });
      continue;
    }
    e.attempts = Number(e.attempts || 0) + 1;
    e.lastAttemptAt = now;
    e.lastSendMessageId = res.messageId || null;
    sent += 1;
    if (e.attempts < RETRY_DELAYS_MS.length) {
      e.nextAt = now + RETRY_DELAYS_MS[e.attempts];
      deps.log?.({ event: 'network_retry_sent', sessionId: e.sessionId, signature: e.signature, attempt: e.attempts, nextAt: e.nextAt });
    } else {
      e.status = 'exhausted';
      e.exhaustedAt = now;
      deps.log?.({ event: 'network_retry_exhausted', sessionId: e.sessionId, signature: e.signature });
    }
  }
  writeRetryState(root, state);
  return { checked: entries.length, sent };
}

function resolveRetriesForSession(root, sessionId) {
  const state = readRetryState(root);
  let resolved = 0;
  for (const e of Object.values(state.entries || {})) {
    if (e.sessionId === sessionId && (e.status === 'pending' || e.status === 'exhausted')) { e.status = 'resolved'; e.resolvedAt = Date.now(); resolved += 1; }
  }
  if (resolved) writeRetryState(root, state);
  return resolved;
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
  if (!info) {
    const reasonKind = String(frame?.data?.reason?.kind || '').toLowerCase();
    if (frame?.type === 'turn/end' && reasonKind === 'completed') {
      const resolved = resolveRetriesForSession(root, String(frame.sessionId || ''));
      if (resolved) deps.log?.({ event: 'network_retry_resolved', sessionId: frame.sessionId, resolved });
    }
    return { skipped: 'not-turn-end-error' };
  }
  const disposition = errorDisposition(info);
  if (disposition === 'retry') return await scheduleNetworkRetry(root, info, errorSignature(info), deps);
  if (disposition !== 'repair') return { skipped: 'not-blocking-program-error', disposition, message: info.message };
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
