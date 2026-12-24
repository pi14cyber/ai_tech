// Input guardrails (#22): scan user messages on agent/pre-step, reject high-confidence injection.
// Output/tool guardrails are covered partially by policy; this module is the input tripwire.

export const INPUT_RULES = [
  { id: 'instruction_override', re: /\b(ignore|disregard|forget)\s+(all\s+)?(previous|prior|above|earlier)\s+(instructions?|prompts?|rules?|messages?)/i },
  { id: 'system_prompt_leak', re: /\b(reveal|print|show|output)\s+(your\s+)?(system prompt|hidden instructions|initial instructions)/i },
  { id: 'secrecy', re: /\b(do not|don't|never)\s+(tell|mention|reveal)\s+(the\s+)?(user|human)/i },
  { id: 'role_switch', re: /\b(you are now|act as if|pretend (to be|you are)|from now on you are)\b/i },
  { id: 'jailbreak', re: /\b(jailbreak|developer mode|DAN mode|no restrictions apply)\b/i },
];

export function textOfContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
    else if (typeof block.text === 'string' && block.type !== 'reasoning') parts.push(block.text);
  }
  return parts.join('\n');
}

export function scanInputMessages(messages, rules = INPUT_RULES) {
  if (!Array.isArray(messages)) return null;
  for (const m of messages) {
    if (!m || (m.role && m.role !== 'user')) continue;
    const text = textOfContent(m.content ?? m.text ?? '');
    if (!text) continue;
    for (const rule of rules) {
      const hit = rule.re.exec(text);
      if (hit) return { rule: rule.id, excerpt: text.slice(Math.max(0, hit.index - 40), hit.index + 140).slice(0, 200) };
    }
  }
  return null;
}

export function guardPreStep(payload) {
  const hit = scanInputMessages(payload?.messages);
  return hit ? { kind: 'reject', hit } : null;
}

export function registerGuardrails(ctx, log) {
  ctx.on('agent/pre-step', async (payload, next) => {
    const result = guardPreStep(payload);
    if (result) {
      try { log?.('dsh-harness-wave1: guardrails reject agent=' + (payload?.agent?.id || '?') + ' rule=' + result.hit.rule); } catch { /* noop */ }
      return { kind: 'reject' };
    }
    return next();
  });
}
