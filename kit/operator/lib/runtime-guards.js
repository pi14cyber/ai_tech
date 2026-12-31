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

/**
 * Recognize deterministic service fallbacks. These are UI/voice safety
 * notices, not model-authored assistant turns. Feeding them back as few-shot
 * examples teaches imitation ("Мой ответ пошёл в повтор…") and keeps the loop
 * alive on the next turn, so they must never enter model-facing history.
 */
export function serviceFallbackKind(value) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  if (text === DEGENERATE_FALLBACK_TEXT) return 'degenerate-fallback';
  if (text === LENGTH_FALLBACK_TEXT) return 'length-fallback';
  if (/^Останавливаюсь: (?:инструмент|последовательность) /.test(text)
    && /повторять вызов дальше не буду|Продолжать цикл не буду/i.test(text)) return 'tool-stall-fallback';
  if (/^Не смогла прийти к ответу за отведённые \d+ шагов /.test(text)) return 'step-limit-fallback';
  if (/^Модель не ответила за \d+ секунд, я остановила генерацию\./.test(text)) return 'timeout-fallback';
  return '';
}

/**
 * A short future-tense acknowledgement with no tool call is not an answer.
 * Models often emit "Сейчас проверю." and stop; committing that makes the
 * voice operator promise an action it never performs. The caller retries
 * with a correction instead of speaking/storing this as the final reply.
 */
export function isUnfulfilledActionPromise(value) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!text || text.length > 280 || /[?]\s*$/.test(text)) return false;
  return /^(?:(?:хорошо|ладно|да)[,.! ]+)?(?:(?:хозяин|хозяюшка)[,.! ]+)?(?:я\s+)?(?:сейчас|сразу|минутку|подожди(?:те)?|дай(?:те)?\s+(?:мне\s+)?(?:секунду|минутку)|проверяю)[^]{0,60}(?:проверю|посмотрю|узнаю|выясню|уточню|загляну|прочитаю|открою|сверю|гляну|проверяю)/i.test(text);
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
  if (raw.internal === true) {
    item.internal = true;
    if (raw.internalKind) item.internalKind = String(raw.internalKind);
  }
  // Repair history saved by older builds: canned fallback replies and
  // already-degenerate long outputs stay in UI history but are never shown
  // to a model as examples of its own speech. This runs both at load
  // sanitization (where the new internal flag is persisted) and on selection.
  if (item.role === 'assistant' && !(Array.isArray(item.tool_calls) && item.tool_calls.length) && !item.internal) {
    const fallbackKind = serviceFallbackKind(item.content);
    if (fallbackKind) {
      item.internal = true;
      item.internalKind = fallbackKind;
    } else if (String(item.content || '').length >= 180 && findTextDegeneration(item.content).degenerate) {
      item.internal = true;
      item.internalKind = 'degenerate-history';
    }
  }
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
    .filter(Boolean)
    // Service speech (automatic load greeting) is real UI history but not a
    // model-authored reply to the user. Feeding it back teaches imitation.
    .filter((item) => !item.internal);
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
    // A failed turn whose assistant reply was internal (degenerate fallback,
    // length, tool stall, load greeting) would otherwise leave a dangling
    // historical user message. Replaying several identical unanswered user
    // turns is itself a repetitive few-shot pattern; only the current turn
    // below is mandatory.
    if (!groups[i].some((item) => item.role === 'assistant' || item.role === 'tool')) continue;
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
 * not progress. Separately, the same output from a tool repeated after the
 * arguments changed is also a stall (changing flags while returning the same
 * error is not progress). A changed result resets both streaks so polling a
 * live task is allowed. Thresholds are configurable and conservative.
 */
export class ToolLoopGuard {
  constructor({ maxIdenticalResults = 2, maxIdenticalResultDifferentArgs = 3, maxCycleRepeats = 3 } = {}) {
    this.maxIdenticalResults = Math.max(2, Number(maxIdenticalResults) || 2);
    this.maxIdenticalResultDifferentArgs = Math.max(2, Number(maxIdenticalResultDifferentArgs) || 3);
    this.maxCycleRepeats = Math.max(2, Number(maxCycleRepeats) || 3);
    this.totalCalls = 0;
    this.last = null;
    this.history = [];
    this.stall = null;
  }

  record(name, args, result) {
    this.totalCalls += 1;
    const fingerprint = toolFingerprint(name, args);
    const resultDigest = toolResultDigest(result);
    const tool = String(name || '');
    const sameResult = this.last && this.last.tool === tool && this.last.resultDigest === resultDigest;
    const same = sameResult && this.last.fingerprint === fingerprint;
    const repeats = same ? this.last.repeats + 1 : 1;
    const sameResultRepeats = sameResult ? this.last.sameResultRepeats + 1 : 1;
    this.last = { fingerprint, resultDigest, repeats, sameResultRepeats, tool };
    this.history.push({ tool, key: `${fingerprint}:${resultDigest}` });
    if (this.history.length > 12) this.history.splice(0, this.history.length - 12);
    let reason = '';
    if (repeats >= this.maxIdenticalResults) {
      reason = 'same_call_same_result';
    } else if (sameResultRepeats >= this.maxIdenticalResultDifferentArgs) {
      reason = 'different_args_same_result';
    }
    let cycleTools = [];
    if (!reason) {
      for (const cycleLength of [2, 3]) {
        const span = cycleLength * this.maxCycleRepeats;
        if (this.history.length < span) continue;
        const tail = this.history.slice(-span);
        const period = tail.slice(0, cycleLength);
        if (new Set(period.map((item) => item.key)).size < 2) continue;
        const repeated = tail.every((item, index) => item.key === tail[index % cycleLength].key);
        if (!repeated) continue;
        reason = cycleLength === 2 ? 'ping_pong_cycle' : 'three_tool_cycle';
        cycleTools = period.map((item) => item.tool);
        break;
      }
    }
    if (reason) {
      this.stall = {
        tool,
        reason,
        repeats: reason === 'different_args_same_result' ? sameResultRepeats : (cycleTools.length ? this.maxCycleRepeats : repeats),
        sameResultRepeats,
        fingerprint,
        resultDigest,
        cycleTools,
      };
    }
    return {
      stalled: !!this.stall,
      repeats,
      sameResultRepeats,
      reason: this.stall?.reason || '',
      fingerprint: fingerprint.slice(0, 12),
      resultDigest: resultDigest.slice(0, 12),
    };
  }
}

export function toolStallMessage(stall) {
  const count = stall?.repeats || 2;
  const tool = stall?.tool || 'инструмент';
  const times = count >= 2 && count <= 4 ? `${count} раза` : `${count} раз`;
  if (stall?.reason === 'ping_pong_cycle' || stall?.reason === 'three_tool_cycle') {
    const chain = (stall.cycleTools || []).map((name) => `«${name || 'инструмент'}»`).join(' → ');
    return `Останавливаюсь: последовательность ${chain} ${times} подряд повторила одни и те же вызовы и результаты без прогресса. Продолжать цикл не буду; уточните задачу или скажите, какой другой путь проверить.`;
  }
  if (stall?.reason === 'different_args_same_result') {
    return `Останавливаюсь: инструмент «${tool}» ${times} подряд вернул один и тот же результат, хотя аргументы менялись. Прогресса нет, повторять вызов дальше не буду; уточните задачу или скажите, какой другой путь проверить.`;
  }
  return `Останавливаюсь: инструмент «${tool}» ${times} подряд вернул один и тот же результат, прогресса нет. Повторять вызов дальше не буду; уточните задачу или скажите, какой другой путь проверить.`;
}

/**
 * Locate the assistant dialogue entry whose speech was interrupted. A streaming
 * display can be ahead of TTS, so content equality alone is insufficient; the
 * transient speechId identifies the exact entry even when an unspoken tail is
 * already displayed. Content matching remains as fallback for older entries.
 */
export function findInterruptedDialogueEntryIndex(dialogue, itemText, speechId = '', normalize = (value) => String(value ?? '')) {
  const target = String(itemText ?? '');
  if (!target) return -1;
  const wantedSpeechId = String(speechId || '');
  const list = Array.isArray(dialogue) ? dialogue : [];
  if (wantedSpeechId) {
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const entry = list[i];
      if (entry && entry.role === 'assistant' && !entry.tool_calls && String(entry.speechId || '') === wantedSpeechId) return i;
    }
  }
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const entry = list[i];
    if (!entry || entry.role !== 'assistant' || entry.tool_calls) continue;
    const content = String(entry.content ?? '');
    if (content === target || normalize(content) === target) return i;
  }
  return -1;
}

export function stepLimitMessage(maxSteps, lastTool = '') {
  const tail = lastTool ? ` Последним выполнялся инструмент «${lastTool}».` : '';
  return `Не смогла прийти к ответу за отведённые ${maxSteps} шагов и остановилась, чтобы не уйти в цикл.${tail} Сузьте вопрос или скажите, что проверить первым.`;
}

/** Heuristic defaults, intentionally conservative; calibrate on our traces. */
export const DEGENERATION_DEFAULTS = Object.freeze({
  windowChars: 12000,
  ngramWords: 4,
  minNgramChars: 24,
  maxNgramRepeats: 6,
  minTokensForRatio: 30,
  maxUniqueRatio: 0.45,
  maxSameCharRun: 160,
  checkEveryChars: 48,
  // A local model can repeat a rotation of distinct greetings: no single
  // n-gram repeats six times yet, so the mature threshold above notices only
  // near the end. Exact repetition of several complete sentences is much
  // stronger evidence than low vocabulary diversity alone: the latter also
  // occurs in healthy verbose explanations of one topic. The structured list
  // exemption above runs first, so legitimate enumerations still pass.
  minTokensForSentenceCycle: 90,
  minRepeatedSentenceOccurrences: 4,
  minDistinctRepeatedSentences: 2,
  minSentenceCycleRatio: 0.25,
  minSentenceCharsForCycle: 12,
});

/**
 * Detect only obvious degeneration: a repeated character run, or the same
 * word n-gram repeated many times while vocabulary diversity has collapsed.
 * It is not a truthfulness judge and ordinary structured lists remain allowed.
 */
export function findTextDegeneration(rawText, overrides = {}) {
  const opts = { ...DEGENERATION_DEFAULTS, ...(overrides || {}) };
  const full = String(rawText ?? '');
  const text = full.slice(-Math.max(512, Number(opts.windowChars) || DEGENERATION_DEFAULTS.windowChars));
  const runMatch = new RegExp(`(.)\\1{${Math.max(16, Number(opts.maxSameCharRun) || 160) - 1},}`, 'su').exec(text);
  if (runMatch) {
    return {
      degenerate: true,
      reason: 'same_char_run',
      channel: '',
      sample: runMatch[0].slice(0, 12),
      repeats: runMatch[0].length,
      uniqueRatio: 1,
      checkedChars: Math.min(full.length, text.length),
    };
  }
  // A numbered/bulleted/table/JSON-lines answer naturally repeats the same
  // short prefix. If its lines are numerous and their meaningful bodies are
  // mostly distinct, that is structured enumeration rather than degeneration.
  // Identical repeated lines fail the distinct ratio and remain eligible for
  // the n-gram guard below.
  const rawLines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const structuredMarker = /^(?:(?:[-*•–—]|\d+[.)])\s+|(?:пункт|шаг|этап|позиция|item|step)\s+\d+\s*[:.)-]?\s*|\s*[|[{])/iu;
  const structuredLines = rawLines.filter((line) => structuredMarker.test(line));
  if (rawLines.length >= 4 && structuredLines.length / rawLines.length >= 0.8) {
    const bodies = new Set(structuredLines.map((line) => line
      .replace(structuredMarker, '')
      .toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').replace(/[|,\[\]{}]+$/g, '').trim()));
    const uniqueLineRatio = bodies.size / structuredLines.length;
    if (uniqueLineRatio >= 0.6) {
      return {
        degenerate: false,
        reason: '',
        sample: '',
        repeats: 0,
        uniqueRatio: 1,
        tokens: 0,
        checkedChars: Math.min(full.length, text.length),
        structured: true,
        uniqueLineRatio: Number(uniqueLineRatio.toFixed(3)),
      };
    }
  }
  const normalized = text.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const tokens = normalized ? normalized.split(' ') : [];
  const n = Math.max(2, Math.min(12, Number(opts.ngramWords) || 4));
  const counts = new Map();
  let maxRepeats = 0;
  let top = '';
  let repeatedNgrams = 0;
  for (let i = 0; i + n <= tokens.length; i += 1) {
    const phrase = tokens.slice(i, i + n).join(' ');
    if (phrase.replace(/ /g, '').length < Number(opts.minNgramChars || 24)) continue;
    const next = (counts.get(phrase) || 0) + 1;
    counts.set(phrase, next);
    if (next > maxRepeats) { maxRepeats = next; top = phrase; }
  }
  for (const count of counts.values()) if (count >= 2) repeatedNgrams += 1;
  const sentenceCounts = new Map();
  let sentenceTokens = 0;
  for (const rawSentence of text.split(/(?<=[.!?…])\s+|\r?\n+/u)) {
    const sentence = rawSentence.toLowerCase().replace(/ё/g, 'е')
      .replace(/[^\p{L}\p{N}\s]+/gu, ' ').replace(/\s+/g, ' ').trim();
    if (sentence.replace(/ /g, '').length < Number(opts.minSentenceCharsForCycle || 12)) continue;
    sentenceCounts.set(sentence, (sentenceCounts.get(sentence) || 0) + 1);
    sentenceTokens += 1;
  }
  let repeatedSentenceOccurrences = 0;
  let distinctRepeatedSentences = 0;
  for (const count of sentenceCounts.values()) {
    if (count < 2) continue;
    repeatedSentenceOccurrences += count;
    distinctRepeatedSentences += 1;
  }
  const uniqueRatio = tokens.length ? new Set(tokens).size / tokens.length : 1;
  const collapsed = tokens.length >= Number(opts.minTokensForRatio || 30) && uniqueRatio <= Number(opts.maxUniqueRatio || 0.45);
  const sentenceCycle = tokens.length >= Number(opts.minTokensForSentenceCycle || 90)
    && repeatedSentenceOccurrences >= Number(opts.minRepeatedSentenceOccurrences || 4)
    && distinctRepeatedSentences >= Number(opts.minDistinctRepeatedSentences || 2)
    && repeatedSentenceOccurrences / Math.max(1, sentenceTokens) >= Number(opts.minSentenceCycleRatio || 0.25);
  const degenerate = (maxRepeats >= Number(opts.maxNgramRepeats || 6) && collapsed) || sentenceCycle;
  return {
    degenerate,
    reason: degenerate ? 'repeated_ngram_vocabulary_collapse' : '',
    sample: degenerate ? top.slice(0, 160) : '',
    repeats: maxRepeats,
    repeatedNgrams,
    repeatedSentenceOccurrences,
    distinctRepeatedSentences,
    uniqueRatio: Number(uniqueRatio.toFixed(3)),
    tokens: tokens.length,
    checkedChars: Math.min(full.length, text.length),
  };
}

/** Incremental adapter fed separately by reasoning and visible output streams. */
export class StreamDegenerationGuard {
  constructor(options = {}) {
    this.options = { ...DEGENERATION_DEFAULTS, ...options };
    this.seen = { reasoning: 0, content: 0, reply: 0 };
    this.lastChecked = { reasoning: 0, content: 0, reply: 0 };
    this.result = null;
  }

  push(channel, fullText) {
    if (this.result) return this.result;
    const key = channel === 'reasoning' ? 'reasoning' : (channel === 'reply' ? 'reply' : 'content');
    const text = String(fullText ?? '');
    const seen = this.seen[key] || 0;
    if (text.length <= seen) return null;
    this.seen[key] = text.length;
    if (text.length - (this.lastChecked[key] || 0) < Number(this.options.checkEveryChars || 48)) return null;
    this.lastChecked[key] = text.length;
    const found = findTextDegeneration(text, this.options);
    if (found.degenerate) this.result = { ...found, channel: key };
    return this.result;
  }
}

export const DEGENERATE_FALLBACK_TEXT = 'Мой ответ пошёл в повтор, поэтому я его остановила. Попробуйте сформулировать запрос иначе или попросите ответить короче.';
export const LENGTH_FALLBACK_TEXT = 'Ответ получился слишком длинным и был остановлен по лимиту. Попросите, пожалуйста, ответить короче или уточните вопрос.';
