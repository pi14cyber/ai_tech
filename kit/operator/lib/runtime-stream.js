/**
 * Pure streaming transport layer for the voice operator. Kept free of DSH
 * imports so the real SSE parser can be exercised against a local HTTP server
 * in deterministic fault-injection tests.
 */
import { StreamDegenerationGuard } from './runtime-guards.js';

export function cleanReplyText(text) {
  return String(text ?? '')
    .replace(/[\u3000-\u9fff\uff00-\uffef]+/g, ' ')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, ' ')
    .replace(/[*_`#~|>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractPartialJsonStringField(raw, field) {
  const key = `"${field}"`;
  const at = String(raw || '').indexOf(key);
  if (at < 0) return null;
  let i = at + key.length;
  const text = String(raw || '');
  while (i < text.length && /\s/.test(text[i])) i += 1;
  if (text[i] !== ':') return null;
  i += 1;
  while (i < text.length && /\s/.test(text[i])) i += 1;
  if (text[i] !== '"') return null;
  i += 1;
  let out = '';
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') return out;
    if (ch === '\\') {
      if (i + 1 >= text.length) break;
      const esc = text[i + 1];
      if (esc === 'n') { out += '\n'; i += 2; continue; }
      if (esc === 't') { out += '\t'; i += 2; continue; }
      if (esc === 'r') { out += '\r'; i += 2; continue; }
      if (esc === '"') { out += '"'; i += 2; continue; }
      if (esc === '\\') { out += '\\'; i += 2; continue; }
      if (esc === '/') { out += '/'; i += 2; continue; }
      if (esc === 'u') {
        if (i + 5 >= text.length) break;
        const hex = text.slice(i + 2, i + 6);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) break;
        out += String.fromCharCode(parseInt(hex, 16));
        i += 6;
        continue;
      }
      out += esc;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

export async function parseOperatorSseResponse(response, onReplySentence, onReplyPartial, options = {}) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const abortSignal = options.signal || null;
  const throwIfAborted = () => {
    if (!abortSignal?.aborted) return;
    const error = new Error('The operation was aborted');
    error.name = 'AbortError';
    throw error;
  };
  const generationGuard = options.degenerationGuard instanceof StreamDegenerationGuard
    ? options.degenerationGuard
    : new StreamDegenerationGuard(options.streamGuardOptions || {});
  let buffer = '';
  let content = '';
  let reasoningChars = 0;
  let reasoningText = '';
  let finishReason = '';
  let usage = null;
  const toolMap = new Map();
  const textStates = {
    reply: { raw: '', consumed: 0 },
    content: { raw: '', consumed: 0 },
  };
  let progressKind = '';
  const emitTextProgress = (kind, fullText) => {
    throwIfAborted();
    const state = textStates[kind];
    const text = String(fullText || '');
    if (!text || text.length <= state.raw.length) return;
    state.raw = text;
    // Guard even when there are no UI callbacks (warmup / headless call).
    if (generationGuard.push(kind, text)) return;
    if (!onReplySentence && !onReplyPartial) return;
    // Some local models stream both `content` and a `reply` tool call for the
    // same answer. Use only the first channel that produces text so speech
    // and display never duplicate or interleave two paraphrases.
    if (!progressKind) progressKind = kind;
    if (kind !== progressKind) return;
    if (onReplyPartial) { try { onReplyPartial(text, kind); } catch { /* ignore */ } }
    if (!onReplySentence) return;
    // Emit spoken/displayed phrases progressively as the agent streams:
    // sentence ends, meaningful clause boundaries, or a soft word boundary
    // for long unpunctuated chunks.
    while (true) {
      let pos = state.consumed;
      while (pos < state.raw.length && /\s/.test(state.raw[pos])) pos += 1;
      if (pos >= state.raw.length) { state.consumed = pos; break; }
      const rest = state.raw.slice(pos);
      let end = -1;
      const sentMatch = /[.!?…](?:\s+|$)/.exec(rest);
      if (sentMatch) {
        const sEnd = sentMatch.index + sentMatch[0].length;
        if (sEnd <= 140) end = sEnd;
      }
      if (end < 0 || end > 120) {
        const clauseRe = /[,;:—–](?=\s)/g;
        let clauseMatch;
        while ((clauseMatch = clauseRe.exec(rest)) !== null) {
          const cEnd = clauseMatch.index + 1;
          if (cEnd < 22) continue;
          if (cEnd <= 110 && (end < 0 || cEnd < end)) end = cEnd;
          break;
        }
      }
      if (end < 0 && rest.length >= 90) {
        const slice = rest.slice(0, 90);
        const space = slice.lastIndexOf(' ');
        if (space >= 24) end = space;
      }
      if (end <= 0) break;
      const segment = rest.slice(0, end).trim();
      state.consumed = pos + end;
      const cleaned = cleanReplyText(segment);
      if (!cleaned) continue;
      try { onReplySentence(cleaned, kind); } catch { /* ignore */ }
    }
  };
  const handleDelta = (delta) => {
    if (!delta) return;
    if (typeof delta.content === 'string' && delta.content) {
      content += delta.content;
      emitTextProgress('content', content);
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const index = Number.isInteger(tc.index) ? tc.index : 0;
        let entry = toolMap.get(index);
        if (!entry) {
          entry = { id: '', type: 'function', function: { name: '', arguments: '' } };
          toolMap.set(index, entry);
        }
        if (tc.id) entry.id = String(tc.id);
        if (tc.function?.name) entry.function.name += String(tc.function.name);
        if (typeof tc.function?.arguments === 'string') {
          entry.function.arguments += tc.function.arguments;
          if (entry.function.name === 'reply' || String(tc.function?.name || '') === 'reply') {
            const replyText = extractPartialJsonStringField(entry.function.arguments, 'text');
            if (replyText !== null) emitTextProgress('reply', replyText);
          }
        }
      }
    }
  };
  const handleLine = (line) => {
    if (!line || !line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') return;
    try {
      const parsed = JSON.parse(data);
      throwIfAborted();
      if (parsed?.usage && typeof parsed.usage === 'object') usage = parsed.usage;
      const choice = parsed?.choices?.[0];
      if (choice?.finish_reason) finishReason = String(choice.finish_reason);
      const reasoningDelta = typeof choice?.delta?.reasoning_content === 'string'
        ? choice.delta.reasoning_content
        : (typeof choice?.message?.reasoning_content === 'string' ? choice.message.reasoning_content : '');
      if (reasoningDelta) {
        reasoningChars += reasoningDelta.length;
        reasoningText += reasoningDelta;
        // Hidden reasoning is not spoken, but a loop inside it still wastes
        // the GPU slot and ends in finish_reason=length without useful text.
        generationGuard.push('reasoning', reasoningText);
      }
      if (choice?.delta) handleDelta(choice.delta);
      else if (choice?.message) handleDelta(choice.message);
    } catch { /* ignore malformed SSE line */ }
  };
  let stoppedByGuard = false;
  try {
    while (true) {
      throwIfAborted();
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        handleLine(line);
        throwIfAborted();
        if (generationGuard.result) { stoppedByGuard = true; break; }
      }
      if (stoppedByGuard) break;
    }
    if (!stoppedByGuard) {
      buffer += decoder.decode();
      if (buffer.trim()) handleLine(buffer.trim());
    }
  } finally {
    try { await reader.cancel(); } catch { /* ignore */ }
  }
  const toolCalls = [...toolMap.entries()].sort((a, b) => a[0] - b[0]).map(([, entry]) => entry)
    .filter((entry) => entry.function.name || entry.function.arguments);
  return {
    content, tool_calls: toolCalls, reasoningChars, reasoningText, finishReason, streamKind: progressKind, usage,
    degeneration: generationGuard.result || null,
  };
}
