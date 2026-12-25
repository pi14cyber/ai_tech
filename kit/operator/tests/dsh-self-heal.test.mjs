import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkStuckQueues, STUCK_QUEUE_MS, MAX_AUTO_RESTARTS } from '../tools/dsh-self-heal.mjs';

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
      nativeStatus: nativeStatus || { statuses: {} },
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
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('running / pendingInteraction / ожидающие ворот сессии не считаются зависшими', async () => {
  for (const [name, opts] of [
    ['running', { sessions: [{ id: SID, running: true, updatedAt: BASE - 3600000 }] }],
    ['pendingInteraction', { nativeStatus: { statuses: { [SID]: { running: false, pendingInteraction: { id: 'a1' } } } } }],
    ['waiting_user gate', { gateFor: () => ({ status: 'waiting_user' }) }],
    ['waiting_acceptance gate', { gateFor: () => ({ status: 'waiting_acceptance' }) }],
  ]) {
    const f = fixture(opts);
    try {
      for (const dt of [0, STUCK_QUEUE_MS + 1, 2 * STUCK_QUEUE_MS + 2]) {
        await checkStuckQueues(f.root, { ...f.deps, restartFile: f.restartFile, now: BASE + dt });
      }
      assert.equal(fs.existsSync(f.restartFile), false, name);
    } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
  }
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

test('после двух авторестартов без результата серия останавливается и ждёт владельца', async () => {
  const f = fixture();
  try {
    let now = BASE;
    await checkStuckQueues(f.root, { ...f.deps, restartFile: f.restartFile, now });
    for (let attempt = 1; attempt <= MAX_AUTO_RESTARTS; attempt += 1) {
      now += STUCK_QUEUE_MS + 1;
      const r = await checkStuckQueues(f.root, { ...f.deps, restartFile: f.restartFile, now });
      assert.equal(r.requested, 1, `попытка ${attempt}`);
      fs.writeFileSync(f.restartFile, JSON.stringify({ id: 'req-' + attempt, status: 'done' }), 'utf8');
    }
    now += STUCK_QUEUE_MS + 1;
    const final = await checkStuckQueues(f.root, { ...f.deps, restartFile: f.restartFile, now });
    assert.equal(final.requested, 0, 'третьего автоматического рестарта нет');
    assert.equal(final.gaveUp, 1);
    const state = JSON.parse(fs.readFileSync(path.join(f.root, 'hub', '.state', 'session-errors', 'self-heal.json'), 'utf8'));
    assert.equal(state.sessions[SID].gaveUp, true);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});
