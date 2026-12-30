/**
 * Model-independent runtime guards for the operator loop.
 *
 * These functions do not decide whether an answer is intelligent. They enforce
 * mechanical invariants that must hold for any local model: a model call keeps
 * the current user anchor, tool-call/result pairs stay intact, and an identical
 * tool observation without progress cannot repeat forever.
 */
import { createHash } from 'node:crypto';

function canonicalValue(value) {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = canonicalValue(value[key]);
    return out;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) return String(value);
  return value === undefined ? null : value;
}

export function canonicalJson(value) {
  return JSON.stringify(canonicalValue(value));
}

function digest(text) {
  return createHash('sha256').update(String(text)).digest('hex');
}

export function toolFingerprint(name, args) {
  return digest(canonicalJson({ name: String(name || ''), args: args && typeof args === 'object' ? args : {} }));
}

export function toolResultDigest(result) {
  return digest(canonicalJson(result ?? null));
}

/** Persistent UI history is not the same thing as model-facing text. */
export function cleanModelFacingText(value) {
  return String(value ?? '')
    .replace(/\[interrupted\]/gi, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .trim();
}

function dialogueEntrySize(entry) {
  const content = String(entry?.content ?? '').length;
  const calls = Array.isArray(entry?.tool_calls) ? JSON.stringify(entry.tool_calls).length : 0;
  return content + calls + 32;
}

function modelEntry(raw) {
  if (!raw || !['user', 'assistant', 'tool'].includes(raw.role)) return null;
  const item = { role: raw.role };
  if (raw.content !== undefined) {
    item.content = raw.role === 'tool' ? String(raw.content ?? '') : cleanModelFacingText(raw.content);
  }
  if (Array.isArray(raw.tool_calls) && raw.tool_calls.length) item.tool_calls = raw.tool_calls;
  if (raw.tool_call_id !== undefined) item.tool_call_id = String(raw.tool_call_id);
  return item;
}

/**
 * Drop only structurally incomplete tool exchanges. Never turn a non-empty
 * conversation into nothing: a dangling assistant(tool_calls) is downgraded to
 * a plain assistant message when it has visible text.
 */
export function sanitizeToolPairs(list) {
  const out = [];
  let dropped = 0;
  const normalized = (Array.isArray(list) ? list : []).map(modelEntry).filter(Boolean);
  for (let i = 0; i < normalized.length; i += 1) {
    const item = normalized[i];
    if (item.role === 'assistant' && Array.isArray(item.tool_calls) && item.tool_calls.length) {
      const ids = item.tool_calls.map((call) => String(call?.id || ''));
      const tools = [];
      let j = i + 1;
      while (j < normalized.length && normalized[j].role === 'tool') { tools.push(normalized[j]); j += 1; }
      const allHaveIds = ids.every(Boolean);
      let included = tools;
      let complete = false;
      if (allHaveIds) {
        const wanted = new Set(ids);
        included = tools.filter((entry) => wanted.has(String(entry.tool_call_id || '')));
        complete = wanted.size > 0 && [...wanted].every((id) => included.some((entry) => String(entry.tool_call_id || '') === id));
      } else {
        complete = tools.length >= item.tool_calls.length;
      }
      if (complete) {
        out.push(item, ...included);
      } else {
        dropped += 1;
        const content = String(item.content || '').trim();
        if (content) out.push({ role: 'assistant', content });
      }
      i = j - 1;
      continue;
    }
    if (item.role === 'tool') { dropped += 1; continue; }
    out.push(item);
  }
  return { messages: out, dropped };
}

/**
 * Pick a model-facing dialogue window without ever cutting away the current
 * user message. Older history is selected as whole user-anchored turns; the
 * complete tail from the latest user onward is mandatory even when it alone
 * exceeds the soft char budget.
 */
export function selectDialogueWindow(rawDialogue, { maxChars = 18000, maxItems = 60 } = {}) {
  const input = (Array.isArray(rawDialogue) ? rawDialogue : [])
    .slice(-Math.max(1, Number(maxItems) || 60))
    .map(modelEntry)
    .filter(Boolean);
  const sanitized = sanitizeToolPairs(input);
  const list = sanitized.messages;
  let lastUser = -1;
  for (let i = list.length - 1; i >= 0; i -= 1) if (list[i].role === 'user') { lastUser = i; break; }
  if (lastUser < 0) {
    return {
      messages: [],
      stats: { anchored: false, originalChars: 0, sentChars: 0, droppedEntries: sanitized.dropped + input.length, keptOlderGroups: 0, currentTurnOverBudget: false },
    };
  }
  const prefix = list.slice(0, lastUser);
  const currentTurn = list.slice(lastUser);
  // The automatic greeting is assistant text without a user turn. It is useful
  // UI history, but not a reliable few-shot pattern for the next response.
  const groups = [];
  let active = null;
  for (const item of prefix) {
    if (item.role === 'user') {
      if (active) groups.push(active);
      active = [item];
    } else if (active) {
      active.push(item);
    }
  }
  if (active) groups.push(active);
  const budget = Math.max(0, Number(maxChars) || 0);
  const sizeOf = (items) => items.reduce((sum, item) => sum + dialogueEntrySize(item), 0);
  const currentChars = sizeOf(currentTurn);
  let remaining = Math.max(0, budget - currentChars);
  const older = [];
  let keptGroups = 0;
  for (let i = groups.length - 1; i >= 0; i -= 1) {
    const size = sizeOf(groups[i]);
    if (size > remaining) break;
    older.unshift(...groups[i]);
    remaining -= size;
    keptGroups += 1;
  }
  const messages = [...older, ...currentTurn];
  const originalChars = sizeOf(list);
  return {
    messages,
    stats: {
      anchored: true,
      originalChars,
      sentChars: sizeOf(messages),
      droppedEntries: sanitized.dropped + list.length - messages.length,
      keptOlderGroups: keptGroups,
      currentTurnChars: currentChars,
      currentTurnOverBudget: currentChars > budget,
      latestUserAt: messages.length - currentTurn.length,
    },
  };
}

/**
 * Consecutive identical tool calls whose complete raw result is unchanged are
 * not progress. A changed result resets the streak so polling a live task is
 * allowed. The thresholds are deliberately configurable and conservative.
 */
export class ToolLoopGuard {
  constructor({ maxIdenticalResults = 2 } = {}) {
    this.maxIdenticalResults = Math.max(2, Number(maxIdenticalResults) || 2);
    this.totalCalls = 0;
    this.last = null;
    this.stall = null;
  }

  record(name, args, result) {
    this.totalCalls += 1;
    const fingerprint = toolFingerprint(name, args);
    const resultDigest = toolResultDigest(result);
    const same = this.last && this.last.fingerprint === fingerprint && this.last.resultDigest === resultDigest;
    const repeats = same ? this.last.repeats + 1 : 1;
    this.last = { fingerprint, resultDigest, repeats, tool: String(name || '') };
    if (repeats >= this.maxIdenticalResults) {
      this.stall = {
        tool: String(name || ''),
        repeats,
        fingerprint,
        resultDigest,
      };
    }
    return { stalled: !!this.stall, repeats, fingerprint: fingerprint.slice(0, 12), resultDigest: resultDigest.slice(0, 12) };
  }
}

export function toolStallMessage(stall) {
  const count = stall?.repeats || 2;
  const tool = stall?.tool || 'инструмент';
  const times = count >= 2 && count <= 4 ? `${count} раза` : `${count} раз`;
  return `Останавливаюсь: инструмент «${tool}» ${times} подряд вернул один и тот же результат, прогресса нет. Повторять вызов дальше не буду; уточните задачу или скажите, какой другой путь проверить.`;
}

export function stepLimitMessage(maxSteps, lastTool = '') {
  const tail = lastTool ? ` Последним выполнялся инструмент «${lastTool}».` : '';
  return `Не смогла прийти к ответу за отведённые ${maxSteps} шагов и остановилась, чтобы не уйти в цикл.${tail} Сузьте вопрос или скажите, что проверить первым.`;
}
