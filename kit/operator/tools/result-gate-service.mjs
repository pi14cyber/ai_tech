#!/usr/bin/env node
// Внешний наблюдатель ворот результата. Он не меняет код и не закрывает
// задачу вместо агента: он будит сессию, если агент остановился с открытыми
// воротами, запускает автоматическую проверку при затишье, а при её провале
// гарантированно создаёт заявку ремонта через result_gate.py.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const N = require('../../inbox/src/research/inbox-notify.js');
const W = require('../../inbox/src/research/external-wait.js');
import * as AJ from './acceptance-judge.mjs';
const ROOT = path.resolve(process.env.AI_TECH_ROOT || path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..', '..'));
const PYTHON = process.env.AI_TECH_PYTHON || 'python';
const GATE_PY = path.join(ROOT, 'kit', 'checks', 'tests', 'result_gate.py');
const REPAIR_PY = path.join(ROOT, 'kit', 'checks', 'tests', 'repair.py');
const STATE = path.join(ROOT, 'hub', '.state', 'result-gate');
const GATES = path.join(STATE, 'gates');
const JOURNAL = path.join(STATE, 'journal.jsonl');
const now = () => new Date().toISOString();
const readJson = (p, d = null) => { try { return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')); } catch { return d; } };
const writeJson = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); const tmp = `${p}.tmp-${process.pid}-${crypto.randomBytes(3).toString('hex')}`; fs.writeFileSync(tmp, JSON.stringify(v, null, 2) + '\n', 'utf8'); fs.renameSync(tmp, p); };
function saveGate(root, gate) {
  gate.updatedAt = now();
  writeJson(path.join(root, 'hub', '.state', 'result-gate', 'gates', `${gate.sessionId}.json`), gate);
}
function logAt(root, event, data = {}) { try { const st = path.join(root, 'hub', '.state', 'result-gate'); fs.mkdirSync(st, { recursive: true }); fs.appendFileSync(path.join(st, 'journal.jsonl'), JSON.stringify({ at: now(), event, ...data }) + '\n', 'utf8'); } catch { /* ignore */ } }
const log = (event, data = {}) => logAt(ROOT, event, data);

function runPython(args, timeoutMs = 600000, root = ROOT) {
  return new Promise((resolve) => {
    const child = spawn(PYTHON, ['-X', 'utf8', GATE_PY, ...args], { cwd: root, windowsHide: true, env: { ...process.env, AI_TECH_ROOT: root } });
    let out = '', err = '';
    const timer = setTimeout(() => { try { child.kill(); } catch { /* */ } }, timeoutMs);
    child.stdout.on('data', (b) => { out = (out + b).slice(-6000); });
    child.stderr.on('data', (b) => { err = (err + b).slice(-6000); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out, err: String(e.message || e) }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? -1, out, err }); });
  });
}

function runRepair(root, args, timeoutMs = 60000) {
  return new Promise((resolve) => {
    const child = spawn(PYTHON, ['-X', 'utf8', REPAIR_PY, ...args], {
      cwd: root, windowsHide: true, env: { ...process.env, AI_TECH_ROOT: root },
    });
    let out = '', err = '';
    const timer = setTimeout(() => { try { child.kill(); } catch { /* */ } }, timeoutMs);
    child.stdout.on('data', (b) => { out = (out + b).slice(-20000); });
    child.stderr.on('data', (b) => { err = (err + b).slice(-6000); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out, err: String(e.message || e) }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? -1, out, err }); });
  });
}

function truncateLine(text, max = 500) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

async function ensureRepairTicket(root, requestId, info) {
  const lastProgressAt = info.lastProgressAt || info.detectedAt || now();
  const lastProgress = truncateLine(info.lastProgress || 'ожидание ответа');
  const thresholdSec = Number(info.thresholdSec) || Math.round((Number(info.thresholdMs) || W.пределОжиданияМс()) / 1000);
  const args = [
    'подать',
    '--заголовок', `Внешнее ожидание зависло: ${requestId}`.slice(0, 180),
    '--симптом', `Внешнее ожидание ${requestId} без прогресса. Последний прогресс: ${lastProgressAt} — ${lastProgress}. Предел без прогресса: ${thresholdSec} с. Статус: timeout/stuck.`,
    '--ожидание', 'Терминальный статус timeout/stuck зафиксирован, диагностическое событие записано, владелец уведомлён; причина зависания внешнего ожидания устранена.',
    '--проверка', 'node kit/hub/tests/run-tests.js',
    '--доказательство', `Журнал: hub/knowledge/research/${requestId}/журнал.log; последний прогресс ${lastProgressAt}: ${lastProgress}.`,
    '--область', 'kit/inbox/src/research/external-wait.js',
    '--область', 'kit/operator/tools/result-gate-service.mjs',
    '--область', 'kit/hub/tools/отработать-инбокс.js',
    '--сервис', 'inbox-watcher',
    '--сессия', 'result-gate-service',
    '--json',
  ];
  const r = await runRepair(root, args);
  if (r.code !== 0) {
    return { ok: false, error: `repair.py подать — код ${r.code}: ${truncateLine(r.err || r.out, 1000)}` };
  }
  try {
    const start = r.out.indexOf('{');
    const ticket = JSON.parse(r.out.slice(start));
    if (!ticket || !/^rep_[0-9]+$/.test(String(ticket.id || ''))) throw new Error('нет id заявки');
    return { ok: true, ticketId: ticket.id };
  } catch (e) {
    return { ok: false, error: `не разобран ответ repair.py: ${e.message}; вывод: ${truncateLine(r.out, 1000)}` };
  }
}

function updateManifestTimeout(root, requestId, info, ticketId) {
  const mp = W.путьМанифеста(root, requestId);
  let mf = readJson(mp, null);
  if (!mf || typeof mf !== 'object' || Array.isArray(mf)) mf = {};
  const old = mf.watchdog && typeof mf.watchdog === 'object' ? mf.watchdog : {};
  const detectedAt = old.detectedAt || info.detectedAt || now();
  const lastProgressAt = info.lastProgressAt || old.lastProgressAt || detectedAt;
  const lastProgress = truncateLine(info.lastProgress || old.lastProgress || 'ожидание ответа');
  const watchdog = {
    ...old,
    status: 'timeout',
    kind: 'stuck',
    detectedAt,
    lastProgressAt,
    lastProgress,
    idleMs: Number.isFinite(Number(info.idleMs)) ? Math.max(0, Number(info.idleMs)) : (Number(old.idleMs) || 0),
    thresholdSec: Number(info.thresholdSec) || Number(old.thresholdSec) || Math.round(W.пределОжиданияМс() / 1000),
    source: old.source || 'watchdog',
  };
  if (ticketId) watchdog.repairTicketId = ticketId;
  mf.id = mf.id || requestId;
  mf.статус = 'timeout';
  mf.ошибка = mf.ошибка || `внешнее ожидание без прогресса (timeout/stuck): последний прогресс ${lastProgressAt} — ${lastProgress}`;
  mf.завершено = mf.завершено || detectedAt;
  mf.watchdog = watchdog;
  writeJson(mp, mf);
  return mf;
}

function appendWaitDiagnostic(root, requestId, manifest, info, ticketId) {
  if (manifest.watchdog?.diagnosticWrittenAt) return manifest;
  const line = `${now()} watchdog: терминальный статус timeout (stuck): последний прогресс ${info.lastProgressAt || manifest.watchdog?.lastProgressAt || '—'}: ${truncateLine(info.lastProgress || manifest.watchdog?.lastProgress || 'ожидание ответа')}; без прогресса ${Math.max(0, Math.round((Number(info.idleMs) || Number(manifest.watchdog?.idleMs) || 0) / 1000))} с (предел ${Number(info.thresholdSec) || Number(manifest.watchdog?.thresholdSec) || Math.round(W.пределОжиданияМс() / 1000)} с); заявка ремонта ${ticketId}\n`;
  fs.mkdirSync(path.dirname(W.путьЖурнала(root, requestId)), { recursive: true });
  fs.appendFileSync(W.путьЖурнала(root, requestId), line, 'utf8');
  manifest.watchdog.diagnosticWrittenAt = now();
  manifest.watchdog.lastDiagnostic = line.trim();
  writeJson(W.путьМанифеста(root, requestId), manifest);
  return manifest;
}

function logTimeoutOnce(root, requestId, manifest, info, ticketId) {
  if (manifest.watchdog?.escalationLoggedAt) return manifest;
  const eventAt = now();
  logAt(root, 'external_wait_timeout', {
    requestId, ticketId, status: 'timeout', kind: 'stuck',
    lastProgressAt: info.lastProgressAt || manifest.watchdog?.lastProgressAt || null,
    lastProgress: truncateLine(info.lastProgress || manifest.watchdog?.lastProgress || 'ожидание ответа'),
    idleSec: Math.max(0, Math.round((Number(info.idleMs) || Number(manifest.watchdog?.idleMs) || 0) / 1000)),
    thresholdSec: Number(info.thresholdSec) || Number(manifest.watchdog?.thresholdSec) || Math.round(W.пределОжиданияМс() / 1000),
  });
  manifest.watchdog.escalationLoggedAt = eventAt;
  writeJson(W.путьМанифеста(root, requestId), manifest);
  return manifest;
}

async function escalateWait(root, requestId, info) {
  const current = readJson(W.путьМанифеста(root, requestId), null);
  let ticketId = current?.watchdog?.repairTicketId || info.manifest?.watchdog?.repairTicketId || null;
  if (!ticketId) {
    const created = await ensureRepairTicket(root, requestId, info);
    if (!created.ok) {
      logAt(root, 'external_wait_escalation_failed', { requestId, error: created.error });
      return { ok: false, error: created.error };
    }
    ticketId = created.ticketId;
  }
  let manifest = updateManifestTimeout(root, requestId, info, ticketId);
  manifest = appendWaitDiagnostic(root, requestId, manifest, info, ticketId);
  manifest = logTimeoutOnce(root, requestId, manifest, info, ticketId);
  return { ok: true, ticketId, manifest };
}

function externalTimeoutText({ requestId, ticketId, lastProgressAt, lastProgress, idleMs, thresholdSec }) {
  const idleSec = Math.max(0, Math.round((Number(idleMs) || 0) / 1000));
  return `[ремонт] Внешнее ожидание ${requestId} остановлено: timeout/stuck — прогресса не было ${idleSec} с (предел ${thresholdSec || Math.round(W.пределОжиданияМс() / 1000)} с). Последний прогресс: ${lastProgressAt || '—'} — ${truncateLine(lastProgress || 'ожидание ответа')}. Создана заявка ремонта ${ticketId}. Ветка и коммит появятся после ремонта; не жди молча.`;
}

async function getSessions() {
  const r = await N.запросJson(`${N.ПО_УМОЛЧАНИЮ.busUrl}/sessions`, { токен: N.токенШины(), timeoutMs: 5000 });
  if (!r.ok || !r.данные?.sessions) throw new Error(r.ошибка || `sessions HTTP ${r.status}`);
  return r.данные.sessions;
}

async function inject(sessionId, text, deps, options = {}) {
  if (deps && deps.inject) return deps.inject(sessionId, text, options);
  const busOptions = { token: N.токенШины(), timeoutMs: 10000 };
  if (options.source) busOptions.source = options.source;
  if (options.idempotencyKey) busOptions.idempotencyKey = options.idempotencyKey;
  const r = await N.отправитьВШину(N.ПО_УМОЛЧАНИЮ.busUrl, sessionId, text, busOptions);
  return { ok: r.ok, messageId: r.messageId || null, error: r.error || null };
}

const manifestReady = (root, id) => {
  const mf = readJson(path.join(root, 'hub', 'knowledge', 'research', id, 'манифест.json'), null);
  return mf && mf.статус === 'ответ записан';
};

function acceptanceNotice(g) {
  const a = g.acceptance || {};
  const v = a.verdict;
  const missing = (a.requirements || []).filter((r) => r && r.status === 'missing').map((r) => r.requirement).join('; ');
  if (v === 'accept') return `Независимый судья принял результат: ${a.summary}. Ворота закрыты done. Сообщи пользователю итог и что именно проверено.`;
  if (v === 'return') return `Независимый судья вернул результат на доработку: ${a.summary}. Что не выполнено: ${missing || 'см. вердикт'}. Исправь по исходному запросу пользователя, снова выполни проверку и завершить.`;
  return `Судья вернул needs_owner: ${a.summary}. Сообщи владельцу, что именно требуется, и жди решения.`;
}

export async function tick(root = ROOT, deps = {}) {
  const gates = path.join(root, 'hub', '.state', 'result-gate', 'gates');
  fs.mkdirSync(gates, { recursive: true });
  const nowMs = Number.isFinite(Number(deps.now)) ? Number(deps.now) : Date.now();
  const gatedRequests = new Set();
  let sessions = deps.sessions;
  if (!sessions) {
    try { sessions = await getSessions(); } catch (e) { logAt(root, 'sessions_error', { error: String(e?.message || e) }); return { skipped: 'sessions_error' }; }
  }
  const byId = new Map((sessions || []).map((s) => [String(s.id), s]));
  const summary = [];
  const files = fs.readdirSync(gates).filter((f) => f.endsWith('.json')).sort();
  for (const file of files) {
    const p = path.join(gates, file);
    let g = readJson(p, null);
    if (!g || !g.sessionId) continue;
    const sid = String(g.sessionId);
    const st = g.status;
    const session = byId.get(sid);
    const running = Boolean(session?.running);
    const injectMsg = async (text, options = {}) => {
      const r = await inject(sid, text, deps, options);
      if (r.ok) { g.notifyCount = (g.notifyCount || 0) + 1; g.lastNotifyAt = now(); }
      g.updatedAt = now(); writeJson(p, g);
      logAt(root, r.ok ? 'gate_reminder_injected' : 'gate_inject_failed', { sessionId: sid, ok: r.ok, messageId: r.messageId || null, error: r.error || null, count: g.notifyCount });
      summary.push({ sessionId: sid, action: r.ok ? 'injected' : 'inject_failed' });
      return r;
    };

    const deliverNextAcceptanceNotice = async () => {
      const outbox = g.acceptanceOutbox = Array.isArray(g.acceptanceOutbox) ? g.acceptanceOutbox : [];
      const n = outbox.find((x) => x && (x.status === 'pending' || x.status === 'sending'));
      if (!n) return false;
      const maxNoticeAttempts = Number(deps.acceptanceMaxNoticeAttempts) || Number(process.env.RESULT_GATE_NOTICE_MAX_ATTEMPTS) || 5;
      if ((Number(n.attempts) || 0) >= maxNoticeAttempts) {
        n.status = 'failed'; n.lastAttemptAt = now(); n.error = n.error || 'max notice attempts'; g.updatedAt = now(); writeJson(p, g);
        logAt(root, 'gate_acceptance_notice_exhausted', { sessionId: sid, verdict: n.verdict || null, verdictId: n.verdictId || null, round: n.round || null, attempts: n.attempts || 0 });
        return true;
      }
      n.idempotencyKey = n.idempotencyKey || `acceptance:${g.gateId || sid}:${n.round}:${n.verdictId}:${n.id || ''}`;
      n.status = 'sending'; n.attempts = (Number(n.attempts) || 0) + 1; n.lastAttemptAt = now();
      g.updatedAt = now(); writeJson(p, g);
      logAt(root, 'gate_acceptance_notice_claimed', { sessionId: sid, verdict: n.verdict || null, verdictId: n.verdictId || null, round: n.round || null, attempt: n.attempts, idempotencyKey: n.idempotencyKey });
      const r = await injectMsg(n.text, { source: n.source, idempotencyKey: n.idempotencyKey });
      if (r.ok) { n.status = 'delivered'; n.sentAt = now(); n.notificationId = r.messageId || null; n.error = null; }
      else { n.status = 'pending'; n.error = r.error || 'inject failed'; }
      g.updatedAt = now(); writeJson(p, g);
      logAt(root, r.ok ? 'gate_acceptance_notice_delivered' : 'gate_acceptance_notice_retry_pending', { sessionId: sid, verdict: n.verdict || null, verdictId: n.verdictId || null, round: n.round || null, messageId: r.messageId || null, notificationId: r.messageId || null, error: r.error || null, attempt: n.attempts, idempotencyKey: n.idempotencyKey });
      return true;
    };
    // Миграция старого состояния: pending-уведомление переносим в отдельный outbox,
    // который не перезаписывается новым объектом acceptance следующего раунда.
    if (g.acceptance?.notifyPending) {
      const a = g.acceptance; const outbox = g.acceptanceOutbox = Array.isArray(g.acceptanceOutbox) ? g.acceptanceOutbox : [];
      if (!outbox.some((x) => x && x.verdictId === a.verdictId && Number(x.round) === Number(a.round))) {
        outbox.push({ id: `${a.verdictId || 'v'}:${a.round || 1}`, status: 'pending', verdict: a.verdict || null, verdictId: a.verdictId || null, round: Number(a.round) || 1, text: acceptanceNotice(g), source: { kind: 'plugin:result-gate-service', form: 'result_gate_acceptance', gateId: g.gateId || null, gateSessionId: sid, round: Number(a.round) || 1, verdictId: a.verdictId || null }, createdAt: now() });
      }
      delete a.notifyPending; saveGate(root, g);
    }
    if ((g.acceptanceOutbox || []).some((n) => n && (n.status === 'pending' || n.status === 'sending')) && !running) {
      await deliverNextAcceptanceNotice();
      continue;
    }
    if (st === 'done' || st === 'cancelled' || st === 'waiting_user') continue;
    if (st === 'waiting_external') {
      const rid = g.waiting?.requestId;
      if (!rid) continue;
      gatedRequests.add(String(rid));
      if (manifestReady(root, rid)) {
        g.status = 'active'; g.waiting = null; g.lastResumeAt = now(); g.autoCheckDueAt = new Date(Date.now() + 120000).toISOString(); g.updatedAt = now(); writeJson(p, g);
        logAt(root, 'external_ready', { sessionId: sid, requestId: rid });
        await injectMsg(`Внешний ответ по ${rid} готов и записан. Продолжай: проверь его, оформи разбор/депозит и закрой запрос; затем вернись к result gate (python kit/checks/tests/result_gate.py проверить / завершить). Работа не завершена, пока ворота не закрыты.`);
        continue;
      }
      const info = W.проверитьЗависание(root, rid, { now: nowMs });
      if (info.зависло) {
        const esc = await escalateWait(root, rid, info);
        if (!esc.ok) {
          summary.push({ sessionId: sid, action: 'timeout_escalation_failed', requestId: rid, error: esc.error });
          continue;
        }
        g.status = 'waiting_repair';
        g.waiting = { kind: 'repair', ticketId: esc.ticketId, since: g.waiting?.since || now() };
        if (!Array.isArray(g.repairIds)) g.repairIds = [];
        if (!g.repairIds.includes(esc.ticketId)) g.repairIds.push(esc.ticketId);
        g.externalTimeout = {
          requestId: rid,
          ticketId: esc.ticketId,
          detectedAt: esc.manifest.watchdog?.detectedAt || now(),
          lastProgressAt: info.lastProgressAt || esc.manifest.watchdog?.lastProgressAt || null,
          lastProgress: truncateLine(info.lastProgress || esc.manifest.watchdog?.lastProgress || 'ожидание ответа'),
          idleMs: Math.max(0, Number(info.idleMs) || Number(esc.manifest.watchdog?.idleMs) || 0),
          thresholdSec: Number(info.thresholdSec) || Number(esc.manifest.watchdog?.thresholdSec) || Math.round(W.пределОжиданияМс() / 1000),
          notifyPending: true,
        };
        g.updatedAt = now();
        writeJson(p, g);
        const notification = await inject(sid, externalTimeoutText(g.externalTimeout), deps);
        if (notification.ok) {
          g.notifyCount = (g.notifyCount || 0) + 1;
          g.lastNotifyAt = now();
          g.externalTimeout.notifyPending = false;
          g.externalTimeout.notifiedAt = g.lastNotifyAt;
        } else {
          g.externalTimeout.notifyError = notification.error || 'inject failed';
        }
        g.updatedAt = now();
        writeJson(p, g);
        const mf = readJson(W.путьМанифеста(root, rid), esc.manifest);
        if (mf && typeof mf === 'object') {
          mf.watchdog = mf.watchdog || {};
          mf.watchdog.ownerNotification = {
            sessionId: sid,
            notifiedAt: notification.ok ? now() : null,
            pending: !notification.ok,
            messageId: notification.messageId || null,
            error: notification.ok ? null : (notification.error || 'inject failed'),
          };
          writeJson(W.путьМанифеста(root, rid), mf);
        }
        logAt(root, notification.ok ? 'external_wait_timeout_notified' : 'external_wait_timeout_notify_failed', {
          sessionId: sid, requestId: rid, ticketId: esc.ticketId, ok: notification.ok,
          messageId: notification.messageId || null, error: notification.error || null,
        });
        summary.push({ sessionId: sid, action: notification.ok ? 'timeout_escalated' : 'timeout_escalated_notify_failed', requestId: rid, ticketId: esc.ticketId });
      }
      continue;
    }
    if (st === 'waiting_acceptance') {
      let acc = g.acceptance = (g.acceptance && typeof g.acceptance === 'object') ? g.acceptance : { status: 'pending', round: 1 };
      const verdict = AJ.readVerdict(root, sid, g);
      if (verdict.ok && ['judging', 'dispatching'].includes(acc.status)) {
        const v = verdict.value;
        const round = Number(acc.round) || 1;
        const verdictId = crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 16);
        if (acc.verdictId === verdictId) {
          g.acceptance = { ...acc, duplicateSuppressed: (Number(acc.duplicateSuppressed) || 0) + 1 }; saveGate(root, g);
          logAt(root, 'gate_acceptance_duplicate_ignored', { sessionId: sid, round, verdictId, duplicateSuppressed: g.acceptance.duplicateSuppressed });
          continue;
        }
        const decided = v.verdict === 'accept' ? 'accepted' : v.verdict === 'return' ? 'returned' : 'needs_owner';
        g.acceptance = { ...acc, status: decided, verdict: v.verdict, summary: v.summary, requirements: v.requirements, decidedAt: now(), verdictFile: verdict.file, verdictId };
        if (v.verdict === 'accept') {
          for (const oldNotice of (Array.isArray(g.acceptanceOutbox) ? g.acceptanceOutbox : [])) {
            if (oldNotice && oldNotice.verdictId !== verdictId && ['pending', 'sending'].includes(oldNotice.status)) {
              oldNotice.status = 'superseded_by_accept'; oldNotice.supersededAt = now();
              logAt(root, 'gate_acceptance_notice_superseded', { sessionId: sid, verdictId: oldNotice.verdictId || null, round: oldNotice.round || null, byVerdictId: verdictId });
            }
          }
          g.status = 'done'; g.waiting = null;
          g.result = { at: now(), summary: g.pendingResult?.summary || '', submissionHash: g.acceptance.submissionHash || null, checkExitCode: g.lastCheck?.exitCode, acceptance: { verdict: 'accept', summary: v.summary, verdictId } };
          saveGate(root, g);
          logAt(root, 'gate_acceptance_accepted', { sessionId: sid, round, judgeSessionId: g.acceptance.judgeSessionId || null, verdictId });
          summary.push({ sessionId: sid, action: 'acceptance_accepted', round });
        } else if (v.verdict === 'return') {
          g.status = 'active'; g.waiting = null; g.autoCheckDueAt = null;
          saveGate(root, g);
          logAt(root, 'gate_acceptance_returned', { sessionId: sid, round, judgeSessionId: g.acceptance.judgeSessionId || null, verdictId });
          summary.push({ sessionId: sid, action: 'acceptance_returned', round });
        } else {
          g.status = 'waiting_user';
          g.waiting = { kind: 'user', question: `Судья не может принять результат без решения владельца: ${v.summary}`, since: now() };
          saveGate(root, g);
          logAt(root, 'gate_acceptance_needs_owner', { sessionId: sid, round, judgeSessionId: g.acceptance.judgeSessionId || null, verdictId });
          summary.push({ sessionId: sid, action: 'acceptance_needs_owner', round });
        }
        const outbox = g.acceptanceOutbox = Array.isArray(g.acceptanceOutbox) ? g.acceptanceOutbox : [];
        if (!outbox.some((x) => x && x.verdictId === verdictId && Number(x.round) === round)) {
          outbox.push({ id: `${verdictId}:${round}`, status: 'pending', verdict: v.verdict, verdictId, round, text: acceptanceNotice(g), source: { kind: 'plugin:result-gate-service', form: 'result_gate_acceptance', gateId: g.gateId || null, gateSessionId: sid, round, verdictId }, createdAt: now() });
          g.acceptanceOutbox = outbox; saveGate(root, g);
        }
        if (running) logAt(root, 'gate_acceptance_notice_deferred_running', { sessionId: sid, round, verdictId, verdict: v.verdict, outboxPending: (g.acceptanceOutbox || []).filter((x) => x && x.status === 'pending').length });
        else await deliverNextAcceptanceNotice();
        continue;
      }
      const useV2 = deps.acceptanceV2 !== undefined ? deps.acceptanceV2 !== false : (process.env.RESULT_GATE_ACCEPTANCE_V2 !== '0');
      if (!useV2) {
        const v = AJ.readVerdict(root, sid, g);
        if (v.ok) {
          const round = acc.round || 1;
          g.acceptance = { ...acc, status: v.value.verdict === 'accept' ? 'accepted' : v.value.verdict === 'return' ? 'returned' : 'needs_owner', verdict: v.value.verdict, summary: v.value.summary, requirements: v.value.requirements, decidedAt: now(), verdictFile: v.file };
          if (v.value.verdict === 'accept') { g.status = 'done'; g.waiting = null; g.result = { at: now(), summary: g.pendingResult?.summary || '', checkExitCode: g.lastCheck?.exitCode, acceptance: { verdict: 'accept', summary: v.value.summary } }; saveGate(root, g); logAt(root, 'gate_acceptance_accepted', { sessionId: sid, round, v2: false }); await injectMsg(`Независимый судья принял результат: ${v.value.summary}. Ворота закрыты done. Сообщи пользователю итог и что именно проверено.`); summary.push({ sessionId: sid, action: 'acceptance_accepted', round, v2: false }); }
          else if (v.value.verdict === 'return') { g.status = 'active'; g.waiting = null; g.autoCheckDueAt = null; saveGate(root, g); logAt(root, 'gate_acceptance_returned', { sessionId: sid, round, v2: false }); await injectMsg(`Независимый судья вернул результат на доработку: ${v.value.summary}. Исправь по исходному запросу пользователя, снова выполни проверку и завершить.`); summary.push({ sessionId: sid, action: 'acceptance_returned', round, v2: false }); }
          else { g.status = 'waiting_user'; g.waiting = { kind: 'user', question: `Судья не может принять результат без решения владельца: ${v.value.summary}`, since: now() }; saveGate(root, g); await injectMsg(`Судья вернул needs_owner: ${v.value.summary}. Сообщи владельцу, что именно требуется, и жди решения.`); }
          continue;
        }
        if (acc.status !== 'judging') {
          try {
            const dispatched = await AJ.dispatchAcceptanceJudge(root, g, sid, deps);
            g.acceptance = { ...acc, judgeSessionId: dispatched.judgeSessionId || acc.judgeSessionId || null, status: dispatched.ok ? 'judging' : 'dispatch_retry', dispatchedAt: dispatched.ok ? now() : acc.dispatchedAt || null, lastAttemptAt: now(), lastError: dispatched.ok ? null : (dispatched.error || 'dispatch failed') };
            saveGate(root, g);
            logAt(root, dispatched.ok ? 'gate_acceptance_judge_dispatched' : 'gate_acceptance_dispatch_failed', { sessionId: sid, judgeSessionId: g.acceptance.judgeSessionId || null, round: g.acceptance.round || null, ok: dispatched.ok, v2: false });
            summary.push({ sessionId: sid, action: dispatched.ok ? 'acceptance_judge_dispatched' : 'acceptance_dispatch_failed', v2: false });
          } catch (e) { g.acceptance = { ...g.acceptance, status: 'dispatch_retry', lastAttemptAt: now(), lastError: String(e?.message || e) }; saveGate(root, g); logAt(root, 'gate_acceptance_dispatch_failed', { sessionId: sid, error: String(e?.message || e), v2: false }); }
        }
        continue;
      }
      const leaseMs = Number(deps.acceptanceDispatchLeaseMs) || Number(process.env.RESULT_GATE_DISPATCH_LEASE_MS) || 600000;
      const maxDispatchAttempts = Number(deps.acceptanceMaxDispatchAttempts) || Number(process.env.RESULT_GATE_DISPATCH_MAX_ATTEMPTS) || 2;
      if (['judging', 'dispatching'].includes(acc.status)) {
        const leaseUntilMs = Date.parse(acc.dispatchLeaseUntil || acc.dispatchedAt || acc.lastAttemptAt || 0);
        if (Number.isFinite(leaseUntilMs) && Date.now() < leaseUntilMs) continue;
        // Живой судья может читать реестры дольше первоначального lease. Это не повод
        // считать попытку проваленной и запускать второй экземпляр (DSH с тем же id
        // вернёт already exists). Продлеваем аренду, пока сессия судьи реально running.
        const activeJudge = acc.judgeSessionId ? byId.get(String(acc.judgeSessionId)) : null;
        if (activeJudge && activeJudge.running === true) {
          const nextLease = new Date(Date.now() + leaseMs).toISOString();
          g.acceptance = { ...acc, dispatchLeaseUntil: nextLease, leaseRenewedAt: now() };
          saveGate(root, g);
          logAt(root, 'gate_acceptance_dispatch_lease_extended', { sessionId: sid, round: acc.round || null, dispatchId: acc.dispatchId || null, judgeSessionId: acc.judgeSessionId || null, attempt: acc.dispatchAttempts || 0, leaseUntil: nextLease, judgeRunning: true });
          continue;
        }
        if ((Number(acc.dispatchAttempts) || 0) >= maxDispatchAttempts) {
          g.acceptance = { ...acc, status: 'escalated', escalatedAt: now(), escalationReason: 'dispatch_lease_exhausted' };
          g.status = 'waiting_user'; g.waiting = { kind: 'user', reason: 'dispatch_lease_exhausted', question: 'Истёк lease судьи и исчерпан лимит повторов запуска; новый судья не запускается без решения человека.', since: now() };
          saveGate(root, g);
          logAt(root, 'gate_acceptance_dispatch_lease_exhausted', { sessionId: sid, round: acc.round || null, dispatchId: acc.dispatchId || null, judgeSessionId: acc.judgeSessionId || null, attempt: acc.dispatchAttempts || 0, waiting_user_reason: 'dispatch_lease_exhausted' });
          continue;
        }
        g.acceptance = { ...acc, status: 'dispatch_retry', lastError: 'dispatch lease expired', leaseExpiredAt: now() };
        saveGate(root, g);
        logAt(root, 'gate_acceptance_dispatch_lease_expired', { sessionId: sid, round: acc.round || null, dispatchId: acc.dispatchId || null, judgeSessionId: acc.judgeSessionId || null, submissionHash: acc.submissionHash || null, attempt: acc.dispatchAttempts || 0, maxDispatchAttempts });
        acc = g.acceptance;
      }
      if (!['pending', 'dispatch_retry'].includes(String(acc.status))) continue;
      if ((Number(acc.dispatchAttempts) || 0) >= maxDispatchAttempts) {
        g.acceptance = { ...acc, status: 'escalated', escalatedAt: now(), escalationReason: 'dispatch_failed' };
        g.status = 'waiting_user'; g.waiting = { kind: 'user', reason: 'dispatch_failed', question: 'Запуск судьи не удался и исчерпал лимит попыток; нужно решение человека.', since: now() };
        saveGate(root, g); logAt(root, 'gate_acceptance_dispatch_exhausted', { sessionId: sid, round: acc.round || null, dispatchId: acc.dispatchId || null, attempt: acc.dispatchAttempts || 0, waiting_user_reason: 'dispatch_failed' });
        continue;
      }
      if ((Number(acc.round) || 1) > (Number(acc.maxRounds) || 3)) {
        g.acceptance = { ...acc, status: 'escalated', escalatedAt: now(), escalationReason: 'max_rounds' };
        g.status = 'waiting_user'; g.waiting = { kind: 'user', question: 'Исчерпан лимит раундов приёмки: новый судья не запущен.', since: now() };
        saveGate(root, g); logAt(root, 'gate_acceptance_max_rounds', { sessionId: sid, round: acc.round || null, maxRounds: acc.maxRounds || 3, waiting_user_reason: 'max_rounds' });
        continue;
      }
      const dispatchId = acc.dispatchId || crypto.randomUUID();
      const judgeSessionId = acc.judgeSessionId || `session-${crypto.randomUUID()}`;
      const attemptNo = (Number(acc.dispatchAttempts) || 0) + 1;
      const attemptAt = now();
      const dispatchLeaseUntil = new Date(Date.now() + leaseMs).toISOString();
      const history = Array.isArray(acc.dispatchHistory) ? acc.dispatchHistory.slice(-9) : [];
      const duplicatePrior = history.some((x) => x && x.submissionHash === acc.submissionHash && x.dispatchId !== dispatchId);
      history.push({ dispatchId, judgeSessionId, attempt: attemptNo, at: attemptAt, submissionHash: acc.submissionHash || null });
      g.acceptance = { ...acc, status: 'dispatching', judgeSessionId, dispatchId, dispatchAttempts: attemptNo, lastAttemptAt: attemptAt, dispatchLeaseUntil, dispatchHistory: history, lastError: null };
      saveGate(root, g);
      logAt(root, 'gate_acceptance_dispatch_prepared', { sessionId: sid, round: acc.round || null, judgeSessionId, dispatchId, attempt: attemptNo, submissionHash: acc.submissionHash || null, dispatchLeaseUntil });
      if (duplicatePrior) logAt(root, 'gate_acceptance_duplicate_dispatch_alert', { sessionId: sid, round: acc.round || null, dispatchId, judgeSessionId, submissionHash: acc.submissionHash || null, duplicateSuppressed: false });
      try {
        const dispatched = await AJ.dispatchAcceptanceJudge(root, g, sid, deps);
        g.acceptance = { ...g.acceptance, judgeSessionId: dispatched.judgeSessionId || judgeSessionId, status: dispatched.ok ? 'judging' : 'dispatch_retry', dispatchedAt: dispatched.ok ? attemptAt : g.acceptance.dispatchedAt || null, lastError: dispatched.ok ? null : (dispatched.error || 'dispatch failed') };
        saveGate(root, g);
        logAt(root, dispatched.ok ? 'gate_acceptance_judge_dispatched' : 'gate_acceptance_dispatch_failed', { sessionId: sid, judgeSessionId: g.acceptance.judgeSessionId || judgeSessionId, round: g.acceptance.round || null, ok: dispatched.ok, error: dispatched.error || null, permissionOk: dispatched.permissionOk ?? null, submissionHash: g.acceptance.submissionHash || null, dispatchId: g.acceptance.dispatchId || dispatchId, attempt: attemptNo });
        summary.push({ sessionId: sid, action: dispatched.ok ? 'acceptance_judge_dispatched' : 'acceptance_dispatch_failed' });
      } catch (e) {
        g.acceptance = { ...g.acceptance, status: 'dispatch_retry', lastAttemptAt: now(), lastError: String(e?.message || e) };
        saveGate(root, g);
        logAt(root, 'gate_acceptance_dispatch_failed', { sessionId: sid, error: String(e?.message || e), dispatchId: g.acceptance.dispatchId || dispatchId, attempt: attemptNo });
      }
      continue;
    }
    if (st === 'waiting_repair') {
      if (g.externalTimeout?.requestId) gatedRequests.add(String(g.externalTimeout.requestId));
      if (g.externalTimeout?.notifyPending) {
        const meta = g.externalTimeout;
        const notification = await inject(sid, externalTimeoutText(meta), deps);
        if (notification.ok) {
          g.notifyCount = (g.notifyCount || 0) + 1;
          g.lastNotifyAt = now();
          g.externalTimeout.notifyPending = false;
          g.externalTimeout.notifiedAt = g.lastNotifyAt;
          const mf = readJson(W.путьМанифеста(root, meta.requestId), null);
          if (mf && typeof mf === 'object') {
            mf.watchdog = mf.watchdog || {};
            mf.watchdog.ownerNotification = {
              sessionId: sid, notifiedAt: g.lastNotifyAt, pending: false,
              messageId: notification.messageId || null, error: null,
            };
            writeJson(W.путьМанифеста(root, meta.requestId), mf);
          }
        } else {
          g.externalTimeout.notifyError = notification.error || 'inject failed';
        }
        g.updatedAt = now();
        writeJson(p, g);
        logAt(root, notification.ok ? 'external_wait_timeout_notified' : 'external_wait_timeout_notify_failed', {
          sessionId: sid, requestId: meta.requestId, ticketId: meta.ticketId, ok: notification.ok,
          messageId: notification.messageId || null, error: notification.error || null,
        });
        summary.push({ sessionId: sid, action: notification.ok ? 'timeout_escalated' : 'timeout_escalated_notify_failed', requestId: meta.requestId, ticketId: meta.ticketId });
      }
      const tid = g.waiting?.ticketId;
      if (!tid) continue;
      const t = readJson(path.join(root, 'hub', '.state', 'repair', 'tickets', tid + '.json'), null);
      if (!t) continue;
      if (t.status === 'fixed') {
        g.status = 'active'; g.waiting = null; g.lastResumeAt = now(); g.autoCheckDueAt = new Date(Date.now() + 120000).toISOString(); g.updatedAt = now(); writeJson(p, g);
        logAt(root, 'repair_ready', { sessionId: sid, ticketId: tid, branch: t.branch || null });
        await injectMsg(`Ремонт по заявке ${tid} готов: ${t.resultSummary || 'см. заявку'}. Ветка ${t.branch || '—'}, коммит ${t.commit || '—'}. Проверь интеграцию/результат в своей задаче, затем снова выполни result gate: проверить и завершить. Работа не завершена, пока ворота не закрыты.`);
      } else if (['failed', 'needs_owner', 'closed', 'cancelled'].includes(t.status)) {
        g.status = 'waiting_user'; g.updatedAt = now(); writeJson(p, g);
        logAt(root, 'repair_not_fixed', { sessionId: sid, ticketId: tid, status: t.status });
        await injectMsg(`Ремонт по заявке ${tid} завершился статусом ${t.status}: ${t.resultSummary || 'причина не указана'}. Сообщи владельцу, что именно требуется, и жди решения; ворота остаются открытыми.`);
      }
      continue;
    }
    if (st === 'active') {
      if (running || !session) continue;
      const grace = 25000;
      if (g.lastResumeAt && Date.now() - Date.parse(g.lastResumeAt) < grace) continue;
      // При первом затишье не запускаем проверку сразу: возможно, агент задал
      // вопрос человеку. Будим его; если он ждёт человека, обязан поставить
      // waiting_user. Через 2 минуты повторного затишья запускаем проверку.
      if (!g.autoCheckDueAt) {
        g.autoCheckDueAt = new Date(Date.now() + 120000).toISOString(); writeJson(p, g);
        await injectMsg(`Работа не завершена: result gate active — проверка ещё не пройдена. Продолжай. Когда результат готов, выполни python kit/checks/tests/result_gate.py проверить и завершить --итог "...". Если ждёшь ответа/решения владельца, переведи ворота в ожидание: result_gate.py ждать-владельца --вопрос "что именно нужно". Закрыть работу без результата нельзя.`);
        continue;
      }
      if (Date.now() < Date.parse(g.autoCheckDueAt)) continue;
      // Автоматическая проверка — через тот же CLI, что использует агент.
      const r = await runPython(['проверить', '--сессия', sid], 600000, root);
      g = readJson(p, g);
      logAt(root, 'gate_auto_check', { sessionId: sid, code: r.code, status: g?.status || null });
      summary.push({ sessionId: sid, action: 'checked', code: r.code, status: g?.status || null });
      if (g?.status === 'waiting_repair') continue;
      if (g?.status === 'verified') {
        if (!running) await injectMsg(`Автоматическая проверка прошла (${g.checkCommand}). Заверши работу явно: python kit/checks/tests/result_gate.py завершить --итог "что конкретно получено". Без этого ворота остаются открытыми.`);
      } else if (g?.status === 'active') {
        const last = g.lastNotifyAt ? Date.parse(g.lastNotifyAt) : 0;
        if (Date.now() - last > 300000) await injectMsg(`Работа не завершена: result gate active, проверка не пройдена. Продолжай, пока не получишь конкретный результат и не закроешь ворота.`);
      }
      continue;
    }
    if (st === 'verified') {
      if (running) continue;
      const last = g.lastNotifyAt ? Date.parse(g.lastNotifyAt) : 0;
      if ((g.notifyCount || 0) < 20 && Date.now() - last > 300000) {
        await injectMsg(`Проверка уже пройдена, но result gate ещё не закрыт. Верни конкретный итог: python kit/checks/tests/result_gate.py завершить --итог "что получено".`);
      }
      continue;
    }
  }
  // Зависшие ожидания без result gate тоже не должны молчать: инцидент
  // может произойти в сессии, которая ещё не открыла ворота. Такому запросу
  // создаётся та же дедуплицированная заявка, а уведомление идёт владельцу
  // из claim, если он известен.
  for (const info of W.найтиЗависшиеЗапросы(root, { now: nowMs })) {
    const rid = info.requestId;
    if (gatedRequests.has(rid)) continue;
    const esc = await escalateWait(root, rid, info);
    if (!esc.ok) {
      summary.push({ action: 'timeout_escalation_failed', requestId: rid, error: esc.error });
      continue;
    }
    const existing = esc.manifest.watchdog?.ownerNotification;
    if (existing?.notifiedAt) continue;
    let sid = existing?.sessionId ? String(existing.sessionId) : '';
    if (!sid) {
      const claim = readJson(path.join(root, 'hub', '.state', 'inbox-claims', rid + '.json'), null);
      if (claim && claim.sessionId && claim.status !== 'closed') sid = String(claim.sessionId);
    }
    if (!sid) {
      if (!existing?.unroutedAt) {
        const mf = readJson(W.путьМанифеста(root, rid), esc.manifest);
        if (mf && typeof mf === 'object') {
          mf.watchdog = mf.watchdog || {};
          mf.watchdog.ownerNotification = { pending: false, unroutedAt: now(), reason: 'нет claim/sessionId' };
          writeJson(W.путьМанифеста(root, rid), mf);
        }
        logAt(root, 'external_wait_timeout_unrouted', { requestId: rid, ticketId: esc.ticketId });
        summary.push({ requestId: rid, ticketId: esc.ticketId, action: 'timeout_unrouted' });
      }
      continue;
    }
    const meta = {
      requestId: rid,
      ticketId: esc.ticketId,
      lastProgressAt: info.lastProgressAt || esc.manifest.watchdog?.lastProgressAt || null,
      lastProgress: info.lastProgress || esc.manifest.watchdog?.lastProgress || 'ожидание ответа',
      idleMs: Math.max(0, Number(info.idleMs) || Number(esc.manifest.watchdog?.idleMs) || 0),
      thresholdSec: Number(info.thresholdSec) || Number(esc.manifest.watchdog?.thresholdSec) || Math.round(W.пределОжиданияМс() / 1000),
    };
    const notification = await inject(sid, externalTimeoutText(meta), deps);
    const mf = readJson(W.путьМанифеста(root, rid), esc.manifest);
    if (mf && typeof mf === 'object') {
      mf.watchdog = mf.watchdog || {};
      mf.watchdog.ownerNotification = {
        sessionId: sid,
        notifiedAt: notification.ok ? now() : null,
        pending: !notification.ok,
        messageId: notification.messageId || null,
        error: notification.ok ? null : (notification.error || 'inject failed'),
      };
      writeJson(W.путьМанифеста(root, rid), mf);
    }
    logAt(root, notification.ok ? 'external_wait_timeout_notified' : 'external_wait_timeout_notify_failed', {
      sessionId: sid, requestId: rid, ticketId: esc.ticketId, ok: notification.ok,
      messageId: notification.messageId || null, error: notification.error || null,
    });
    summary.push({ sessionId: sid, action: notification.ok ? 'timeout_escalated' : 'timeout_escalated_notify_failed', requestId: rid, ticketId: esc.ticketId });
  }
  return { checked: files.length, summary };
}

export async function watch() {
  console.log(JSON.stringify({ event: 'result_gate_service_start', root: ROOT }));
  while (true) {
    try { await tick(ROOT); } catch (e) { log('tick_error', { error: String(e?.message || e) }); }
    await new Promise((r) => setTimeout(r, 4000));
  }
}

async function acquireSingleton() {
  fs.mkdirSync(STATE, { recursive: true });
  const lock = path.join(STATE, 'service.lock');
  const alive = () => { try { const old = JSON.parse(fs.readFileSync(lock, 'utf8')); if (old && Number.isInteger(old.pid) && old.pid !== process.pid) { try { process.kill(old.pid, 0); return old.pid; } catch { /* stale */ } } } catch { /* no lock */ } return null; };
  let oldPid = alive();
  while (oldPid) {
    console.log(JSON.stringify({ event: 'standby_existing_instance', pid: oldPid }));
    await new Promise((r) => setTimeout(r, 5000));
    oldPid = alive();
  }
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, startedAt: now() }) + '\n', 'utf8');
  const cleanup = () => { try { const cur = JSON.parse(fs.readFileSync(lock, 'utf8')); if (cur.pid === process.pid) fs.unlinkSync(lock); } catch { /* ignore */ } };
  process.on('exit', cleanup); process.on('SIGTERM', () => { cleanup(); process.exit(0); }); process.on('SIGINT', () => { cleanup(); process.exit(0); });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  if (process.argv.includes('--once')) tick(ROOT).then((r) => console.log(JSON.stringify(r))).catch((e) => { console.error(e); process.exitCode = 1; });
  else { acquireSingleton().then(() => watch()).catch((e) => { console.error(e); process.exitCode = 1; }); }
}
