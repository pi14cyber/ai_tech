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
export function judgeToolDecision(root, execution, { sandboxMode } = {}) {
  const id = String(execution?.agent?.id || ''); const isJudge = !!id && activeJudgeIds(root).has(id);
  const name = String(execution?.name || '').toLowerCase();
  if (name === 'judge_run_script') return isJudge ? null : 'judge_run_script доступен только активному судье приёмки';
  if (name === 'judge_verdict') return isJudge ? null : 'judge_verdict доступен только активному судье приёмки';
  if (!isJudge) return null;
  if (READ.has(name)) return null;
  const args = execution?.arguments || {};
  // Вердикт пишется только специализированным инструментом judge_verdict:
  // он сам проверяет структуру и атомарно кладёт файл в канонический путь.
  // Общие write/edit/apply_patch судье закрыты, чтобы не было approval-тупика
  // и нельзя было записать что-либо помимо канонического вердикта.
  if (['write', 'write_file', 'edit', 'edit_file', 'apply_patch'].includes(name)) {
    return 'судья приёмки: общая запись запрещена; для вердикта используй специальный инструмент judge_verdict';
  }
  if (name === 'pwsh' || name === 'bash') {
    if (sandboxMode === 'read-only') return null;
    return 'судья приёмки: для чтения используй read/grep/glob, для расчётов — judge_run_script; для вердикта — judge_verdict';
  }
  return 'судья приёмки: инструмент ' + name + ' запрещён; вердикт пишется через judge_verdict';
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
