import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  activitySummary,
  sessionCwdUsable,
  applyEvent,
  busySessions,
  formatSnapshot,
  findSessionLog,
  newestHubActivityAge,
  newestLogAge,
  parseSseChunk,
  parseQuietMs,
  makeState,
  nativeBusyFromSnapshot,
  nativeCompactingFromSnapshot,
  inboxWatcherPending,
  shouldNotifyIdle,
  DEFAULT_IDLE_NOTIFY_COOLDOWN_MS,
  typingHoldUntilFromSnapshot,
  activeBackgroundJobPids,
  backgroundJobPidsFromProcesses,
} from '../tools/dsh-sessions.js';

const S1 = 'session-aaaa1111-0000-0000-0000-000000000000';
const S2 = 'session-bbbb2222-0000-0000-0000-000000000000';
const frame = (type, sessionId = S1, extra = {}) => ({ seq: 1, time: 1000, sessionId, type, ...extra });

test('turn/start → running, turn/end → idle; активность считается по busySessions', () => {
  const s = makeState();
  applyEvent(s, frame('turn/start'));
  assert.equal(s.sessions[S1].state, 'running');
  assert.equal(busySessions(s).length, 1);
  applyEvent(s, frame('turn/end', S1, { seq: 2, time: 2000, data: { reason: 'completed' } }));
  assert.equal(s.sessions[S1].state, 'idle');
  assert.equal(busySessions(s).length, 0);
  assert.equal(s.seq, 2);
});

test('approval/question: pending → waiting, resolved → снова running', () => {
  const s = makeState();
  applyEvent(s, frame('turn/start'));
  applyEvent(s, frame('approval/pending', S1, { seq: 2 }));
  assert.equal(s.sessions[S1].state, 'waiting');
  assert.equal(busySessions(s).length, 1);
  applyEvent(s, frame('approval/resolved', S1, { seq: 3 }));
  assert.equal(s.sessions[S1].state, 'running');
  applyEvent(s, frame('question/pending', S1, { seq: 4 }));
  assert.equal(s.sessions[S1].state, 'waiting');
  applyEvent(s, frame('question/resolved', S1, { seq: 5 }));
  assert.equal(s.sessions[S1].state, 'running');
});

test('две сессии независимы; событие без sessionId игнорируется', () => {
  const s = makeState();
  applyEvent(s, frame('turn/start', S1));
  applyEvent(s, frame('turn/start', S2));
  applyEvent(s, frame('turn/end', S1));
  assert.equal(s.sessions[S1].state, 'idle');
  assert.equal(s.sessions[S2].state, 'running');
  assert.equal(busySessions(s).length, 1);
  const before = JSON.stringify(s);
  applyEvent(s, { seq: 9, type: 'turn/start' });
  assert.equal(JSON.stringify(s), before);
});

test('activitySummary: idle только когда нет busy и журналы молчат >= порога', () => {
  const s = makeState();
  applyEvent(s, frame('turn/start'));
  const sessions = [{ id: S1, title: 'Работа', cwd: 'D:/x', updatedAt: 1000, hasAgent: true }];
  let out = activitySummary(s, { sessions, queues: { aaaa1111: 0 }, logAgeMs: 1000, quietMs: 300000 });
  assert.equal(out.idle, false);
  assert.equal(out.busyCount, 1);
  assert.equal(out.rows[0].state, 'running');
  applyEvent(s, frame('turn/end', S1, { seq: 2 }));
  out = activitySummary(s, { sessions, queues: {}, logAgeMs: 1000, quietMs: 300000 });
  assert.equal(out.idle, false, 'журнал ещё свежий');
  out = activitySummary(s, { sessions, queues: {}, logAgeMs: 400000, quietMs: 300000 });
  assert.equal(out.idle, true, 'сессий в работе нет, журналы молчат');
  assert.equal(out.busyNow, false);
  assert.equal(out.quietRemainingMs, 0);
  assert.match(formatSnapshot(out), /нет активной работы/);
});

test('idle notification cooldown: short activity bursts and restarts do not repeat the Telegram message', () => {
  const now = 1_800_000_000_000;
  const cooldownMs = DEFAULT_IDLE_NOTIFY_COOLDOWN_MS;
  const state = { idleSince: now - 300001, notifiedIdleAt: null };
  assert.equal(shouldNotifyIdle(state, { now, cooldownMs }), true, 'первое затишье уведомляет');
  state.notifiedIdleAt = now;
  assert.equal(shouldNotifyIdle(state, { now: now + 1000, cooldownMs }), false, 'то же затишье не повторяется');
  // Агент поработал позже и снова затих — idleSince сбросился, но cooldown держит.
  state.idleSince = now + 3_600_000 - 300_000;
  assert.equal(shouldNotifyIdle(state, { now: now + 3_600_000, cooldownMs }), false, 'новая активность не спамит повторно');
  assert.equal(shouldNotifyIdle(state, { now: now + cooldownMs - 1, cooldownMs }), false, 'cooldown ещё идёт');
  assert.equal(shouldNotifyIdle(state, { now: now + cooldownMs + 1, cooldownMs }), true, 'после 6 часов новое затишье может уведомить');
  // Состояние notifiedIdleAt сохраняется в dsh-sessions.json и читается при старте watch.
  assert.equal(shouldNotifyIdle({ idleSince: null, notifiedIdleAt: now }, { now, cooldownMs }), false);
});

test('activitySummary отдаёт остаток тишины для обратного отсчёта в HUD', () => {
  let out = activitySummary(makeState(), {
    sessions: [{ id: S1, running: false, updatedAt: 1 }],
    logAgeMs: 100000, quietMs: 300000, hubActivityAgeMs: 250000, now: 1000000,
  });
  assert.equal(out.busyNow, false);
  assert.equal(out.idle, false);
  assert.equal(out.quietRemainingMs, 200000);
  out = activitySummary(makeState(), {
    sessions: [{ id: S1, running: true, updatedAt: 1 }],
    logAgeMs: 1000, quietMs: 300000, hubActivityAgeMs: 1000, now: 1000000,
  });
  assert.equal(out.busyNow, true);
  assert.equal(out.quietRemainingMs, 0);
  assert.equal(out.idle, false);
});

test('очередь показывается по shortId сессии', () => {
  const s = makeState();
  const out = activitySummary(s, { sessions: [{ id: S2, updatedAt: 1 }], queues: { bbbb2222: 2 } });
  assert.equal(out.rows[0].queue, 2);
  assert.equal(out.rows[0].shortId, 'bbbb2222');
});

test('непустая очередь Telegram-модуля отображается, но не блокирует idle-перезапуск', () => {
  const s = makeState();
  const out = activitySummary(s, {
    sessions: [
      { id: S1, running: false, updatedAt: 2 },
      { id: S2, running: false, updatedAt: 1 },
    ],
    queues: { aaaa1111: 0, bbbb2222: 1 },
    logAgeMs: 400000,
    quietMs: 300000,
  });
  assert.equal(out.busyCount, 0);
  assert.deepEqual(out.busyIds, []);
  assert.equal(out.rows.find((r) => r.id === S2).queue, 1, 'счётчик остаётся видимым для диагностики');
  assert.equal(out.idle, true, 'залипшая очередь не должна держать вечный busy');
});

test('SSE-сессия вне /sessions считается занятой только пока события свежие', () => {
  const s = makeState();
  applyEvent(s, { seq: 1, time: 1000, sessionId: S2, type: 'turn/start' });
  const fresh = activitySummary(s, { sessions: [], logAgeMs: 400000, quietMs: 300000, now: 100000 });
  assert.equal(fresh.busyCount, 1);
  assert.deepEqual(fresh.busyIds, [S2]);
  assert.equal(fresh.idle, false);
  const stale = activitySummary(s, { sessions: [], logAgeMs: 400000, quietMs: 300000, now: 301001 });
  assert.equal(stale.busyCount, 0);
  assert.deepEqual(stale.busyIds, []);
  assert.equal(stale.idle, true, 'потерянный turn/end не блокирует рестарт навсегда');
});

test('нативный running/pendingInteraction из uiSession.sessionStatus блокирует idle-перезапуск', () => {
  const out = activitySummary(makeState(), {
    sessions: [{ id: S1, running: false, updatedAt: 1 }],
    nativeBusyIds: [S2],
    logAgeMs: 400000,
    quietMs: 300000,
  });
  assert.equal(out.busyCount, 1);
  assert.equal(out.busyIds.includes(S2), true);
  assert.equal(out.idle, false);
});

test('активное компактирование из native-status блокирует idle-рестарт независимо от running', () => {
  const snapshot = {
    at: 100000,
    statuses: { [S1]: { running: false } },
    compactions: { [S1]: { id: 'c1', turn: null, startedAt: 95000 } },
  };
  assert.deepEqual(nativeCompactingFromSnapshot(snapshot, 100000), [S1]);
  assert.deepEqual(nativeBusyFromSnapshot(snapshot, 100000), [S1]);
  assert.deepEqual(nativeCompactingFromSnapshot(snapshot, 130001), [], 'устаревший heartbeat игнорируется');
  assert.deepEqual(nativeBusyFromSnapshot({ ...snapshot, at: 60000 }, 100000), []);
  assert.deepEqual(nativeCompactingFromSnapshot({ at: 100000, statuses: {} }, 100000), []);
  assert.deepEqual(nativeCompactingFromSnapshot({ at: 100000, compactions: { [S1]: {}, [S2]: {} } }, 100000).sort(), [S1, S2].sort());

  let out = activitySummary(makeState(), {
    sessions: [{ id: S1, running: false, updatedAt: 1 }],
    nativeBusyIds: nativeBusyFromSnapshot(snapshot, 100000),
    nativeCompactionIds: nativeCompactingFromSnapshot(snapshot, 100000),
    logAgeMs: 400000, quietMs: 300000, hubActivityAgeMs: 400000, now: 100000,
  });
  assert.equal(out.compactionBusy, true);
  assert.deepEqual(out.compactionBusyIds, [S1]);
  assert.equal(out.busyCount, 1);
  assert.equal(out.idle, false);
  assert.match(formatSnapshot(out), /идёт компактирование/);

  out = activitySummary(makeState(), {
    sessions: [{ id: S1, running: false, updatedAt: 1 }],
    nativeBusyIds: nativeBusyFromSnapshot({ at: 100000, statuses: {} }, 100000),
    nativeCompactionIds: nativeCompactingFromSnapshot({ at: 100000, statuses: {} }, 100000),
    logAgeMs: 400000, quietMs: 300000, hubActivityAgeMs: 400000, now: 100000,
  });
  assert.equal(out.compactionBusy, false);
  assert.deepEqual(out.compactionBusyIds, []);
  assert.equal(out.idle, true);
});

test('активная печать удерживает idle-рестарт ровно 10 секунд', () => {
  const snapshot = { at: 100000, statuses: { [S1]: { running: false }, [S2]: { running: true } }, typing: { sessionId: S1, at: 95000 } };
  assert.deepEqual(nativeBusyFromSnapshot(snapshot, 100000).sort(), [S1, S2].sort());
  assert.equal(nativeBusyFromSnapshot(snapshot, 105001).includes(S1), false);
  assert.deepEqual(nativeBusyFromSnapshot({ ...snapshot, at: 60000 }, 100000), []);
  const pending = { at: 100000, statuses: { [S1]: { running: false, pendingInteraction: 'approval' } } };
  assert.deepEqual(nativeBusyFromSnapshot(pending, 100000), [S1]);
  const completed = { at: 100000, statuses: { [S1]: { running: false, completionUnread: true } } };
  assert.deepEqual(nativeBusyFromSnapshot(completed, 100000), []);
});

test('окно тишины для рестарта начинается после окончания статуса Печать…', () => {
  const saved = { at: 100000, statuses: {}, typing: { sessionId: S1, at: 95000 } };
  const typingEndsAt = typingHoldUntilFromSnapshot(saved);
  assert.equal(typingEndsAt, 105000);
  // quietMs=20 c: пока статус печати ещё идёт и затем 20 с после него — рестарт запрещён.
  let out = activitySummary(makeState(), { logAgeMs: 500000, quietMs: 20000, hubActivityAgeMs: 500000, nativeTypingUntilMs: typingEndsAt, now: 104000 });
  assert.equal(out.typingQuietRemainingMs, 21000);
  assert.equal(out.idle, false);
  out = activitySummary(makeState(), { logAgeMs: 500000, quietMs: 20000, hubActivityAgeMs: 500000, nativeTypingUntilMs: typingEndsAt, now: 124999 });
  assert.equal(out.typingQuietRemainingMs, 1);
  assert.equal(out.idle, false);
  out = activitySummary(makeState(), { logAgeMs: 500000, quietMs: 20000, hubActivityAgeMs: 500000, nativeTypingUntilMs: typingEndsAt, now: 125000 });
  assert.equal(out.typingQuietRemainingMs, 0);
  assert.equal(out.idle, true);
});

test('отработка инбокса и ожидание её повтора блокируют idle-рестарт', () => {
  assert.equal(inboxWatcherPending({ a: { status: 'running' }, b: { status: 'ready' } }), true);
  assert.equal(inboxWatcherPending({ a: { status: 'retry_wait' } }), true);
  assert.equal(inboxWatcherPending({ a: { status: 'ready' }, b: { status: 'needs_human' } }), false);
  for (const status of ['running', 'retry_wait']) {
    const out = activitySummary(makeState(), { logAgeMs: 500000, quietMs: 20000, hubActivityAgeMs: 500000, inboxPending: inboxWatcherPending({ req: { status } }), now: 1000000 });
    assert.equal(out.inboxBusy, true);
    assert.equal(out.idle, false, status);
  }
  const free = activitySummary(makeState(), { logAgeMs: 500000, quietMs: 20000, hubActivityAgeMs: 500000, inboxPending: false, now: 1000000 });
  assert.equal(free.inboxBusy, false);
  assert.equal(free.idle, true);
});

test('running из /sessions — прямой статус DSH, даже без событий', () => {
  const s = makeState();
  let out = activitySummary(s, { sessions: [{ id: S1, running: true, updatedAt: 1 }], logAgeMs: 400000, quietMs: 300000 });
  assert.equal(out.rows[0].state, 'running');
  assert.equal(out.busyCount, 1);
  assert.equal(out.idle, false);
  out = activitySummary(s, { sessions: [{ id: S1, running: false, updatedAt: 1 }], logAgeMs: 400000, quietMs: 300000 });
  assert.equal(out.busyCount, 0);
  assert.equal(out.idle, true);
});

test('живые фоновые job-процессы DSH блокируют idle-рестарт', () => {
  const out = activitySummary(makeState(), {
    sessions: [{ id: S1, running: false, updatedAt: 1 }],
    logAgeMs: 500000, quietMs: 300000, hubActivityAgeMs: 500000,
    jobPids: [4212, 4212], now: 1000000,
  });
  assert.equal(out.busyCount, 0, 'сессия уже idle');
  assert.equal(out.jobBusy, true);
  assert.deepEqual(out.backgroundJobPids, [4212]);
  assert.equal(out.busyNow, true);
  assert.equal(out.idle, false);
  assert.match(formatSnapshot(out), /фоновые job-процессы DSH: 4212/);
  const free = activitySummary(makeState(), {
    sessions: [{ id: S1, running: false, updatedAt: 1 }],
    logAgeMs: 500000, quietMs: 300000, hubActivityAgeMs: 500000,
    jobPids: [], now: 1000000,
  });
  assert.equal(free.jobBusy, false);
  assert.equal(free.idle, true);
});

test('постоянный dsh-cua-animator.exe не считается фоновым job, временные job блокируют', () => {
  const runner = (tail) => `"C:\\Users\\misha\\AppData\\Local\\Programs\\DeepSeek Harness\\DeepSeek Harness.exe" "C:\\Users\\misha\\AppData\\Local\\Programs\\DeepSeek Harness\\resources\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh-subprocess-local\\lib\\runner.js" -- ${tail}`;
  const animator = { ProcessId: 75660, CommandLine: runner('"C:\\Users\\misha\\AppData\\Local\\Programs\\DeepSeek Harness\\resources\\app.asar.unpacked\\dsh\\node_modules\\@deepseek-ai\\dsh-cua-animations\\native\\bin\\win32-x64\\dsh-cua-animator.exe"') };
  const cuaServer = { ProcessId: 75661, CommandLine: runner('"C:\\...\\dsh-cua-windows\\server.exe"') };
  const ptcRuntime = { ProcessId: 75662, CommandLine: runner('"C:\\...\\dsh-ptc-runtime-node\\runtime.exe"') };
  const realJob = { ProcessId: 76000, CommandLine: runner('"C:\\work\\jobs\\real-background.mjs" --watch') };
  const unrelated = { ProcessId: 76001, CommandLine: '"C:\\Program Files\\nodejs\\node.exe" C:\\work\\server.js' };
  assert.deepEqual(activeBackgroundJobPids([animator, realJob, cuaServer, realJob, ptcRuntime, unrelated]), [76000],
    'постоянные CUA/runtime исключены, реальный job остаётся, дубли схлопнуты');

  // Idle-снимок с живым animator и без временных job обязан быть свободным.
  const free = activitySummary(makeState(), {
    sessions: [{ id: S1, running: false, updatedAt: 1 }],
    logAgeMs: 500000, quietMs: 300000, hubActivityAgeMs: 500000,
    jobPids: activeBackgroundJobPids([animator]), now: 1000000,
  });
  assert.deepEqual(free.backgroundJobPids, []);
  assert.equal(free.jobBusy, false);
  assert.equal(free.busyNow, false);
  assert.equal(free.quietRemainingMs, 0);
  assert.equal(free.idle, true);

  // А с реальным временным job тот же снимок остаётся занятым.
  const blocked = activitySummary(makeState(), {
    sessions: [{ id: S1, running: false, updatedAt: 1 }],
    logAgeMs: 500000, quietMs: 300000, hubActivityAgeMs: 500000,
    jobPids: activeBackgroundJobPids([animator, realJob]), now: 1000000,
  });
  assert.deepEqual(blocked.backgroundJobPids, [76000]);
  assert.equal(blocked.jobBusy, true);
  assert.equal(blocked.busyNow, true);
  assert.equal(blocked.idle, false);
});

test('осиротевший runner без дочернего процесса не блокирует idle, живой job с потомком блокирует', () => {
  const runner = (pid, parent = 143600) => ({
    ProcessId: pid, ParentProcessId: parent,
    CommandLine: `"C:\\DeepSeek Harness.exe" "C:\\...\\dsh-subprocess-local\\lib\\runner.js" -- powershell.exe -NoProfile -Command "..."`,
  });
  const orphan = runner(53680);
  // Такой runner остался после завершённого tool job: его PowerShell уже вышел,
  // поэтому потомков нет. Это не работа, а мусорный процесс.
  assert.deepEqual(backgroundJobPidsFromProcesses([orphan], { requireChild: true }), []);
  assert.deepEqual(backgroundJobPidsFromProcesses([orphan]), [53680], 'старый режим без дерева не ломаем');
  const live = [orphan, { ProcessId: 55001, ParentProcessId: 53680, CommandLine: '"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command Start-Sleep' }];
  assert.deepEqual(backgroundJobPidsFromProcesses(live, { requireChild: true }), [53680],
    'пока у runner есть живой дочерний процесс — job считается активным');
  const snapshot = activitySummary(makeState(), {
    sessions: [{ id: S1, running: false, updatedAt: 1 }], logAgeMs: 500000, quietMs: 300000, hubActivityAgeMs: 500000,
    jobPids: backgroundJobPidsFromProcesses([orphan], { requireChild: true }), now: 1000000,
  });
  assert.equal(snapshot.jobBusy, false);
  assert.equal(snapshot.idle, true);
});

test('parseSseChunk читает data-кадры и пропускает ping', () => {
  const text = ': ping\n\ndata: {"seq":7,"sessionId":"s","type":"turn/start"}\n\ndata: not-json\n\n';
  const frames = parseSseChunk(text);
  assert.equal(frames.length, 1);
  assert.equal(frames[0].seq, 7);
  assert.equal(frames[0].type, 'turn/start');
});

test('свежие файлы hub/knowledge/research не дают считать DSH простаивающим', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-hub-activity-'));
  try {
    const rd = join(root, 'hub', 'knowledge', 'research', 'req_99');
    mkdirSync(rd, { recursive: true });
    const f = join(rd, 'журнал.log');
    writeFileSync(f, 'x');
    let age = newestHubActivityAge(join(root, 'hub', 'knowledge', 'research'));
    assert.ok(age < 5000, `age=${age}`);
    const s = makeState();
    let out = activitySummary(s, { logAgeMs: 400000, quietMs: 300000, hubActivityAgeMs: 1000 });
    assert.equal(out.idle, false, 'идёт отработка инбокса — прерывать нельзя');
    out = activitySummary(s, { logAgeMs: 400000, quietMs: 300000, hubActivityAgeMs: 400000, hubPids: [12345] });
    assert.equal(out.idle, false, 'процесс отработки ещё жив');
    assert.equal(out.hubBusy, true);
    out = activitySummary(s, { logAgeMs: 400000, quietMs: 300000, hubActivityAgeMs: 400000 });
    assert.equal(out.idle, true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('newestLogAge находит журнал во вложенной папке ~/.dsh/sessions/<ws>/<id>/', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-activity-'));
  try {
    const dir = join(root, '--D-github-ai_tech--', 'session-eeee3333');
    mkdirSync(dir, { recursive: true });
    const f = join(dir, 'session.v4.jsonl.zstd');
    writeFileSync(f, 'x');
    const old = new Date(Date.now() - 10000);
    utimesSync(f, old, old);
    const age = newestLogAge(root);
    assert.ok(age >= 9000 && age < 60000, `age=${age}`);
    assert.equal(newestLogAge(join(root, 'нет-такого')), Infinity);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('findSessionLog находит журнал сессии в дереве sessions/<workspace>/<id>/', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-find-log-'));
  try {
    const dir = join(root, '--D-github-ai_tech--', S1);
    mkdirSync(dir, { recursive: true });
    const f = join(dir, 'session.v4.jsonl.zstd');
    writeFileSync(f, 'x');
    assert.equal(findSessionLog(S1, root), f);
    assert.equal(findSessionLog(S2, root), null);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('активная заявка self-heal: залипший running без событий не держит idle', () => {
  const now = 1_900_000_000_000;
  const old = now - 20 * 60 * 1000;
  const sid = 'session-stale-running';
  const state = { sessions: { [sid]: { state: 'running', lastEventAt: old, turnStartedAt: old } } };
  const sessions = [{ id: sid, running: true, updatedAt: old, title: 'зависшая' }];
  const base = { sessions, quietMs: 5 * 60 * 1000, now };

  let a = activitySummary(state, base);
  assert.equal(a.idle, false, 'без заявки running по-прежнему занят');
  assert.ok(a.busyIds.includes(sid));

  a = activitySummary(state, { ...base, restartTargetIds: [sid] });
  assert.equal(a.idle, true, 'для цели активной заявки self-heal старый running не блокирует рестарт');
  assert.equal(a.busyIds.includes(sid), false);
  assert.equal(a.busyCount, 0);

  a = activitySummary(state, { ...base, now: old + 4 * 60 * 1000, restartTargetIds: [sid] });
  assert.equal(a.idle, false, 'свежая активность цели всё равно занята');

  a = activitySummary(state, { ...base, restartTargetIds: [sid], nativeBusyIds: [sid] });
  assert.equal(a.idle, true, 'устаревший нативный running цели тоже игнорируется');

  a = activitySummary(state, { ...base, restartTargetIds: [sid], nativeBusyIds: [sid], nativeInteractionIds: [sid] });
  assert.equal(a.idle, false, 'свежий pendingInteraction у цели заявки всё равно удерживает от перезапуска');

  a = activitySummary(state, { ...base, restartTargetIds: [], nativeBusyIds: [sid] });
  assert.equal(a.idle, false, 'нативный running сессии вне заявки не трогаем');
});

test('cwd-проверка после рестарта принимает любой существующий каталог, не только ai_tech', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-cwd-check-'));
  try {
    assert.equal(sessionCwdUsable(root), true);
    assert.equal(sessionCwdUsable(join(root, 'missing')), false);
    assert.equal(sessionCwdUsable(''), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('порог тишины понимает idleQuietSec=0 и отвергает мусор', () => {
  assert.equal(parseQuietMs([]), 300000);
  assert.equal(parseQuietMs(['--порог-тишины=0']), 0, 'ноль — явный порог без дополнительного ожидания');
  assert.equal(parseQuietMs(['--порог-тишины=45']), 45000);
  assert.equal(parseQuietMs(['--порог-тишины=']), 300000);
  assert.equal(parseQuietMs(['--порог-тишины=abc']), 300000);
  assert.equal(parseQuietMs(['--порог-тишины=-5']), 300000);
});
