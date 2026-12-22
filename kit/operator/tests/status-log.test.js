import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STATUS_LOG_MAX_ENTRIES,
  STATUS_LOG_OVERVIEW_ENTRIES,
  STATUS_LOG_RETENTION_MS,
  normalizeStatusHistory,
  recordDisplayStatuses,
  statusLogsForOverview,
} from '../lib/status-log.js';

const S1 = 'session-aaaa1111-0000-0000-0000-000000000000';
const S2 = 'session-bbbb2222-0000-0000-0000-000000000000';
const T0 = 1_800_000_000_000;

test('журнал пишет только переходы отображаемого статуса и сохраняет порядок времени', () => {
  const history = normalizeStatusHistory({}, T0);
  assert.equal(recordDisplayStatuses(history, { [S1]: 'idle\tНет активной работы' }, T0), true);
  assert.equal(recordDisplayStatuses(history, { [S1]: { tone: 'idle', label: 'Нет активной работы' } }, T0 + 1000), false);
  assert.equal(recordDisplayStatuses(history, { [S1]: { tone: 'typing', label: 'Печать…' } }, T0 + 2000), true);
  assert.equal(recordDisplayStatuses(history, { [S1]: { tone: 'running', label: 'Работает' } }, T0 + 3000), true);
  assert.deepEqual(history.sessions[S1].map(({ at, tone, label }) => ({ at, tone, label })), [
    { at: T0, tone: 'idle', label: 'Нет активной работы' },
    { at: T0 + 2000, tone: 'typing', label: 'Печать…' },
    { at: T0 + 3000, tone: 'running', label: 'Работает' },
  ]);
});

test('смена тона при той же подписи считается переходом, а мусорные подписи отбрасываются', () => {
  const history = normalizeStatusHistory({}, T0);
  recordDisplayStatuses(history, { [S1]: { tone: 'done', label: 'Готово' } }, T0);
  assert.equal(recordDisplayStatuses(history, { [S1]: { tone: 'failed', label: 'Готово' } }, T0 + 1), true);
  recordDisplayStatuses(history, { [S1]: { tone: 'running', label: '  \n\t ' }, [S2]: { tone: 'running', label: '  Работает\n\nсейчас  ' } }, T0 + 2);
  assert.equal(history.sessions[S1].length, 2);
  assert.equal(history.sessions[S2].length, 1);
  assert.equal(history.sessions[S2][0].label, 'Работает сейчас');
});

test('история переживает загрузку и ограничена окном хранения и числом записей', () => {
  const history = normalizeStatusHistory({}, T0);
  for (let i = 0; i < STATUS_LOG_MAX_ENTRIES + 5; i += 1) {
    recordDisplayStatuses(history, { [S1]: { tone: i % 2 ? 'running' : 'typing', label: i % 2 ? 'Работает' : 'Печать…' } }, T0 + i, { retentionMs: 10 * 60 * 1000 });
  }
  assert.equal(history.sessions[S1].length, STATUS_LOG_MAX_ENTRIES);
  const restored = normalizeStatusHistory(JSON.parse(JSON.stringify(history)), T0 + STATUS_LOG_MAX_ENTRIES + 4, 10 * 60 * 1000);
  assert.equal(restored.sessions[S1].length, STATUS_LOG_MAX_ENTRIES);
  const expired = normalizeStatusHistory(history, T0 + STATUS_LOG_RETENTION_MS + 10_000);
  assert.deepEqual(expired.sessions, {});
});

test('срез overview отдаёт только последние записи и отсекает старые сессии', () => {
  const history = normalizeStatusHistory({}, T0);
  for (let i = 0; i < 20; i += 1) {
    recordDisplayStatuses(history, { [S1]: { tone: i % 2 ? 'running' : 'typing', label: i % 2 ? 'Работает' : 'Печать…' } }, T0 + i * 1000);
  }
  recordDisplayStatuses(history, { [S2]: { tone: 'done', label: 'Готово' } }, T0 + 9000);
  const snapshot = statusLogsForOverview(history, T0 + 19_000, { retentionMs: 15_000 });
  assert.equal(snapshot[S1].length, STATUS_LOG_OVERVIEW_ENTRIES);
  assert.equal(snapshot[S1][0].at, T0 + 8000);
  assert.equal(snapshot[S1].at(-1).at, T0 + 19_000);
  assert.equal(snapshot[S2].length, 1);
  const json = JSON.parse(JSON.stringify(snapshot));
  assert.notEqual(json, snapshot);
});
