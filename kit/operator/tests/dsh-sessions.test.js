import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  activitySummary,
  applyEvent,
  busySessions,
  formatSnapshot,
  findSessionLog,
  newestHubActivityAge,
  newestLogAge,
  parseSseChunk,
  makeState,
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
  assert.match(formatSnapshot(out), /нет активной работы/);
});

test('очередь показывается по shortId сессии', () => {
  const s = makeState();
  const out = activitySummary(s, { sessions: [{ id: S2, updatedAt: 1 }], queues: { bbbb2222: 2 } });
  assert.equal(out.rows[0].queue, 2);
  assert.equal(out.rows[0].shortId, 'bbbb2222');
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

test('parseSseChunk читает data-кадры и пропускает ping', () => {
  const text = ': ping\n\ndata: {"seq":7,"sessionId":"s","type":"turn/start"}\n\ndata: not-json\n\n';
  const frames = parseSseChunk(text);
  assert.equal(frames.length, 1);
  assert.equal(frames[0].seq, 7);
  assert.equal(frames[0].type, 'turn/start');
});

test('свежие файлы workspace/research не дают считать DSH простаивающим', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-hub-activity-'));
  try {
    const rd = join(root, 'workspace', 'research', 'req_99');
    mkdirSync(rd, { recursive: true });
    const f = join(rd, 'журнал.log');
    writeFileSync(f, 'x');
    let age = newestHubActivityAge(join(root, 'workspace', 'research'));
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
