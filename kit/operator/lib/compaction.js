/**
 * Учёт активного сжатия контекста DSH по durable-событиям сессии.
 * Ручной /compact выполняется как maintenance: agent.status в это время idle,
 * поэтому компактирование нельзя надёжно определить по running/pendingInteraction.
 */

export const COMPACTION_LABEL = 'Компактирование…';

/** Применить одно событие сессии к карте активных компактирований. */
export function applyCompactionEvent(active, sessionId, event, now = Date.now()) {
  if (!(active instanceof Map)) return false;
  const sid = String(sessionId || '').trim();
  const type = String(event?.type || '');
  if (!sid) return false;
  if (type === 'compaction/start') {
    const data = event.data && typeof event.data === 'object' ? event.data : {};
    active.set(sid, {
      id: String(data.compactionId ?? data.id ?? ''),
      turn: data.turn === null || data.turn === undefined ? null : Number(data.turn),
      sourceCommandId: String(data.sourceCommandId ?? ''),
      startedAt: Number(now) || 0,
    });
    return true;
  }
  if (type === 'compaction/end') {
    const current = active.get(sid);
    if (!current) return false;
    const id = String(event.data?.compactionId ?? event.data?.id ?? '');
    // Запоздавший end от предыдущей транзакции не должен снимать новый старт.
    if (current.id && id && current.id !== id) return false;
    return active.delete(sid);
  }
  // Страховки от незакрытого start при сбое записи end: операция уже
  // завершилась, если закончился её ход (автосжатие) или её же команда (/compact).
  const current = active.get(sid);
  if (!current) return false;
  if (type === 'turn/end' && current.turn !== null) {
    const endedTurn = event.data?.turn;
    if (endedTurn === undefined || endedTurn === null || Number(endedTurn) === current.turn) return active.delete(sid);
    return false;
  }
  if (type === 'command/done' && current.sourceCommandId) {
    const commandId = String(event.data?.commandId ?? '');
    if (commandId && commandId === current.sourceCommandId) return active.delete(sid);
    return false;
  }
  // Незавершённые компактирования из унаследованного журнала истекли на end-seed.
  if (type === 'session/end-seed') return active.delete(sid);
  return false;
}

/** Идентификаторы сессий, которые сейчас компактят контекст. */
export function compactionSessionIds(active) {
  if (!(active instanceof Map)) return [];
  return [...active.keys()].map(String).filter(Boolean);
}

/** Готовое к отправке в HUD описание присутствия компактирования. */
export function compactionPresence(active) {
  const sessionIds = compactionSessionIds(active);
  return sessionIds.length ? { label: COMPACTION_LABEL, sessionIds } : null;
}

/** Снимок для native-status.json: heartbeat делает его пригодным для контроля рестарта. */
export function serializeCompactions(active) {
  const out = {};
  if (!(active instanceof Map)) return out;
  for (const [sid, info] of active) {
    if (!sid) continue;
    out[String(sid)] = {
      id: String(info?.id ?? ''),
      turn: info?.turn === null || info?.turn === undefined || !Number.isFinite(Number(info.turn)) ? null : Number(info.turn),
      startedAt: Number(info?.startedAt) || 0,
    };
  }
  return out;
}
