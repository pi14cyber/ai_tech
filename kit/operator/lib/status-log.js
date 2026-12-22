/**
 * История отображаемых статусов сессий для HUD.
 *
 * Пишет только переходы (tone + label), а не каждый heartbeat. Записи
 * ограничены по возрасту и длине, чтобы диагностика не росла бесконечно.
 */

export const STATUS_LOG_VERSION = 1;
export const STATUS_LOG_RETENTION_MS = 48 * 60 * 60 * 1000;
export const STATUS_LOG_MAX_ENTRIES = 240;
export const STATUS_LOG_OVERVIEW_ENTRIES = 12;

const MAX_LABEL_LENGTH = 160;
const MAX_TONE_LENGTH = 24;

function cleanText(value, maxLength) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

function normalizeEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const at = Number(entry.at);
  const tone = cleanText(entry.tone, MAX_TONE_LENGTH) || 'idle';
  const label = cleanText(entry.label, MAX_LABEL_LENGTH);
  if (!Number.isFinite(at) || at <= 0 || !label) return null;
  return { at: Math.round(at), tone, label };
}

function pruneSession(entries, now, retentionMs) {
  const oldest = now - retentionMs;
  let changed = false;
  const kept = [];
  for (const raw of entries || []) {
    const entry = normalizeEntry(raw);
    if (!entry) { changed = true; continue; }
    if (entry.at < oldest || entry.at > now + 60 * 1000) { changed = true; continue; }
    kept.push(entry);
  }
  kept.sort((a, b) => a.at - b.at);
  const trimmed = kept.slice(-STATUS_LOG_MAX_ENTRIES);
  if (trimmed.length !== kept.length) changed = true;
  return { entries: trimmed, changed };
}

/** Загружает историю из JSON, отбрасывает мусор и просроченные записи. */
export function normalizeStatusHistory(raw, now = Date.now(), retentionMs = STATUS_LOG_RETENTION_MS) {
  const sessions = {};
  const source = raw && typeof raw === 'object' && raw.sessions && typeof raw.sessions === 'object' ? raw.sessions : {};
  for (const [sessionId, entries] of Object.entries(source)) {
    const sid = cleanText(sessionId, 160);
    if (!sid || !Array.isArray(entries)) continue;
    const { entries: kept } = pruneSession(entries, now, retentionMs);
    if (kept.length) sessions[sid] = kept;
  }
  return { version: STATUS_LOG_VERSION, sessions };
}

/**
 * Добавляет переходы отображаемого статуса. `displays` — карта
 * sessionId → { tone, label } либо строка "tone\tlabel".
 * Возвращает true, если история изменилась и её нужно сохранить.
 */
export function recordDisplayStatuses(history, displays, at = Date.now(), options = {}) {
  if (!history || typeof history !== 'object') return false;
  if (!history.sessions || typeof history.sessions !== 'object' || Array.isArray(history.sessions)) history.sessions = {};
  const retentionMs = Number(options.retentionMs) > 0 ? Number(options.retentionMs) : STATUS_LOG_RETENTION_MS;
  const now = Number(at) || Date.now();
  let changed = false;
  for (const [sessionId, entries] of Object.entries(history.sessions)) {
    if (!entries || !Array.isArray(entries)) { delete history.sessions[sessionId]; changed = true; continue; }
    const pruned = pruneSession(entries, now, retentionMs);
    if (pruned.changed) changed = true;
    if (pruned.entries.length) history.sessions[sessionId] = pruned.entries;
    else { delete history.sessions[sessionId]; changed = true; }
  }
  if (!displays || typeof displays !== 'object' || Array.isArray(displays)) {
    history.version = STATUS_LOG_VERSION;
    return changed;
  }
  for (const [sessionId, raw] of Object.entries(displays)) {
    const sid = cleanText(sessionId, 160);
    if (!sid || !raw) continue;
    let tone;
    let label;
    if (typeof raw === 'string') {
      const tab = raw.indexOf('\t');
      tone = tab >= 0 ? raw.slice(0, tab) : '';
      label = tab >= 0 ? raw.slice(tab + 1) : raw;
    } else if (typeof raw === 'object') {
      tone = raw.tone;
      label = raw.label;
    } else continue;
    const entry = normalizeEntry({ at: now, tone: cleanText(tone, MAX_TONE_LENGTH) || 'idle', label });
    if (!entry) continue;
    const entries = Array.isArray(history.sessions[sid]) ? history.sessions[sid] : [];
    const last = entries[entries.length - 1];
    if (last && last.tone === entry.tone && last.label === entry.label) continue;
    entries.push(entry);
    history.sessions[sid] = entries.slice(-STATUS_LOG_MAX_ENTRIES);
    changed = true;
  }
  history.version = STATUS_LOG_VERSION;
  return changed;
}

/** Компактный срез истории для HUD: последние записи в хронологическом порядке. */
export function statusLogsForOverview(history, now = Date.now(), options = {}) {
  const limit = Math.max(1, Math.min(STATUS_LOG_MAX_ENTRIES, Number(options.limit) || STATUS_LOG_OVERVIEW_ENTRIES));
  const retentionMs = Number(options.retentionMs) > 0 ? Number(options.retentionMs) : STATUS_LOG_RETENTION_MS;
  const oldest = now - retentionMs;
  const out = {};
  for (const [sessionId, entries] of Object.entries(history?.sessions || {})) {
    if (!Array.isArray(entries)) continue;
    const kept = entries.filter((entry) => entry && Number(entry.at) >= oldest && Number(entry.at) <= now + 60 * 1000).slice(-limit);
    if (kept.length) out[sessionId] = kept.map((entry) => ({ at: entry.at, tone: entry.tone, label: entry.label }));
  }
  return out;
}
