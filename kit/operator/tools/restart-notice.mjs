// Текст уведомления о заявке на перезагрузку DSH после бездействия.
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
