// Уведомление о штатной заявке на перезагрузку DSH после бездействия.
// Единый формат и durable-отметка об отправке: любой watcher/инструмент может
// вызвать announceRestartRequest, и один и тот же id/сессия не уйдут дважды.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_RESTART_NOTICE_STATE = path.join(os.homedir(), '.dsh', 'voice-operator', 'restart-request-notified.json');

export function formatRestartRequestNotice(info = {}) {
  const sid = String(info.sessionId || '').trim();
  const title = String(info.title || '').trim();
  const who = sid ? `сессия ${sid}${title ? ` «${title}»` : ''}` : 'сессия';
  const action = info.joined
    ? 'присоединилась к ожидающему запросу на перезагрузку по бездействию'
    : 'установила запрос на перезагрузку по бездействию';
  const lines = [`♻️ DSH: ${who} ${action}.`];
  if (info.queueCount !== undefined) lines.push(`Очередь сессии: ${info.queueCount} сообщ.; тишина: ${info.quietMinutes ?? 0} мин.`);
  if (info.reason) lines.push(`Причина: ${String(info.reason).slice(0, 300)}`);
  if (info.requestId) lines.push(`Заявка: ${info.requestId}. Перезапуск произойдёт только после подтверждённого бездействия.`);
  return lines.join('\n');
}

/** Отправить одно уведомление на заявку и на каждого follower-а; состояние переживает рестарт. */
export async function announceRestartRequest(request, { notify, stateFile = DEFAULT_RESTART_NOTICE_STATE } = {}) {
  const id = String(request?.id || '').trim();
  if (!id || typeof notify !== 'function') return { ok: false, sent: [], error: 'нет id заявки или транспорта' };
  let state = { notified: {} };
  try { const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8')); if (parsed && typeof parsed === 'object') state = { notified: parsed.notified && typeof parsed.notified === 'object' ? parsed.notified : {} }; } catch { /* первый запуск */ }
  const targets = [{ key: `${id}:${String(request.sessionId || '')}:initial`, sessionId: String(request.sessionId || ''), joined: false }];
  for (const extra of (Array.isArray(request.additionalSessionIds) ? request.additionalSessionIds : [])) {
    const sid = String(extra || ''); if (sid) targets.push({ key: `${id}:${sid}:follower`, sessionId: sid, joined: true });
  }
  const sent = []; let error = null;
  for (const t of targets) {
    if (!t.sessionId || state.notified[t.key]) continue;
    let r; try { r = await notify(formatRestartRequestNotice({ sessionId: t.sessionId, requestId: id, joined: t.joined, reason: request.reason || '' })); } catch (e) { r = { ok: false, reason: String(e?.message || e) }; }
    if (!r?.ok) { error = String(r?.reason || 'notify failed'); break; }
    state.notified[t.key] = new Date().toISOString(); sent.push(t.sessionId);
    try { fs.mkdirSync(path.dirname(stateFile), { recursive: true }); const tmp = stateFile + '.tmp-' + process.pid; fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8'); fs.renameSync(tmp, stateFile); } catch (e) { error = 'state: ' + String(e?.message || e); break; }
  }
  return { ok: sent.length > 0 && !error, sent, error };
}
