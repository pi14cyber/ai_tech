/**
 * DSH Host plugin: local read-only command /quota.
 *
 * Network is contacted only for providers whose public balance/usage API is
 * implemented here. No message content is read, no LLM is called, and all
 * credentials stay inside ctx.credentials.
 */

import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'dsh-quota'
export const inject = ['commands', 'credentials', 'webServer']

const OPENCODE_USAGE_URL = 'https://opencode.ai/zen/go/v1/usage'
const DEEPSEEK_BALANCE_URL = 'https://api.deepseek.com/user/balance'
const OPENCODE_REFS = ['OPENCODE_GO_API_KEY', 'OPENCODE_API_KEY']
const DEEPSEEK_REFS = ['DEEPSEEK_API_KEY']
const WINDOWS = [
  ['rolling', '5 часов'],
  ['weekly', 'неделя'],
  ['monthly', 'месяц'],
]
const SNAPSHOT_SCHEMA = 'dsh-quota-snapshot@1'
export const METRICS_DIR = fileURLToPath(new URL('../../../workspace/n0001_ai_tech/n0001_workspace/artifacts/metrics/', import.meta.url))
let cachedSnapshot = null
let cachedAt = 0
let inFlight = null

export function parseOpenCodeUsage(payload) {
  const usage = payload && typeof payload === 'object' ? payload.usage : null
  if (!usage || typeof usage !== 'object') throw new Error('в ответе нет usage')
  const windows = []
  for (const [key, label] of WINDOWS) {
    const item = usage[key]
    if (!item || typeof item !== 'object') throw new Error(`в ответе нет окна ${key}`)
    if (item.status !== 'ok' && item.status !== 'rate-limited') {
      throw new Error(`неизвестный статус окна ${key}`)
    }
    if (typeof item.percent !== 'number' || !Number.isFinite(item.percent) || item.percent < 0 || item.percent > 100) {
      throw new Error(`некорректный percent окна ${key}`)
    }
    const exhausted = item.status === 'rate-limited'
    windows.push({
      key,
      label,
      status: item.status,
      usedPercent: exhausted ? 100 : item.percent,
      remainingPercent: exhausted ? 0 : 100 - item.percent,
      resetsAt: typeof item.resetsAt === 'string' ? item.resetsAt : null,
    })
  }
  return windows
}

export function parseDeepSeekBalance(payload) {
  if (!payload || typeof payload !== 'object') throw new Error('ответ DeepSeek не объект')
  const wallets = []
  for (const item of Array.isArray(payload.balance_infos) ? payload.balance_infos : []) {
    if (!item || typeof item !== 'object') continue
    wallets.push({
      currency: String(item.currency || ''),
      total: String(item.total_balance ?? '—'),
      granted: String(item.granted_balance ?? '—'),
      toppedUp: String(item.topped_up_balance ?? '—'),
    })
  }
  return { available: typeof payload.is_available === 'boolean' ? payload.is_available : null, wallets }
}

function nonceError(error) {
  if (error && (error.name === 'TimeoutError' || error.name === 'AbortError')) return 'таймаут'
  return 'сетевая ошибка'
}

async function fetchJson(url, apiKey, timeoutMs) {
  let response
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json', Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    return { ok: false, error: nonceError(error) }
  }
  let payload = null
  try { payload = await response.json() } catch { /* body must not be echoed */ }
  return { ok: response.ok, status: response.status, payload }
}

async function resolveCredential(ctx, refs) {
  for (const ref of refs) {
    try {
      const found = await ctx.credentials.resolve(ref)
      if (found && typeof found.value === 'string' && found.value) return { value: found.value, source: ref }
    } catch { /* try the next reference */ }
  }
  return null
}

export async function queryOpenCodeGo(ctx, timeoutMs) {
  const credential = await resolveCredential(ctx, OPENCODE_REFS)
  if (!credential) return { ok: false, reason: `ключ не найден (${OPENCODE_REFS.join(' / ')})` }
  const reply = await fetchJson(OPENCODE_USAGE_URL, credential.value, timeoutMs)
  if (!reply.ok) {
    return { ok: false, reason: reply.status ? `HTTP ${reply.status}` : reply.error }
  }
  try {
    return { ok: true, windows: parseOpenCodeUsage(reply.payload), source: credential.source }
  } catch (error) {
    return { ok: false, reason: `неожиданный формат ответа (${error.message})` }
  }
}

export async function queryDeepSeek(ctx, timeoutMs) {
  const credential = await resolveCredential(ctx, DEEPSEEK_REFS)
  if (!credential) return { ok: false, reason: `ключ не найден (${DEEPSEEK_REFS.join(' / ')})` }
  const reply = await fetchJson(DEEPSEEK_BALANCE_URL, credential.value, timeoutMs)
  if (!reply.ok) {
    return { ok: false, reason: reply.status ? `HTTP ${reply.status}` : reply.error }
  }
  try {
    return { ok: true, ...parseDeepSeekBalance(reply.payload), source: credential.source }
  } catch (error) {
    return { ok: false, reason: `неожиданный формат ответа (${error.message})` }
  }
}

function formatReset(iso) {
  if (!iso) return '—'
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString('ru-RU')
}

function formatOpenCode(result) {
  if (!result.ok) return `OpenCode Go: остаток неизвестен — ${result.reason}`
  const lines = [`OpenCode Go (ключ: ${result.source}):`]
  for (const item of result.windows) {
    lines.push(`  ${item.label}: осталось ${item.remainingPercent}% (использовано ${item.usedPercent}%), сброс ${formatReset(item.resetsAt)}`)
  }
  return lines.join('\n')
}

function formatDeepSeek(result) {
  if (!result.ok) return `DeepSeek API: остаток неизвестен — ${result.reason}`
  const lines = [`DeepSeek API (ключ: ${result.source}): доступно — ${result.available === false ? 'нет' : result.available === true ? 'да' : 'не указано'}`]
  if (!result.wallets.length) lines.push('  балансы по валютам не указаны')
  for (const wallet of result.wallets) {
    lines.push(`  ${wallet.currency}: всего ${wallet.total}; грант ${wallet.granted}; пополнено ${wallet.toppedUp}`)
  }
  return lines.join('\n')
}

export function formatQuotaReport({ when = new Date(), opencode, deepseek, otherProviders = [], timeoutMs = 3000 }) {
  const lines = [
    `Квота DSH — ${when.toLocaleString('ru-RU')} (на момент обращения; без LLM)`,
    '',
    formatOpenCode(opencode),
    '',
    formatDeepSeek(deepseek),
  ]
  if (otherProviders.length) {
    lines.push('', 'Другие активные провайдеры DSH (остаток этим плагином не поддерживается):')
    for (const provider of otherProviders) lines.push(`  ${provider}`)
  }
  lines.push('', `Таймаут запроса: ${timeoutMs} мс. Ключи и тела ответов не выводятся.`)
  return lines.join('\n')
}

async function activeProviders(ctx) {
  try {
    const llm = typeof ctx.get === 'function' ? ctx.get('llm') : ctx.llm
    if (!llm || typeof llm.listProviders !== 'function') return []
    const list = await llm.listProviders()
    return [...new Set((list || []).map((provider) => provider.id || provider.name).filter(Boolean))]
      .filter((id) => !['opencode-go', 'opencode', 'deepseek'].includes(id))
      .sort()
  } catch { return [] }
}

export async function buildQuotaReport(ctx, options = {}) {
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 3000
  const filter = String(options.filter || '').trim().toLowerCase()
  const snapshot = await getQuotaSnapshot(ctx, { timeoutMs, force: true })
  let report = formatQuotaReport({
    when: new Date(snapshot.at),
    opencode: snapshot.opencode,
    deepseek: snapshot.deepseek,
    otherProviders: snapshot.otherProviders,
    timeoutMs,
  })
  if (filter) {
    // Optional filter: /quota opencode-go | deepseek.
    report = report.split('\n\n').filter((part, index) => index === 0 || part.toLowerCase().includes(filter)).join('\n\n')
  }
  return report
}

async function collectSnapshot(ctx, timeoutMs) {
  const [opencode, deepseek, otherProviders] = await Promise.all([
    queryOpenCodeGo(ctx, timeoutMs),
    queryDeepSeek(ctx, timeoutMs),
    activeProviders(ctx),
  ])
  return { schema: SNAPSHOT_SCHEMA, at: new Date().toISOString(), opencode, deepseek, otherProviders }
}

async function persistSnapshot(snapshot) {
  try {
    await mkdir(METRICS_DIR, { recursive: true })
    await writeFile(join(METRICS_DIR, 'quota-state.json'), JSON.stringify(snapshot, null, 2) + '\n', 'utf8')
  } catch { /* display must still work if the metrics folder is read-only */ }
}

export async function getQuotaSnapshot(ctx, options = {}) {
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 3000
  const fresh = cachedSnapshot && (Date.now() - cachedAt) < 15000
  if (!options.force && fresh) return cachedSnapshot
  if (inFlight) return inFlight
  inFlight = (async () => {
    const snapshot = await collectSnapshot(ctx, timeoutMs)
    cachedSnapshot = snapshot
    cachedAt = Date.now()
    await persistSnapshot(snapshot)
    return snapshot
  })()
  try { return await inFlight } finally { inFlight = null }
}

function stateResponse(snapshot) {
  return new Response(JSON.stringify(snapshot), {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

export function apply(ctx, config = {}) {
  const timeoutMs = Number.isFinite(config.timeoutMs) && config.timeoutMs > 0 ? config.timeoutMs : 3000
  ctx.effect(() => ctx.commands.register({
    name: 'quota',
    description: 'Показать остаток квоты провайдеров (OpenCode Go и DeepSeek API сейчас)',
    input: { hint: '[opencode-go|deepseek]' },
    handler: async (invocation) => {
      try {
        const text = await buildQuotaReport(ctx, { timeoutMs, filter: invocation.rawInput })
        return { kind: 'success', text }
      } catch (error) {
        return { kind: 'error', text: `Ошибка /quota: ${error instanceof Error ? error.message : 'неизвестная ошибка'}` }
      }
    },
  }), 'dsh-quota: /quota command')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-quota/state',
    auth: 'required',
    resource: async (request) => stateResponse(await getQuotaSnapshot(ctx, {
      timeoutMs,
      force: new URL(request.url).searchParams.has('fresh'),
    })),
  }), 'dsh-quota: state route')
  // Make quota-state.json available to the methodologist without requiring
  // someone to open the UI first. Failures are displayed by /quota and UI.
  void getQuotaSnapshot(ctx, { timeoutMs }).catch(() => {})
}
