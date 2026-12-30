// Штатный способ судьи записать вердикт приёмки.
// Судья остаётся в ограниченном контуре, а этот инструмент сам проверяет
// структуру вердикта и атомарно кладёт JSON в канонический путь его ворот.
// Так write/edit/apply_patch и запросы approval судье для записи не нужны.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { verdictPath, validateVerdict, readVerdict } from '../../../operator/tools/acceptance-judge.mjs';

/** Найти активные ворота, судьёй которых является agent id. */
export function activeJudgeGate(root, judgeId) {
  const id = String(judgeId || '');
  if (!id) return null;
  const dir = path.join(root, 'hub', '.state', 'result-gate', 'gates');
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      try {
        const gate = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8').replace(/^\uFEFF/, ''));
        if (String(gate?.acceptance?.judgeSessionId || '') !== id) continue;
        if (!['judging', 'dispatching'].includes(String(gate?.acceptance?.status || ''))) continue;
        return { gate, ownerSessionId: String(gate.sessionId || f.slice(0, -5)), gateFile: path.join(dir, f) };
      } catch { /* повреждённые/чужие ворота пропускаем */ }
    }
  } catch { /* нет каталога ворот */ }
  return null;
}

export function makeJudgeVerdictTool({ root }) {
  return {
    name: 'judge_verdict',
    description: 'Только активный судья приёмки: проверить и атомарно записать JSON-вердикт в канонический файл его ворот. Это единственный штатный способ записать вердикт; write/edit/apply_patch для этого не нужны и не используй их.',
    parameters: {
      type: 'object',
      properties: {
        verdict: { type: 'string', enum: ['accept', 'return', 'needs_owner'], description: 'Итог приёмки.' },
        summary: { type: 'string', description: 'Краткий мотивированный итог.' },
        requirements: {
          type: 'array',
          description: 'Разбор каждого существенного требования человека.',
          items: {
            type: 'object',
            properties: {
              requirement: { type: 'string' },
              status: { type: 'string', enum: ['met', 'missing', 'unclear'] },
              evidence: { type: 'string' },
            },
            required: ['requirement', 'status', 'evidence'],
            additionalProperties: false,
          },
        },
      },
      required: ['verdict', 'summary', 'requirements'],
      additionalProperties: false,
    },
    output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: v }] },
    timeoutMs: 15000,
    async execute(args, exec) {
      const judgeId = String(exec?.agent?.id || '');
      const active = activeJudgeGate(root, judgeId);
      if (!judgeId || !active) throw new Error('judge_verdict: инструмент доступен только активному судье приёмки');
      const value = { verdict: args?.verdict, summary: args?.summary, requirements: args?.requirements };
      const errors = validateVerdict(value);
      if (errors.length) throw new Error('judge_verdict: вердикт невалиден: ' + errors.join('; '));
      const file = verdictPath(root, active.ownerSessionId, active.gate);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
      try {
        fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
        try { fs.renameSync(tmp, file); }
        catch { try { fs.unlinkSync(file); } catch {} fs.renameSync(tmp, file); }
      } finally {
        try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
      }
      const verified = readVerdict(root, active.ownerSessionId, active.gate);
      if (!verified.ok) throw new Error('judge_verdict: запись не подтвердилась: ' + verified.errors.join('; '));
      return `вердикт записан и проверен: ${file}\nverdict=${value.verdict}\nrequirements=${value.requirements.length}`;
    },
  };
}

export function registerJudgeVerdict(ctx, { root, log } = {}) {
  if (!ctx.tools || typeof ctx.tools.register !== 'function') return false;
  ctx.effect(() => ctx.tools.register(makeJudgeVerdictTool({ root })), 'dsh-harness-wave1: judge_verdict');
  return true;
}
