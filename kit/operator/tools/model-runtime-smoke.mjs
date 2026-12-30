#!/usr/bin/env node
/**
 * Sequential local-model runtime smoke through the existing operator router.
 *
 * This is an infrastructure probe, not a model-quality benchmark: it checks
 * whether a catalog alias can load and produce a short, non-degenerate stream
 * with the operator's reasoning-off/penalty settings, then unloads it.
 */
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseOperatorSseResponse } from '../lib/runtime-stream.js';

export function parseArgs(argv) {
  const out = { router: 'http://127.0.0.1:18080', models: [], all: false, maxTokens: 128, timeoutMs: 240000, out: '' };
  for (const arg of argv) {
    if (arg === '--all') out.all = true;
    else if (arg.startsWith('--models=')) out.models = arg.slice(9).split(',').map((s) => s.trim()).filter(Boolean);
    else if (arg.startsWith('--router=')) out.router = arg.slice(9).replace(/\/+$/, '');
    else if (arg.startsWith('--max-tokens=')) out.maxTokens = Math.max(16, Number(arg.slice(13)) || 128);
    else if (arg.startsWith('--timeout-ms=')) out.timeoutMs = Math.max(5000, Number(arg.slice(13)) || 240000);
    else if (arg.startsWith('--out=')) out.out = arg.slice(6);
    else if (arg === '--help') out.help = true;
    else throw new Error(`неизвестный аргумент: ${arg}`);
  }
  return out;
}

export function buildProbeBody(alias, maxTokens = 128) {
  return {
    model: alias,
    stream: true,
    temperature: 0.1,
    frequency_penalty: 0.6,
    presence_penalty: 0.4,
    max_tokens: maxTokens,
    reasoning_effort: 'off',
    chat_template_kwargs: { enable_thinking: false, reasoning_effort: 'off' },
    messages: [
      { role: 'system', content: 'Ты — краткий русскоязычный голосовой ассистент. Отвечай одной короткой фразой без списков.' },
      { role: 'user', content: 'Назови три времени года после зимы по порядку.' },
    ],
  };
}

async function unload(router, alias) {
  try {
    const response = await fetch(`${router}/unload`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ alias }), signal: AbortSignal.timeout(15000),
    });
    return { ok: response.ok, status: response.status };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function probeModel(router, alias, { maxTokens = 128, timeoutMs = 240000 } = {}) {
  const started = Date.now();
  let headersAt = null;
  let partials = 0;
  let sentences = 0;
  let result = {
    alias, outcome: 'error', startedAt: new Date(started).toISOString(),
    msTotal: 0, msToHeaders: null, finishReason: '', chars: 0, reasoningChars: 0,
    degeneration: null, preview: '', error: '',
  };
  try {
    const timeout = AbortSignal.timeout(timeoutMs);
    const response = await fetch(`${router}/v1/chat/completions`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      signal: timeout, body: JSON.stringify(buildProbeBody(alias, maxTokens)),
    });
    headersAt = Date.now();
    result.msToHeaders = headersAt - started;
    if (!response.ok) {
      result.outcome = 'http_error';
      result.error = (await response.text()).slice(0, 1200);
      result.msTotal = Date.now() - started;
      return result;
    }
    if (!String(response.headers.get('content-type') || '').includes('text/event-stream') || !response.body) {
      result.outcome = 'not_sse';
      result.error = `content-type=${response.headers.get('content-type') || ''}`;
      result.msTotal = Date.now() - started;
      return result;
    }
    const parsed = await parseOperatorSseResponse(response, () => { sentences += 1; }, () => { partials += 1; }, { signal: timeout });
    result = {
      ...result, finishReason: parsed.finishReason || '',
      chars: parsed.content.length, reasoningChars: parsed.reasoningChars || 0,
      degeneration: parsed.degeneration || null, preview: parsed.content.slice(0, 240),
      partials, sentences, toolCalls: (parsed.tool_calls || []).length,
      msTotal: Date.now() - started,
    };
    if (parsed.degeneration?.degenerate) result.outcome = 'degenerate';
    else if (parsed.finishReason === 'length') result.outcome = 'truncated';
    else if (!parsed.content.trim()) result.outcome = 'empty';
    else result.outcome = 'ok';
    return result;
  } catch (error) {
    result.error = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    result.outcome = error?.name === 'TimeoutError' ? 'timeout' : 'error';
    result.msTotal = Date.now() - started;
    return result;
  }
}

async function listAliases(router) {
  const response = await fetch(`${router}/v1/models`, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`router /v1/models HTTP ${response.status}`);
  const body = await response.json();
  return (body.data || []).map((item) => String(item.id || '')).filter(Boolean);
}

function usage() {
  return [
    'Использование: node model-runtime-smoke.mjs --models=alias1,alias2 [--max-tokens=128] [--timeout-ms=240000] [--out=file.json]',
    '                 node model-runtime-smoke.mjs --all',
    'Проверяет только работу короткого потокового ответа, не качество модели и не tool-calling.',
  ].join('\n');
}

async function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); } catch (error) {
    console.error(error.message);
    console.error(usage());
    return 2;
  }
  if (opts.help) { console.log(usage()); return 0; }
  if (!opts.models.length && !opts.all) { console.error(usage()); return 2; }
  const aliases = opts.all ? await listAliases(opts.router) : [...new Set(opts.models)];
  if (!aliases.length) { console.error('каталог пуст или --models пустой'); return 2; }
  const results = [];
  for (const alias of aliases) {
    console.log(`probe ${alias} ...`);
    const result = await probeModel(opts.router, alias, opts);
    const unloaded = await unload(opts.router, alias);
    result.unload = unloaded;
    results.push(result);
    console.log(JSON.stringify({ alias, outcome: result.outcome, msTotal: result.msTotal, msToHeaders: result.msToHeaders,
      chars: result.chars, finishReason: result.finishReason, degenerate: !!result.degeneration, error: result.error.slice(0, 240) }));
  }
  const summary = {
    generatedAt: new Date().toISOString(), router: opts.router, maxTokens: opts.maxTokens,
    outcomes: results.reduce((acc, row) => { acc[row.outcome] = (acc[row.outcome] || 0) + 1; return acc; }, {}),
    results,
  };
  if (opts.out) writeFileSync(opts.out, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({ total: results.length, outcomes: summary.outcomes }));
  return results.every((row) => row.outcome === 'ok') ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => { process.exitCode = code; }).catch((error) => {
    console.error(error instanceof Error ? error.stack : String(error));
    process.exitCode = 2;
  });
}
