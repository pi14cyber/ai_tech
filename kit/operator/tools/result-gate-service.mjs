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

async function inject(sessionId, text, deps) {
  if (deps && deps.inject) return deps.inject(sessionId, text);
  const r = await N.отправитьВШину(N.ПО_УМОЛЧАНИЮ.busUrl, sessionId, text, { token: N.токенШины(), timeoutMs: 10000 });
  return { ok: r.ok, messageId: r.messageId || null, error: r.error || null };
}

const manifestReady = (root, id) => {
  const mf = readJson(path.join(root, 'hub', 'knowledge', 'research', id, 'манифест.json'), null);
  return mf && mf.статус === 'ответ записан';
};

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
    if (st === 'done' || st === 'cancelled' || st === 'waiting_user') continue;
    const session = byId.get(sid);
    const running = Boolean(session?.running);
    const injectMsg = async (text) => {
      const r = await inject(sid, text, deps);
      if (r.ok) { g.notifyCount = (g.notifyCount || 0) + 1; g.lastNotifyAt = now(); }
      g.updatedAt = now(); writeJson(p, g);
      logAt(root, r.ok ? 'gate_reminder_injected' : 'gate_inject_failed', { sessionId: sid, ok: r.ok, messageId: r.messageId || null, error: r.error || null, count: g.notifyCount });
      summary.push({ sessionId: sid, action: r.ok ? 'injected' : 'inject_failed' });
      return r;
    };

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
      const verdict = AJ.readVerdict(root, sid);
      if (verdict.ok) {
        const v = verdict.value;
        const round = g.acceptance?.round || 1;
        g.acceptance = {
          ...(g.acceptance || {}),
          status: v.verdict === 'accept' ? 'accepted' : v.verdict === 'return' ? 'returned' : 'needs_owner',
          verdict: v.verdict, summary: v.summary, requirements: v.requirements,
          decidedAt: now(), verdictFile: verdict.file,
        };
        try { fs.renameSync(verdict.file, verdict.file.replace(/\.verdict\.json$/, `.round-${round}.verdict.json`)); } catch { /* history not critical */ }
        if (v.verdict === 'accept') {
          g.status = 'done'; g.waiting = null;
          g.result = { at: now(), summary: g.pendingResult?.summary || '', checkExitCode: g.lastCheck?.exitCode, acceptance: { verdict: 'accept', summary: v.summary } };
          saveGate(root, g);
          logAt(root, 'gate_acceptance_accepted', { sessionId: sid, round, judgeSessionId: g.acceptance.judgeSessionId || null });
          await injectMsg(`Независимый судья принял результат: ${v.summary}. Ворота закрыты done. Сообщи пользователю итог и что именно проверено.`);
          summary.push({ sessionId: sid, action: 'acceptance_accepted', round });
        } else if (v.verdict === 'return') {
          g.status = 'active'; g.waiting = null; g.autoCheckDueAt = null;
          saveGate(root, g);
          logAt(root, 'gate_acceptance_returned', { sessionId: sid, round, judgeSessionId: g.acceptance.judgeSessionId || null });
          await injectMsg(`Независимый судья вернул результат на доработку: ${v.summary}. Что не выполнено: ${(v.requirements || []).filter((r) => r.status === 'missing').map((r) => r.requirement).join('; ') || 'см. вердикт'}. Исправь по исходному запросу пользователя, снова выполни проверку и завершить.`);
          summary.push({ sessionId: sid, action: 'acceptance_returned', round });
        } else {
          g.status = 'waiting_user';
          g.waiting = { kind: 'user', question: `Судья не может принять результат без решения владельца: ${v.summary}`, since: now() };
          saveGate(root, g);
          logAt(root, 'gate_acceptance_needs_owner', { sessionId: sid, round, judgeSessionId: g.acceptance.judgeSessionId || null });
          await injectMsg(`Судья вернул needs_owner: ${v.summary}. Сообщи владельцу, что именно требуется, и жди решения.`);
          summary.push({ sessionId: sid, action: 'acceptance_needs_owner', round });
        }
        continue;
      }
      if (g.acceptance?.status !== 'judging') {
        try {
          const dispatched = await AJ.dispatchAcceptanceJudge(root, g, sid, deps);
          g.acceptance = {
            ...(g.acceptance || {}),
            judgeSessionId: dispatched.judgeSessionId || g.acceptance?.judgeSessionId || null,
            status: dispatched.ok ? 'judging' : 'dispatch_retry',
            dispatchedAt: dispatched.ok ? now() : g.acceptance?.dispatchedAt || null,
            lastAttemptAt: now(), lastError: dispatched.ok ? null : (dispatched.error || 'dispatch failed'),
          };
          saveGate(root, g);
          logAt(root, dispatched.ok ? 'gate_acceptance_judge_dispatched' : 'gate_acceptance_dispatch_failed', {
            sessionId: sid, judgeSessionId: g.acceptance.judgeSessionId || null,
            round: g.acceptance.round || null, ok: dispatched.ok, error: dispatched.error || null,
            permissionOk: dispatched.permissionOk ?? null,
          });
          summary.push({ sessionId: sid, action: dispatched.ok ? 'acceptance_judge_dispatched' : 'acceptance_dispatch_failed' });
        } catch (e) {
          g.acceptance = { ...(g.acceptance || {}), status: 'dispatch_retry', lastAttemptAt: now(), lastError: String(e?.message || e) };
          saveGate(root, g);
          logAt(root, 'gate_acceptance_dispatch_failed', { sessionId: sid, error: String(e?.message || e) });
        }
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
