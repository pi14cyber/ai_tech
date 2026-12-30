import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ToolLoopGuard,
  canonicalJson,
  cleanModelFacingText,
  sanitizeToolPairs,
  selectDialogueWindow,
  stepLimitMessage,
  toolFingerprint,
  toolStallMessage,
} from '../lib/runtime-guards.js';

test('tool fingerprints are stable across object key order but distinguish arguments', () => {
  assert.equal(canonicalJson({ b: 1, a: [2, { y: 1, x: 0 }] }), '{"a":[2,{"x":0,"y":1}],"b":1}');
  assert.equal(toolFingerprint('list_sessions', { limit: 20, session_id: 'a' }), toolFingerprint('list_sessions', { session_id: 'a', limit: 20 }));
  assert.notEqual(toolFingerprint('list_sessions', { limit: 20 }), toolFingerprint('list_sessions', { limit: 19 }));
  assert.notEqual(toolFingerprint('list_sessions', { limit: 20 }), toolFingerprint('session_history', { limit: 20 }));
});

test('tool loop guard stops identical call with unchanged result, resets on progress or another call', () => {
  const guard = new ToolLoopGuard({ maxIdenticalResults: 2 });
  assert.equal(guard.record('list_sessions', { limit: 20 }, { ok: true, rows: ['a'] }).stalled, false);
  assert.equal(guard.record('list_sessions', { limit: 20 }, { rows: ['a'], ok: true }).stalled, true, 'key order does not hide identical result');
  assert.equal(guard.stall.repeats, 2);
  const progressing = new ToolLoopGuard({ maxIdenticalResults: 2 });
  progressing.record('task_status', { id: 'x' }, { state: 'running', progress: 10 });
  assert.equal(progressing.record('task_status', { id: 'x' }, { state: 'running', progress: 20 }).stalled, false);
  assert.equal(progressing.record('task_status', { id: 'x' }, { state: 'done', progress: 100 }).stalled, false);
  assert.equal(progressing.stall, null);
});

test('message sanitizer removes internal interruption marker but preserves valid tool pairs', () => {
  assert.equal(cleanModelFacingText('Ответ [interrupted] продолжение'), 'Ответ продолжение');
  const valid = [
    { role: 'user', content: 'покажи' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'list_sessions', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: '{"ok":true}' },
    { role: 'assistant', content: 'готово [interrupted]' },
  ];
  const { messages, dropped } = sanitizeToolPairs(valid);
  assert.equal(dropped, 0);
  assert.equal(messages.length, 4);
  assert.equal(messages[3].content, 'готово');
  const dangling = [
    { role: 'user', content: 'старое' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'missing', type: 'function', function: { name: 'x', arguments: '{}' } }] },
    { role: 'user', content: 'новое' },
  ];
  const cleaned = sanitizeToolPairs(dangling);
  assert.deepEqual(cleaned.messages.map((m) => [m.role, m.content]), [['user', 'старое'], ['user', 'новое']]);
  assert.equal(cleaned.dropped, 1);
});

test('context window never erases the latest user turn when budget is exceeded', () => {
  // Regression model of the operator incident: long tool chatter before the
  // latest user crosses the soft budget. The old trimmer returned only system.
  const old = [];
  for (let i = 0; i < 8; i += 1) {
    old.push(
      { role: 'user', content: `старый вопрос ${i} ${'x'.repeat(180)}` },
      { role: 'assistant', content: '', tool_calls: [{ id: `old-${i}`, type: 'function', function: { name: 'list_sessions', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: `old-${i}`, content: `{"ok":true,"rows":"${'y'.repeat(600)}"}` },
      { role: 'assistant', content: `старый ответ ${i}` },
    );
  }
  const currentUser = { role: 'user', content: 'Расскажи, что за сессии активны за последние 12 часов?' };
  const chain = [
    currentUser,
    { role: 'assistant', content: '', tool_calls: [{ id: 'cur-1', type: 'function', function: { name: 'list_sessions', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'cur-1', content: '{"ok":true,"rows":["current"]}' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'cur-2', type: 'function', function: { name: 'session_history', arguments: '{"limit":5}' } }] },
    { role: 'tool', tool_call_id: 'cur-2', content: '{"ok":true,"messages":["latest"]}' },
  ];
  const result = selectDialogueWindow([...old, ...chain], { maxChars: 2200, maxItems: 60 });
  assert.equal(result.stats.anchored, true);
  assert.equal(result.stats.currentTurnOverBudget, false);
  assert.equal(result.messages[result.stats.latestUserAt].content, currentUser.content, 'newest user is preserved at the turn anchor');
  assert.equal(result.messages[0].role, 'user', 'older history starts at a user boundary');
  assert.equal(result.messages.filter((m) => m.role === 'user').at(-1).content, currentUser.content);
  assert.ok(result.messages.some((m) => m.role === 'tool' && m.content.includes('latest')));
  assert.ok(result.stats.keptOlderGroups >= 1);
  assert.ok(result.stats.droppedEntries > 0);

  const tiny = selectDialogueWindow(chain, { maxChars: 10 });
  assert.deepEqual(tiny.messages, chain);
  assert.equal(tiny.stats.currentTurnOverBudget, true, 'mandatory turn is retained even above soft budget');
  const orphan = selectDialogueWindow(chain.slice(1), { maxChars: 10000 });
  assert.equal(orphan.stats.anchored, false);
  assert.deepEqual(orphan.messages, []);
});

test('honest terminal messages describe stall and exhausted step budget', () => {
  const guard = new ToolLoopGuard({ maxIdenticalResults: 2 });
  guard.record('list_sessions', {}, { ok: true });
  guard.record('list_sessions', {}, { ok: true });
  const stalled = toolStallMessage(guard.stall);
  assert.match(stalled, /list_sessions/);
  assert.match(stalled, /2 раза/);
  assert.doesNotMatch(stalled, /раз раз/);
  assert.match(stepLimitMessage(16, 'list_sessions'), /16 шагов/);
  assert.match(stepLimitMessage(16, 'list_sessions'), /list_sessions/);
});
