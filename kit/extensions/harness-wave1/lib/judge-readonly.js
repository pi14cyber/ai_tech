// Технический read-only guard для субагента-судьи приёмки.
// Политика: разрешаем чтение и read-only PowerShell (проверяем режим песочницы),
// но запрещаем произвольное исполнение кода (cua_run_code и т.п.), сети и субагентов.
import fs from 'node:fs';
import path from 'node:path';
const READ = new Set(['read', 'grep', 'glob', 'ls', 'list_files', 'search_files', 'send_message']);
function activeJudgeIds(root) {
  const dir = path.join(root, 'hub', '.state', 'result-gate', 'gates'); const ids = new Set();
  try { for (const f of fs.readdirSync(dir)) { if (!f.endsWith('.json')) continue; try { const g = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); const id = g?.acceptance?.judgeSessionId; if (id) ids.add(String(id)); } catch {} } } catch {}
  return ids;
}
function allowedVerdictTarget(root, raw) {
  if (!raw) return false;
  const p = path.resolve(String(raw)).replace(/\\/g, '/').toLowerCase();
  const dir = path.resolve(root, 'hub', '.state', 'result-gate', 'acceptance').replace(/\\/g, '/').toLowerCase() + '/';
  return p.startsWith(dir) && p.endsWith('.verdict.json');
}
function patchOnlyVerdict(root, input) {
  if (typeof input !== 'string' || !input.includes('*** Begin Patch')) return false;
  const targets = [...input.matchAll(/^\*\*\* (?:Add|Update|Delete|Move to) File: (.+)$/gm)].map((m) => m[1].trim());
  return targets.length > 0 && targets.every((t) => allowedVerdictTarget(root, t));
}
export function judgeToolDecision(root, execution, { sandboxMode } = {}) {
  const id = String(execution?.agent?.id || ''); const isJudge = !!id && activeJudgeIds(root).has(id);
  const name = String(execution?.name || '').toLowerCase();
  if (name === 'judge_run_script') return isJudge ? null : 'judge_run_script доступен только активному судье приёмки';
  if (!isJudge) return null;
  if (READ.has(name)) return null;
  const args = execution?.arguments || {};
  if (name === 'write' || name === 'write_file') {
    if (allowedVerdictTarget(root, args.file_path || args.path || args.file)) return null;
    return 'read-only судья: запись разрешена только в verdict JSON приёмки';
  }
  if (name === 'edit' || name === 'edit_file') {
    if (allowedVerdictTarget(root, args.file_path || args.path || args.file)) return null;
    return 'read-only судья: правка разрешена только в verdict JSON приёмки';
  }
  if (name === 'apply_patch') {
    if (patchOnlyVerdict(root, args.input || args.patch)) return null;
    return 'read-only судья: apply_patch разрешён только в verdict JSON приёмки';
  }
  if (name === 'pwsh' || name === 'bash') {
    if (sandboxMode === 'read-only') return null;
    return 'read-only судья: PowerShell/bash разрешён только в read-only песочнице';
  }
  return 'read-only судья: инструмент ' + name + ' запрещён; разрешены только чтение и read-only PowerShell';
}
export function registerJudgeReadOnly(ctx, { root }) {
  ctx.on('tools/pre-execute', async (execution, next) => {
    let sandboxMode;
    try { sandboxMode = ctx.get('sandboxPolicy')?.overrideOf(execution.agent.session); } catch { /* fail closed for shell */ }
    const deny = judgeToolDecision(root, execution, { sandboxMode });
    if (deny) return { kind: 'deny', reason: deny };
    return next();
  });
}
