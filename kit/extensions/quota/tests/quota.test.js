import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  parseOpenCodeUsage,
  parseDeepSeekBalance,
  formatQuotaReport,
  METRICS_DIR,
} from '../index.js'

test('OpenCode Go usage: percent is used, remaining is 100 - percent', () => {
  const windows = parseOpenCodeUsage({
    usage: {
      rolling: { status: 'ok', percent: 25, resetsAt: '2026-12-20T22:00:00+03:00' },
      weekly: { status: 'rate-limited', percent: 0, resetsAt: '2026-12-26T00:00:00+03:00' },
      monthly: { status: 'ok', percent: 80, resetsAt: '2026-12-31T23:59:59+03:00' },
    },
  })
  assert.equal(windows[0].remainingPercent, 75)
  assert.equal(windows[1].remainingPercent, 0)
  assert.equal(windows[2].remainingPercent, 20)
})

test('OpenCode Go malformed response is rejected without echoing body', () => {
  assert.throws(() => parseOpenCodeUsage({ secret: 'sk-not-leak' }), /usage/)
})

test('DeepSeek balance: keeps currencies separate and reads actual API names', () => {
  const result = parseDeepSeekBalance({
    is_available: true,
    balance_infos: [
      { currency: 'CNY', total_balance: '12.50', granted_balance: '2.00', topped_up_balance: '10.50' },
      { currency: 'USD', total_balance: '1.00', granted_balance: '0.00', topped_up_balance: '1.00' },
    ],
  })
  assert.equal(result.available, true)
  assert.deepEqual(result.wallets.map((x) => x.currency), ['CNY', 'USD'])
  assert.equal(result.wallets[0].total, '12.50')
})

test('report has detail and does not print API key values', () => {
  const text = formatQuotaReport({
    opencode: { ok: false, reason: 'ключ не найден (OPENCODE_GO_API_KEY / OPENCODE_API_KEY)' },
    deepseek: { ok: false, reason: 'ключ не найден (DEEPSEEK_API_KEY)' },
    otherProviders: ['openrouter', 'openai'],
  })
  assert.match(text, /OpenCode Go/)
  assert.match(text, /DeepSeek API/)
  assert.match(text, /openrouter/)
  assert.doesNotMatch(text, /sk-[A-Za-z0-9]/)
})

test('client shows quota as a separate conversation.view tab next to trajectory, not in the composer dock', () => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const source = fs.readFileSync(path.join(here, '..', 'client.js'), 'utf8')
  assert.match(source, /ctx\.slots\.inject\('conversation\.view'/)
  assert.match(source, /name:\s*'conversation\.view'/)
  assert.match(source, /order:\s*20/)
  assert.match(source, /label:\s*\(\)\s*=>\s*translate\('title'\)/)
  assert.doesNotMatch(source, /conversation\.composer\.dock/)
})

test('snapshot is persisted in the repository owner metrics directory, not under kit/workspace', () => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const repoRoot = path.resolve(here, '..', '..', '..', '..')
  assert.equal(
    path.resolve(METRICS_DIR),
    path.join(repoRoot, 'workspace', 'n0001_ai_tech', 'n0001_workspace', 'artifacts', 'metrics'),
  )
})
