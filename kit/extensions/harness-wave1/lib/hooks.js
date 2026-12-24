// User-level hooks (#19): ~/.dsh/hooks.json, event tools/pre-execute for v1.
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { globToRegExp } from './policy.js';

export function loadHooks(file) {
  if (!file || !fs.existsSync(file)) return [];
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const arr = Array.isArray(data) ? data : (Array.isArray(data.hooks) ? data.hooks : []);
    return arr.filter((h) => h && h.enabled !== false && h.event === 'tools/pre-execute' && typeof h.command === 'string');
  } catch { return []; }
}

export function hookMatches(hook, execution) {
  const m = hook.match || {};
  const pattern = m.tool;
  const name = String(execution?.name || '');
  if (pattern !== undefined && pattern !== null && pattern !== '' && pattern !== '*') {
    const ps = Array.isArray(pattern) ? pattern : [pattern];
    if (!ps.some((p) => globToRegExp(p).test(name))) return false;
  }
  if (m.argsPattern) {
    let text = '';
    try { text = JSON.stringify(execution?.arguments ?? {}); } catch { text = String(execution?.arguments ?? ''); }
    try { if (!new RegExp(m.argsPattern, 'i').test(text)) return false; } catch { return false; }
  }
  return true;
}

export function runHook(hook, execution, env = process.env) {
  const timeout = Number(hook.timeoutMs) > 0 ? Number(hook.timeoutMs) : 3000;
  const merged = { ...env, WAVE1_TOOL_NAME: String(execution?.name || ''), WAVE1_TOOL_ARGS: JSON.stringify(execution?.arguments ?? {}) };
  let res;
  try {
    res = spawnSync(hook.command, { shell: true, timeout, encoding: 'utf8', env: merged, windowsHide: true });
  } catch (err) {
    return { ok: false, reason: 'hook error: ' + (err && err.message ? err.message : String(err)) };
  }
  if (res.error) return { ok: false, reason: 'hook error: ' + res.error.message };
  if (res.status !== 0) {
    const msg = ((res.stderr || res.stdout || '').toString().trim().slice(0, 300)) || ('exit ' + res.status);
    return { ok: false, reason: 'hook [' + (hook.id || 'hook') + '] отказался: ' + msg };
  }
  return { ok: true };
}

export function preToolHooks(hooks, execution) {
  for (const hook of hooks) {
    if (!hookMatches(hook, execution)) continue;
    const r = runHook(hook, execution);
    if (!r.ok && hook.blockOnNonZero !== false) return { decision: 'deny', reason: r.reason, hook };
  }
  return null;
}
