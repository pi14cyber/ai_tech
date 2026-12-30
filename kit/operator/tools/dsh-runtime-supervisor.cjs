#!/usr/bin/env node
/**
 * Единый внешний супервизор DSH.
 *
 * Один процесс запускается при входе в Windows и держит все фоновые задачи:
 * telegram-bridge (server.js), telegram-module (module.js) и, при включении,
 * наблюдатель сессий dsh-sessions.js. Список можно расширять декларативно через
 * runtime-services.json (см. loadServices).
 *
 * Он не зависит от DSH: переживает его закрытие. Внутренний инструмент Ганиды
 * пишет ~/.dsh/voice-operator/restart-request.json, супервизор забирает заявку
 * и запускает dsh-restart.ps1, который ждёт бездействия и перезапускает DSH.
 *
 * Управление только на loopback: DSH_RUNTIME_CONTROL_PORT (по умолчанию 8085).
 */
'use strict';

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const VERSION = '1.0.0';
const HOME = os.homedir();
const REPO = path.resolve(__dirname, '..', '..', '..');
const STATE_DIR = process.env.DSH_VOICE_STATE_DIR || path.join(HOME, '.dsh', 'voice-operator');
const TG_DIR = process.env.TG_BRIDGE_DIR || path.join(HOME, 'Documents', 'deepseek-harness', 'default-workspace', 'tg-bridge');
const LOG_FILE = path.join(STATE_DIR, 'runtime-supervisor.log');
const REQUEST_FILE = process.env.DSH_RESTART_REQUEST_FILE || path.join(STATE_DIR, 'restart-request.json');
const CONFIG_FILE = process.env.DSH_RUNTIME_SERVICES || path.join(STATE_DIR, 'runtime-services.json');
const RESTART_SCRIPT = path.join(__dirname, 'dsh-restart.ps1');
const HIDDEN_LAUNCHER = path.join(__dirname, 'dsh-hidden-run.vbs');
const CONTROL_PORT = Number(process.env.DSH_RUNTIME_CONTROL_PORT || 8085);
const POLL_MS = 1500;
const MAX_LOG_BYTES = 5 * 1024 * 1024;

fs.mkdirSync(STATE_DIR, { recursive: true });
fs.mkdirSync(path.join(TG_DIR, 'logs'), { recursive: true });

function log(...parts) {
  const line = `${new Date().toISOString()} [runtime-supervisor] ${parts.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}`;
  try {
    const st = fs.existsSync(LOG_FILE) ? fs.statSync(LOG_FILE) : null;
    if (st && st.size > MAX_LOG_BYTES) fs.renameSync(LOG_FILE, `${LOG_FILE}.1`);
    fs.appendFileSync(LOG_FILE, `${line}\n`);
  } catch { /* logging must not stop supervision */ }
}

function defaultServices() {
  return [
    { name: 'local-model-router', command: process.env.DSH_PYTHON || 'C:\\Python314\\python.exe', file: path.join(REPO, 'kit', 'operator', 'tools', 'local-router', 'model-router.py'), cwd: path.join(REPO, 'kit', 'operator', 'tools', 'local-router'), args: [], watch: [path.join(REPO, 'kit', 'operator', 'tools', 'local-router', 'model-router.py'), path.join(REPO, 'kit', 'operator', 'tools', 'local-router', 'models.json')], enabled: process.env.DSH_RUNTIME_ROUTER !== '0' },
    { name: 'telegram-bridge', file: path.join(TG_DIR, 'server.js'), cwd: TG_DIR, args: [], watch: [path.join(TG_DIR, 'server.js')], enabled: true },
    { name: 'telegram-module', file: path.join(TG_DIR, 'module.js'), cwd: TG_DIR, args: [], watch: [path.join(TG_DIR, 'module.js')], enabled: true },
    { name: 'session-watch', file: path.join(REPO, 'kit', 'operator', 'tools', 'dsh-sessions.js'), cwd: REPO, args: ['--следить', '--тг'], watch: [path.join(REPO, 'kit', 'operator', 'tools', 'dsh-sessions.js')], enabled: process.env.DSH_RUNTIME_SESSIONS !== '0' },
  ];
}

function loadServices() {
  const defaults = defaultServices();
  if (!fs.existsSync(CONFIG_FILE)) return defaults;
  try {
    const custom = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    if (!Array.isArray(custom.services)) return defaults;
    return defaults.concat(custom.services).filter((item) => item && item.enabled !== false && item.name && item.file);
  } catch (error) {
    log('warn', 'runtime-services.json не прочитан:', String(error));
    return defaults;
  }
}

const services = new Map();
const restartState = { inFlight: false, lastId: '', lastResult: '', startedAt: Date.now() };
let shuttingDown = false;

function startService(svc, reason) {
  if (shuttingDown) return;
  if (svc.child) return;
  if (!fs.existsSync(svc.file)) {
    log('warn', svc.name, 'файл не найден:', svc.file);
    return;
  }
  const backoff = svc.backoffMs || 1000;
  svc.lastReason = reason;
  log('info', svc.name, 'start', reason, 'file=', svc.file);
  let child;
  try {
    child = spawn(svc.command || process.execPath, [svc.file, ...(Array.isArray(svc.args) ? svc.args : [])], {
      cwd: svc.cwd || path.dirname(svc.file), env: { ...process.env, ...(svc.env || {}) }, stdio: 'ignore', windowsHide: true,
    });
  } catch (error) {
    log('error', svc.name, 'spawn failed:', String(error));
    return scheduleRestart(svc);
  }
  svc.child = child;
  svc.pid = child.pid || null;
  svc.backoffMs = 1000;
  child.on('spawn', () => log('info', svc.name, 'started pid=' + child.pid));
  child.on('error', (error) => {
    if (svc.child !== child) return;
    log('error', svc.name, 'child error:', String(error));
  });
  child.on('exit', (code, signal) => {
    if (svc.child !== child) return;
    svc.child = null;
    svc.pid = null;
    if (shuttingDown) return;
    log('warn', svc.name, 'exited', { code, signal });
    scheduleRestart(svc);
  });
  for (const file of (Array.isArray(svc.watch) ? svc.watch : [])) {
    try { svc.mtimes = svc.mtimes || {}; svc.mtimes[file] = fs.statSync(file).mtimeMs; } catch { /* optional */ }
  }
}

function scheduleRestart(svc) {
  if (shuttingDown || svc.restartTimer) return;
  const delay = Math.min(30000, svc.backoffMs || 1000);
  svc.backoffMs = Math.min(30000, delay * 2);
  svc.restartTimer = setTimeout(() => { svc.restartTimer = null; startService(svc, 'after exit'); }, delay);
  svc.restartTimer.unref?.();
}

function stopService(svc, reason, done) {
  if (svc.restartTimer) { clearTimeout(svc.restartTimer); svc.restartTimer = null; }
  const child = svc.child;
  svc.child = null;
  svc.pid = null;
  if (!child) { if (done) done(); return; }
  log('info', svc.name, 'stop', reason);
  try { child.kill(); } catch (error) { log('warn', svc.name, 'kill failed', String(error)); }
  if (done) done();
}

function watchSources() {
  for (const svc of services.values()) {
    for (const file of (Array.isArray(svc.watch) ? svc.watch : [])) {
      let mtime = 0;
      try { mtime = fs.statSync(file).mtimeMs; } catch { continue; }
      const prev = svc.mtimes && svc.mtimes[file];
      if (prev && mtime !== prev) {
        svc.mtimes[file] = mtime;
        log('info', svc.name, 'source changed:', file);
        stopService(svc, 'source changed');
        setTimeout(() => startService(svc, 'source changed'), 500).unref?.();
      } else if (!prev) {
        svc.mtimes = svc.mtimes || {};
        svc.mtimes[file] = mtime;
      }
    }
  }
}

function writeJsonAtomic(file, value) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

function readRequest() {
  try { return JSON.parse(fs.readFileSync(REQUEST_FILE, 'utf8')); } catch { return null; }
}

function saveRequest(request) {
  try { writeJsonAtomic(REQUEST_FILE, request); } catch (error) { log('warn', 'cannot update restart request:', String(error)); }
}

function pollRestartRequest() {
  if (restartState.inFlight || shuttingDown) return;
  const request = readRequest();
  if (request && request.status === 'running') {
    const ownerPid = Number(request.supervisorPid) || 0;
    let ownerAlive = false;
    if (ownerPid > 0) {
      try { process.kill(ownerPid, 0); ownerAlive = true; } catch { ownerAlive = false; }
    }
    if (!ownerAlive) {
      // Старый супервизор умер посреди перезапуска (например, вместе с DSH
      // при вынужденном завершении). Не оставляем заявку вечно в running:
      // независимый watchdog поднимает DSH, а здесь фиксируем обрыв.
      const id = String(request.id || request.requestedAt || '');
      saveRequest({
        ...request, status: 'failed', finishedAt: new Date().toISOString(),
        error: `restart interrupted: supervisor pid ${ownerPid || 'unknown'} exited`,
        recoveredByPid: process.pid,
      });
      restartState.lastId = id;
      restartState.lastResult = 'failed';
      log('warn', 'restart-request interrupted:', { id, ownerPid, recoveredByPid: process.pid });
    }
    return;
  }
  if (!request || request.status !== 'pending') return;
  const id = String(request.id || request.requestedAt || Date.now());
  if (restartState.lastId === id && restartState.lastResult === 'done') return;
  restartState.inFlight = true;
  restartState.lastId = id;
  const running = { ...request, status: 'running', claimedAt: new Date().toISOString(), supervisorPid: process.pid };
  saveRequest(running);
  // Штатный рестарт запускается отдельным PowerShell, но его окно по умолчанию
  // полностью скрыто: служебные процессы не должны появляться на экране или
  // в панели задач. Другой режим нужен только для ручной отладки:
  // DSH_RESTART_WINDOW_STYLE=hidden|minimized|normal|maximized.
  const rawWindowStyle = String(process.env.DSH_RESTART_WINDOW_STYLE || 'hidden').trim().toLowerCase();
  const windowStyle = ({ hidden: 'Hidden', minimized: 'Minimized', normal: 'Normal', maximized: 'Maximized' })[rawWindowStyle] || 'Hidden';
  const args = ['-NoLogo', '-NoProfile', '-WindowStyle', windowStyle, '-ExecutionPolicy', 'Bypass', '-File', RESTART_SCRIPT];
  if (request.sessionId) args.push('-SessionId', String(request.sessionId));
  if (request.resolveSessionFromView === true) args.push('-ResolveSessionFromView');
  if (Number.isFinite(Number(request.idleQuietSec))) args.push('-IdleQuietSec', String(Number(request.idleQuietSec)));
  // Ожидание бездействия бессрочное; устаревшие заявки с ненулевым timeout
  // тоже исполняем без отмены по времени.
  log('info', 'restart-request', id, 'launching', RESTART_SCRIPT, args.join(' '), 'windowStyle=' + windowStyle);
  let child;
  try {
    // В скрытом режиме запускаем через GUI-subsystem wscript + SW_HIDE: так
    // PowerShell получает скрытое окно уже при создании и не мигает консолью
    // до обработки -WindowStyle Hidden. Wrapper ждёт завершения и возвращает
    // его код, поэтому статус заявки остаётся точным.
    const program = windowStyle === 'Hidden' ? 'wscript.exe' : 'powershell.exe';
    const spawnArgs = windowStyle === 'Hidden' ? [HIDDEN_LAUNCHER, 'powershell.exe', ...args] : args;
    child = spawn(program, spawnArgs, { cwd: REPO, env: process.env, stdio: 'ignore', windowsHide: true });
  } catch (error) {
    saveRequest({ ...running, status: 'failed', error: String(error), finishedAt: new Date().toISOString() });
    restartState.inFlight = false;
    log('error', 'restart-request spawn failed:', String(error));
    return;
  }
  child.on('error', (error) => {
    saveRequest({ ...running, status: 'failed', error: String(error), finishedAt: new Date().toISOString() });
    restartState.inFlight = false;
    log('error', 'restart-request error:', String(error));
  });
  child.on('exit', (code) => {
    const ok = code === 0;
    // Перечитываем файл: во время выполнения могли добавиться последователи
    // или появиться новая/отменённая заявка. Чужой и уже закрытый статус не затираем.
    const latest = readRequest();
    const base = latest && latest.id === running.id ? latest : running;
    if (latest && latest.id !== running.id) {
      log('warn', 'restart-request stale child exit ignored:', { id, code, currentId: latest.id || null, currentStatus: latest.status || null });
    } else if (latest && ['done', 'failed', 'cancelled'].includes(String(latest.status || ''))) {
      saveRequest({ ...base, exitCode: code, childExitedAt: new Date().toISOString() });
    } else {
      saveRequest({ ...base, status: ok ? 'done' : 'failed', exitCode: code, finishedAt: new Date().toISOString() });
    }
    restartState.inFlight = false;
    restartState.lastResult = ok ? 'done' : 'failed';
    log(ok ? 'info' : 'warn', 'restart-request finished:', { id, code });
  });
}

function health() {
  return {
    ok: !shuttingDown,
    version: VERSION,
    pid: process.pid,
    port: CONTROL_PORT,
    startedAt: restartState.startedAt,
    services: [...services.values()].map((svc) => ({ name: svc.name, pid: svc.pid || null, running: !!svc.child, lastReason: svc.lastReason || null })),
    restart: { inFlight: restartState.inFlight, lastId: restartState.lastId || null, lastResult: restartState.lastResult || null, requestFile: REQUEST_FILE },
  };
}

function sendJson(res, status, value) {
  const body = Buffer.from(JSON.stringify(value));
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': body.length });
  res.end(body);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  if (req.method === 'GET' && url.pathname === '/health') return sendJson(res, 200, health());
  if (req.method === 'GET' && url.pathname === '/services') return sendJson(res, 200, { ok: true, services: [...services.values()].map((s) => ({ name: s.name, file: s.file, enabled: s.enabled !== false })) });
  if (req.method === 'POST' && url.pathname.startsWith('/restart/')) {
    const name = decodeURIComponent(url.pathname.slice('/restart/'.length));
    const svc = services.get(name);
    if (!svc) return sendJson(res, 404, { ok: false, error: 'unknown service' });
    stopService(svc, 'manual restart');
    setTimeout(() => startService(svc, 'manual restart'), 400);
    return sendJson(res, 200, { ok: true, service: name });
  }
  if (req.method === 'POST' && url.pathname === '/stop') {
    shuttingDown = true;
    sendJson(res, 200, { ok: true });
    for (const svc of services.values()) stopService(svc, 'supervisor stop');
    setTimeout(() => process.exit(0), 300);
    return undefined;
  }
  return sendJson(res, 404, { ok: false, error: 'unknown route' });
});

server.on('error', (error) => {
  if (error && error.code === 'EADDRINUSE') {
    log('warn', `control port ${CONTROL_PORT} занят — супервизор уже запущен`);
    process.exit(0);
  }
  log('error', 'control server error:', String(error));
});

server.listen(CONTROL_PORT, '127.0.0.1', () => {
  const list = loadServices();
  for (const item of list) {
    if (!item || !item.name || services.has(item.name)) continue;
    services.set(item.name, { ...item, child: null, pid: null, mtimes: {}, backoffMs: 1000 });
  }
  log('info', `v${VERSION} listening on 127.0.0.1:${CONTROL_PORT}; services:`, [...services.keys()].join(', '));
  for (const svc of services.values()) startService(svc, 'supervisor start');
  setInterval(watchSources, POLL_MS).unref?.();
  setInterval(pollRestartRequest, POLL_MS).unref?.();
  pollRestartRequest();
});

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log('info', 'shutdown', signal);
  for (const svc of services.values()) stopService(svc, signal);
  try { server.close(); } catch { /* ignore */ }
  setTimeout(() => process.exit(0), 250);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', (error) => log('error', 'uncaughtException:', String(error)));
process.on('unhandledRejection', (error) => log('error', 'unhandledRejection:', String(error)));
