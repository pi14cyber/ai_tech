#!/usr/bin/env node
// Внешний self-heal: если в сессии есть очередь запросов, а сама она не работает
// и десять минут не меняется — просим внешний супервизор штатно перезапустить
// DSH после общего бездействия. Это работает, даже когда сама сессия сломана и
// не может вызвать request_dsh_restart. Никакого безусловного рестарта по часам.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const N = require('../../inbox/src/research/inbox-notify.js');

const STATE_REL = path.join('hub', '.state', 'session-errors', 'self-heal.json');
const PRESERVED_REL = path.join('hub', '.state', 'session-errors', 'preserved-queues.json');
const WATCH_STATE = path.join('hub', '.state', 'voice-operator', 'dsh-sessions.json');
const RESTART_FILE = process.env.DSH_RESTART_REQUEST_FILE || path.join(os.homedir(), '.dsh', 'voice-operator', 'restart-request.json');
const NATIVE_STATUS = path.join(os.homedir(), '.dsh', 'voice-operator', 'native-status.json');

export const STUCK_QUEUE_MS = 10 * 60 * 1000;
export const CHECK_INTERVAL_MS = 60 * 1000;
export const NATIVE_STATUS_MAX_AGE_MS = 30 * 1000;
// После двух попыток громко предупреждаем в логах, но не сдаёмся: очередь должна быть разбужена.
export const ESCALATE_AFTER_ATTEMPTS = 2;

const readJson = (file, fallback = null) => { try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return fallback; } };
function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

const preservedFile = (root, deps = {}) => deps.preservedFile || path.join(root, PRESERVED_REL);
/** Сохранить очередь до рестарта: in-memory inbox старого DSH исчезнет вместе с процессом. */
function preserveQueue(root, sessionId, items, now, deps = {}) {
  const file = preservedFile(root, deps);
  const state = readJson(file, { version: 1, queues: {} });
  if (!state.queues || typeof state.queues !== 'object') state.queues = {};
  const prev = state.queues[sessionId] || {};
  state.queues[sessionId] = {
    sessionId, capturedAt: now, requestId: prev.requestId || null,
    restoredCount: prev.restoredCount || 0,
    items: (items || []).map((x) => ({ id: x?.id || null, text: String(x?.text || ''), source: x?.source || null, createdAt: x?.createdAt || null })).filter((x) => x.text.trim()),
  };
  writeJsonAtomic(file, state);
  return state.queues[sessionId];
}
function assignPreservedRequest(root, sessionId, requestId, deps = {}) {
  if (!requestId) return;
  const file = preservedFile(root, deps);
  const state = readJson(file, null);
  if (!state?.queues?.[sessionId]) return;
  state.queues[sessionId].requestId = String(requestId);
  writeJsonAtomic(file, state);
}

/**
 * После завершения рестарта вернуть в сессию сообщения из сохранённого снимка,
 * если новый DSH потерял in-memory inbox. Ждём, пока активная заявка закончится,
 * пока сессия не занята и пока inbox пуст. Каждое успешно отправленное сообщение
 * сразу удаляется из снимка, поэтому частичный сбой не создаёт дублей.
 */
export async function restorePreservedQueues(root, deps = {}, sessions = null, now = Date.now()) {
  const file = preservedFile(root, deps);
  const state = readJson(file, null);
  if (!state?.queues || !Object.keys(state.queues).length) return { restored: 0, pending: 0 };
  const req = readJson(deps.restartFile || RESTART_FILE, null);
  if (req && ['pending', 'running'].includes(String(req.status))) return { restored: 0, pending: Object.keys(state.queues).length, activeRequest: true };
  let list = sessions;
  if (!list) {
    try { const r = await N.запросJson(`${N.ПО_УМОЛЧАНИЮ.busUrl}/sessions`, { токен: N.токенШины(), timeoutMs: 5000 }); list = r?.данные?.sessions || []; }
    catch { return { restored: 0, pending: Object.keys(state.queues).length }; }
  }
  let restored = 0;
  for (const [sid, entry] of Object.entries({ ...state.queues })) {
    if (!Array.isArray(entry.items) || !entry.items.length) { delete state.queues[sid]; writeJsonAtomic(file, state); continue; }
    const session = (list || []).find((x) => String(x.id) === sid);
    if (!session || session.running === true) continue;
    let current;
    try { current = deps.inboxFor ? await deps.inboxFor(sid) : await defaultInbox(sid); } catch { continue; }
    if (Array.isArray(current) && current.length > 0) {
      // Очередь пережила рестарт (или уже восстановлена) — снимок больше не нужен.
      delete state.queues[sid]; writeJsonAtomic(file, state);
      deps.log?.({ event: 'self_heal_preserved_queue_already_present', sessionId: sid, queueCount: current.length });
      continue;
    }
    while (entry.items.length) {
      const item = entry.items[0];
      let res;
      try {
        res = deps.sendRestored
          ? await deps.sendRestored(sid, item.text, item)
          : await N.отправитьВШину(N.ПО_УМОЛЧАНИЮ.busUrl, sid, item.text, { token: N.токенШины(), timeoutMs: 10000 });
      } catch (error) { res = { ok: false, error: String(error?.message || error) }; }
      if (!res?.ok) { deps.log?.({ event: 'self_heal_restore_send_failed', sessionId: sid, error: res?.error || 'send failed' }); break; }
      entry.items.shift(); entry.restoredCount = Number(entry.restoredCount || 0) + 1; restored += 1;
      writeJsonAtomic(file, state);
    }
    if (!entry.items.length) {
      delete state.queues[sid]; writeJsonAtomic(file, state);
      deps.log?.({ event: 'self_heal_queue_restored', sessionId: sid, restored: entry.restoredCount || 0, requestId: entry.requestId || null });
    }
  }
  return { restored, pending: Object.keys(state.queues || {}).length };
}

/** Записать штатную заявку внешнему супервизору; он сам ждёт общего бездействия. */
function queueRestart(sessionId, reason, deps = {}, now = Date.now()) {
  const file = deps.restartFile || RESTART_FILE;
  const dir = path.dirname(file);
  const existing = readJson(file, null);
  if (existing && ['pending', 'running'].includes(String(existing.status))) {
    const followers = Array.isArray(existing.additionalSessionIds) ? existing.additionalSessionIds.map(String) : [];
    if (String(existing.sessionId || '') !== sessionId && !followers.includes(sessionId)) {
      followers.push(sessionId);
      existing.additionalSessionIds = followers;
      existing.lastQueuedAt = new Date(now).toISOString();
      writeJsonAtomic(file, existing);
      try { writeJsonAtomic(path.join(dir, 'restart-followers.json'), { requestId: String(existing.id || ''), sessionIds: followers, updatedAt: new Date(now).toISOString() }); } catch { /* request file всё равно несёт список */ }
      return { requestId: String(existing.id || ''), joined: true };
    }
    return { requestId: String(existing.id || ''), joined: false, already: true };
  }
  const request = {
    id: crypto.randomUUID(), status: 'pending', requestedAt: new Date(now).toISOString(),
    sessionId, reason: String(reason || '').slice(0, 300), requestedBy: 'session-error-watch',
    idleQuietSec: 300, idleTimeoutSec: 0,
  };
  try { fs.rmSync(path.join(dir, 'restart-followers.json'), { force: true }); } catch { /* stale follower queue */ }
  writeJsonAtomic(file, request);
  return { requestId: request.id, created: true };
}

async function defaultInbox(sessionId) {
  const r = await N.запросJson(`${N.ПО_УМОЛЧАНИЮ.busUrl}/inbox?sessionId=${encodeURIComponent(sessionId)}`, { токен: N.токенШины(), timeoutMs: 4000 });
  if (!r?.ok) throw new Error(r?.ошибка || `inbox HTTP ${r?.status}`);
  return Array.isArray(r.данные?.items) ? r.данные.items : [];
}

/**
 * Один проход детектора. Возвращает {checked, requested, joined, gaveUp}.
 * Все источники можно подменить через deps (тесты/диагностика).
 */
export async function checkStuckQueues(root, deps = {}) {
  const now = Number.isFinite(Number(deps.now)) ? Number(deps.now) : Date.now();
  const stateFile = path.join(root, STATE_REL);
  const state = readJson(stateFile, { version: 1, sessions: {} });
  if (!state.sessions || typeof state.sessions !== 'object') state.sessions = {};

  let sessions = deps.sessions;
  if (!sessions) {
    try {
      const r = await N.запросJson(`${N.ПО_УМОЛЧАНИЮ.busUrl}/sessions`, { токен: N.токенШины(), timeoutMs: 5000 });
      sessions = r?.данные?.sessions || [];
    } catch (error) {
      deps.log?.({ event: 'self_heal_sessions_failed', error: String(error?.message || error) });
      return { checked: 0, requested: 0, joined: 0, escalated: 0, restored: 0 };
    }
  }
  const native = deps.nativeStatus || readJson(deps.nativeStatusFile || NATIVE_STATUS, {}) || {};
  // Снимок native-status приходит от UI; старый running=true не должен навсегда
  // блокировать детектор. Тот же порог (30 с) используется в dsh-sessions.js.
  const nativeFresh = Number.isFinite(Number(native.at)) && now - Number(native.at) <= NATIVE_STATUS_MAX_AGE_MS;
  const statuses = nativeFresh ? (native.statuses || native.sessions || {}) : {};
  const watch = deps.watchState || readJson(path.join(root, WATCH_STATE), {}) || {};
  const watcherSessions = watch.sessions || {};
  const inboxFor = deps.inboxFor || defaultInbox;

  const next = {};
  let requested = 0, joined = 0, escalated = 0;
  for (const s of (sessions || [])) {
    const sid = String(s?.id || ''); if (!sid) continue;
    const prev = state.sessions[sid] || null;
    const ws = watcherSessions[sid] || {};
    const ns = statuses[sid] || {};
    const activityAt = Math.max(Number(ws.lastEventAt) || 0, Number(s.updatedAt) || 0);
    const hold = (reason) => {
      // Пока сессия работает/ждёт approval или ворот — таймер не идёт.
      if (prev) next[sid] = { ...prev, firstSeenAt: now, lastCheckedAt: now, hold: reason };
    };
    if (ns.pendingInteraction) { hold('pending_interaction'); continue; }
    // Важно: НЕ пропускаем сессию только потому, что bus/native говорит running,
    // или потому что старые ворота ждали пользователя. Зависший running= true
    // без событий десять минут — ровно наш случай. Реальные approval/question
    // ловятся свежим pendingInteraction выше.

    let items;
    try { items = await inboxFor(sid); } catch { if (prev) next[sid] = prev; continue; }
    const queueCount = Array.isArray(items) ? items.length : Number(items?.length) || 0;
    if (!queueCount) { continue; } // очередь ушла — инцидент закрыт, attempts сбрасываются

    let cur = prev && prev.lastActivityAt === activityAt ? { ...prev } : { attempts: prev?.attempts || 0, firstSeenAt: now, lastActivityAt: activityAt };
    cur.queueCount = queueCount;
    cur.lastCheckedAt = now;
    cur.hold = null;
    if (!prev || prev.lastActivityAt !== activityAt) cur.firstSeenAt = now;
    const quietMs = now - Math.max(Number(cur.firstSeenAt) || now, activityAt);
    cur.quietMs = Math.max(0, quietMs);
    if (quietMs < STUCK_QUEUE_MS) { next[sid] = cur; continue; }

    if (Number(cur.attempts) >= ESCALATE_AFTER_ATTEMPTS && !cur.escalated) {
      cur.escalated = true; cur.escalatedAt = now; escalated += 1;
      deps.log?.({ event: 'self_heal_escalate', sessionId: sid, attempts: cur.attempts, queueCount });
    }

    try { preserveQueue(root, sid, items, now, deps); } catch (error) { deps.log?.({ event: 'self_heal_preserve_failed', sessionId: sid, error: String(error?.message || error) }); }

    if (typeof deps.requestRestart === 'function') {
      // тестовая/кастомная подмена
      try {
        const q = await deps.requestRestart({ sessionId: sid, reason: `очередь ${queueCount} сообщений, нет изменений ${Math.round(quietMs / 60000)} мин`, attempts: cur.attempts, now });
        if (q?.already) {
          cur.waitingRequestId = String(q.requestId || q.id || ''); assignPreservedRequest(root, sid, cur.waitingRequestId, deps); cur.lastWaitingAt = now;
          next[sid] = cur; continue;
        }
        cur.requestId = String(q?.requestId || q?.id || ''); assignPreservedRequest(root, sid, cur.requestId, deps); cur.requestedAt = now; cur.attempts = Number(cur.attempts || 0) + 1;
        if (q?.joined) joined += 1; else requested += 1;
        cur.firstSeenAt = now; cur.quietMs = 0;
        deps.log?.({ event: q?.joined ? 'self_heal_joined_restart' : 'self_heal_requested_restart', sessionId: sid, requestId: cur.requestId, queueCount, attempts: cur.attempts });
        try { await deps.onRestartRequest?.({ sessionId: sid, title: String(s.title || s.label || ''), requestId: cur.requestId, joined: Boolean(q?.joined), queueCount, quietMinutes: Math.round(quietMs / 60000), reason: String(q?.reason || 'очередь сообщений не обрабатывается') }); } catch { /* уведомление не должно ломать self-heal */ }
      } catch (error) {
        deps.log?.({ event: 'self_heal_request_failed', sessionId: sid, error: String(error?.message || error) });
      }
      next[sid] = cur; continue;
    }
    try {
      const q = queueRestart(sid, `session-error-watch self-heal: очередь ${queueCount} сообщений, сессия не меняется ${Math.round(quietMs / 60000)} мин`, deps, now);
      if (q.already) {
        // Заявка уже выполняется (ждёт общего idle) — это не новая попытка и
        // не повод крутить счётчик attempts. После её завершения (done/failed)
        // следующий тик, если очередь всё ещё стоит, создаст новую заявку.
        cur.waitingRequestId = q.requestId; assignPreservedRequest(root, sid, q.requestId, deps); cur.lastWaitingAt = now;
        next[sid] = cur; continue;
      }
      cur.requestId = q.requestId; assignPreservedRequest(root, sid, q.requestId, deps); cur.requestedAt = now; cur.attempts = Number(cur.attempts || 0) + 1;
      if (q.joined) joined += 1; else requested += 1;
      cur.firstSeenAt = now; cur.quietMs = 0;
      deps.log?.({ event: q.joined ? 'self_heal_joined_restart' : 'self_heal_requested_restart', sessionId: sid, requestId: q.requestId, queueCount, attempts: cur.attempts });
      try { await deps.onRestartRequest?.({ sessionId: sid, title: String(s.title || s.label || ''), requestId: q.requestId, joined: Boolean(q.joined), queueCount, quietMinutes: Math.round(quietMs / 60000), reason: `очередь ${queueCount} сообщений, сессия не меняется ${Math.round(quietMs / 60000)} мин` }); } catch { /* уведомление не должно ломать self-heal */ }
    } catch (error) {
      deps.log?.({ event: 'self_heal_request_failed', sessionId: sid, error: String(error?.message || error) });
    }
    next[sid] = cur;
  }
  state.sessions = next;
  state.updatedAt = now;
  writeJsonAtomic(stateFile, state);
  let restored = 0;
  try { restored = (await restorePreservedQueues(root, deps, sessions, now)).restored || 0; } catch (error) { deps.log?.({ event: 'self_heal_restore_failed', error: String(error?.message || error) }); }
  return { checked: Object.keys(next).length, requested, joined, escalated, restored };
}
