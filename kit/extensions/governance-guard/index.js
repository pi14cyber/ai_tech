// L-04 runtime guard: credential paths and obvious secret material in tool calls.
// It is a narrow, deterministic denial; it does not check file contents, semantic
// privacy or every possible exfiltration channel.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const inject = ['tools'];
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

const PATH_KEYS = new Set([
  'path', 'file_path', 'filepath', 'file', 'files', 'paths', 'target', 'target_file',
  'filePaths', 'file_paths', 'directory', 'dir',
]);
const SHELL_NAMES = ['pwsh', 'powershell', 'bash', 'shell', 'terminal', 'exec', 'run_code'];
const SECRET_TEXT = [
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}\b/,
];
const SENSITIVE_HINT = /(?:^|[\\/\s"'])(?:\.ssh|\.aws|\.gnupg|\.kube|id_rsa|id_ed25519|id_dsa|\.git-credentials|\.npmrc|\.netrc|\.env)(?:[\\/\s"']|$)/i;
const SECRET_ENV_NAME = '(?:[A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIALS?)[A-Z0-9_]*)';
const SECRET_ENV_REF = new RegExp(
  '(?:\\$env:|\\$\\{?|%|process\\.env\\.|getenv\\(\\s*["\'])' + SECRET_ENV_NAME + '\\}?%?',
  'i',
);
const ENV_DUMP = /(?:\bprintenv\b|Get-ChildItem\s+(?:env:|Environment::)|(?:^|[;&|]\s*)env\s*(?:$|[;&|]))/i;

function baseName(value) {
  return String(value).replace(/\\/g, '/').split('/').pop().toLowerCase();
}

export function isSensitivePath(value) {
  if (typeof value !== 'string' || !value) return false;
  const p = value.replace(/\\/g, '/').toLowerCase();
  const parts = p.split('/').filter(Boolean);
  if (parts.some((x) => ['.ssh', '.aws', '.gnupg', '.kube'].includes(x))) return true;
  const b = baseName(value);
  if (['id_rsa', 'id_ed25519', 'id_dsa', '.git-credentials', '.npmrc', '.netrc'].includes(b)) return true;
  if (b === '.env' || (b.startsWith('.env.') && !/(example|sample|template)/.test(b))) return true;
  return b.endsWith('.pem') || b.endsWith('.key') || b.endsWith('.p12') || b.endsWith('.pfx');
}

function pathValues(value, key = '') {
  if (value == null) return [];
  if (typeof value === 'string') return PATH_KEYS.has(key) ? [value] : [];
  if (Array.isArray(value)) return value.flatMap((x) => pathValues(x, key));
  if (typeof value === 'object') {
    return Object.entries(value).flatMap(([k, v]) => pathValues(v, k));
  }
  return [];
}

function allText(value) {
  try { return JSON.stringify(value ?? ''); } catch { return String(value ?? ''); }
}

export function classifyDenial(execution) {
  const name = String(execution?.name || '').toLowerCase();
  const text = allText(execution?.arguments);
  if (SECRET_TEXT.some((rx) => rx.test(text))) {
    return { code: 'secret-argument', reason: 'L-04 runtime-guard: в аргументах обнаружен похожий на секрет токен или ключ; вызов остановлен.' };
  }
  const pathArgs = pathValues(execution?.arguments);
  if (pathArgs.some(isSensitivePath)) {
    return { code: 'credential-path', reason: 'L-04 runtime-guard: доступ инструмента к файлу учётных данных или секрета запрещён.' };
  }
  // A benign filename may still contain a secret. Scan small existing target
  // files before read/search tools expose their content; never echo the value.
  for (const raw of pathArgs) {
    try {
      const abs = path.resolve(String(raw));
      const stat = fs.statSync(abs);
      if (stat.isFile() && stat.size <= 2 * 1024 * 1024) {
        const data = fs.readFileSync(abs, 'utf8');
        if (SECRET_TEXT.some((rx) => rx.test(data))) {
          return { code: 'secret-file-content', reason: 'L-04 runtime-guard: файл содержит похожий на секрет токен или ключ; чтение остановлено.' };
        }
      }
    } catch { /* missing/unreadable path is handled by the tool itself */ }
  }
  if (SHELL_NAMES.includes(name) && SENSITIVE_HINT.test(text)) {
    return { code: 'shell-credential-path', reason: 'L-04 runtime-guard: shell-команда ссылается на файл секрета или учётных данных; вызов остановлен.' };
  }
  if (SHELL_NAMES.includes(name) && (SECRET_ENV_REF.test(text) || ENV_DUMP.test(text))) {
    return { code: 'shell-secret-env', reason: 'L-04 runtime-guard: shell-команда читает или перечисляет секретные переменные окружения; вызов остановлен.' };
  }
  return undefined;
}

export function detectDenial(execution) {
  return classifyDenial(execution)?.reason;
}

const ROLE_BINDINGS = path.join(REPO_ROOT, 'workspace', 'n0001_ai_tech', 'n0001_workspace', 'artifacts', 'role-bindings');
const READ_ONLY_TOOL_NAMES = new Set(['read', 'grep', 'glob', 'list', 'search', 'view', 'read_file', 'ls']);

export function classifyRoleDenial(execution, bindingsDir = ROLE_BINDINGS) {
  const sessionId = execution?.agent?.id;
  if (typeof sessionId !== 'string' || !/^[A-Za-z0-9._-]+$/.test(sessionId)) return undefined;
  const file = path.join(bindingsDir, sessionId + '.json');
  if (!fs.existsSync(file)) return undefined;
  try {
    const binding = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (binding?.mode !== 'read-only') return undefined;
    if (binding.expiresAt && Date.parse(binding.expiresAt) < Date.now()) {
      return { code: 'role-binding-expired', reason: 'L-10 runtime-guard: срок read-only привязки роли истёк; вызов остановлен до решения раннера.' };
    }
    const allowed = Array.isArray(binding.allowedTools) ? binding.allowedTools.map((x) => String(x).toLowerCase()) : [];
    if (allowed.length === 0 || allowed.some((x) => !READ_ONLY_TOOL_NAMES.has(x))) {
      return { code: 'role-binding-invalid', reason: 'L-10 runtime-guard: read-only привязка роли содержит недопустимый allowlist; вызов остановлен.' };
    }
    if (!allowed.includes(String(execution?.name || '').toLowerCase())) {
      return { code: 'role-readonly', reason: 'L-10 runtime-guard: роли evaluator разрешены только read-only инструменты; вызов отклонён.' };
    }
  } catch {
    return { code: 'role-binding-invalid', reason: 'L-10 runtime-guard: read-only привязка роли повреждена; вызов остановлен.' };
  }
  return undefined;
}

function appendAudit(record) {
  try {
    const dir = path.join(REPO_ROOT, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'metrics');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'governance-guard.jsonl'), JSON.stringify({
      at: new Date().toISOString(), ...record,
    }) + '\n');
  } catch { /* audit failure must not disable the guard */ }
}

const MUTATING = /^(?:write|edit|apply_patch|multi_edit|delete|move|rename|pwsh|powershell|bash|shell|exec|run_code|terminal)$/i;
const lastSnapshot = new Map();
let snapshotCounter = 0;

function gitNames(cwd, args) {
  const out = execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  return out.split('\0').filter(Boolean);
}

function explicitTargets(args) {
  const out = pathValues(args);
  const input = args && typeof args === 'object' ? args.input : undefined;
  if (typeof input === 'string') {
    for (const line of input.split(/\r?\n/)) {
      let m = line.match(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/);
      if (!m) m = line.match(/^\*\*\* Move to: (.+)$/);
      if (m) out.push(m[1].trim());
    }
  }
  return out;
}

const WORKSPACE_REL = ['workspace', 'n0001_ai_tech', 'n0001_workspace', 'artifacts'];
const SNAPSHOT_SKIP = new Set([
  '.cache', '.hub-profile', '.selftest', 'checkpoints', 'hub', 'inbox-archive',
  'inbox-txt', 'inbox-watcher', 'research', 'sources', 'tools', 'voice-operator',
]);

// For shell calls git cannot tell us which ignored documents might be touched.
// Snapshot the small owner-document area (everything except large archives and
// caches). This covers typical shell edits of reports/state/strategy.
function collectWorkspaceDocs(cwd) {
  const artifacts = path.join(cwd, ...WORKSPACE_REL);
  const out = [];
  function walk(dir, depth) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (depth === 0 && SNAPSHOT_SKIP.has(entry.name)) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs, depth + 1);
      else if (entry.isFile()) out.push(abs);
    }
  }
  walk(artifacts, 0);
  return out;
}

export function snapshotDirty(cwd, tool = 'unknown', extras = []) {
  if (!fs.existsSync(path.join(cwd, 'kit', 'rules', 'policies', 'laws.json'))) return null;
  const names = new Set([
    ...gitNames(cwd, ['diff', '--name-only', '-z']),
    ...gitNames(cwd, ['diff', '--cached', '--name-only', '-z']),
    ...gitNames(cwd, ['ls-files', '--others', '--exclude-standard', '-z']),
  ]);
  // write/edit/apply_patch may target ignored files (for example workspace/n0001_ai_tech/n0001_workspace/artifacts/):
  // include their pre-images explicitly, since git does not list them.
  for (const raw of extras) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const abs = path.resolve(cwd, raw.trim());
    const rel = path.relative(cwd, abs);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) names.add(rel);
  }
  const files = [];
  for (const rel of [...names].sort()) {
    const abs = path.resolve(cwd, rel);
    let stat;
    try { stat = fs.statSync(abs); } catch { continue; }
    if (!stat.isFile()) continue;
    files.push({ rel, abs, sha256: crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex'), bytes: stat.size });
  }
  if (!files.length) return null;
  const signature = crypto.createHash('sha256').update(files.map((f) => f.rel + '\0' + f.sha256).join('\0')).digest('hex');
  if (lastSnapshot.get(cwd) === signature) return { skipped: true, signature };
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = path.join(cwd, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'checkpoints', 'governance-guard', `${stamp}-${process.pid}-${++snapshotCounter}`);
  for (const file of files) {
    const target = path.join(dest, 'files', file.rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(file.abs, target);
  }
  fs.writeFileSync(path.join(dest, 'manifest.json'), JSON.stringify({
    law: 'L-03', tool, cwd, createdAt: new Date().toISOString(), signature,
    files: files.map(({ rel, sha256, bytes }) => ({ path: rel, sha256, bytes })),
  }, null, 2));
  lastSnapshot.set(cwd, signature);
  return { dest, signature, count: files.length };
}

export function apply(ctx) {
  ctx.effect(
    () => ctx.tools.guard((execution) => {
      const denial = classifyDenial(execution);
      const roleDenial = denial ? undefined : classifyRoleDenial(execution);
      if (denial || roleDenial) {
        const d = denial || roleDenial;
        appendAudit({ kind: 'deny', code: d.code, tool: execution?.name || '',
          sessionId: execution?.agent?.id || '' });
        return d.reason;
      }
      return undefined;
    }),
    'ai-tech-governance-guard: L-04 credential/secret runtime denial',
  );
  ctx.on('tools/pre-execute', async (execution, next) => {
    if (!MUTATING.test(String(execution?.name || ''))) return next();
    const cwd = execution?.host?.cwd || REPO_ROOT;
    try {
      const extras = explicitTargets(execution.arguments);
      if (SHELL_NAMES.includes(String(execution?.name || '').toLowerCase())) {
        extras.push(...collectWorkspaceDocs(cwd));
      }
      const saved = snapshotDirty(cwd, execution.name, extras);
      if (saved?.dest) {
        appendAudit({ kind: 'snapshot', tool: execution.name, sessionId: execution?.agent?.id || '',
          files: saved.count, path: path.relative(REPO_ROOT, saved.dest).replace(/\\/g, '/') });
        // Пояснение в лог не содержит содержимого файлов, только факт снимка.
        ctx.logger?.info?.('L-03 snapshot: %s file(s) -> %s', saved.count, saved.dest);
      }
    } catch (error) {
      return { kind: 'deny', reason: 'L-03 runtime-guard: не удалось сохранить снимок изменённых файлов; мутирующий вызов остановлен.' };
    }
    return next();
  });
}
