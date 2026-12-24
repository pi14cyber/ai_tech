// Memory provider API (#14): read/search/write/list + selectable provider by config.
import * as Memory from './memory.js';

export class FileMemoryProvider {
  constructor(dir, cap = Memory.DEFAULT_CAP) { this.name = 'file'; this.dir = dir; this.cap = cap; }
  path(kind = 'MEMORY') { return this.dir + (this.dir.includes('\\') ? '\\' : '/') + (kind === 'USER' ? 'USER.md' : 'MEMORY.md'); }
  read(kind = 'MEMORY') { return Memory.readMemoryFile(this.path(kind)); }
  list() { return ['MEMORY', 'USER'].map((k) => ({ name: k, chars: this.read(k).length })); }
  search(query) {
    const q = String(query || '').toLowerCase();
    if (!q) return [];
    const out = [];
    for (const kind of ['MEMORY', 'USER']) for (const line of this.read(kind).split(/\r?\n/)) if (line.toLowerCase().includes(q)) out.push({ kind, line: line.slice(0, 300) });
    return out.slice(0, 50);
  }
  write(kind = 'MEMORY', text = '') { return this.writeTruncated(this.path(kind), text); }
  writeTruncated(file, text) { const next = Memory.trimMemory(String(text || ''), this.cap); if (next.length > this.cap) throw new Error('memory exceeds cap'); return next; }
  append(kind, text, date) { return Memory.appendMemory(this.path(kind), text, this.cap, date); }
  section() { return Memory.buildMemorySection(this.dir, this.cap); }
}

export class NullMemoryProvider {
  constructor() { this.name = 'none'; }
  read() { return ''; } list() { return []; } search() { return []; } write() { return ''; } append() { return ''; } section() { return ''; }
}

export function createMemoryProvider(kind = 'file', opts = {}) {
  if (kind === 'none') return new NullMemoryProvider();
  if (kind === 'file') return new FileMemoryProvider(opts.dir || '', opts.cap);
  throw new Error('unknown memory provider: ' + kind);
}
