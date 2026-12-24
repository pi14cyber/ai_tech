#!/usr/bin/env node
// Мост между очередью заявок ремонта и отдельной долгоживущей сессией-ремонтником.
// Его вызывает единый watcher инбокса; сам он только доставляет заявки через DSH bus.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { announcePromptTransfer } from './prompt-transfer-notice.mjs';

const require = createRequire(import.meta.url);
const N = require('../../inbox/src/research/inbox-notify.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toISOString();
const STATE_REL = ['hub', '.state', 'repair'];
const readJson = (p, d = null) => { try { return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')); } catch { return d; } };
const writeJson = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); const tmp = `${p}.tmp-${process.pid}-${crypto.randomBytes(3).toString('hex')}`; fs.writeFileSync(tmp, JSON.stringify(v, null, 2) + '\n', 'utf8'); fs.renameSync(tmp, p); };

function notifierFor(deps = {}) {
  if (typeof deps.notifyTransfer === 'function') return deps.notifyTransfer;
  if (deps.notifyTransfer === false) return null;
  // Tests/custom transports inject send/ensureSession: do not hit real Telegram.
  if (typeof deps.send === 'function' || typeof deps.ensureSession === 'function') return null;
  return announcePromptTransfer;
}

async function announceTransfer(root, notify, log, data) {
  if (!notify) return null;
  let result;
  try { result = await notify({ root, ...data }); } catch (e) { result = { ok: false, deliveryError: String(e.message || e) }; }
  if (result && result.ok) log({ event: 'prompt_transfer_notified', kind: data.kind, ticketId: data.ticketId || null, toSessionId: data.toSessionId, messageIds: result.noticeMessageIds || [] });
  else log({ event: 'prompt_transfer_notice_failed', kind: data.kind, ticketId: data.ticketId || null, toSessionId: data.toSessionId, error: result && result.deliveryError || 'unknown' });
  return result;
}

export function repairPaths(root) {
  const base = path.join(root, ...STATE_REL);
  return { base, tickets: path.join(base, 'tickets'), config: path.join(base, 'config.json'), configTemplate: path.join(base, 'repair-session.md'), journal: path.join(base, 'dispatcher.jsonl') };
}

export function repairRolePrompt(root) {
  const main = path.resolve(root);
  let text = '';
  try { text = fs.readFileSync(path.join(main, 'kit', 'operator', 'prompts', 'repairman.md'), 'utf8').trim(); } catch { /* fallback ниже */ }
  if (!text) text = 'Ты — дежурный ремонтник ai_tech. Работай только в изолированном git worktree, проверяй результат и фиксируй его через repair.py результат. Не трогай чужие службы, инбокс ВВ и основной рабочий каталог.';
  return [
    '# ОБЪЯВЛЕНИЕ РОЛИ: дежурный ремонтник ai_tech',
    `Основная рабочая копия: ${main}`,
    `Твой основной навык: ${path.join(main, 'kit', 'skills', 'm9-repairman', 'SKILL.md')}`,
    `Твоя роль-декларация: ${path.join(main, 'kit', 'operator', 'prompts', 'repairman.md')}`,
    'Перед первым Repair-действием прочитай ОБА файла целиком, а также перечисленные в них kit/rules/RESULT-GATE.md, AGENTS.md, kit/AGENTS.md, kit/INBOX-PIPELINE.md и kit/operator/docs/EXTERNAL-SUPERVISOR.md. Работай по навыку m9-repairman.',
    '',
    text,
    '',
    'Сейчас заявок может не быть. Подтверди принятие дежурства одной короткой репликой и заверши ход; хаб разбудит тебя при новой заявке.',
  ].join('\n');
}

async function getSessions() {
  const r = await N.запросJson(`${N.ПО_УМОЛЧАНИЮ.busUrl}/sessions`, { токен: N.токенШины(), timeoutMs: 5000 });
  if (!r.ok || !r.данные?.sessions) throw new Error(r.ошибка || `sessions HTTP ${r.status}`);
  return r.данные.sessions;
}

export async function ensureRepairSession(root, log = () => {}, deps = {}) {
  const p = repairPaths(root);
  const notify = notifierFor(deps);
  fs.mkdirSync(p.base, { recursive: true });
  fs.mkdirSync(p.tickets, { recursive: true });
  let cfg = readJson(p.config, {});
  let sessions = [];
  try { sessions = await getSessions(); } catch (e) { log({ event: 'sessions_error', error: String(e.message || e) }); }
  if (cfg.repairSessionId && vsessionOk(sessions, cfg.repairSessionId)) {
    const want = 3;
    if (Number(cfg.rolePromptVersion || 0) < want) {
      const prompt = repairRolePrompt(root);
      const sent = await N.отправитьВШину(N.ПО_УМОЛЧАНИЮ.busUrl, cfg.repairSessionId, prompt, { token: N.токенШины(), timeoutMs: 10000 });
      cfg.rolePromptVersion = want; cfg.rolePromptSentAt = now(); cfg.skill = 'kit/skills/m9-repairman/SKILL.md'; cfg.promptFile = 'kit/operator/prompts/repairman.md'; cfg.updatedAt = now(); writeJson(p.config, cfg); fs.writeFileSync(p.configTemplate, prompt + '\n', 'utf8');
      log({ event: 'repair_role_refreshed', sessionId: cfg.repairSessionId, promptSent: sent.ok, messageId: sent.messageId || null, error: sent.error || null });
      if (sent.ok) await announceTransfer(root, notify, log, { kind: 'repair_role', prompt, fromLabel: 'inbox-watcher · repair-dispatch (система)', toSessionId: cfg.repairSessionId, toLabel: cfg.title || 'Служба ремонта' });
    }
    return cfg.repairSessionId;
  }
  const made = await N.создатьСессию(N.ПО_УМОЛЧАНИЮ.busUrl, root, { token: N.токенШины() });
  if (!made.ok || !made.sessionId) throw new Error(`не удалось создать сессию-ремонтника: ${made.error || 'нет id'}`);
  cfg = { repairSessionId: made.sessionId, createdAt: now(), rolePromptVersion: 3, skill: 'kit/skills/m9-repairman/SKILL.md', promptFile: 'kit/operator/prompts/repairman.md', title: 'Служба ремонта' };
  const prompt = repairRolePrompt(root);
  writeJson(p.config, cfg);
  fs.writeFileSync(p.configTemplate, prompt + '\n', 'utf8');
  const sent = await N.отправитьВШину(N.ПО_УМОЛЧАНИЮ.busUrl, made.sessionId, prompt, { token: N.токенШины(), timeoutMs: 10000 });
  log({ event: 'repair_session_created', sessionId: made.sessionId, promptSent: sent.ok, messageId: sent.messageId || null, error: sent.error || null });
  if (sent.ok) await announceTransfer(root, notify, log, { kind: 'repair_role', prompt, fromLabel: 'inbox-watcher · repair-dispatch (система)', toSessionId: made.sessionId, toLabel: cfg.title || 'Служба ремонта' });
  return made.sessionId;
}

function vsessionOk(sessions, sid) {
  const s = (sessions || []).find((x) => String(x.id) === String(sid));
  // hasAgent=false — холодная сессия; её разбудит inject, если она есть в списке.
  return Boolean(s);
}

export function ticketPrompt(ticket, root) {
  const main = path.resolve(root);
  const id = ticket.id;
  return [
    `[ремонт] Новая заявка ${id}: ${ticket.title}`,
    `Симптом: ${ticket.symptom}`,
    `Ожидаемый результат: ${ticket.expected}`,
    `Автоматическая проверка: ${ticket.verification}`,
    `Область/файлы: ${(ticket.scope || []).join(', ') || 'не указаны — определи по симптому, не выходи за минимальный необходимый набор'}`,
    ticket.evidence ? `Доказательство:\n${String(ticket.evidence).slice(0, 8000)}` : '',
    '',
    'Действуй по роли дежурного ремонтника. Сначала зафиксируй принятие заявки через CLI, работай только в изолированном worktree ветки repair/' + id + ', проверь исправление и запиши результат через CLI (--статус fixed/failed/needs_owner). Не меняй основной рабочий каталог и не трогай пайплайны других служб.',
    `Карточка заявки: ${path.join(main, 'hub', '.state', 'repair', 'tickets', id + '.json')}`,
  ].filter(Boolean).join('\n');
}

export async function dispatchOnce(root, log = () => {}, deps = {}) {
  const p = repairPaths(root);
  fs.mkdirSync(p.tickets, { recursive: true });
  let files = [];
  try { files = fs.readdirSync(p.tickets).filter((f) => /^rep_\d+\.json$/.test(f)).sort(); } catch { return { dispatched: 0 }; }
  let queued = [];
  for (const f of files) {
    const t = readJson(path.join(p.tickets, f));
    if (t && t.status === 'queued' && !t.dispatchedAt) queued.push(t);
  }
  if (!queued.length) return { dispatched: 0 };
  const notify = notifierFor(deps);
  let sid;
  try { sid = deps.ensureSession ? await deps.ensureSession(root, log) : await ensureRepairSession(root, log, deps); } catch (e) { log({ event: 'repair_session_error', error: String(e.message || e) }); return { dispatched: 0, error: String(e.message || e) }; }
  const labels = new Map();
  if (notify && typeof deps.send !== 'function' && typeof deps.ensureSession !== 'function') {
    try { for (const s of await getSessions()) labels.set(String(s.id), s.title || s.label || ''); } catch { /* подпись не критична */ }
  }
  const targetLabel = readJson(p.config, {}).title || labels.get(String(sid)) || 'ремонтник';
  let dispatched = 0;
  for (const t of queued) {
    const prompt = ticketPrompt(t, root);
    const sent = deps.send ? await deps.send(sid, prompt) : await N.отправитьВШину(N.ПО_УМОЛЧАНИЮ.busUrl, sid, prompt, { token: N.токенШины(), timeoutMs: 10000 });
    if (!sent.ok) { log({ event: 'repair_dispatch_failed', id: t.id, sessionId: sid, error: sent.error || null }); continue; }
    t.dispatchedAt = now(); t.dispatchedTo = sid; t.dispatchMessageId = sent.messageId || null;
    t.updatedAt = now();
    t.history = Array.isArray(t.history) ? t.history : [];
    t.history.push({ at: now(), status: 'queued', note: `передана ремонтнику ${sid}` });
    writeJson(path.join(p.tickets, t.id + '.json'), t);
    fs.appendFileSync(p.journal, JSON.stringify({ at: now(), event: 'dispatched', id: t.id, sessionId: sid, messageId: sent.messageId || null }) + '\n', 'utf8');
    log({ event: 'repair_dispatched', id: t.id, sessionId: sid, messageId: sent.messageId || null });
    if (notify) {
      const fromService = t.service ? String(t.service).split(':')[0] : '';
      const notice = await announceTransfer(root, notify, log, {
        kind: 'repair_ticket',
        ticketId: t.id,
        prompt,
        fromSessionId: t.requestedBy || null,
        fromLabel: labels.get(String(t.requestedBy)) || fromService || 'система',
        toSessionId: sid,
        toLabel: targetLabel,
      });
      if (notice) {
        t.promptTransferNotice = { ok: Boolean(notice.ok), messageIds: notice.noticeMessageIds || [], error: notice.deliveryError || null };
        writeJson(path.join(p.tickets, t.id + '.json'), t);
      }
    }
    dispatched += 1;
  }
  return { dispatched, sessionId: sid };
}

export async function watchRepair(root, intervalMs = 3000) {
  const log = (e) => { try { fs.appendFileSync(repairPaths(root).journal, JSON.stringify({ at: now(), ...e }) + '\n', 'utf8'); } catch { /* ignore */ } };
  while (true) {
    try { await dispatchOnce(root, log); } catch (e) { log({ event: 'dispatch_error', error: String(e?.message || e) }); }
    await sleep(intervalMs);
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
if (isMain) {
  const rootArg = process.argv.slice(2).find((a) => !String(a).startsWith('--'));
  const root = path.resolve(rootArg || path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..', '..'));
  if (process.argv.includes('--once')) {
    dispatchOnce(root, (e) => console.log(JSON.stringify(e))).then((r) => console.log(JSON.stringify(r)));
  } else {
    console.log(JSON.stringify({ event: 'repair_dispatcher_start', root }));
    watchRepair(root).catch((e) => { console.error(e); process.exitCode = 1; });
  }
}
