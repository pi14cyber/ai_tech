#!/usr/bin/env node
// Telegram-уведомление о передаче промпта из одной сессии в другую.
// Используется repair-dispatch для заявок и объявления роли ремонтника.
// Пишет полный журнал в hub/.state/prompt-transfers/journal.jsonl; токен
// читается только из ~/.dsh/.credentials.yaml и никуда не выводится.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const PROMPT_TRANSFER_SCHEMA = 'dsh-prompt-transfer@1'
const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const RELAY_URL = (process.env.TG_RELAY_URL || 'http://127.0.0.1:8081').replace(/\/+$/, '')
const CHUNK_CHARS = 3000

function clipLine(value, max = 200) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return Array.from(text).length > max ? Array.from(text).slice(0, max - 1).join('') + '…' : text
}

function readBotToken() {
  try {
    const text = fs.readFileSync(path.join(DSH_HOME, '.credentials.yaml'), 'utf8')
    const m = text.match(/^\s*TELEGRAM_BOT_TOKEN:\s*["']?([^\s"']+)["']?\s*$/m)
    return m ? m[1] : ''
  } catch { return '' }
}

function readChatId(bridgeDir) {
  try {
    const file = path.join(bridgeDir || path.join(os.homedir(), 'Documents', 'deepseek-harness', 'default-workspace', 'tg-bridge'), 'module-config.json')
    const value = JSON.parse(fs.readFileSync(file, 'utf8')).notifyChatId
    return value === undefined || value === null ? '' : String(value)
  } catch { return '' }
}

const TELEGRAM_MESSAGE_LIMIT = 4096

/**
 * Split prompt text into UTF-16-safe pieces, preferring a newline and then
 * whitespace. A fixed code-point cut can land inside a URL or path; Telegram
 * then returns ENTITY_BOUNDS_INVALID and drops that part of the notice.
 */
function splitPromptForTelegram(prompt, maxUnits) {
  const chars = Array.from(prompt)
  if (chars.length === 0) return ['']
  const out = []
  let start = 0
  while (start < chars.length) {
    let end = start
    let units = 0
    while (end < chars.length && units + chars[end].length <= maxUnits) {
      units += chars[end].length
      end += 1
    }
    if (end === start) end = start + 1
    if (end < chars.length) {
      const minCut = start + Math.floor((end - start) / 2)
      let cut = 0
      for (let i = end - 1; i >= minCut; i -= 1) {
        if (chars[i] === '\n') { cut = i + 1; break }
      }
      if (!cut) {
        for (let i = end - 1; i > start; i -= 1) {
          if (/\s/.test(chars[i])) { cut = i + 1; break }
        }
      }
      if (cut > start) end = cut
    }
    out.push(chars.slice(start, end).join(''))
    start = end
  }
  return out
}

/** One record -> one or more plain-text Telegram messages (all prompt text included). */
export function formatPromptTransferMessages(record, maxChars = CHUNK_CHARS, options = {}) {
  const asHtml = options.html === true || record?.quote === true;
  const prompt = String(record.prompt || '')
  const size = Math.max(100, Number.isFinite(maxChars) ? Math.floor(maxChars) : CHUNK_CHARS)
  const from = record.from || {}
  const to = record.to || {}
  const source = (from.title ? clipLine(from.title) : 'система/диспетчер') + (from.sessionId ? ' · ' + from.sessionId : '')
  const target = (to.title ? clipLine(to.title) : 'сессия') + (to.sessionId ? ' · ' + to.sessionId : '')
  const kindLabel = record.kind === 'repair_role' ? 'роль дежурного ремонтника' : record.kind === 'repair_ticket' ? 'заявка в ремонт' : (record.kind || 'промпт')
  const headerPlain = (i, total) => [
      `📨 Передача промпта между сессиями${total > 1 ? ` (${i + 1}/${total})` : ''}`,
      `Откуда: ${source}`,
      `Куда: ${target}`,
      `Тип: ${kindLabel}${record.ticketId ? ' · ' + record.ticketId : ''}`,
      `Промпт: ${recordsLength(record.prompt)} символов`,
      '',
      'Полный текст:',
    ].join('\n') + '\n'
  const header = (i, total) => asHtml ? escapeTelegramHtml(headerPlain(i, total)) : headerPlain(i, total)
  const promptUnits = Array.from(prompt).reduce((n, c) => n + c.length, 0)
  let total = Math.max(1, Math.ceil(promptUnits / size))
  let bodies = []
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const maxHeader = Math.max(...Array.from({ length: total }, (_, i) => header(i, total).length))
    const bodyBudget = Math.max(1, Math.min(size, TELEGRAM_MESSAGE_LIMIT - maxHeader - (asHtml ? 80 : 0)))
    bodies = splitPromptForTelegram(prompt, bodyBudget)
    if (bodies.length === total) break
    total = bodies.length
  }
  // If the count changed in the last iteration, rebuild with the final total
  // before adding headers (all header variants have the same budget above).
  if (bodies.length !== total) total = bodies.length
  return bodies.map((body, i) => header(i, total) + (asHtml ? `<blockquote expandable>${escapeTelegramHtml(body)}</blockquote>` : body))
}

function recordsLength(prompt) {
  return Array.from(String(prompt || '')).length
}

/** Telegram HTML parse mode needs literal &, < and > escaped; Markdown is intentionally off. */
export function escapeTelegramHtml(text) {
  return String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Low-level send via the same local Bot API relay as the Telegram module. */
export async function sendTelegramText(text, options = {}) {
  const token = options.token || readBotToken()
  const chatId = options.chatId || readChatId(options.tgBridgeDir)
  if (!token || !chatId) return { ok: false, reason: 'нет TELEGRAM_BOT_TOKEN или notifyChatId' }
  const relay = (options.relayUrl || RELAY_URL).replace(/\/+$/, '')
  try {
    const response = await fetch(`${relay}/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // The local relay lets GramJS default to its Markdown parser when
      // parse_mode is omitted. A raw traceback with unbalanced **, ~~ or [] can
      // then fail with ENTITY_BOUNDS_INVALID. Escaping the plain text and
      // explicitly using HTML keeps every character literal and valid.
      body: JSON.stringify({ chat_id: chatId, text: options.html === true ? text : escapeTelegramHtml(text), parse_mode: 'HTML', link_preview_options: { is_disabled: true } }),
      signal: AbortSignal.timeout(options.timeoutMs || 10000),
    })
    let payload = null
    try { payload = await response.json() } catch { /* describe status only */ }
    if (!response.ok || !payload || payload.ok !== true) return { ok: false, reason: payload?.description || `HTTP ${response.status}` }
    return { ok: true, messageId: payload.result?.message_id ?? null }
  } catch (error) { return { ok: false, reason: String(error?.name || 'network error') } }
}

function appendLedger(root, record) {
  try {
    const file = path.join(root, 'hub', '.state', 'prompt-transfers', 'journal.jsonl')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.appendFileSync(file, JSON.stringify(record) + '\n', 'utf8')
    return file
  } catch { return null }
}

/**
 * Отправить в Telegram(s) полный текст переданного промпта и записать журнал.
 * Ошибка Telegram не должна срывать саму доставку заявки: функция возвращает
 * {ok:false}, а не бросает.
 */
export async function announcePromptTransfer(input) {
  const at = input.at || new Date().toISOString()
  const record = {
    schema: PROMPT_TRANSFER_SCHEMA,
    at,
    kind: input.kind || 'prompt',
    ticketId: input.ticketId || null,
    from: { sessionId: input.fromSessionId || null, title: input.fromLabel || null },
    to: { sessionId: input.toSessionId || null, title: input.toLabel || null },
    promptLength: recordsLength(input.prompt),
    prompt: String(input.prompt || ''),
  }
  const asHtml = input.quote === true
  const messages = formatPromptTransferMessages(record, input.maxChars, { html: asHtml })
  const sendOptions = asHtml ? { ...input, html: true } : input
  const results = []
  for (const text of messages) {
    if (typeof input.sendText === 'function') {
      const r = await input.sendText(text)
      results.push(r && typeof r === 'object' ? r : { ok: r === true })
    } else {
      results.push(await sendTelegramText(text, sendOptions))
    }
  }
  const delivered = results.every((r) => r && r.ok === true)
  const noticeMessageIds = results.map((r) => r?.messageId ?? null).filter((x) => x !== null)
  const entry = { ...record, delivered, noticeMessageIds, deliveryError: delivered ? null : results.find((r) => r && r.ok !== true)?.reason || 'unknown' }
  const ledger = appendLedger(input.root, entry)
  return { ok: delivered, noticeMessageIds, ledger, deliveryError: entry.deliveryError }
}
