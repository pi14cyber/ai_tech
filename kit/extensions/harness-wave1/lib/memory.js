// Bounded cross-session memory (#12) and user profile (#13).
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_CAP = 2200;

export function readMemoryFile(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

export function trimMemory(text, cap = DEFAULT_CAP) {
  let s = String(text || '');
  if (s.length <= cap) return s;
  const lines = s.split(/\r?\n/);
  const head = lines[0] && !/^- /.test(lines[0]) ? [lines[0]] : [];
  const body = lines.slice(head.length);
  while (body.length && (head.join('\n').length + 1 + body.join('\n').length) > cap) body.shift();
  s = [...head, ...body].join('\n');
  if (s.length > cap) s = s.slice(-cap);
  return s;
}

export function appendMemory(file, text, cap = DEFAULT_CAP, date = new Date()) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const cur = readMemoryFile(file);
  const stamp = date.toISOString().slice(0, 10);
  const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 500);
  if (!clean) return cur;
  let next = cur ? cur.replace(/\s+$/, '') + '\n- [' + stamp + '] ' + clean : '# Memory\n\n- [' + stamp + '] ' + clean;
  next = trimMemory(next, cap);
  fs.writeFileSync(file, next + '\n', 'utf8');
  return next;
}

export function buildMemorySection(dir, cap = DEFAULT_CAP) {
  const parts = [];
  const mem = trimMemory(readMemoryFile(path.join(dir, 'MEMORY.md')), cap).trim();
  const user = trimMemory(readMemoryFile(path.join(dir, 'USER.md')), cap).trim();
  if (mem) parts.push('## Long-term memory (MEMORY.md)\n\n' + mem);
  if (user) parts.push('## User profile (USER.md)\n\n' + user);
  if (!parts.length) return '';
  return '# HarnWork memory (bounded; start-of-session snapshot)\n\n' + parts.join('\n\n');
}
