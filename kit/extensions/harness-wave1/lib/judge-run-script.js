// Отдельный runner только для активного судьи приёмки.
// Сессия судьи остаётся read-only; скрипт пишется в отдельный scratch-каталог
// и исполняется в DSH-песочнице workspace-write с корнем ровно этот каталог.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function judgeScratchDir(root, judgeId) {
  return path.join(root, 'hub', '.state', 'result-gate', 'judge-scratch', String(judgeId));
}
export function isActiveJudge(root, judgeId) {
  const dir = path.join(root, 'hub', '.state', 'result-gate', 'gates');
  try { for (const f of fs.readdirSync(dir)) { if (!f.endsWith('.json')) continue; try { const g = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); if (String(g?.acceptance?.judgeSessionId || '') === String(judgeId)) return true; } catch {} } } catch {}
  return false;
}
function psQuote(s) { return "'" + String(s).replace(/'/g, "''") + "'"; }

export function makeJudgeRunScriptTool({ root, shell: getShell, log }) {
  return {
    name: 'judge_run_script',
    description: 'Только судья приёмки: записать короткий скрипт в свой scratch-каталог и выполнить его в DSH-песочнице workspace-write, где запись разрешена только в этот каталог. Используй для проверочных расчётов вместо длинных PowerShell-однострочников.',
    parameters: { type: 'object', properties: {
      language: { type: 'string', enum: ['powershell', 'python'], description: 'Язык скрипта (по умолчанию powershell).' },
      script: { type: 'string', description: 'Текст скрипта.' },
      timeoutMs: { type: 'integer', description: 'Таймаут, 1000..120000 мс (по умолчанию 60000).' },
    }, required: ['script'], additionalProperties: false },
    output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: v }] },
    timeoutMs: 130000,
    async execute(args, exec) {
      const agent = exec?.agent; const judgeId = String(agent?.id || '');
      if (!judgeId || !isActiveJudge(root, judgeId)) throw new Error('judge_run_script: инструмент доступен только активному судье приёмки');
      if (!args || typeof args.script !== 'string' || !args.script.trim()) throw new Error('judge_run_script: script обязателен');
      const language = args.language === 'python' ? 'python' : 'powershell';
      const shell = typeof getShell === 'function' ? getShell(agent) : getShell;
      if (!shell || typeof shell.resolve !== 'function' || typeof shell.execute !== 'function') throw new Error('judge_run_script: shell-сервис недоступен для этой сессии');
      const dir = judgeScratchDir(root, judgeId);
      fs.mkdirSync(dir, { recursive: true });
      const ext = language === 'python' ? '.py' : '.ps1';
      const file = path.join(dir, 'probe-' + Date.now() + '-' + crypto.randomBytes(3).toString('hex') + ext);
      fs.writeFileSync(file, args.script, 'utf8');
      const command = language === 'python' ? 'python -X utf8 ' + JSON.stringify(file) : "& " + psQuote(file);
      const timeoutMs = Math.max(1000, Math.min(120000, Number(args.timeoutMs) || 60000));
      const sandboxPolicy = { mode: 'workspace-write', workspaceRoot: dir, sessionId: judgeId };
      let result;
      try {
        const spec = shell.resolve({ command, workdir: dir, timeoutMs, sandboxPolicy, signal: exec.signal });
        result = await (await shell.execute(spec)).result();
      } catch (e) { throw new Error('judge_run_script: запуск не удался: ' + (e?.message || e)); }
      const out = result.stdout?.text || ''; const err = result.stderr?.text || '';
      const tail = (s) => s.length > 12000 ? s.slice(-12000) : s;
      return 'script=' + file + '\nlanguage=' + language + '\nexitCode=' + result.exitCode + ' timedOut=' + !!result.timedOut + ' sandbox=' + (result.sandbox?.mode || '?') + ' denied=' + !!(result.sandbox?.denied) + '\n--- stdout ---\n' + tail(out) + '\n--- stderr ---\n' + tail(err);
    },
  };
}

export function registerJudgeRunScript(ctx, { root, log }) {
  if (!ctx.tools || typeof ctx.tools.register !== 'function') return false;
  const getShell = (agent) => { let sh; try { sh = ctx.get('shell'); } catch { /* scoped service may require agent context */ } if (!sh) { try { sh = ctx.get('agentPresets')?.serviceFor(agent, 'shell'); } catch { /* optional */ } } return sh; };
  const def = makeJudgeRunScriptTool({ root, shell: getShell, log });
  ctx.effect(() => ctx.tools.register(def), 'dsh-harness-wave1: judge_run_script');
  return true;
}
