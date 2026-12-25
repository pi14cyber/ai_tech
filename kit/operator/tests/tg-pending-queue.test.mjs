import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { PendingQueue, drainPendingQueue } = require('../tools/tg-pending-queue.cjs');

test('Telegram pending queue survives module restart, preserves FIFO and shifts only after ack', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tech-tg-pending-'));
  try {
    const file = path.join(dir, 'pending-injections.json');
    let q = PendingQueue.load(file);
    q.enqueue({ id: 'first', sessionId: 'session-a', text: 'one', chatId: '1' });
    q.enqueue({ id: 'second', sessionId: 'session-a', text: 'two', chatId: '1' });
    q = PendingQueue.load(file);
    assert.deepEqual(q.items.map((x) => x.text), ['one', 'two'], 'порядок пережил рестарт модуля');
    let online = false; const attempts = [];
    const trySend = async (item) => { attempts.push(item.text); if (!online) return false; return true; };
    assert.equal((await drainPendingQueue(q, trySend)).length, 0); assert.equal(q.length, 2);
    online = true; q = PendingQueue.load(file);
    let delivered = await drainPendingQueue(q, trySend);
    assert.deepEqual(delivered.map((x) => x.text), ['one', 'two']); assert.equal(q.length, 0);
    assert.deepEqual(attempts, ['one', 'one', 'two'], 'первый запрос повторно пробуется первым, второй — только после его успеха');
    q.enqueue({ id: 'third', sessionId: 'session-a', text: 'three', chatId: '1' });
    assert.deepEqual(PendingQueue.load(file).items.map((x) => x.text), ['three']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Telegram pending queue tolerates missing/corrupt state and a mid-queue failure', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tech-tg-pending-corrupt-'));
  try {
    const file = path.join(dir, 'pending-injections.json'); fs.writeFileSync(file, '{broken', 'utf8');
    let q = PendingQueue.load(file); assert.equal(q.length, 0);
    q.enqueue({ id: 'a', sessionId: 's', text: 'A' }); q.enqueue({ id: 'b', sessionId: 's', text: 'B' }); q.enqueue({ id: 'c', sessionId: 's', text: 'C' });
    let n = 0; const sent = [];
    const delivered = await drainPendingQueue(q, async (item) => { n += 1; if (n === 2) return false; sent.push(item.text); return true; });
    assert.deepEqual(sent, ['A']); assert.deepEqual(delivered.map((x) => x.text), ['A']); assert.deepEqual(q.items.map((x) => x.text), ['B', 'C']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
