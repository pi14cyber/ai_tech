// Result-gate Stop hook: every DSH agent turn must end with a closed result,
// an explicit waiting state, or it is steered back with the exact next command.
// This is the harness-level enforcement of kit/rules/RESULT-GATE.md.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const WAITING = new Set(['waiting_external', 'waiting_repair', 'waiting_user', 'waiting_acceptance']);
const MAX_BLOCKS = 6;
const CLOCK_SKEW_MS = 1500;
const SERVICE_NOTICE_RE = /^(?:Независимый судья (?:принял|вернул)|\[inbox\] |Работа не завершена: result gate|Автоматическая проверка прошла|Ремонт по заявке|Судья вернул needs_owner|# Типовой промт независимого судьи приёмки)/;

function messageText(value) {
  const content = value?.message?.content ?? value?.content;
  if (Array.isArray(content)) return content.filter((b) => b && b.type === 'text').map((b) => String(b.text || '')).join('\n').trim();
  return typeof content === 'string' ? content.trim() : '';
}

function isServiceNotice(value, sourceKind = '', sourceForm = '') {
  if (sourceKind === 'plugin:result-gate-service' && sourceForm === 'result_gate_acceptance') return true;
  if (sourceKind && sourceKind !== 'user') return true;
  // Совместимость до перезагрузки DSH: шина до этой правки всегда ставила source.kind=user.
  return SERVICE_NOTICE_RE.test(messageText(value));
}

export function gatePath(root, sessionId) {
  return path.join(path.resolve(root), 'hub', '.state', 'result-gate', 'gates', `${String(sessionId)}.json`);
}

export function readGate(root, sessionId) {
  try { return JSON.parse(fs.readFileSync(gatePath(root, sessionId), 'utf8')); } catch { return null; }
}

function ts(value) { const n = Date.parse(value || ''); return Number.isFinite(n) ? n : 0; }

/** Decide whether a turn may close. `turnStartAt` is epoch ms when this turn began. */
export function decideGate(gate, turnStartAt, now = Date.now(), origin = 'human') {
  if (!gate) return origin === 'service_notice'
    ? { allow: true, state: 'service-notice', reason: 'non-human service notice does not require a new gate' }
    : { allow: false, state: 'missing', reason: 'no gate for this session' };
  const st = String(gate.status || '');
  if (WAITING.has(st)) return { allow: true, state: st, reason: 'explicit waiting state' };
  if (st === 'done' || st === 'cancelled') {
    // A result closed before this turn belongs to a previous task. A new user
    // request needs a new contract rather than inheriting an old done mark.
    if (ts(gate.updatedAt || gate.createdAt) + CLOCK_SKEW_MS >= turnStartAt) return { allow: true, state: st, reason: 'fresh ' + st };
    if (origin === 'service_notice') return { allow: true, state: st, reason: 'service notice after ' + st + ' — not a new task' };
    return { allow: false, state: st, reason: 'stale ' + st + ' from previous task' };
  }
  if (st === 'active' || st === 'verified') return { allow: false, state: st, reason: 'gate is not closed (' + st + ')' };
  return { allow: false, state: st || 'unknown', reason: 'unknown gate status' };
}

function command(root) { return `python -X utf8 "${path.join(root, 'kit', 'checks', 'tests', 'result_gate.py')}"`; }

export function gateSteerMessage(root, sessionId, gate, reason) {
  const cmd = command(root);
  const sid = `--сессия ${sessionId}`;
  const header = '⛔ DSH-ХУК ВОРОТ РЕЗУЛЬТАТА: этот ход нельзя завершить без закрытого конкретного результата.';
  if (!gate || reason.startsWith('no gate')) {
    return [
      header,
      'Ворот результата для этой сессии ещё нет. Не заканчивай работу без них.',
      `Сейчас выполни: ${cmd} открыть ${sid} --цель "…" --результат "…" --проверка "команда, которая реально проверяет результат"`,
      'Если это служебная или конспективная проверка и её провал не означает дефект продукта — добавь --без-автозаявки, иначе ошибка проверки создаст заявку ремонтнику.',
      'Если нужен внешний ответ — добавь --внешний <req_ID>; если нужно решение человека — жди владельца командой ждать-владельца. Затем выполни работу, запусти проверку и закрой ворота итогом.',
      'Только после этого завершай ход.',
    ].join('\n');
  }
  if (reason.startsWith('stale ')) {
    return [
      header,
      `Ворота от предыдущей задачи уже закрыты (${gate.status} слишком старые для текущего запроса). Для нового запроса нужны новые ворота.`,
      `Сейчас выполни: ${cmd} открыть ${sid} --цель "…" --результат "…" --проверка "команда проверки"`,
      'Для служебной/конспективной проверки добавь --без-автозаявки, чтобы не создавать ложную заявку ремонтнику.',
      'Если нужен внешний ответ — --внешний <req_ID>; если нужен человек — ждать-владельца. Затем выполни работу, проверь и заверши ворота итогом.',
    ].join('\n');
  }
  if (gate.status === 'verified') {
    return [
      header,
      'Ворота уже verified: проверка прошла. Закрой их итогом:',
      `${cmd} завершить ${sid} --итог "конкретный результат, который получен и проверен"`,
      'Не заканчивай ход, пока итог не записан.',
    ].join('\n');
  }
  if (gate.status === 'active') {
    const waiting = gate.waiting && gate.waiting.kind === 'external' ? `Если ждёшь внешний ответ ${gate.waiting.requestId || ''}, не выдумывай его; жди. ` : '';
    return [
      header,
      'Ворота открыты, но результат ещё не проверен и не закрыт.',
      `Выполни проверку: ${cmd} проверить ${sid}`,
      `Если она прошла — ${cmd} завершить ${sid} --итог "конкретный результат"`,
      'Если проверка упала — оформи или дождись заявки ремонта; если провал вызван твоей служебной проверкой, а не дефектом, в следующих воротах используй --без-автозаявки. Если нужен внешний ответ — оформи --внешний <req_ID> и жди; если решение человека — ждать-владельца.',
      waiting + 'Не заканчивай ход, пока ворота не verified/done, не waiting_external/waiting_repair или waiting_user.',
    ].join('\n');
  }
  return [
    header,
    `Ворота в состоянии ${gate.status || 'unknown'}. Открой новые ворота (${cmd} открыть ${sid} --цель "…" --результат "…" --проверка "…") или заверши текущие по правилам kit/rules/RESULT-GATE.md.`,
    'Без проверенного результата или явного ожидания ход завершать нельзя.',
  ].join('\n');
}

export function steerInput(text) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    // DSH format v4 требует producer-owned source kind и отклоняет
    // устаревшую обёртку {kind:'plugin', plugin:...}. Авторский kind плагина —
    // 'plugin:<имя>'; именно так v3-обёртка мигрирует в v4.
    source: { kind: 'plugin:dsh-harness-wave1', form: 'result-gate-stop' },
  };
}

export function createGateEnforcer({ root, log = () => {}, now = () => Date.now(), steer = null } = {}) {
  const main = path.resolve(root);
  const turnStarts = new Map();
  const blocks = new Map();
  const turnOrigins = new Map();
  const startedAt = now();
  const audit = (event, data = {}) => {
    try {
      const dir = path.join(main, 'hub', '.state', 'result-gate');
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(path.join(dir, 'enforcer.jsonl'), JSON.stringify({ at: new Date(now()).toISOString(), event, ...data }) + '\n', 'utf8');
    } catch { /* audit must never break a turn */ }
  };
  const onSessionEvent = (session, event) => {
    if (!session || !event) return;
    const sid = String(session.id || '');
    if (!sid) return;
    if (event.type === 'turn/start') {
      turnStarts.set(sid, now());
      blocks.delete(sid);
      turnOrigins.set(sid, { origin: 'human', sourceKind: 'user' });
      audit('turn_start', { sessionId: sid, turn: event.data?.turn ?? null });
    } else if (event.type === 'user/message') {
      const msg = event.data?.message ?? event.data ?? {};
      const sourceKind = String(msg?.source?.kind || 'user');
      const sourceForm = String(msg?.source?.form || '');
      const service = isServiceNotice(msg, sourceKind, sourceForm);
      turnOrigins.set(sid, { origin: service ? 'service_notice' : 'human', sourceKind });
    } else if (event.type === 'agent/inbox/spliced') {
      const inserted = Array.isArray(event.data?.inserted) ? event.data.inserted : [];
      if (inserted.some((m) => isServiceNotice(m, String(m?.source?.kind || ''), String(m?.source?.form || '')))) {
        const cur = turnOrigins.get(sid) || { origin: 'human', sourceKind: 'user' };
        turnOrigins.set(sid, { ...cur, origin: 'service_notice' });
      }
    }
  };
  const onTurnStopping = async (payload = {}) => {
    const agent = payload?.agent;
    const sid = String(agent?.id || '');
    if (!sid || typeof agent.steer !== 'function') return;
    const turnStartAt = turnStarts.get(sid) ?? startedAt;
    const gate = readGate(main, sid);
    const origin = turnOrigins.get(sid)?.origin || 'human';
    const verdict = decideGate(gate, turnStartAt, now(), origin);
    if (verdict.allow) {
      audit('allowed', { sessionId: sid, turn: payload.turn ?? null, gateStatus: verdict.state, reason: verdict.reason });
      return;
    }
    const count = (blocks.get(sid) || 0) + 1;
    blocks.set(sid, count);
    if (count > MAX_BLOCKS) {
      audit('block_limit', { sessionId: sid, turn: payload.turn ?? null, gateStatus: verdict.state, reason: verdict.reason, blocks: count });
      log(`dsh-harness-wave1: result gate block limit reached session=${sid}`);
      // Do not let a model that ignores six explicit steers finish normally.
      // Failing the turn is visible and can be retried after opening the gate.
      throw new Error('DSH result gate: ход не завершён — после 6 напоминаний ворота результата так и не открыты. Открой ворота и повтори.');
    }
    const text = gateSteerMessage(main, sid, gate, verdict.reason);
    try {
      if (steer) await steer(agent, text, payload);
      else agent.steer(steerInput(text));
      audit('blocked', { sessionId: sid, turn: payload.turn ?? null, gateStatus: verdict.state, reason: verdict.reason, blocks: count });
      log(`dsh-harness-wave1: result gate steered session=${sid} status=${verdict.state} reason=${verdict.reason} (#${count})`);
    } catch (e) {
      audit('steer_error', { sessionId: sid, error: String(e?.message || e) });
      log(`dsh-harness-wave1: result gate steer error ` + (e?.message || e));
    }
  };
  return { main, onSessionEvent, onTurnStopping, turnStarts, blocks, audit };
}

export function registerResultGate(ctx, { root, log } = {}) {
  const sessionController = typeof ctx.get === 'function' ? ctx.get('sessionController') : undefined;
  const steer = sessionController && typeof sessionController.prompt === 'function'
    ? async (agent, text, payload) => {
      await sessionController.prompt({
        requestId: randomUUID(),
        sessionId: agent.id,
        mode: 'steer',
        content: [{ type: 'text', text }],
      }, payload?.signal || new AbortController().signal);
    }
    : null;
  const enforcer = createGateEnforcer({ root, log, steer });
  ctx.on('session/event', (session, event) => enforcer.onSessionEvent(session, event));
  ctx.on('agent/turn-stopping', async (payload) => { await enforcer.onTurnStopping(payload); });
  log?.(`dsh-harness-wave1: result gate hook on root=${enforcer.main}`);
  return enforcer;
}
