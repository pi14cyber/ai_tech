'use strict';
// Durable FIFO for Telegram requests that could not be injected because DSH is down/restarting.
const fs = require('node:fs');
const path = require('node:path');

function loadQueue(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const rows = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.items) ? raw.items : []);
    return rows.filter((x) => x && typeof x === 'object' && typeof x.sessionId === 'string' && typeof x.text === 'string');
  } catch { return []; }
}

function saveQueue(file, items) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(items, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

class PendingQueue {
  constructor(file) { this.file = file; this.items = loadQueue(file); }
  static load(file) { return new PendingQueue(file); }
  get length() { return this.items.length; }
  peek() { return this.items[0] || null; }
  save() { saveQueue(this.file, this.items); }
  enqueue(item) { this.items.push(item); this.save(); return this.items.length; }
  shift() { const item = this.items.shift() || null; if (item) this.save(); return item; }
}

/** Drain FIFO until first send failure; never reorders and only removes acknowledged items. */
async function drainPendingQueue(queue, trySend) {
  const delivered = [];
  while (queue.length > 0) {
    const item = queue.peek();
    let ok = false;
    try { ok = await trySend(item); } catch { ok = false; }
    if (!ok) break;
    queue.shift();
    delivered.push(item);
  }
  return delivered;
}

module.exports = { PendingQueue, loadQueue, saveQueue, drainPendingQueue };
