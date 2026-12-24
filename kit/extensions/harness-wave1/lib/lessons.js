// Reading the harness-lessons library (#2): accepted lessons -> bounded systemPrompt section.
import fs from 'node:fs';

export function loadLessons(file) {
  if (!file || !fs.existsSync(file)) return [];
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* skip */ }
  }
  return out;
}

export function acceptedLessons(records) {
  return (records || []).filter((r) => r && r.status === 'accepted').sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
}

export function formatLessonsSection(records, maxChars = 4000, limit = 5) {
  const rows = acceptedLessons(records).slice(0, limit);
  if (!rows.length) return '';
  let text = '# Harness lessons (accepted)\n\nUse these as cues: when the situation matches, follow the lesson.\n\n';
  for (const r of rows) {
    const add = '- [' + r.id + '] cue: ' + String(r.cue || '') + ' → ' + String(r.lesson || '') + '\n';
    if ((text + add).length > maxChars) break;
    text += add;
  }
  return text.length > 80 ? text : '';
}
