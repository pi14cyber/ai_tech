import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseBlockingTurnError, isBlockingProgramError, errorSignature, handleBlockingTurnError,
} from '../tools/session-error-watch.mjs';

const frame = (message, extra = {}) => ({
  type: 'turn/end', sessionId: 'session-bad-12345678', time: 1798143600000,
  data: { reason: { kind: 'error', error: { message, code: extra.code || '', stack: extra.stack || '' } } },
});

test('turn/end reason=error классифицируется как блокирующая программная ошибка, транзиентные — нет', () => {
  const f = frame('format v4 message requires a producer-owned source kind');
  const info = parseBlockingTurnError(f);
  assert.equal(info.message, 'format v4 message requires a producer-owned source kind');
  assert.equal(isBlockingProgramError(info), true);
  assert.equal(isBlockingProgramError(parseBlockingTurnError(frame('LLM request failed: 429 rate limit exceeded'))), false, 'сетевой/провайдерский сбой не шлём ремонтнику');
  assert.equal(isBlockingProgramError(parseBlockingTurnError(frame('request timed out'))), false);
  assert.equal(isBlockingProgramError(parseBlockingTurnError(frame('unknown command: /frobnicate'))), false, 'неверная команда — не повод для ремонтника');
  assert.equal(isBlockingProgramError(parseBlockingTurnError(frame('Usage: foo --bar'))), false, 'ошибка аргументов — не дефект кода');
  assert.equal(isBlockingProgramError(parseBlockingTurnError(frame('Connection lost: model stream ended unexpectedly'))), false, 'потеря связи с моделью — сеть, не ремонт');
  assert.equal(isBlockingProgramError(parseBlockingTurnError(frame('Insufficient Balance', { code: 'QUOTA' }))), false, 'квоту ремонтник не исправит');
  assert.equal(isBlockingProgramError(parseBlockingTurnError(frame('prompt variable "{{model}}" has no value for this assembly (section "deployment:persona-prefix")', { code: 'UNKNOWN' }))), true, 'ошибка сборки промпта без стека тоже блокирует поток');
  assert.equal(isBlockingProgramError(parseBlockingTurnError(frame('Cannot switch to model: context compaction failed: no pressure budget', { code: 'MODEL_SWITCH_COMPACTION_FAILED' }))), true, 'ошибка компактирования без стека тоже блокирует поток');
  assert.equal(isBlockingProgramError(parseBlockingTurnError(frame('429 rate limit exceeded', { code: 'RATE_LIMIT' }))), false);
  assert.equal(parseBlockingTurnError({ type: 'turn/end', data: { reason: { kind: 'completed' } } }), null);
  assert.equal(isBlockingProgramError(parseBlockingTurnError(frame('boom', { stack: 'TypeError: boom\n    at x.js:1:1' }))), true);
});

test('сторож ошибок дедуплицирует сигнатуру и заводит ремонтную заявку только на новую', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tech-error-watch-'));
  try {
    const submitted = [];
    const deps = { submitTicket: async (info, f, signature) => { submitted.push({ info, signature }); return { id: 'rep_9001' }; } };
    const first = await handleBlockingTurnError(root, frame('format v4 message requires a producer-owned source kind'), deps);
    assert.equal(first.created, true);
    assert.equal(first.ticketId, 'rep_9001');
    assert.equal(submitted.length, 1);
    assert.match(submitted[0].info.message, /format v4/);
    const ticketFile = path.join(root, 'hub', '.state', 'repair', 'tickets', 'rep_9001.json');
    fs.mkdirSync(path.dirname(ticketFile), { recursive: true });
    fs.writeFileSync(ticketFile, JSON.stringify({ id: 'rep_9001', status: 'working' }), 'utf8');
    const second = await handleBlockingTurnError(root, frame('format v4 message requires a producer-owned source kind'), deps);
    assert.equal(second.duplicate, true);
    assert.equal(second.ticketId, 'rep_9001');
    assert.equal(submitted.length, 1, 'та же сигнатура не создаёт вторую заявку');
    const state = JSON.parse(fs.readFileSync(path.join(root, 'hub', '.state', 'session-errors', 'seen.json'), 'utf8'));
    const entry = Object.values(state.seen)[0];
    assert.equal(entry.ticketId, 'rep_9001');
    assert.equal(entry.count, 2);
    assert.equal(submitted[0].signature, errorSignature(parseBlockingTurnError(frame('format v4 message requires a producer-owned source kind'))));

    const nonBlocking = await handleBlockingTurnError(root, frame('request timed out'), deps);
    assert.equal(nonBlocking.skipped, 'not-blocking-program-error');
    assert.equal(submitted.length, 1);

    // После закрытия/фикса заявки та же ошибка снова создаёт новую заявку:
    // дедупликация подавляет только активную работу, а не регрессию навсегда.
    fs.writeFileSync(ticketFile, JSON.stringify({ id: 'rep_9001', status: 'fixed' }), 'utf8');
    deps.submitTicket = async (info, f, signature) => { submitted.push({ info, signature }); return { id: 'rep_9002' }; };
    const recurrence = await handleBlockingTurnError(root, frame('format v4 message requires a producer-owned source kind'), deps);
    assert.equal(recurrence.created, true, 'повтор после закрытия заявки не подавляется навсегда');
    assert.equal(recurrence.ticketId, 'rep_9002');
    assert.equal(submitted.length, 2);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
