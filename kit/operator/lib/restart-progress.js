/** Подпись ожидания/отсчёта рестарта для HUD по заявке и прогрессу dsh-restart.ps1. */
export function restartPresence(request, progress, now = Date.now(), maxAgeMs = 15000) {
  if (!request || typeof request !== 'object') return null;
  if (request.status === 'pending') return { phase: 'pending', label: 'Ждёт рестарта' };
  if (request.status !== 'running') return null;
  const fallback = { phase: 'running', label: 'Перезапуск…' };
  if (!progress || typeof progress !== 'object') return fallback;
  if (!request.id || String(progress.id || '') !== String(request.id)) return fallback;
  const at = Number(progress.at);
  if (!Number.isFinite(at) || at <= 0 || now - at > maxAgeMs) return fallback;
  if (progress.idle === true) return { phase: 'stopping', label: 'Перезапуск…' };
  if (progress.busyNow === true) return { phase: 'waiting', label: 'Ждёт бездействия' };
  const quietUntilAt = Number(progress.quietUntilAt);
  if (!Number.isFinite(quietUntilAt) || quietUntilAt <= now) return fallback;
  const remainingSec = Math.max(1, Math.ceil((quietUntilAt - now) / 1000));
  return { phase: 'countdown', label: `Рестарт через ${remainingSec} с`, remainingSec };
}
