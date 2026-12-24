// Declarative execpolicy (#18): JSON rules -> allow/deny on tools/pre-execute.
import fs from 'node:fs';
import path from 'node:path';

export function globToRegExp(glob) {
  let out = '^';
  for (const ch of String(glob)) {
    if (ch === '*') out += '.*';
    else if (ch === '?') out += '.';
    else if ('\\^$+?.()|{}[]'.includes(ch)) out += '\\' + ch;
    else out += ch;
  }
  return new RegExp(out + '$', 'i');
}

export function matchesTool(pattern, toolName) {
  const name = String(toolName || '');
  if (Array.isArray(pattern)) return pattern.some((p) => matchesTool(p, name));
  if (pattern === undefined || pattern === null || pattern === '' || pattern === '*') return true;
  return globToRegExp(pattern).test(name);
}

export function ruleMatches(rule, execution) {
  if (!rule || typeof rule !== 'object') return false;
  if (rule.enabled === false) return false;
  const m = rule.match || {};
  const name = String(execution?.name || execution?.tool || '');
  if (!matchesTool(m.tool, name)) return false;
  if (m.cwd) {
    const cwd = String(execution?.cwd ?? execution?.agent?.cwd ?? '');
    if (!cwd) return false;
    try { if (!new RegExp(m.cwd, 'i').test(cwd)) return false; } catch { return false; }
  }
  let text;
  try { text = JSON.stringify(execution?.arguments ?? {}); } catch { text = String(execution?.arguments ?? ''); }
  if (m.argsPattern) {
    try { if (!new RegExp(m.argsPattern, 'i').test(text)) return false; }
    catch { return false; }
  }
  if (m.argsNotPattern) {
    try { if (new RegExp(m.argsNotPattern, 'i').test(text)) return false; }
    catch { return false; }
  }
  return true;
}

export function loadRules(dir) {
  if (!dir || !fs.existsSync(dir)) return [];
  const out = [];
  for (const name of fs.readdirSync(dir).sort()) {
    if (!name.endsWith('.json')) continue;
    const file = path.join(dir, name);
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      const rules = Array.isArray(data) ? data : (Array.isArray(data.rules) ? data.rules : []);
      for (const r of rules) if (r && typeof r === 'object') out.push({ ...r, _file: name });
    } catch { /* ignore malformed */ }
  }
  return out;
}

export function evaluate(rules, execution) {
  const sorted = [...rules].sort((a, b) => Number(b.priority || 0) - Number(a.priority || 0));
  for (const rule of sorted) {
    if (!ruleMatches(rule, execution)) continue;
    const decision = String(rule.decision || 'allow').toLowerCase();
    if (!['allow', 'deny', 'ask'].includes(decision)) continue;
    return { decision, rule };
  }
  return null;
}

export function reasonFor(verdict) {
  if (!verdict) return undefined;
  const id = verdict.rule.id || verdict.rule._file || 'rule';
  const why = verdict.rule.reason || '';
  if (verdict.decision === 'deny') return 'execpolicy [' + id + ']: ' + (why || 'запрещено правилом');
  if (verdict.decision === 'ask') return 'execpolicy [' + id + ']: требуется подтверждение; в v1 такой вызов блокируется (fail-closed). ' + why;
  return undefined;
}
