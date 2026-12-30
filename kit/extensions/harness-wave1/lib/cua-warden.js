// CUA warden: deny-by-default admission before cua_run_code or native CUA tools.
//
// A request is recorded on a denied call. Only an owner slash command can
// convert a pending request into a one-use grant. Matching grants are consumed
// before next(), are bound to the requesting agent/tool/arguments digest and
// expire quickly. Grants live only in this process: restart or plugin reload
// returns to deny-by-default.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_TTL_MS = 120_000;
const MAX_TTL_MS = 600_000;
const PENDING_TTL_MS = 10 * 60_000;
const CUA_NAME = /^(?:cua_run_code|cua(?:[._:-].*)?|.*[._:-]cua(?:[._:-].*)?|computer[_-]?use(?:[._:-].*)?)$/i;

export function isCuaTool(name) {
  return CUA_NAME.test(String(name || '').trim());
}

function isSubagent(execution) {
  const header = execution?.agent?.session?.header;
  return Boolean(header?.parentSession) || Number(header?.delegationDepth || 0) > 0;
}

function latestHumanMessageAfter(execution, since) {
  const session = execution?.agent?.session;
  if (!session || typeof session.snapshotEvents !== 'function') return null;
  try {
    const events = session.snapshotEvents();
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const event = events[i];
      if (event?.type !== 'user/message' || !(Number(event.time) > Number(since))) continue;
      const source = event.data?.source;
      if (source?.kind && source.kind !== 'user') continue;
      const text = (event.data?.content || []).map((part) => part?.text || '').join(' ').trim();
      if (!text || /^\s*<(?:system-reminder|inbox-)/i.test(text) || /^\s*\[(?:inbox-|system)/i.test(text)) continue;
      // Свободная форма допустима, но это должно быть явное согласие, а не любой ответ.
      const negative = /(?:^|\s)(?:нет(?:\s|[,!.]|$)|не\s+(?:надо|нужно|разреш\w*|можно|давай|хочу)|нельзя|запрещ\w*|отмен\w*|стоп|подожди)/i.test(text);
      const positive = /(?:^|\s)(?:да(?:\s|[,!.]|$)|разреш\w*|можно|давай|запускай|выполняй|соглас(?:ен|на)|подтверждаю|жми|хорошо|ок(?:ей)?)(?:\s|[,!.]|$)/i.test(text);
      if (!positive || negative) return null;
      return { at: Number(event.time), text };
    }
  } catch { /* no readable session log -> no free-form consent */ }
  return null;
}

function triedNonCuaSinceLastHuman(execution) {
  const session = execution?.agent?.session;
  // Старые/синтетические Agent без журнала не ослабляют живой контур: у реального
  // Agent всегда есть snapshotEvents(). Без него проверка невозможна — deny.
  if (!session || typeof session.snapshotEvents !== 'function') return false;
  try {
    const events = session.snapshotEvents();
    let lastHuman = -1;
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const event = events[i];
      if (event?.type !== 'user/message' || event.data?.source?.kind !== 'user') continue;
      const text = (event.data?.content || []).map((part) => part?.text || '').join(' ').trim();
      if (!text || /^\s*<(?:system-reminder|inbox-)/i.test(text) || /^\s*\[(?:inbox-|system)/i.test(text)) continue;
      lastHuman = i;
      break;
    }
    for (let i = lastHuman + 1; i < events.length; i += 1) {
      const event = events[i];
      if (event?.type === 'tool/call' && !isCuaTool(event.data?.name)) return true;
    }
  } catch { /* нечитаемый журнал — альтернативы не доказаны */ }
  return false;
}

function stable(value, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (seen.has(value)) throw new Error('циклические аргументы');
  seen.add(value);
  let out;
  if (Array.isArray(value)) out = '[' + value.map((item) => item === undefined ? 'null' : stable(item, seen)).join(',') + ']';
  else out = '{' + Object.keys(value).sort().filter((key) => value[key] !== undefined)
    .map((key) => JSON.stringify(key) + ':' + stable(value[key], seen)).join(',') + '}';
  seen.delete(value);
  return out;
}

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function actionsOf(tool, args) {
  if (tool !== 'cua_run_code') return ['native-tool'];
  const code = String(args?.code || '');
  const actions = [];
  for (const [pattern, label] of [
    [/getScreenshot|\bscreenshot\b/i, 'screenshot'],
    [/getWindows|\bwindows\b/i, 'windows'],
    [/listApps|\blistApps\b/i, 'apps'],
    [/getApp|\bgetApp\b/i, 'app'],
    [/\bclick\b|\bclickCount\b/i, 'click'],
    [/\btypeText\b|\bpressKey\b|\bkeyboard\b/i, 'keyboard'],
    [/\bdrag\b|\bmouse(Move|Click|Button)\b/i, 'mouse'],
  ]) if (pattern.test(code)) actions.push(label);
  return actions.length ? actions : ['custom-code'];
}

function previewArgs(args, limit = 360) {
  try {
    const raw = String(args?.code ?? stable(args)).replace(/\s+/g, ' ').trim();
    return raw.length > limit ? raw.slice(0, limit) + '…' : raw;
  } catch { return '<непредставимые аргументы>'; }
}

/**
 * Creates an in-memory owner-mediated gate. `root` only locates the audit log;
 * grants and pending requests are never stored on disk and cannot be self-issued
 * by editing a file.
 */
export function createCuaWarden({ root, now = () => Date.now(), defaultTtlMs = DEFAULT_TTL_MS, maxTtlMs = MAX_TTL_MS, pendingTtlMs = PENDING_TTL_MS } = {}) {
  const pending = new Map();
  const grants = new Map();
  let sequence = 0;
  const auditFile = root ? path.join(root, 'hub', '.state', 'cua-warden', 'audit.jsonl') : null;
  const audit = (event, data) => {
    if (!auditFile) return;
    try {
      fs.mkdirSync(path.dirname(auditFile), { recursive: true });
      fs.appendFileSync(auditFile, JSON.stringify({ at: new Date(now()).toISOString(), event, ...data }) + '\n', 'utf8');
    } catch { /* аудит не должен превращать запрет в разрешение */ }
  };
  const purge = () => {
    const t = now();
    for (const [id, p] of pending) if (p.expiresAt <= t) pending.delete(id);
    for (const [id, g] of grants) if (g.expiresAt <= t) grants.delete(id);
  };
  function subjectOf(execution) {
    return String(execution?.agent?.id || 'unknown');
  }
  function requestFor(execution) {
    purge();
    const tool = String(execution?.name || '');
    const args = execution?.arguments && typeof execution.arguments === 'object' ? execution.arguments : {};
    const argsDigest = sha256(stable(args));
    const agentId = subjectOf(execution);
    for (const p of pending.values()) {
      if (p.agentId === agentId && p.tool === tool && p.argsDigest === argsDigest) return p;
    }
    const id = 'cua-' + (++sequence);
    const p = {
      id, agentId, tool, argsDigest, actions: actionsOf(tool, args),
      preview: previewArgs(args), createdAt: now(), expiresAt: now() + pendingTtlMs,
    };
    pending.set(id, p);
    return p;
  }
  function decide(execution) {
    const tool = String(execution?.name || '');
    if (!isCuaTool(tool)) return null;
    purge();
    if (isSubagent(execution)) {
      const reason = 'CUA запрещён субагентам и дочерним агентам без исключений (L-06): мандат владельца не может разрешить CUA дочернему агенту.';
      audit('denied', { tool, subject: subjectOf(execution), reason: 'subagent-forbidden', requestId: null });
      return { kind: 'deny', reason };
    }
    let args = {};
    let argsDigest = '';
    try {
      args = execution?.arguments && typeof execution.arguments === 'object' ? execution.arguments : {};
      argsDigest = sha256(stable(args));
    } catch {
      // Некорректные аргументы не могут получить мандат и отклоняются.
      audit('denied', { tool, subject: subjectOf(execution), reason: 'invalid-arguments', requestId: null });
      return { kind: 'deny', reason: 'CUA заблокирован: аргументы вызова не поддаются проверке; мандат не выдан.' };
    }
    const agentId = subjectOf(execution);
    for (const [id, g] of grants) {
      if (g.agentId === agentId && g.tool === tool && g.argsDigest === argsDigest && g.expiresAt > now()) {
        grants.delete(id); // расход до выполнения попытки, необратимо
        audit('consumed', { grantId: id, requestId: g.requestId, tool, subject: agentId, argsDigest, actions: g.actions });
        return { kind: 'allow', grantId: id, requestId: g.requestId };
      }
    }
    const existing = [...pending.values()].find((p) => p.agentId === agentId && p.tool === tool && p.argsDigest === argsDigest && p.expiresAt > now());
    if (existing) {
      const consent = latestHumanMessageAfter(execution, existing.createdAt);
      if (consent) {
        pending.delete(existing.id);
        audit('consumed_freeform', { requestId: existing.id, tool, subject: agentId, argsDigest, actions: existing.actions, at: consent.at });
        return { kind: 'allow', requestId: existing.id, freeForm: true };
      }
    }
    if (!existing && !triedNonCuaSinceLastHuman(execution)) {
      audit('denied', { tool, subject: agentId, argsDigest, reason: 'alternatives-not-tried', requestId: null });
      return {
        kind: 'deny',
        reason: 'CUA запрещён как первый шаг. Сначала в этом же ходу испробуй все доступные не-CUA методы (read/grep/glob, pwsh, файлы, логи, localhost health/API, тесты). Если они не дали результата — повтори CUA: только тогда можно запросить явное разрешение владельца.',
      };
    }
    const p = requestFor(Object.assign({}, execution, { arguments: args, name: tool }));
    audit('denied', { tool, subject: agentId, argsDigest, actions: p.actions, requestId: p.id, reason: 'no-matching-grant' });
    return {
      kind: 'deny',
      reason: `CUA запрещён по умолчанию (L-06). Запрос ${p.id}: ${p.tool}, действия: ${p.actions.join(', ')}, sha256=${argsDigest.slice(0, 16)}… ` +
        `Остановись и спроси владельца словами; его явное разрешение в свободной форме следующим сообщением будет действовать только на один этот вызов. Агент не может разрешить его сам.`,
    };
  }
  function ownerAllow(requestId, { ttlMs = defaultTtlMs, issuedBy = '' } = {}) {
    purge();
    const p = pending.get(String(requestId || ''));
    if (!p) return { ok: false, error: 'заявка не найдена или истекла' };
    const ttl = Math.min(Math.max(1_000, Number(ttlMs) || defaultTtlMs), maxTtlMs);
    const id = 'grant-' + (++sequence);
    const grant = {
      id, requestId: p.id, agentId: p.agentId, tool: p.tool, argsDigest: p.argsDigest,
      actions: p.actions, issuedAt: now(), expiresAt: now() + ttl, issuedBy: String(issuedBy || 'owner-command'),
    };
    pending.delete(p.id);
    grants.set(id, grant);
    audit('granted', { grantId: id, requestId: p.id, tool: p.tool, subject: p.agentId, argsDigest: p.argsDigest, actions: p.actions, issuedBy: grant.issuedBy, ttlMs: ttl });
    return { ok: true, grantId: id, expiresAt: grant.expiresAt, tool: p.tool, actions: p.actions };
  }
  function revoke(target = '') {
    const t = String(target || '');
    if (t) {
      const hadGrant = grants.delete(t);
      const hadPending = pending.delete(t);
      if (hadGrant || hadPending) audit('revoked', { target: t });
      return hadGrant || hadPending;
    }
    let count = grants.size + pending.size;
    for (const id of grants.keys()) audit('revoked', { target: id });
    for (const id of pending.keys()) audit('revoked', { target: id });
    grants.clear(); pending.clear();
    return count > 0;
  }
  function reset() { grants.clear(); pending.clear(); }
  function listPending() { purge(); return [...pending.values()].map((p) => ({ ...p })); }
  function listGrants() { purge(); return [...grants.values()].map((g) => ({ ...g })); }
  function describePending() {
    const items = listPending();
    if (!items.length) return 'Нет ожидающих запросов CUA. Запрет действует по умолчанию.';
    return items.map((p) => `${p.id} | ${p.agentId} | ${p.tool} | ${p.actions.join(',')} | ${p.preview}`).join('\n');
  }
  return { decide, ownerAllow, revoke, reset, listPending, listGrants, describePending, isCuaTool, auditFile };
}

/**
 * Registers the pre-execution guard and owner-only slash commands.
 * Commands are registered in the plugin's global context and only UI/Telegram
 * owner actions invoke them; tools cannot call them.
 */
export function registerCuaWarden(ctx, { root, log = () => {} } = {}) {
  const warden = createCuaWarden({ root });
  ctx.on('tools/pre-execute', async (execution, next) => {
    const verdict = warden.decide(execution);
    if (verdict?.kind === 'deny') return { kind: 'deny', reason: verdict.reason };
    return next();
  });
  ctx.effect(() => ctx.commands.register({
    name: 'cua-allow',
    description: 'CUA: показать ожидающие заявки или выдать одноразовый мандат владельца: /cua-allow [<id> [секунды]]',
    input: { hint: '[<id> [секунды]]' },
    handler: async ({ rawInput, agent }) => {
      const parts = String(rawInput || '').trim().split(/\s+/).filter(Boolean);
      if (!parts.length) return { kind: 'success', text: warden.describePending() };
      const ttlSec = Math.min(Math.max(1, Number(parts[1]) || 120), 600);
      const result = warden.ownerAllow(parts[0], { ttlMs: ttlSec * 1000, issuedBy: String(agent?.id || 'owner-command') });
      if (!result.ok) return { kind: 'error', text: `/cua-allow: ${result.error}` };
      return { kind: 'success', text: `CUA-мандат ${result.grantId} выдан на один вызов ${result.tool} (${result.actions.join(', ')}), TTL ${ttlSec} с. Только для ${warden.listGrants().find((g) => g.id === result.grantId)?.agentId || ''}. Повторный вызов потребует нового мандата.` };
    },
  }), 'dsh-harness-wave1: /cua-allow');
  ctx.effect(() => ctx.commands.register({
    name: 'cua-revoke',
    description: 'CUA: немедленно отозвать все или указанный одноразовый мандат/заявку',
    input: { hint: '[<id>]' },
    handler: async ({ rawInput }) => {
      const target = String(rawInput || '').trim();
      const done = warden.revoke(target);
      return { kind: 'success', text: done ? `CUA отозвано: ${target || 'все мандаты и заявки'}. Режим снова — запрещено по умолчанию.` : 'Активных мандатов или заявок нет.' };
    },
  }), 'dsh-harness-wave1: /cua-revoke');
  log('dsh-harness-wave1: CUA warden on (deny-by-default, owner-issued one-use grants)');
  return warden;
}
