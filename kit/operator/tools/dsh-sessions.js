#!/usr/bin/env node
/**
 * dsh-sessions.js — монитор сессий DSH: «кто есть и чем занят» для оператора.
 * Не путать с активностью владельца (ActivityWatch) — это другой сервис.
 *
 * Источники:
 *   tg-bus плагина dsh-telegram  : GET /health, /sessions, /events?since=N (SSE)
 *   внешний модуль tg-bridge     : GET /health (очереди запросов, activeSessionId)
 *   журналы сессий DSH           : ~/.dsh/sessions/.../session.v4.jsonl.zstd (mtime)
 *   отработка инбокса hub        : hub/knowledge/research/<id>/ (свежесть файлов) и
 *                                  процесс node с «отработать-инбокс» в командной строке
 *
 * Команды:
 *   node kit/operator/tools/dsh-sessions.js --снимок [--json]
 *   node kit/operator/tools/dsh-sessions.js --следить [--порог-тишины=300] [--тг]
 *
 * --снимок     один отчёт: сколько сессий, кто работает, у кого очередь.
 * --следить    постоянно читать поток событий шины и вести состояние активности.
 *              Когда работающих сессий нет и журналы молчат >= порога, с --тг
 *              отправляется уведомление в Телеграм (тот же чат, что у
 *              dsh-telegram: notifyChatId из module-config.json) не чаще раза
 *              в 6 часов (DSH_IDLE_NOTIFY_COOLDOWN_MS); момент отправки хранится
 *              в state и переживает рестарт watcher.
 * --json       печатать машинный JSON вместо таблицы.
 * --тг         разрешить отправку уведомления «в DSH нет активной работы».
 *
 * Коды: 0 — снимок/цикл штатный; 3 — в снимке есть работающая или ждущая сессия;
 *       1 — шина недоступна (снимок без шины печатает то, что знает по журналам).
 * Состояние слежения — hub/.state/voice-operator/dsh-sessions.json (вне git).
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleBlockingTurnError, processRetryQueue } from './session-error-watch.mjs';
import { checkStuckQueues, CHECK_INTERVAL_MS } from './dsh-self-heal.mjs';
import { announceRestartRequest, DEFAULT_RESTART_NOTICE_STATE } from './restart-notice.mjs';

export const BUS_URL = (process.env.TG_BUS_URL || 'http://127.0.0.1:8082').replace(/\/+$/, '');
export const MODULE_URL = (process.env.TG_MODULE_URL || 'http://127.0.0.1:8083').replace(/\/+$/, '');
export const RELAY_URL = (process.env.TG_RELAY_URL || 'http://127.0.0.1:8081').replace(/\/+$/, '');
export const DSH_HOME = process.env.DSH_HOME || join(homedir(), '.dsh');
export const NATIVE_STATUS_FILE = join(DSH_HOME, 'voice-operator', 'native-status.json');
export const STATE_FILE = process.env.OPERATOR_ACTIVITY_FILE
  || fileURLToPath(new URL('../../../hub/.state/voice-operator/dsh-sessions.json', import.meta.url));
export const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

const BUSY_STATES = new Set(['running', 'waiting']);

export function makeState() {
  return { seq: 0, sessions: {}, idleSince: null, lastBusyAt: null, notifiedIdleAt: null, busInstance: null };
}

export const DEFAULT_IDLE_NOTIFY_COOLDOWN_MS = 6 * 60 * 60 * 1000;

/**
 * Whether the current idle episode deserves a Telegram notification.
 * A short burst of agent activity resets idleSince and used to cause the
 * same "active work none" message again after five minutes. Keep a durable
 * cooldown across those bursts and across watcher/bus restarts.
 */
export function shouldNotifyIdle(state, { now = Date.now(), cooldownMs = DEFAULT_IDLE_NOTIFY_COOLDOWN_MS } = {}) {
  const idleSince = Number(state?.idleSince);
  const last = Number(state?.notifiedIdleAt) || 0;
  if (!Number.isFinite(idleSince) || idleSince <= 0) return false;
  if (last && idleSince <= last) return false;
  if (last && now - last < Math.max(0, Number(cooldownMs) || 0)) return false;
  return true;
}

/** Применить одно событие шины (turn/start, turn/end, approval/pending, …). */
export function applyEvent(state, frame, now = Date.now()) {
  if (!frame || typeof frame !== 'object') return state;
  const id = String(frame.sessionId || '').trim();
  if (!id) return state;
  const time = Number(frame.time) || now;
  const s = state.sessions[id] || (state.sessions[id] = { id, state: 'unknown', turnStartedAt: null, lastEventAt: 0 });
  if (Number(frame.seq) > (state.seq || 0)) state.seq = Number(frame.seq);
  s.lastEventAt = Math.max(s.lastEventAt || 0, time);
  s.lastEventType = String(frame.type || 'unknown');
  if (frame.type === 'turn/start') {
    s.state = 'running';
    s.turnStartedAt = time;
  } else if (frame.type === 'turn/end') {
    s.state = 'idle';
    s.turnStartedAt = null;
    s.lastFinishedAt = time;
  } else if (frame.type === 'approval/pending' || frame.type === 'question/pending') {
    s.state = 'waiting';
    s.waitingSince = time;
  } else if (frame.type === 'approval/resolved' || frame.type === 'question/resolved') {
    if (s.state === 'waiting') s.state = 'running';
    s.waitingSince = null;
  } else if (frame.type === 'session/title') {
    if (frame.data && typeof frame.data.title === 'string') s.title = frame.data.title;
  }
  return state;
}

/** Сколько сессий сейчас в работе (running) и ждут решения (waiting). */
export function busySessions(state) {
  return Object.values(state.sessions || {}).filter((s) => BUSY_STATES.has(s.state));
}

/** Возраст самого свежего журнала сессии, мс (Infinity — журналов нет). */
export function newestLogAge(sessionDir, now = Date.now()) {
  let newest = 0;
  try {
    for (const ws of readdirSyncSafe(sessionDir)) {
      for (const id of readdirSyncSafe(join(sessionDir, ws))) {
        const m = statSyncSafe(join(sessionDir, ws, id, 'session.v4.jsonl.zstd'));
        if (m && m.mtimeMs > newest) newest = m.mtimeMs;
      }
    }
  } catch { /* нет каталога */ }
  return newest ? Math.max(0, now - newest) : Infinity;
}

// Обёртки не мешают тестам: модуль можно импортировать без диска.
const readdirSyncSafe = (dir) => { try { return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return []; } };
const statSyncSafe = (f) => { try { return statSync(f, { throwIfNoEntry: false }); } catch { return null; } };

export function sessionsLogDir() {
  return join(DSH_HOME, 'sessions');
}

/** Путь к журналу конкретной сессии DSH (или null). */
export function findSessionLog(sessionId, root = sessionsLogDir()) {
  if (!sessionId) return null;
  try {
    for (const ws of readdirSyncSafe(root)) {
      const f = join(root, ws, String(sessionId), 'session.v4.jsonl.zstd');
      if (existsSync(f)) return f;
    }
  } catch { /* нет каталога */ }
  return null;
}

/**
 * Проверка сессии, которая инициировала перезапуск DSH.
 * Вызывать сразу после подъёма DSH: шина отвечает, сессия есть в каталоге,
 * патч running загружен, журнал сессии существует, профиль указывает на kit/operator.
 * Агент после рестарта может быть холодным: его поднимают открытие сессии и POST /inject.
 */
/** cwd сессии может быть любым существующим рабочим каталогом, не только ai_tech. */
export function sessionCwdUsable(cwd) {
  try { return Boolean(cwd) && statSync(String(cwd)).isDirectory(); } catch { return false; }
}

export async function postRestartCheck(sessionId = process.env.DSH_SESSION_ID) {
  const checks = [];
  const notes = [];
  const add = (name, pass, detail = '') => checks.push({ name, pass: Boolean(pass), detail: String(detail) });
  if (!sessionId) { add('id сессии-инициатора известен', false, 'DSH_SESSION_ID пуст'); return { ok: false, sessionId: null, checks, notes }; }

  try {
    const profileFile = join(DSH_HOME, 'profiles', 'desktop', 'package.json');
    const pkg = JSON.parse(readFileSync(profileFile, 'utf8'));
    const dep = String(pkg?.dependencies?.['@local/dsh-voice-operator'] || '').replace(/\\/g, '/');
    add('профиль Desktop: оператор из kit/operator', /ai_tech\/kit\/operator\/?$/.test(dep), dep || 'зависимость не найдена');
  } catch (e) { add('профиль Desktop читается', false, e.message || e); }

  let sessions = null;
  try {
    const health = await jsonGet(`${BUS_URL}/health`, 4000);
    add('шина DSH отвечает', true, `seq=${health.seq}`);
    sessions = (await jsonGet(`${BUS_URL}/sessions`, 4000))?.sessions || [];
  } catch (e) { add('шина DSH отвечает', false, e.message || e); }
  if (sessions) {
    const s = sessions.find((x) => String(x.id) === String(sessionId));
    add('сессия-инициатор есть в списке DSH', Boolean(s), s ? (s.title || '') : sessionId);
    if (s) {
      if (s.hasAgent === true) add('агент сессии уже жив (hasAgent)', true);
      else notes.push('агент сессии ещё холодный (hasAgent=false) — его разбудят открытие и /inject');
      add('в /sessions есть поле running (патч tg-bus загружен)', typeof s.running === 'boolean', String(s.running));
      add('cwd сессии доступен', sessionCwdUsable(s.cwd), s.cwd || 'cwd не указан');
    }
  }

  const logFile = findSessionLog(sessionId);
  if (logFile) {
    try { const st = statSync(logFile); add('журнал сессии на месте', st.size > 0, `${st.size} байт, ${st.mtime.toISOString()}`); }
    catch (e) { add('журнал сессии читается', false, e.message || e); }
  } else { add('журнал сессии на месте', false, 'файл не найден'); }

  return { ok: checks.every((c) => c.pass), sessionId, checks, notes };
}

/** Свежесть файлов hub/knowledge/research/<id>/ — признак идущей отработки инбокса hub. */
export function newestHubActivityAge(researchDir, now = Date.now()) {
  let newest = 0;
  try {
    for (const d of readdirSync(researchDir, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      for (const f of readdirSync(join(researchDir, d.name), { withFileTypes: true })) {
        if (!f.isFile()) continue;
        const st = statSyncSafe(join(researchDir, d.name, f.name));
        if (st && st.mtimeMs > newest) newest = st.mtimeMs;
      }
    }
  } catch { /* нет каталога research */ }
  return newest ? Math.max(0, now - newest) : Infinity;
}

/** PID node-процессов, которые прямо сейчас выполняют отработку инбокса hub. */
export function hubInboxProcessIds() {
  if (process.platform !== 'win32') return [];
  try {
    const cmd = "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -like '*отработать-инбокс*' } | ForEach-Object { $_.ProcessId }";
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { encoding: 'utf8', timeout: 6000, windowsHide: true });
    return [...new Set(out.split(/\s+/).map((x) => Number(x)).filter((n) => Number.isFinite(n) && n > 0))];
  } catch { return []; }
}

/** Активные компактирования из свежего снимка native-status.json (ключи объекта compactions). */
export function nativeCompactingFromSnapshot(saved, now = Date.now(), maxAgeMs = 30000) {
  if (!saved || !Number.isFinite(Number(saved.at)) || now - Number(saved.at) > maxAgeMs) return [];
  const raw = saved.compactions;
  if (Array.isArray(raw)) return [...new Set(raw.map((item) => String(item?.sessionId ?? item ?? '').trim()).filter(Boolean))];
  if (!raw || typeof raw !== 'object') return [];
  return Object.keys(raw).map((id) => String(id || '').trim()).filter(Boolean);
}

export function nativeCompactingSessionIds(now = Date.now(), maxAgeMs = 30000) {
  try { return nativeCompactingFromSnapshot(JSON.parse(readFileSync(NATIVE_STATUS_FILE, 'utf8')), now, maxAgeMs); } catch { return []; }
}

/** Итог для снимка: статус + кто активен. Свежий снимок uiSession.sessionStatus: busy = running, pendingInteraction, typing или компактирование. */
export function nativeBusyFromSnapshot(saved, now = Date.now(), maxAgeMs = 30000, typingHoldMs = 10000) {
  if (!saved || !Number.isFinite(Number(saved.at)) || now - Number(saved.at) > maxAgeMs) return [];
  const ids = new Set(Object.entries(saved.statuses || {})
    .filter(([, value]) => value && (value.running === true || !!value.pendingInteraction))
    .map(([id]) => String(id)));
  for (const id of nativeCompactingFromSnapshot(saved, now, maxAgeMs)) ids.add(id);
  // Набор текста владельцем — тоже занятость: не перезапускать под руками.
  const typing = saved.typing;
  if (typing && typing.sessionId && Number.isFinite(Number(typing.at)) && now - Number(typing.at) < typingHoldMs) ids.add(String(typing.sessionId));
  return [...ids];
}

export function nativeBusySessionIds(now = Date.now(), maxAgeMs = 30000) {
  try { return nativeBusyFromSnapshot(JSON.parse(readFileSync(NATIVE_STATUS_FILE, 'utf8')), now, maxAgeMs); } catch { return []; }
}

/** Только pendingInteraction из свежего снимка: такой running не является залипшим. */
export function nativeInteractionFromSnapshot(saved, now = Date.now(), maxAgeMs = 30000) {
  if (!saved || !Number.isFinite(Number(saved.at)) || now - Number(saved.at) > maxAgeMs) return [];
  return Object.entries(saved.statuses || {})
    .filter(([, value]) => value && value.pendingInteraction)
    .map(([id]) => String(id));
}
export function nativeInteractionSessionIds(now = Date.now(), maxAgeMs = 30000) {
  try { return nativeInteractionFromSnapshot(JSON.parse(readFileSync(NATIVE_STATUS_FILE, 'utf8')), now, maxAgeMs); } catch { return []; }
}

/** Сессии активной штатной заявки на рестарт (включая follower-ов). */
export function activeRestartTargetIds() {
  try {
    const req = JSON.parse(readFileSync(join(homedir(), '.dsh', 'voice-operator', 'restart-request.json'), 'utf8'));
    if (!req || !['pending', 'running'].includes(String(req.status))) return [];
    return [...new Set([req.sessionId, ...(Array.isArray(req.additionalSessionIds) ? req.additionalSessionIds : [])].map(String).filter(Boolean))];
  } catch { return []; }
}

/** Момент окончания статуса «Печать…»: последняя вставка + 10 секунд. */
export function typingHoldUntilFromSnapshot(saved, holdMs = 10000) {
  const typing = saved && saved.typing;
  if (!typing || !typing.sessionId || !Number.isFinite(Number(typing.at)) || Number(typing.at) <= 0) return 0;
  return Number(typing.at) + Math.max(0, Number(holdMs) || 0);
}

export function nativeTypingUntil(now = Date.now(), maxAgeMs = 30000) {
  try {
    const saved = JSON.parse(readFileSync(NATIVE_STATUS_FILE, 'utf8'));
    if (!saved || !Number.isFinite(Number(saved.at)) || now - Number(saved.at) > maxAgeMs) return 0;
    return typingHoldUntilFromSnapshot(saved);
  } catch { return 0; }
}

/** Отработка инбокса: воркер запущен или ждёт автоматического повтора. */
export function inboxWatcherPending(state) {
  return Object.values(state && typeof state === 'object' ? state : {}).some((item) => item && ['running', 'retry_wait'].includes(item.status));
}

export function inboxWatcherBusy() {
  try { return inboxWatcherPending(JSON.parse(readFileSync(join(REPO_ROOT, 'kit', 'operator', 'tools', 'inbox-watcher', 'service-state.json'), 'utf8'))); } catch { return false; }
}

/**
 * Постоянные CUA/runtime-процессы DSH тоже запускаются через общий
 * dsh-subprocess-local/runner.js, но это не фоновые tool jobs. Их нельзя
 * считать занятостью: иначе animator или CUA-сервер навсегда блокируют idle.
 */
export const PERSISTENT_SUBPROCESS_MARKERS = Object.freeze([
  'dsh-cua-windows',
  'dsh-ptc-runtime-node',
  'dsh-cua-animator',
  'dsh-cua-animations',
]);

/**
 * Чистый разбор списка процессов (ProcessId/CommandLine). Аргумент позволяет
 * проверять классификацию на фикстурах и гарантирует, что PowerShell и тест
 * используют одно и то же правило.
 */
export function backgroundJobPidsFromProcesses(processes, { requireChild = false } = {}) {
  const pids = [];
  const rows = Array.isArray(processes) ? processes : [];
  const parents = requireChild
    ? new Set(rows.map((item) => Number(item?.ParentProcessId ?? item?.parentProcessId ?? item?.parentPid)).filter((pid) => Number.isFinite(pid) && pid > 0))
    : null;
  for (const item of rows) {
    if (!item || typeof item !== 'object') continue;
    const cmd = String(item.CommandLine ?? item.commandLine ?? '');
    if (!cmd) continue;
    const lower = cmd.toLowerCase();
    if (!lower.includes('dsh-subprocess-local') || !lower.includes('runner.js')) continue;
    if (PERSISTENT_SUBPROCESS_MARKERS.some((marker) => lower.includes(marker))) continue;
    const pid = Number(item.ProcessId ?? item.processId ?? item.pid);
    // Завершённый tool job иногда оставляет сам runner.js без дочернего
    // процесса. Он уже ничего не исполняет и не должен вечно блокировать idle:
    // считаем job живым, только пока у runner есть хотя бы один прямой потомок.
    if (parents && !parents.has(pid)) continue;
    if (Number.isFinite(pid) && pid > 0) pids.push(pid);
  }
  return [...new Set(pids)];
}

/** PID-ы живых дочерних DSH-раннеров временных фоновых tool jobs. */
export function activeBackgroundJobPids(processes, options = {}) {
  if (Array.isArray(processes)) return backgroundJobPidsFromProcesses(processes, options);
  if (process.platform !== 'win32') return [];
  try {
    const cmd = "$all=Get-CimInstance Win32_Process; $rs=@($all | Where-Object { $_.Name -eq 'DeepSeek Harness.exe' -and $_.CommandLine -like '*dsh-subprocess-local*runner.js*' }); $ids=@($rs | ForEach-Object ProcessId); $rows=@($rs)+@($all | Where-Object { $ids -contains $_.ParentProcessId }); $rows | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress";
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { encoding: 'utf8', timeout: 6000, windowsHide: true });
    const text = out.replace(/^\uFEFF/, '').trim();
    if (!text) return [];
    const parsed = JSON.parse(text);
    return backgroundJobPidsFromProcesses(Array.isArray(parsed) ? parsed : [parsed], { requireChild: true });
  } catch { return []; }
}

export function activitySummary(state, { sessions = [], queues = {}, logAgeMs = Infinity, quietMs = 300000, hubActivityAgeMs = Infinity, hubPids = [], nativeBusyIds = [], nativeInteractionIds = [], nativeCompactionIds = [], nativeTypingUntilMs = 0, inboxPending = false, jobPids = [], restartTargetIds = [], now = Date.now() } = {}) {
  const rows = sessions.map((raw) => {
    const id = String(raw.id);
    const st = state.sessions[id] || {};
    // running из /sessions — прямой статус DSH (agents.get().status === 'running').
    // События turn/start|end его дополняют и дают «waiting» на approval/question.
    let rowState = st.state || 'unknown';
    if (rowState !== 'waiting' && raw.running === true) rowState = 'running';
    if (rowState === 'running' && raw.running === false) rowState = 'idle';
    return {
      id,
      shortId: id.replace(/^session-/, '').slice(0, 8),
      title: raw.title || st.title || '',
      cwd: raw.cwd || '',
      updatedAt: Number(raw.updatedAt) || 0,
      hasAgent: Boolean(raw.hasAgent),
      queue: Number(queues[id.replace(/^session-/, '').slice(0, 8)] ?? 0),
      running: raw.running === true,
      state: rowState,
      stateText: rowState === 'running' ? 'работает' : rowState === 'waiting' ? 'ждёт решения' : rowState === 'idle' ? 'завершила ход' : 'нет данных',
      turnStartedAt: st.turnStartedAt || null,
      lastEventAt: st.lastEventAt || null,
      lastEventType: st.lastEventType || null,
    };
  });
  rows.sort((a, b) => (b.state === 'running' ? 1 : 0) - (a.state === 'running' ? 1 : 0) || b.updatedAt - a.updatedAt);
  // Бездействие — это отсутствие реально работающих/ожидающих сессий.
  // `queue` — наблюдательное зеркало Telegram-модуля: оно может залипнуть
  // после ошибки хода или рестарта шины, поэтому в busyIds не входит.
  // Пока живая сессия running/waiting, её очередь и так не даст idle.
  // Внешний self-heal уже зафиксировал зависание (очередь есть, событий нет
  // десять минут) и просит штатный рестарт. Для целей его заявки залипший
  // running без событий дольше quietMs не должен вечно держать idle=false.
  // Свежая активность (новые события) по-прежнему считается занятостью.
  const restartIds = new Set((Array.isArray(restartTargetIds) ? restartTargetIds : []).map(String));
  const interactionIds = new Set((Array.isArray(nativeInteractionIds) ? nativeInteractionIds : []).map(String));
  const staleRestartTarget = (r) => restartIds.has(r.id) && r.state === 'running' && !interactionIds.has(r.id)
    && now - Math.max(Number(r.lastEventAt) || 0, Number(r.updatedAt) || 0) >= quietMs;
  const busyIds = new Set(rows.filter((r) => (r.state === 'running' || r.state === 'waiting') && !staleRestartTarget(r)).map((r) => r.id));
  const rowIds = new Set(rows.map((r) => r.id));
  // Сессии, о которых знает только поток событий (их ещё нет в /sessions),
  // считаем занятыми лишь пока события по ним свежие. Пропущенный turn/end
  // не должен держать рестарт вечно.
  for (const s of busySessions(state)) {
    if (rowIds.has(s.id)) continue;
    const lastEventAt = Number(s.lastEventAt || s.turnStartedAt || 0);
    if (lastEventAt > 0 && now - lastEventAt < quietMs) busyIds.add(s.id);
  }
  // Тот же смысл занятости, что у нативной левой панели DSH: running или
  // pendingInteraction. Снимок присылает клиент; устаревший (>30 с) игнорируем.
  for (const rawId of Array.isArray(nativeBusyIds) ? nativeBusyIds : []) {
    const id = String(rawId);
    const row = rows.find((r) => r.id === id);
    if (row && staleRestartTarget(row)) continue; // тот же зависший running, уже одобренный self-heal
    busyIds.add(id);
  }
  // Компактирование — отдельная явная занятость: ручной /compact DSH отдаёт
  // как idle, поэтому только running/pendingInteraction его не поймают.
  const compactionBusyIds = [...new Set((Array.isArray(nativeCompactionIds) ? nativeCompactionIds : []).map((id) => String(id || '').trim()).filter(Boolean))];
  for (const id of compactionBusyIds) busyIds.add(id);
  const compactionBusy = compactionBusyIds.length > 0;
  const busyCount = busyIds.size;
  const hubBusy = hubPids.length > 0;
  const backgroundJobPids = [...new Set((Array.isArray(jobPids) ? jobPids : []).map((x) => Number(x)).filter((n) => Number.isFinite(n) && n > 0))];
  const jobBusy = backgroundJobPids.length > 0;
  // Окно тишины после печати начинается только когда статус «Печать…» уже
  // закончился (lastKey + 10 с), и длится полный quietMs.
  const typingQuietRemainingMs = nativeTypingUntilMs > 0 ? Math.max(0, nativeTypingUntilMs + quietMs - now) : 0;
  // Ожидание/выполнение отработки инбокса — тоже занятость: рестарт запрещён.
  const inboxBusy = !!inboxPending;
  // Для HUD: пока идёт работа, отсчёт ещё не начался; после её окончания
  // показываем остаток тишины по тому же расчёту, что и разрешение рестарта.
  const busyNow = busyCount > 0 || hubBusy || jobBusy || inboxBusy || compactionBusy || nativeTypingUntilMs > now;
  const logQuietRemainingMs = Number.isFinite(logAgeMs) ? Math.max(0, quietMs - logAgeMs) : 0;
  const hubQuietRemainingMs = Number.isFinite(hubActivityAgeMs) ? Math.max(0, quietMs - hubActivityAgeMs) : 0;
  const quietRemainingMs = busyNow ? 0 : Math.max(logQuietRemainingMs, hubQuietRemainingMs, typingQuietRemainingMs);
  const idle = !busyNow && quietRemainingMs === 0;
  return { busyCount, idle, rows, busyIds: [...busyIds], logAgeMs, hubBusy, hubPids, hubActivityAgeMs, inboxBusy, compactionBusy, compactionBusyIds, jobBusy, backgroundJobPids, nativeTypingUntilMs, typingQuietRemainingMs, busyNow, quietRemainingMs };
}

/** Короткий человекочитаемый отчёт для --снимок. */
export function formatSnapshot(summary) {
  const lines = [];
  const active = summary.rows.filter((r) => r.state === 'running' || r.state === 'waiting');
  if (summary.compactionBusy) lines.push(`идёт компактирование: ${(summary.compactionBusyIds || []).join(', ')}`);
  const tail = summary.busyCount > 0 || summary.jobBusy
    ? 'в DSH есть активность'
    : summary.idle
      ? 'в DSH нет активной работы'
      : (Number.isFinite(summary.logAgeMs) ? `журналы сессий менялись ${Math.round(summary.logAgeMs / 1000)} с назад` : 'активность неизвестна');
  lines.push(`сессий: ${summary.rows.length}; работают/ждут: ${summary.busyCount}; ${tail}`);
  if (summary.jobBusy) lines.push(`фоновые job-процессы DSH: ${summary.backgroundJobPids.join(', ')} — не прерывать`);
  if (summary.hubBusy) lines.push(`отработка инбокса: идёт (pid ${summary.hubPids.join(', ')}) — не прерывать`);
  else if (summary.hubActivityAgeMs < 300000) lines.push(`отработка инбокса: файлы research менялись ${Math.round(summary.hubActivityAgeMs / 1000)} с назад`);
  for (const r of (active.length ? active : summary.rows.slice(0, 5))) {
    const age = r.updatedAt ? Math.max(0, Math.round((Date.now() - r.updatedAt) / 1000)) + ' с назад' : '—';
    lines.push(`${r.shortId}  ${r.stateText.padEnd(14)}  очередь:${r.queue}  ${age}  ${r.title || r.cwd || ''}`);
  }
  return lines.join('\n');
}

/** Разобрать поток SSE на кадры data: {...}. */
export function parseSseChunk(text) {
  const frames = [];
  for (const block of text.split(/\n\n/)) {
    for (const line of block.split('\n')) {
      if (!line.startsWith('data:')) continue;
      try { frames.push(JSON.parse(line.slice(5).trim())); } catch { /* не наш кадр */ }
    }
  }
  return frames;
}

async function jsonGet(url, timeoutMs = 4000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${url}`);
  return r.json();
}

export async function readBusSnapshot() {
  const health = await jsonGet(`${BUS_URL}/health`);
  const sessions = (await jsonGet(`${BUS_URL}/sessions`))?.sessions || [];
  let moduleHealth = null;
  try { moduleHealth = await jsonGet(`${MODULE_URL}/health`, 2500); } catch { /* модуль может быть выключен */ }
  return { health, sessions, moduleHealth };
}

export function readState() {
  try { return JSON.parse(readFileSync(STATE_FILE, 'utf8')); } catch { return makeState(); }
}
export function writeState(state) {
  try { mkdirSync(dirname(STATE_FILE), { recursive: true }); writeFileSync(STATE_FILE, JSON.stringify(state, null, 1) + '\n', 'utf8'); } catch { /* не критично */ }
}

function readBotToken() {
  try {
    const text = readFileSync(join(DSH_HOME, '.credentials.yaml'), 'utf8');
    const m = text.match(/^\s*TELEGRAM_BOT_TOKEN:\s*["']?([^\s"']+)["']?\s*$/m);
    return m ? m[1] : '';
  } catch { return ''; }
}

function readNotifyChatId() {
  const bridge = process.env.TG_BRIDGE || join(homedir(), 'Documents', 'deepseek-harness', 'default-workspace', 'tg-bridge');
  try { return JSON.parse(readFileSync(join(bridge, 'module-config.json'), 'utf8')).notifyChatId ?? null; } catch { return null; }
}

/** Уведомление в Телеграм через локальный Bot API relay (тот же путь, что у dsh-telegram). */
export async function notifyTelegram(text) {
  const token = readBotToken();
  const chatId = readNotifyChatId();
  if (!token || !chatId) return { ok: false, reason: 'нет TELEGRAM_BOT_TOKEN или notifyChatId' };
  try {
    const r = await fetch(`${RELAY_URL}/bot${token}/sendMessage`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text }),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return { ok: false, reason: `HTTP ${r.status}` };
    let payload = null; try { payload = await r.json(); } catch { /* not json */ }
    if (payload && payload.ok === false) return { ok: false, reason: String(payload.description || payload.error || 'telegram relay ok=false') };
    return { ok: true };
  } catch (e) { return { ok: false, reason: String(e.message || e) }; }
}

/** Цикл слежения: SSE + тишина журналов → уведомление в Телеграм не чаще раза в 6 часов. */
export async function watch({ quietMs = 300000, tg = false, log = console.log, signal, onBlockingError = null } = {}) {
  const previous = readState();
  const state = makeState();
  // Сохраняем момент прошлого уведомления между рестартами сервиса, чтобы
  // после перезапуска watcher не повторил сообщение через пять минут.
  if (Number(previous?.notifiedIdleAt) > 0) state.notifiedIdleAt = Number(previous.notifiedIdleAt);
  const cooldownEnv = Number(process.env.DSH_IDLE_NOTIFY_COOLDOWN_MS);
  const notifyCooldownMs = Number.isFinite(cooldownEnv) && cooldownEnv >= 0 ? cooldownEnv : DEFAULT_IDLE_NOTIFY_COOLDOWN_MS;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  let stop = false;
  if (signal) signal.addEventListener('abort', () => { stop = true; }, { once: true });
  for (let attempt = 0; !stop; attempt += 1) {
    try {
      if (attempt === 0) {
        try {
          const h = await jsonGet(`${BUS_URL}/health`, 3000);
          state.seq = Number(h.seq) || 0;
          state.busInstance = h.busInstance || null;
        } catch { /* попробуем SSE как есть */ }
      }
      const r = await fetch(`${BUS_URL}/events?since=${state.seq || 0}`, { signal });
      if (!r.ok || !r.body) throw new Error(`SSE HTTP ${r.status}`);
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let rest = '';
      let lastCheck = 0;
      let busSessions = [];
      let lastSessionsPoll = 0;
      let hubPids = [];
      let lastHubPoll = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        rest += dec.decode(value, { stream: true });
        let idx;
        while ((idx = rest.indexOf('\n\n')) >= 0) {
          const frames = parseSseChunk(rest.slice(0, idx + 2));
          rest = rest.slice(idx + 2);
          for (const f of frames) {
            applyEvent(state, f);
            if (f?.type === 'turn/end' && typeof onBlockingError === 'function') {
              try { await onBlockingError(f); } catch (e) { log(`сторож ошибок: сбой обработки turn/end: ${e?.message || e}`); }
            }
          }
        }
        const now = Date.now();
        if (now - lastCheck > 2000) {
          lastCheck = now;
          if (now - lastSessionsPoll > 5000) {
            lastSessionsPoll = now;
            try { const data = await jsonGet(`${BUS_URL}/sessions`, 3000); busSessions = Array.isArray(data?.sessions) ? data.sessions : []; } catch { /* используем прошлый список */ }
          }
          if (now - lastHubPoll > 8000) {
            lastHubPoll = now;
            hubPids = hubInboxProcessIds();
          }
          const age = newestLogAge(sessionsLogDir(), now);
          const hubAge = newestHubActivityAge(join(REPO_ROOT, 'hub', 'knowledge', 'research'), now);
          const summary = activitySummary(state, { sessions: busSessions, logAgeMs: age, quietMs, hubActivityAgeMs: hubAge, hubPids, nativeBusyIds: nativeBusySessionIds(now), nativeInteractionIds: nativeInteractionSessionIds(now), nativeCompactionIds: nativeCompactingSessionIds(now), nativeTypingUntilMs: nativeTypingUntil(now), inboxPending: inboxWatcherBusy(), restartTargetIds: activeRestartTargetIds(), now });
          if (summary.idle && state.idleSince === null) {
            // Тишина уже длится logAge мс: порог — это время с последней активности.
            state.idleSince = now - (Number.isFinite(age) ? Math.min(age, quietMs) : quietMs);
          }
          if (!summary.idle) state.idleSince = null;
          if (summary.idle && state.idleSince !== null && now - state.idleSince >= quietMs) {
            if (!tg) {
              if (shouldNotifyIdle(state, { now, cooldownMs: notifyCooldownMs })) { log('в DSH нет активной работы'); state.notifiedIdleAt = now; }
            } else if (shouldNotifyIdle(state, { now, cooldownMs: notifyCooldownMs })) {
              const res = await notifyTelegram('DSH: активной работы нет — сессии завершили ход, отработка инбокса не идёт.');
              log(`уведомление в Телеграм: ${res.ok ? 'отправлено' : 'не отправлено (' + res.reason + ')'}`);
              if (res.ok) state.notifiedIdleAt = now;
            }
          }
          writeState(state);
        }
      }
    } catch (e) {
      if (stop) break;
      log(`шина недоступна (${e.message || e}); повтор через 3 с`);
      await wait(3000);
      try {
        const h = await jsonGet(`${BUS_URL}/health`, 2500);
        if (String(h.busInstance || '') !== String(state.busInstance || '')) {
          state.busInstance = h.busInstance || null;
          state.seq = Number(h.seq) || 0;
          state.sessions = {};
          state.idleSince = null;
        }
      } catch { /* шина ещё недоступна */ }
    }
  }
  return state;
}

export function parseQuietMs(args = []) {
  const quietArg = args.find((a) => a.startsWith('--порог-тишины='));
  if (!quietArg) return 300000;
  const raw = quietArg.slice('--порог-тишины='.length).trim();
  const seconds = raw === '' ? NaN : Number(raw);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : 300000;
}

async function main() {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const tg = args.includes('--тг');
  const quietMs = parseQuietMs(args);

  if (args.includes('--уведомить-телеграм')) {
    const text = process.env.DSH_TG_NOTIFY_TEXT || args.filter((a) => a !== '--уведомить-телеграм').join(' ');
    if (!String(text || '').trim()) { console.error('пустой текст уведомления'); return 2; }
    let result = { ok: false, reason: 'не отправлено' };
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      result = await notifyTelegram(text);
      if (result.ok) break;
      await new Promise((resolveWait) => setTimeout(resolveWait, 700 * attempt));
    }
    console.log(`уведомление в Телеграм: ${result.ok ? 'отправлено' : `не отправлено (${result.reason})`}`);
    return result.ok ? 0 : 1;
  }

  const checkArg = args.find((a) => a === '--проверка-сессии' || a.startsWith('--проверка-сессии='));
  if (checkArg) {
    const id = checkArg.includes('=') ? checkArg.split('=').slice(1).join('=') : process.env.DSH_SESSION_ID;
    const result = await postRestartCheck(id);
    console.log(`проверка сессии после перезапуска: ${result.sessionId || '—'}`);
    for (const c of result.checks) console.log(`${c.pass ? '✓' : '✗'} ${c.name}${c.detail ? ' — ' + c.detail : ''}`);
    for (const note of result.notes || []) console.log(`• ${note}`);
    console.log(`ИТОГ: ${result.ok ? 'OK — сессия в порядке' : 'ЕСТЬ ПРОБЛЕМЫ'}`);
    return result.ok ? 0 : 1;
  }

  if (args.includes('--следить')) {
    console.log(`слежение за сессиями DSH: шина ${BUS_URL}; тишина ${quietMs / 1000} с; телеграм: ${tg ? 'да' : 'нет'}`);
    let selfHealBusy = false;
    let lastSelfHealAt = 0;
    // Единый автоматический вестник: читает файл заявки и шлёт в TG независимо от того,
    // кто её создал (инструмент, self-heal или другой watcher). Повторы гасит durable-state.
    if (tg) {
      let restartNoticeBusy = false;
      const announceRestartFile = async () => {
        if (restartNoticeBusy) return; restartNoticeBusy = true;
        try {
          const rf = join(homedir(), '.dsh', 'voice-operator', 'restart-request.json');
          let req; try { req = JSON.parse(readFileSync(rf, 'utf8')); } catch { return; }
          if (!req || !req.id || !['pending', 'running'].includes(String(req.status))) return;
          const r = await announceRestartRequest(req, { notify: notifyTelegram, stateFile: DEFAULT_RESTART_NOTICE_STATE });
          if (r.error) console.log(`restart-request notice: ${req.id}: ${r.error}`);
          else if (r.sent?.length) console.log(`restart-request notice: ${req.id} отправлено для ${r.sent.join(', ')}`);
        } catch (e) { console.log(`restart-request notice: сбой: ${e?.message || e}`); }
        finally { restartNoticeBusy = false; }
      };
      announceRestartFile();
      setInterval(announceRestartFile, 5000).unref?.();
    }
    const retryTimer = setInterval(() => {
      processRetryQueue(REPO_ROOT, { log: (ev) => console.log(JSON.stringify(ev)) })
        .then((r) => { if (r.sent) console.log(`сетевые повторы: отправлено ${r.sent}`); })
        .catch((e) => console.log(`сетевые повторы: сбой: ${e?.message || e}`));
      const t = Date.now();
      if (!selfHealBusy && t - lastSelfHealAt >= CHECK_INTERVAL_MS) {
        lastSelfHealAt = t; selfHealBusy = true;
        checkStuckQueues(REPO_ROOT, {
          log: (ev) => console.log(JSON.stringify(ev)),
          onRestartRequest: async (info) => { console.log(JSON.stringify({ event: 'self_heal_restart_request_seen', ...info })); },
        })
          .then((r) => {
            if (r.requested || r.joined) console.log(`self-heal: зависшая очередь — запрошен штатный restart DSH (запросов ${r.requested}, follower ${r.joined})`);
            if (r.escalated) console.log('self-heal: после двух перезапусков очередь всё ещё стоит — продолжаем попытки, нужен владелец');
          })
          .catch((e) => console.log(`self-heal: сбой проверки: ${e?.message || e}`))
          .finally(() => { selfHealBusy = false; });
      }
    }, 15000);
    retryTimer.unref?.();
    await watch({ quietMs, tg, onBlockingError: async (frame) => {
      const r = await handleBlockingTurnError(REPO_ROOT, frame, { log: (ev) => console.log(JSON.stringify(ev)) });
      if (r.created) console.log(`сторож ошибок: создана заявка ${r.ticketId || '—'} — ${r.info?.message || ''}`);
      else if (r.duplicate) console.log(`сторож ошибок: повтор сигнатуры ${r.signature}, заявка ${r.ticketId || '—'}`);
      else if (r.retryScheduled) console.log(`сетевой сбой: повтор запроса запланирован на ${new Date(r.nextAt).toISOString()} для ${r.info?.sessionId || ''}`);
      else if (r.error) console.log(`сторож ошибок: заявка не создана: ${r.error}`);
      return r;
    } });
    return 0;
  }

  let bus = null;
  try { bus = await readBusSnapshot(); } catch (e) { console.log(`шина DSH недоступна: ${e.message || e}`); }
  const state = readState();
  const logAge = newestLogAge(sessionsLogDir());
  const queues = bus?.moduleHealth?.queues || {};
  const sessions = bus?.sessions || [];
  const hubAge = newestHubActivityAge(join(REPO_ROOT, 'hub', 'knowledge', 'research'));
  const hubPids = hubInboxProcessIds();
  const jobPids = activeBackgroundJobPids();
  const now = Date.now();
  const summary = activitySummary(state, { sessions, queues, logAgeMs: logAge, quietMs, hubActivityAgeMs: hubAge, hubPids, nativeBusyIds: nativeBusySessionIds(now), nativeInteractionIds: nativeInteractionSessionIds(now), nativeCompactionIds: nativeCompactingSessionIds(now), nativeTypingUntilMs: nativeTypingUntil(now), inboxPending: inboxWatcherBusy(), jobPids, restartTargetIds: activeRestartTargetIds(), now });
  if (json) console.log(JSON.stringify({ ...summary, state: { seq: state.seq, idleSince: state.idleSince } }, null, 2));
  else console.log(formatSnapshot(summary));
  return bus ? (summary.busyCount ? 3 : 0) : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().then((code) => { process.exitCode = code; }).catch((e) => { console.error(e); process.exitCode = 2; });
}
