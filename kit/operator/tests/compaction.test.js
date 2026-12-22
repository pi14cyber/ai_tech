import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COMPACTION_LABEL,
  applyCompactionEvent,
  compactionPresence,
  compactionSessionIds,
  serializeCompactions,
} from '../lib/compaction.js';

const S1 = 'session-aaaa1111-0000-0000-0000-000000000000';
const S2 = 'session-bbbb2222-0000-0000-0000-000000000000';

test('compaction/start открывает сжатие, compaction/end закрывает только свою транзакцию', () => {
  const active = new Map();
  assert.equal(applyCompactionEvent(active, S1, { type: 'compaction/start', data: { compactionId: 'c1', turn: null } }, 1000), true);
  assert.deepEqual(compactionSessionIds(active), [S1]);
  assert.deepEqual(compactionPresence(active), { label: COMPACTION_LABEL, sessionIds: [S1] });
  assert.equal(COMPACTION_LABEL, 'Компактирование…');
  assert.equal(active.get(S1).turn, null);

  // end от чужой/запоздавшей транзакции не снимает активный старт.
  assert.equal(applyCompactionEvent(active, S1, { type: 'compaction/end', data: { compactionId: 'old', turn: null } }, 2000), false);
  assert.equal(active.has(S1), true);
  assert.equal(applyCompactionEvent(active, S1, { type: 'compaction/end', data: { compactionId: 'c1', turn: null } }, 3000), true);
  assert.equal(active.has(S1), false);
  assert.equal(compactionPresence(active), null);
});

test('автосжатие с номером хода и ручное сжатие отслеживаются независимо по сессиям', () => {
  const active = new Map();
  applyCompactionEvent(active, S1, { type: 'compaction/start', data: { compactionId: 'auto', turn: 7 } }, 1000);
  applyCompactionEvent(active, S2, { type: 'compaction/start', data: { compactionId: 'manual', turn: null } }, 1100);
  assert.deepEqual(compactionSessionIds(active), [S1, S2]);
  assert.equal(active.get(S1).turn, 7);
  assert.equal(active.get(S2).turn, null);
  applyCompactionEvent(active, S2, { type: 'compaction/end', data: { compactionId: 'manual', turn: null } }, 1200);
  assert.deepEqual(compactionSessionIds(active), [S1]);
});

test('session/end-seed сбрасывает унаследованное незавершённое сжатие', () => {
  const active = new Map();
  applyCompactionEvent(active, S1, { type: 'compaction/start', data: { compactionId: 'c1', turn: null } }, 1000);
  assert.equal(applyCompactionEvent(active, S1, { type: 'session/end-seed', data: {} }, 2000), true);
  assert.equal(active.has(S1), false);
  // end без start — безопасный no-op.
  assert.equal(applyCompactionEvent(active, S1, { type: 'compaction/end', data: { compactionId: 'c1' } }, 3000), false);
  assert.equal(applyCompactionEvent(active, '', { type: 'compaction/start', data: {} }, 3000), false);
});

test('незакрытый start снимается по завершению своего хода или своей команды', () => {
  const active = new Map();
  applyCompactionEvent(active, S1, { type: 'compaction/start', data: { compactionId: 'auto', turn: 7 } }, 1000);
  assert.equal(applyCompactionEvent(active, S1, { type: 'turn/end', data: { turn: 6 } }, 2000), false);
  assert.equal(active.has(S1), true);
  assert.equal(applyCompactionEvent(active, S1, { type: 'turn/end', data: { turn: 7 } }, 3000), true);
  assert.equal(active.has(S1), false);

  applyCompactionEvent(active, S1, { type: 'compaction/start', data: { compactionId: 'manual', turn: null, sourceCommandId: 'cmd-1' } }, 4000);
  assert.equal(applyCompactionEvent(active, S1, { type: 'turn/end', data: { turn: 8 } }, 5000), false, 'чужой turn/end не снимает ручное сжатие');
  assert.equal(applyCompactionEvent(active, S1, { type: 'command/done', data: { commandId: 'cmd-other', kind: 'error' } }, 6000), false);
  assert.equal(active.has(S1), true);
  assert.equal(applyCompactionEvent(active, S1, { type: 'command/done', data: { commandId: 'cmd-1', kind: 'error' } }, 7000), true);
  assert.equal(active.has(S1), false);
});

test('serializeCompactions отдаёт только активные сессии для native-status.json', () => {
  const active = new Map();
  applyCompactionEvent(active, S1, { type: 'compaction/start', data: { compactionId: 'c1', turn: null } }, 1234);
  applyCompactionEvent(active, S2, { type: 'compaction/start', data: { compactionId: 'c2', turn: 4 } }, 2345);
  applyCompactionEvent(active, S2, { type: 'compaction/end', data: { compactionId: 'c2', turn: 4 } }, 3456);
  assert.deepEqual(serializeCompactions(active), { [S1]: { id: 'c1', turn: null, startedAt: 1234 } });
});
