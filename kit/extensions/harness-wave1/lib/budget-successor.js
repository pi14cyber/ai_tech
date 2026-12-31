// Automatic inheritance after the per-agent tool-call budget is exhausted.
//
// The old model often reacts to an exhausted budget by continuing to ask for
// tools in the same session. This module instead makes ONE attempt to hand an
// active Goal to a fresh ordinary session in the same workspace, transfers the
// goal, primes the successor with the objective + saved-state instructions,
// pauses the old goal and cancels the exhausted turn. A map keyed by the old
// session id guarantees one attempt regardless of how many further denials
// arrive in the same process.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

function clip(text, max = 2500) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  return value.length > max ? value.slice(0, max - 1) + '…' : value;
}

function blocksText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((block) => {
    if (!block) return '';
    if (typeof block === 'string') return block;
    if (typeof block.text === 'string') return block.text;
    return '';
  }).filter(Boolean).join('\n');
}

/** Last non-empty assistant text in the exhausted session (bounded context only). */
export function lastAssistantSummary(agent, limit = 2500) {
  try {
    const session = agent?.session;
    if (!session || typeof session.snapshotEvents !== 'function') return '';
    const events = session.snapshotEvents();
    for (let i = events.length - 1; i >= 0; i -= 1) {
      if (events[i]?.type !== 'assistant/message') continue;
      const msg = events[i]?.data?.message || events[i]?.data;
      const text = blocksText(msg?.content).trim();
      if (text) return clip(text, limit);
    }
  } catch { /* context is optional */ }
  return '';
}

export function handoffPrompt({ oldSessionId, objective, previousSummary = '', used, max }) {
  const lines = [
    'Автоматическое наследование после исчерпания бюджета инструментов.',
    'Ты — новый чистый запуск той же задачи. Это не новый запрос и не повод начинать заново.',
    '',
    'Предыдущая сессия: ' + oldSessionId,
    'Причина перехода: использовано ' + used + ' из ' + max + ' вызовов инструментов; дальнейшие инструменты в прежней сессии заблокированы.',
    '',
    'ЦЕЛЬ (уже сохранена в Goal этой сессии):',
    objective,
    '',
    'Сохранённое состояние уже на диске. Первым действием перечитай актуальные файлы состояния, ledger, результаты, отчёты и коммиты; определи, что уже завершено, и не повторяй выполненную работу. Продолжай с первого незавершённого шага.',
    'Рационально расходуй новый запас инструментов: не опрашивай фоновые модели сотни раз — жди событие завершения или один редкий таймаут; оставляй резерв на итоговую проверку и финальную поставку.',
    'Если для продолжения действительно нужно решение владельца, запиши конкретный вопрос и сохранённое состояние и заверши ход, не сжигая остаток бюджета на повторные вызовы.',
  ];
  if (previousSummary) {
    lines.push('', 'Последний текстовый итог предыдущей сессии (неполный контекст, не заменяет файлы состояния):', previousSummary);
  }
  return lines.join('\n');
}

/**
 * @param {{ctx: any, root: string, log?: Function, now?: Function}} deps
 */
export function createBudgetHandoff({ ctx, root, log = () => {}, now = () => new Date().toISOString() }) {
  const attempts = new Map();
  const journal = path.join(root, 'hub', '.state', 'harness-wave1', 'budget-handoffs.jsonl');
  const service = (name) => {
    try { return typeof ctx?.get === 'function' ? ctx.get(name) : undefined; } catch { return undefined; }
  };
  const record = (entry) => {
    try {
      fs.mkdirSync(path.dirname(journal), { recursive: true });
      fs.appendFileSync(journal, JSON.stringify({ at: now(), ...entry }) + '\n', 'utf8');
    } catch { /* observability must never break handoff */ }
  };

  async function perform(agent, hit) {
    const oldSessionId = String(agent?.id || '').trim();
    if (!oldSessionId) return { ok: false, error: 'нет id старой сессии' };
    const hooks = service('goals');
    const sessions = service('sessionController');
    if (!hooks || typeof hooks.get !== 'function' || typeof hooks.create !== 'function') {
      return { ok: false, error: 'сервис goals недоступен' };
    }
    if (!sessions || typeof sessions.create !== 'function' || typeof sessions.prompt !== 'function') {
      return { ok: false, error: 'сервис sessionController недоступен' };
    }
    const goal = hooks.get(agent);
    if (!goal) return { ok: false, error: 'у сессии нет активной цели (Goal) для наследования' };
    if (goal.phase && goal.phase !== 'active') return { ok: false, error: 'цель уже не активна: ' + goal.phase };

    const header = agent?.session?.header || {};
    let cwd = String(header.cwd || '').trim();
    try {
      const wd = service('workingDirectory');
      if (wd && typeof wd.get === 'function') cwd = String(wd.get(agent.session) || cwd || '').trim();
    } catch { /* fallback to session header */ }
    if (!cwd) cwd = String(root || '').trim();
    let preset = '';
    try {
      const presets = service('agentPresets');
      if (presets && typeof presets.presetForSession === 'function') preset = String(presets.presetForSession(agent.session) || '').trim();
    } catch { /* optional */ }
    if (!preset) preset = String(header.agentPreset || '').trim();

    let workspaceId = '';
    try {
      const registry = service('workspaceRegistry');
      if (registry && typeof registry.resolveByPath === 'function') {
        const workspace = await registry.resolveByPath(cwd);
        workspaceId = String(workspace?.id || workspace?.workspaceId || '').trim();
      }
    } catch { /* optional */ }

    const createRequest = { ...(workspaceId ? { workspaceId } : { cwd }) };
    if (preset) createRequest.agentPreset = preset;
    const created = await sessions.create(createRequest);
    const newSessionId = String(created?.sessionId || '').trim();
    if (!newSessionId || newSessionId === oldSessionId) throw new Error('sessionController не вернул id новой сессии');

    let newAgent = null;
    try {
      if (typeof sessions.resolveAgent === 'function') {
        const resolved = await sessions.resolveAgent(newSessionId);
        newAgent = resolved?.agent || null;
        if (!newAgent && resolved?.error) throw new Error('resolveAgent: ' + JSON.stringify(resolved.error));
      }
    } catch (error) { log('budget handoff resolveAgent error: ' + (error?.message || error)); }
    if (!newAgent) {
      const agents = service('agents');
      if (agents && typeof agents.get === 'function') newAgent = agents.get(newSessionId) || null;
    }
    if (!newAgent) throw new Error('новая сессия не дала live Agent для переноса Goal');

    let newGoal;
    try {
      newGoal = await hooks.create(newAgent, { objective: goal.objective, maxGoalRounds: goal.maxGoalRounds });
    } catch (error) {
      throw new Error('не удалось создать Goal преемника: ' + (error?.message || error));
    }

    const prompt = handoffPrompt({
      oldSessionId,
      objective: goal.objective,
      previousSummary: lastAssistantSummary(agent),
      used: Number(hit?.used) || 0,
      max: Number(hit?.max) || 0,
    });
    await sessions.prompt({
      requestId: randomUUID(),
      sessionId: newSessionId,
      mode: 'queue',
      content: [{ type: 'text', text: prompt }],
    }, new AbortController().signal);

    // Первоначальная цель больше не должна автоматически возобновлять
    // исчерпанную сессию. Сначала мягко pause, потом block как страховка.
    let oldGoalStopped = false;
    let oldGoalError = '';
    try {
      await hooks.pause(agent, { id: goal.id, revision: goal.revision });
      oldGoalStopped = true;
    } catch (error) {
      oldGoalError = String(error?.message || error);
      try {
        if (typeof hooks.block === 'function') {
          hooks.block(agent, { id: goal.id, revision: goal.revision }, { code: 'tool_budget_handoff', message: 'Goal передан в дочернюю сессию ' + newSessionId });
          oldGoalStopped = true;
        }
      } catch (error2) { oldGoalError += '; block: ' + String(error2?.message || error2); }
    }

    // Останавливаем исчерпанный ход: иначе модель может тратить новые раунды
    // на повторные вызовы, которые всё равно будут отклонены.
    let oldTurnCancelled = false;
    try {
      if (typeof sessions.cancel === 'function') {
        await sessions.cancel({ sessionId: oldSessionId });
        oldTurnCancelled = true;
      }
    } catch (error) { oldGoalError = (oldGoalError ? oldGoalError + '; ' : '') + 'cancel: ' + String(error?.message || error); }

    try {
      if (typeof sessions.rename === 'function') {
        const title = 'Наследник: ' + clip(goal.objective, 56).replace(/^#+\s*/, '');
        await sessions.rename({ sessionId: newSessionId, title });
      }
    } catch { /* title is cosmetic */ }

    record({
      status: 'ok', oldSessionId, newSessionId, oldGoalId: goal.id, newGoalId: newGoal?.id || null,
      objective: clip(goal.objective, 400), used: Number(hit?.used) || 0, max: Number(hit?.max) || 0,
      oldGoalStopped, oldTurnCancelled, oldGoalError: oldGoalError || undefined, preset: preset || undefined, cwd,
    });
    log(`budget handoff ok old=${oldSessionId} new=${newSessionId}`);
    return { ok: true, oldSessionId, newSessionId, oldGoalStopped, oldTurnCancelled, oldGoalError: oldGoalError || undefined };
  }

  return {
    attempts,
    async handle(agent, hit) {
      const oldSessionId = String(agent?.id || 'default');
      if (attempts.has(oldSessionId)) return attempts.get(oldSessionId);
      const promise = (async () => {
        try {
          return await perform(agent, hit);
        } catch (error) {
          const message = String(error?.message || error);
          record({ status: 'error', oldSessionId, error: message, used: Number(hit?.used) || 0, max: Number(hit?.max) || 0 });
          log('budget handoff failed: ' + message);
          return { ok: false, error: message };
        }
      })();
      attempts.set(oldSessionId, promise);
      return promise;
    },
  };
}
