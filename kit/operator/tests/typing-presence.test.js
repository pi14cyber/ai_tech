import test from 'node:test';
import assert from 'node:assert/strict';
import { createTypingDetector, TYPING_HOLD_MS } from '../lib/typing-presence.js';

const input = (sessionId, draft, extra = {}) => ({ sessionId, draft, phase: 'plain', ...extra });

test('первый снимок и сохранённый черновик при входе в сессию не считаются печатью', () => {
  const d = createTypingDetector();
  const first = d.observe(input('s1', 'старый черновик'), 1000);
  assert.equal(first.active, false);
  assert.equal(first.typedNow, false);
  assert.equal(first.reason, 'session-baseline');
  assert.equal(d.status(1000).active, false);
  assert.equal(TYPING_HOLD_MS, 10000);
});

test('вставка символов включает печать ровно на 10 секунд', () => {
  const d = createTypingDetector();
  d.observe(input('s1', ''), 1000);
  const hit = d.observe(input('s1', 'п'), 2000);
  assert.equal(hit.typedNow, true);
  assert.equal(hit.active, true);
  assert.equal(hit.markedAt, 2000);
  assert.equal(d.status(11999).active, true);
  assert.equal(d.status(12000).active, false);
});

test('каждая новая буква продлевает таймер, удаление — нет', () => {
  const d = createTypingDetector();
  d.observe(input('s1', ''), 0);
  d.observe(input('s1', 'п'), 1000);
  d.observe(input('s1', 'пе'), 3000);
  d.observe(input('s1', 'печ'), 5000);
  assert.equal(d.status(14999).active, true);
  assert.equal(d.status(15000).active, false);
  // Backspace после истечения не воскрешает и не включает статус.
  const del = d.observe(input('s1', 'пе'), 16000);
  assert.equal(del.typedNow, false);
  assert.equal(del.active, false);
  assert.equal(del.reason, 'deleted-idle');
});

test('удаление во время активной печати не продлевает окно', () => {
  const d = createTypingDetector();
  d.observe(input('s1', ''), 0);
  d.observe(input('s1', 'abc'), 1000);
  const del = d.observe(input('s1', 'ab'), 8000);
  assert.equal(del.active, true);
  assert.equal(del.markedAt, 1000);
  assert.equal(d.status(10999).active, true);
  assert.equal(d.status(11000).active, false);
});

test('вставка из буфера — рост текста, равная замена и удаление не считаются', () => {
  const d = createTypingDetector();
  d.observe(input('s1', ''), 0);
  assert.equal(d.observe(input('s1', 'вставленный текст'), 1000).typedNow, true);
  const firstText = 'вставленный текст';
  const equal = d.observe(input('s1', 'x'.repeat(firstText.length)), 2000); // та же длина, другой текст
  assert.equal(equal.typedNow, false);
  assert.equal(equal.markedAt, 1000);
  const eq2 = d.observe(input('s1', 'короткий'), 3000);
  assert.equal(eq2.typedNow, false);
  assert.equal(eq2.markedAt, 1000);
});

test('смена сессии не переносит печать и принимает её черновик за базу', () => {
  const d = createTypingDetector();
  d.observe(input('s1', ''), 0);
  d.observe(input('s1', 'печатаю'), 1000);
  const switched = d.observe(input('s2', 'чужой длинный сохранённый черновик'), 1500);
  assert.equal(switched.active, false);
  assert.equal(switched.typedNow, false);
  assert.equal(switched.reason, 'session-baseline');
  assert.equal(d.status(1600).active, false);
  assert.equal(d.observe(input('s2', 'чужой длинный сохранённый черновик!'), 1700).typedNow, true);
});

test('отправка/очередь сбрасывает печать; фазы plain и claimed её разрешают', () => {
  const d = createTypingDetector();
  d.observe(input('s1', ''), 0);
  assert.equal(d.observe(input('s1', 'т', { phase: 'claimed' }), 1000).typedNow, true);
  assert.equal(d.observe(input('s1', 'т', { phase: 'sending' }), 1500).active, false);
  assert.equal(d.status(1500).markedAt, 0);
  d.observe(input('s1', 'тт'), 2500);
  assert.equal(d.status(2600).active, true);
  assert.equal(d.observe(input('s1', 'тт', { phase: 'submitting' }), 2700).active, false);
});
