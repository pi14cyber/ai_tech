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
const WATCH_STATE = path.join('hub', '.state', 'voice-operator', 'dsh-sessions.json');
const GATES_REL = path.join('hub', '.state', 'result-gate', 'gates');
const RESTART_FILE = process.env.DSH_RESTART_REQUEST_FILE || path.join(os.homedir(), '.dsh', 'voice-operator', 'restart-request.json');
const NATIVE_STATUS = path.join(os.homedir(), '.dsh', 'voice-operator', 'native-status.json');

export const STUCK_QUEUE_MS = 10 * 60 * 1000;
export const CHECK_INTERVAL_MS = 60 * 1000;
export const MAX_AUTO_RESTARTS = 2;
// Такие ворота означают, что сессия законно ждёт человека/внешний ответ/судью/ремонт.
const HOLD_GATE_STATUSES = new Set(['waiting_user', 'waiting_external', 'waiting_acceptance', 'waiting_repair']);

const readJson = (file, fallback = null) => { try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return fallback; } };
function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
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
      return { checked: 0, requested: 0, joined: 0, gaveUp: 0 };
    }
  }
  const native = deps.nativeStatus || readJson(deps.nativeStatusFile || NATIVE_STATUS, {}) || {};
  const statuses = native.statuses || native.sessions || {};
  const watch = deps.watchState || readJson(path.join(root, WATCH_STATE), {}) || {};
  const watcherSessions = watch.sessions || {};
  const inboxFor = deps.inboxFor || defaultInbox;
  const gateFor = deps.gateFor || ((sid) => readJson(path.join(root, GATES_REL, `${sid}.json`), null));

  const next = {};
  let requested = 0, joined = 0, gaveUp = 0;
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
    if (s.running === true || ns.running === true) { hold('running'); continue; }
    if (ns.pendingInteraction) { hold('pending_interaction'); continue; }
    if (ws.state === 'waiting') { hold('watcher_waiting'); continue; }
    const gate = gateFor(sid);
    if (gate && HOLD_GATE_STATUSES.has(String(gate.status || ''))) { hold(`gate:${gate.status}`); continue; }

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

    if (Number(cur.attempts) >= MAX_AUTO_RESTARTS) {
      if (!cur.gaveUp) { cur.gaveUp = true; cur.gaveUpAt = now; gaveUp += 1; deps.log?.({ event: 'self_heal_gave_up', sessionId: sid, attempts: cur.attempts, queueCount }); }
      next[sid] = cur; continue;
    }

    if (typeof deps.requestRestart === 'function') {
      // тестовая/кастомная подмена
      try {
        const q = await deps.requestRestart({ sessionId: sid, reason: `очередь ${queueCount} сообщений, нет изменений ${Math.round(quietMs / 60000)} мин`, attempts: cur.attempts, now });
        cur.requestId = String(q?.requestId || q?.id || ''); cur.requestedAt = now; cur.attempts = Number(cur.attempts || 0) + 1;
        if (q?.joined) joined += 1; else requested += 1;
        cur.firstSeenAt = now; cur.quietMs = 0;
        deps.log?.({ event: q?.joined ? 'self_heal_joined_restart' : 'self_heal_requested_restart', sessionId: sid, requestId: cur.requestId, queueCount, attempts: cur.attempts });
      } catch (error) {
        deps.log?.({ event: 'self_heal_request_failed', sessionId: sid, error: String(error?.message || error) });
      }
      next[sid] = cur; continue;
    }
    try {
      const q = queueRestart(sid, `session-error-watch self-heal: очередь ${queueCount} сообщений, сессия не меняется ${Math.round(quietMs / 60000)} мин`, deps, now);
      cur.requestId = q.requestId; cur.requestedAt = now; cur.attempts = Number(cur.attempts || 0) + 1;
      if (q.joined) joined += 1; else requested += 1;
      cur.firstSeenAt = now; cur.quietMs = 0;
      deps.log?.({ event: q.joined ? 'self_heal_joined_restart' : 'self_heal_requested_restart', sessionId: sid, requestId: q.requestId, queueCount, attempts: cur.attempts });
    } catch (error) {
      deps.log?.({ event: 'self_heal_request_failed', sessionId: sid, error: String(error?.message || error) });
    }
    next[sid] = cur;
  }
  state.sessions = next;
  state.updatedAt = now;
  writeJsonAtomic(stateFile, state);
  return { checked: Object.keys(next).length, requested, joined, gaveUp };
}
