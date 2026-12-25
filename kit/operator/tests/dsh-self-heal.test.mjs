import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkStuckQueues, restorePreservedQueues, STUCK_QUEUE_MS, ESCALATE_AFTER_ATTEMPTS } from '../tools/dsh-self-heal.mjs';
import { formatRestartRequestNotice, announceRestartRequest } from '../tools/restart-notice.mjs';

const SID = 'session-stuck-12345678';
const BASE = 1_900_000_000_000;

function fixture({ sessions, watchState, nativeStatus, gateFor, inboxFor, restartFile, root } = {}) {
  root = root || fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tech-self-heal-'));
  return {
    root,
    restartFile: restartFile || path.join(root, 'restart-request.json'),
    deps: {
      sessions: sessions || [{ id: SID, running: false, updatedAt: BASE - 3600000 }],
      watchState: watchState || { sessions: { [SID]: { state: 'idle', lastEventAt: BASE - 3600000 } } },
      nativeStatus: nativeStatus || { at: BASE, statuses: {} },
      gateFor: gateFor || (() => null),
      inboxFor: inboxFor || (async () => [{ id: 'm1' }]),
    },
  };
}

test('очередь есть, сессия не меняется 10 минут — создаётся штатный restart-request для этой сессии', async () => {
  const f = fixture();
  try {
    let r = await checkStuckQueues(f.root, { ...f.deps, restartFile: f.restartFile, now: BASE });
    assert.equal(r.requested, 0, 'сначала таймер запущен');
    assert.equal(fs.existsSync(f.restartFile), false);
    r = await checkStuckQueues(f.root, { ...f.deps, restartFile: f.restartFile, now: BASE + STUCK_QUEUE_MS - 1 });
    assert.equal(r.requested, 0, 'меньше 10 минут — не перезапускаем');
    r = await checkStuckQueues(f.root, { ...f.deps, restartFile: f.restartFile, now: BASE + STUCK_QUEUE_MS + 1 });
    assert.equal(r.requested, 1);
    const req = JSON.parse(fs.readFileSync(f.restartFile, 'utf8'));
    assert.equal(req.status, 'pending');
    assert.equal(req.sessionId, SID);
    assert.equal(req.requestedBy, 'session-error-watch');
    assert.equal(req.idleQuietSec, 300);
    const state = JSON.parse(fs.readFileSync(path.join(f.root, 'hub', '.state', 'session-errors', 'self-heal.json'), 'utf8'));
    assert.equal(state.sessions[SID].attempts, 1);
    assert.equal(state.sessions[SID].requestId, req.id);

    // Пока заявка ещё выполняется, это одна попытка: счётчик не растёт от каждого тика.
    const mid = await checkStuckQueues(f.root, { ...f.deps, restartFile: f.restartFile, now: BASE + 2 * STUCK_QUEUE_MS + 2 });
    assert.equal(mid.requested, 0);
    let stateMid = JSON.parse(fs.readFileSync(path.join(f.root, 'hub', '.state', 'session-errors', 'self-heal.json'), 'utf8'));
    assert.equal(stateMid.sessions[SID].attempts, 1, 'ожидание активной заявки не является новой попыткой');
    assert.equal(JSON.parse(fs.readFileSync(f.restartFile, 'utf8')).id, req.id);
    // Заявка завершилась, очередь не ушла — на следующем тике создаётся реальная новая попытка.
    fs.writeFileSync(f.restartFile, JSON.stringify({ ...req, status: 'done' }), 'utf8');
    const retry = await checkStuckQueues(f.root, { ...f.deps, restartFile: f.restartFile, now: BASE + 2 * STUCK_QUEUE_MS + 3 });
    assert.equal(retry.requested, 1);
    const req2 = JSON.parse(fs.readFileSync(f.restartFile, 'utf8'));
    assert.notEqual(req2.id, req.id);
    assert.equal(req2.status, 'pending');
    stateMid = JSON.parse(fs.readFileSync(path.join(f.root, 'hub', '.state', 'session-errors', 'self-heal.json'), 'utf8'));
    assert.equal(stateMid.sessions[SID].attempts, 2, 'реальная повторная попытка увеличивает attempts');
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('свежий pendingInteraction удерживает; устаревший running/native и старые ворота не блокируют', async () => {
  const f = fixture();
  try {
    for (const dt of [0, STUCK_QUEUE_MS + 1, 2 * STUCK_QUEUE_MS + 2]) {
      await checkStuckQueues(f.root, { ...f.deps, restartFile: f.restartFile, now: BASE + dt,
        nativeStatus: { at: BASE + dt, statuses: { [SID]: { running: false, pendingInteraction: { id: 'a1' } } } } });
    }
    assert.equal(fs.existsSync(f.restartFile), false, 'свежий pendingInteraction не перезапускаем');
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }

  // Зависший running=true (bus и старый native) с очередью и без событий 10 минут — восстанавливаем.
  const staleRun = fixture({
    sessions: [{ id: SID, running: true, updatedAt: BASE - 3600000 }],
    watchState: { sessions: { [SID]: { state: 'running', lastEventAt: BASE - 3600000 } } },
    nativeStatus: { at: BASE - 3600000, statuses: { [SID]: { running: true, pendingInteraction: null } } },
    gateFor: () => ({ status: 'waiting_user' }),
  });
  try {
    await checkStuckQueues(staleRun.root, { ...staleRun.deps, restartFile: staleRun.restartFile, now: BASE });
    const r = await checkStuckQueues(staleRun.root, { ...staleRun.deps, restartFile: staleRun.restartFile, now: BASE + STUCK_QUEUE_MS + 1 });
    assert.equal(r.requested, 1, 'устаревший running не блокирует восстановление');
    assert.equal(fs.existsSync(staleRun.restartFile), true);
  } finally { fs.rmSync(staleRun.root, { recursive: true, force: true }); }
});

test('активный restart-request: зависшая сессия добавляется follower-ом, второй запрос не создаётся', async () => {
  const f = fixture();
  try {
    fs.writeFileSync(f.restartFile, JSON.stringify({ id: 'existing-req', status: 'pending', sessionId: 'session-other' }), 'utf8');
    await checkStuckQueues(f.root, { ...f.deps, restartFile: f.restartFile, now: BASE });
    const r = await checkStuckQueues(f.root, { ...f.deps, restartFile: f.restartFile, now: BASE + STUCK_QUEUE_MS + 1 });
    assert.equal(r.joined, 1);
    assert.equal(r.requested, 0);
    const req = JSON.parse(fs.readFileSync(f.restartFile, 'utf8'));
    assert.equal(req.id, 'existing-req');
    assert.deepEqual(req.additionalSessionIds, [SID]);
    const followers = JSON.parse(fs.readFileSync(path.join(f.root, 'restart-followers.json'), 'utf8'));
    assert.equal(followers.requestId, 'existing-req');
    assert.deepEqual(followers.sessionIds, [SID]);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('после двух авторестартов без результата серия не сдаётся: попытки продолжаются с предупреждением', async () => {
  const f = fixture();
  try {
    let now = BASE;
    await checkStuckQueues(f.root, { ...f.deps, restartFile: f.restartFile, now });
    for (let attempt = 1; attempt <= ESCALATE_AFTER_ATTEMPTS + 1; attempt += 1) {
      now += STUCK_QUEUE_MS + 1;
      const r = await checkStuckQueues(f.root, { ...f.deps, restartFile: f.restartFile, now });
      assert.equal(r.requested, 1, `попытка ${attempt}`);
      if (attempt > ESCALATE_AFTER_ATTEMPTS) assert.equal(r.escalated, 1);
      fs.writeFileSync(f.restartFile, JSON.stringify({ id: 'req-' + attempt, status: 'done' }), 'utf8');
    }
    const state = JSON.parse(fs.readFileSync(path.join(f.root, 'hub', '.state', 'session-errors', 'self-heal.json'), 'utf8'));
    assert.equal(state.sessions[SID].attempts, ESCALATE_AFTER_ATTEMPTS + 1);
    assert.equal(state.sessions[SID].escalated, true, 'после двух попыток поднимается предупреждение, но серия продолжается');
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('очередь сохраняется до рестарта и автоматически возвращается после done-заявки в опустевший inbox', async () => {
  const f = fixture();
  const inboxQueue = [
    { id: 'm1', text: 'Первый исходный запрос', source: { kind: 'user' } },
    { id: 'm2', text: 'Второй исходный запрос', source: { kind: 'user' } },
  ];
  const deps = { ...f.deps, restartFile: f.restartFile, inboxFor: async () => inboxQueue };
  try {
    await checkStuckQueues(f.root, { ...deps, now: BASE });
    const reqResult = await checkStuckQueues(f.root, { ...deps, now: BASE + STUCK_QUEUE_MS + 1 });
    assert.equal(reqResult.requested, 1);
    const preservedFile = path.join(f.root, 'hub', '.state', 'session-errors', 'preserved-queues.json');
    let preserved = JSON.parse(fs.readFileSync(preservedFile, 'utf8'));
    const snap = preserved.queues[SID];
    assert.equal(snap.items.length, 2, 'очередь сохранена до рестарта');
    assert.deepEqual(snap.items.map((x) => x.text), ['Первый исходный запрос', 'Второй исходный запрос']);
    assert.equal(snap.requestId, JSON.parse(fs.readFileSync(f.restartFile, 'utf8')).id);

    // Рестарт DSH: старый in-memory inbox исчез, заявка завершилась done.
    inboxQueue.length = 0;
    fs.writeFileSync(f.restartFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(f.restartFile, 'utf8')), status: 'done' }), 'utf8');
    const sent = [];
    const rr = await restorePreservedQueues(f.root, { ...deps, sendRestored: async (sid, text) => { sent.push(text); return { ok: true }; } }, [{ id: SID, running: false }], BASE + STUCK_QUEUE_MS + 2);
    assert.equal(rr.restored, 2);
    assert.deepEqual(sent, ['Первый исходный запрос', 'Второй исходный запрос'], 'порядок сообщений сохранён');
    preserved = JSON.parse(fs.readFileSync(preservedFile, 'utf8'));
    assert.equal(Object.keys(preserved.queues).length, 0, 'после восстановления снимок очищен — дублей не будет');
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('снимок очереди не восстанавливается, пока активна заявка на рестарт или inbox уже непуст', async () => {
  const f = fixture();
  const inboxQueue = [{ id: 'm1', text: 'Запрос до рестарта', source: { kind: 'user' } }];
  const deps = { ...f.deps, restartFile: f.restartFile, inboxFor: async () => inboxQueue };
  try {
    await checkStuckQueues(f.root, { ...deps, now: BASE });
    await checkStuckQueues(f.root, { ...deps, now: BASE + STUCK_QUEUE_MS + 1 });
    const sent = [];
    let rr = await restorePreservedQueues(f.root, { ...deps, sendRestored: async (sid, text) => { sent.push(text); return { ok: true }; } }, [{ id: SID, running: false }], BASE + STUCK_QUEUE_MS + 2);
    assert.equal(rr.activeRequest, true);
    assert.equal(sent.length, 0, 'пока заявка pending/running — не вмешиваемся');

    fs.writeFileSync(f.restartFile, JSON.stringify({ id: 'done-req', status: 'done' }), 'utf8');
    rr = await restorePreservedQueues(f.root, { ...deps, sendRestored: async (sid, text) => { sent.push(text); return { ok: true }; } }, [{ id: SID, running: false }], BASE + STUCK_QUEUE_MS + 3);
    assert.equal(rr.restored, 0);
    assert.equal(sent.length, 0, 'если inbox уже непуст — не дублируем');
    const preservedFile = path.join(f.root, 'hub', '.state', 'session-errors', 'preserved-queues.json');
    const preserved = JSON.parse(fs.readFileSync(preservedFile, 'utf8'));
    assert.equal(Object.keys(preserved.queues).length, 0);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('idle restart notice names the session and is emitted once when self-heal creates the request', async () => {
  const f = fixture();
  try {
    const events = [];
    const deps = { ...f.deps, restartFile: f.restartFile, onRestartRequest: async (info) => { events.push(info); } };
    await checkStuckQueues(f.root, { ...deps, now: BASE });
    await checkStuckQueues(f.root, { ...deps, now: BASE + STUCK_QUEUE_MS + 1 });
    assert.equal(events.length, 1, 'уведомление о новой заявке вызвано один раз');
    assert.equal(events[0].sessionId, SID); assert.equal(events[0].joined, false); assert.equal(events[0].quietMinutes, 10); assert.equal(events[0].queueCount, 1); assert.ok(events[0].requestId);
    const text = formatRestartRequestNotice(events[0]);
    assert.match(text, /сессия session-stuck-12345678/);
    assert.match(text, /установила запрос на перезагрузку по бездействию/);
    assert.match(text, /Очередь сессии: 1 сообщ.; тишина: 10 мин/);
    assert.ok(text.includes(events[0].requestId));
    await checkStuckQueues(f.root, { ...deps, now: BASE + 2 * STUCK_QUEUE_MS + 2 });
    assert.equal(events.length, 1, 'повторные тики с активной заявкой не дублируют TG-уведомление');
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('hub restart notifier sends once per request and follower, persists dedupe and retries after send failure', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tech-restart-notice-'));
  try {
    const stateFile = path.join(dir, 'restart-request-notified.json'); const sent = []; let ok = true;
    const notify = async (text) => { if (!ok) return { ok: false, reason: 'bridge down' }; sent.push(text); return { ok: true }; };
    const req = { id: 'notice-req-1', status: 'pending', sessionId: 'session-alpha', reason: 'нужен рестарт', additionalSessionIds: ['session-beta'] };
    let r = await announceRestartRequest(req, { notify, stateFile });
    assert.equal(r.ok, true); assert.equal(sent.length, 2);
    assert.match(sent[0], /сессия session-alpha установила запрос на перезагрузку по бездействию/);
    assert.match(sent[1], /сессия session-beta присоединилась к ожидающему запросу на перезагрузку по бездействию/);
    assert.ok(JSON.parse(fs.readFileSync(stateFile, 'utf8')).notified);
    r = await announceRestartRequest(req, { notify, stateFile }); assert.equal(r.ok, false); assert.equal(r.sent.length, 0); assert.equal(sent.length, 2, 'повторный poll не дублирует TG');
    const req2 = { id: 'notice-req-2', status: 'running', sessionId: 'session-gamma', reason: 'второй' };
    ok = false; r = await announceRestartRequest(req2, { notify, stateFile }); assert.equal(r.ok, false); assert.match(r.error, /bridge down/);
    ok = true; r = await announceRestartRequest(req2, { notify, stateFile }); assert.equal(r.ok, true); assert.equal(sent.length, 3); assert.match(sent[2], /сессия session-gamma установила/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
