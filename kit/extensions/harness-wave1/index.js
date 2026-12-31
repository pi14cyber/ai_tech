// HarnWork Wave 1 — DSH Cordis bundle (out-of-tree).
// Registers: execpolicy (#18), user hooks (#19), bounded memory (#12/#13),
// lessons prompt section (#2), /rewind (#24), tool-call budget (#10).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as Policy from './lib/policy.js';
import * as Hooks from './lib/hooks.js';
import * as Memory from './lib/memory.js';
import * as Rewind from './lib/rewind.js';
import { ToolCallBudget } from './lib/budget.js';
import { createBudgetHandoff } from './lib/budget-successor.js';
import * as Lessons from './lib/lessons.js';
import * as Guardrails from './lib/guardrails.js';
import { registerResultGate } from './lib/result-gate.js';
import { registerJudgeReadOnly } from './lib/judge-readonly.js';
import { registerJudgeRunScript } from './lib/judge-run-script.js';
import { registerJudgeVerdict } from './lib/judge-verdict.js';
import { createMemoryProvider } from './lib/memory-provider.js';
import { registerWorktreeSubagent } from './lib/worktree-subagent.js';
import { registerCuaWarden } from './lib/cua-warden.js';

export const name = 'dsh-harness-wave1';
export const inject = ['commands', 'tools', 'systemPrompt'];

const PKG = path.dirname(fileURLToPath(import.meta.url));
const AI_TECH_ROOT = path.resolve(PKG, '../../..');
const LESSONS_FILE = path.join(AI_TECH_ROOT, 'hub', 'knowledge', 'organization', 'harness-lessons', 'lessons.jsonl');

function defaultDirs() {
  return {
    policyDir: path.join(os.homedir(), '.dsh', 'policies'),
    hooksFile: path.join(os.homedir(), '.dsh', 'hooks.json'),
    memoryDir: path.join(os.homedir(), '.dsh', 'memory'),
    lessonsFile: LESSONS_FILE,
    maxToolCalls: 500,
    memoryCap: 2200,
    lessonsMaxChars: 4000,
    lessonsLimit: 5,
  };
}

function parseRewind(rawInput) {
  const tokens = String(rawInput || '').trim().split(/\s+/).filter(Boolean);
  let cwd = process.cwd();
  let apply = false;
  const rest = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === '--apply' || t === '--yes') apply = true;
    else if (t === '--cwd' && tokens[i + 1]) { cwd = tokens[++i]; }
    else if (t.startsWith('--cwd=')) cwd = t.slice(6);
    else rest.push(t);
  }
  return { cwd, apply, action: rest[0] || 'list' };
}

export function apply(ctx, config = {}) {
  const cfg = { ...defaultDirs(), ...config };
  const log = (msg) => { try { ctx.logger?.info?.(msg); } catch { /* noop */ } };

  // L-06: запрет CUA по умолчанию. Регистрируется первым и без opt-out,
  // чтобы ни один последующий policy/hook не мог обойти допуск.
  registerCuaWarden(ctx, { root: AI_TECH_ROOT, log });
  // L-06: CUA — не первый инструмент. Это требование к поведению исполнителя,
  // а не технический запрет первого шага: сначала испробуй не-CUA методы.
  try {
    ctx.systemPrompt.section({
      name: 'harness-wave1:cua-last-resort',
      order: 720,
      text: [
        'CUA (`cua_run_code` и любые computer-use инструменты) — крайний, последний инструмент.',
        'Прежде чем предлагать или просить владельца о CUA, испробуй доступные без CUA способы: прочитай файлы через read/grep/glob, проверь код и логи, состояние и HTTP health/API, тесты и диагностику через pwsh.',
        'Если задача достижима без CUA — не предлагай CUA. Запрашивать CUA можно только после перечисления конкретных не-CUA попыток и их результатов и объяснения, почему без CUA результат недостижим.',
        'CUA никогда не выполняется по одному лишь упоминанию: каждый вызов требует нового явного разрешения владельца в свободной форме после запроса; субагентам CUA запрещён.',
      ].join(' '),
    });
  } catch (e) { log('dsh-harness-wave1: cua prompt error ' + (e?.message || e)); }

  // #18 execpolicy: JSON rules in ~/.dsh/policies/*.json
  try {
    const rules = Policy.loadRules(cfg.policyDir);
    if (rules.length) {
      ctx.on('tools/pre-execute', async (execution, next) => {
        const v = Policy.evaluate(rules, execution);
        if (v && (v.decision === 'deny' || v.decision === 'ask')) return { kind: 'deny', reason: Policy.reasonFor(v) };
        return next();
      });
      log('dsh-harness-wave1: execpolicy rules=' + rules.length);
    }
  } catch (e) { log('dsh-harness-wave1: policy error ' + (e?.message || e)); }

  // #19 user hooks: ~/.dsh/hooks.json (event tools/pre-execute in v1)
  try {
    const hooks = Hooks.loadHooks(cfg.hooksFile);
    if (hooks.length) {
      ctx.on('tools/pre-execute', async (execution, next) => {
        const d = Hooks.preToolHooks(hooks, execution);
        if (d) return { kind: 'deny', reason: d.reason };
        return next();
      });
      log('dsh-harness-wave1: user hooks=' + hooks.length);
    }
  } catch (e) { log('dsh-harness-wave1: hooks error ' + (e?.message || e)); }

  // #22 input guardrails: high-confidence prompt-injection in user messages -> reject step
  try {
    if (cfg.guardrails !== false) {
      Guardrails.registerGuardrails(ctx, log);
      log('dsh-harness-wave1: guardrails on');
    }
  } catch (e) { log('dsh-harness-wave1: guardrails error ' + (e?.message || e)); }

  // #25 result gate: no agent turn may close without a closed result, an
  // explicit waiting state, or a fresh result gate for this request. The
  // turn-stopping serial hook is DSH's native Stop equivalent: steer() makes
  // the same turn run another step with an actionable command.
  try {
    if (cfg.resultGate !== false) {
      registerResultGate(ctx, { root: AI_TECH_ROOT, log });
      // ВАЖНО: исторический судья использует pwsh/cua как основные инструменты чтения.
      // Жёсткий guard включается только после переработки процедуры судьи и явного opt-in.
      if (process.env.JUDGE_READONLY_GUARD !== '0') registerJudgeReadOnly(ctx, { root: AI_TECH_ROOT });
      if (registerJudgeRunScript(ctx, { root: AI_TECH_ROOT, log })) log('dsh-harness-wave1: judge_run_script registered');
      if (registerJudgeVerdict(ctx, { root: AI_TECH_ROOT, log })) log('dsh-harness-wave1: judge_verdict registered');
      log('dsh-harness-wave1: result gate hook on');
    }
  } catch (e) { log('dsh-harness-wave1: result gate hook error ' + (e?.message || e)); }

  // #12/#13/#14 memory provider + /remember command
  let memoryProvider = null;
  try {
    memoryProvider = createMemoryProvider(cfg.memoryProvider || 'file', { dir: cfg.memoryDir, cap: cfg.memoryCap });
    const section = memoryProvider.section();
    if (section) ctx.systemPrompt.section({ name: 'harness-wave1:memory', order: 700, text: section });
    ctx.effect(() => ctx.commands.register({
      name: 'remember',
      description: 'Запомнить навсегда (bounded MEMORY.md; применится в новой сессии)',
      input: { hint: '<текст>' },
      handler: async ({ rawInput }) => {
        if (!String(rawInput || '').trim()) return { kind: 'error', text: 'Использование: /remember <текст>' };
        memoryProvider.append('MEMORY', rawInput, cfg.memoryCap);
        return { kind: 'success', text: 'Запомнено (черновик; память применится в новой сессии после перезапуска плагина).' };
      },
    }), 'dsh-harness-wave1: /remember');
  } catch (e) { log('dsh-harness-wave1: memory error ' + (e?.message || e)); }

  // #2 lessons: accepted lessons -> systemPrompt section
  try {
    const records = Lessons.loadLessons(cfg.lessonsFile);
    const text = Lessons.formatLessonsSection(records, cfg.lessonsMaxChars, cfg.lessonsLimit);
    if (text) ctx.systemPrompt.section({ name: 'harness-wave1:lessons', order: 710, text });
  } catch (e) { log('dsh-harness-wave1: lessons error ' + (e?.message || e)); }

  // #24 /rewind from governance-guard L-03 snapshots
  try {
    ctx.effect(() => ctx.commands.register({
      name: 'rewind',
      description: 'Показать/восстановить снапшоты governance-guard: /rewind [list|<stamp>] [--apply] [--cwd <path>]',
      input: { hint: '[list|<stamp>] [--apply] [--cwd <path>]' },
      handler: async ({ rawInput }) => {
        try {
          const { cwd, apply, action } = parseRewind(rawInput);
          if (action === 'list' || action === 'ls') {
            const snaps = Rewind.listSnapshots(cwd);
            if (!snaps.length) return { kind: 'success', text: 'Снапшотов нет: ' + Rewind.snapshotsDir(cwd) };
            return { kind: 'success', text: snaps.slice(-15).map((s) => s.createdAt + ' | ' + s.id + ' | ' + s.count + ' файл(ов) | ' + s.tool).join('\n') };
          }
          if (action === 'latest') return { kind: 'success', text: 'Используйте: /rewind list' };
          const rows = Rewind.previewRestore(cwd, action);
          const summary = rows.map((r) => r.status + ' ' + r.path).join('\n');
          if (!apply) return { kind: 'success', text: 'Предпросмотр (ничего не изменено). Добавьте --apply для отката.\n' + summary };
          const res = Rewind.restoreSnapshot(cwd, action);
          return { kind: 'success', text: 'Восстановлено: ' + res.restored + '; пропущено: ' + res.skipped + '; ошибок: ' + res.failed + '\n' + summary };
        } catch (e) { return { kind: 'error', text: 'rewind: ' + (e?.message || e) + ' (нужен --cwd <корень ai_tech>)' }; }
      },
    }), 'dsh-harness-wave1: /rewind');
  } catch (e) { log('dsh-harness-wave1: rewind error ' + (e?.message || e)); }

  // #20 /worktree: built-in ctx.worktrees.create/enter/exit (isolated checkout for work)
  try {
    const wt = typeof ctx.get === 'function' ? ctx.get('worktrees') : undefined;
    if (wt) {
      ctx.effect(() => ctx.commands.register({
        name: 'worktree',
        description: 'Рабочая копия через встроенный ctx.worktrees: create [name] | enter <name> | exit',
        input: { hint: 'create [name] | enter <name> | exit' },
        handler: async ({ agent, rawInput }) => {
          const parts = String(rawInput || '').trim().split(/\s+/).filter(Boolean);
          const act = parts[0] || '';
          try {
            if (act === 'create') {
              const r = await wt.create(agent, parts[1] ? { name: parts[1] } : {});
              return { kind: 'success', text: 'worktree: ' + r.path + ' (branch ' + r.branch + ', base ' + r.baseCommit + ')' };
            }
            if (act === 'enter') {
              if (!parts[1]) return { kind: 'error', text: 'Использование: /worktree enter <name>' };
              const r = await wt.enter(agent, { name: parts[1] });
              return { kind: 'success', text: 'entered ' + r.path };
            }
            if (act === 'exit') {
              const r = await wt.exit(agent);
              return { kind: 'success', text: 'exited ' + r.path };
            }
            return { kind: 'success', text: 'Использование: /worktree create [name] | enter <name> | exit' };
          } catch (e) { return { kind: 'error', text: 'worktree: ' + (e && e.message ? e.message : String(e)) }; }
        },
      }), 'dsh-harness-wave1: /worktree');
    }
  } catch (e) { log('dsh-harness-wave1: worktree error ' + (e?.message || e)); }

  // #20 subagent_worktree tool: built-in worktrees + subagents with host-chosen cwd
  try {
    if (cfg.subagentWorktree !== false && registerWorktreeSubagent(ctx, cfg, log)) log('dsh-harness-wave1: subagent_worktree registered');
  } catch (e) { log('dsh-harness-wave1: subagent_worktree error ' + (e?.message || e)); }

  // #10 tool-call budget + /budget command
  try {
    const budget = new ToolCallBudget(cfg.maxToolCalls);
    const handoff = cfg.budgetHandoff === false
      ? null
      : createBudgetHandoff({ ctx, root: cfg.budgetHandoffRoot || AI_TECH_ROOT, log });
    ctx.on('tools/pre-execute', async (execution, next) => {
      const hit = budget.hit(execution?.agent?.id || 'default');
      if (hit.exceeded) {
        const base = 'dsh-harness-wave1: бюджет вызовов инструментов исчерпан (' + hit.used + '/' + hit.max + ').';
        if (!handoff) return { kind: 'deny', reason: base + ' Сформулируйте итог и завершите.' };
        const result = await handoff.handle(execution.agent, hit);
        if (result.ok) {
          return { kind: 'deny', reason: base + ' Задача автоматически передана в новую сессию ' + result.newSessionId + '; остановись, продолжение идёт там.' };
        }
        return { kind: 'deny', reason: base + ' Автоматическое наследование не удалось: ' + result.error + '. Сформулируйте итог и завершите.' };
      }
      return next();
    });
    ctx.effect(() => ctx.commands.register({
      name: 'budget',
      description: 'Использование бюджета вызовов инструментов (v1: per-agent за время жизни плагина)',
      handler: async () => ({ kind: 'success', text: JSON.stringify({ max: budget.max, used: budget.snapshot() }) }),
    }), 'dsh-harness-wave1: /budget');
  } catch (e) { log('dsh-harness-wave1: budget error ' + (e?.message || e)); }

  log('dsh-harness-wave1: loaded');
}
