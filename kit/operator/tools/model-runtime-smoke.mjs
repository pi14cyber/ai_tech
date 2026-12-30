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

export const TOOL_PROBE_NAME = 'get_season_order';

export function parseArgs(argv) {
  const out = { router: 'http://127.0.0.1:18080', models: [], all: false, maxTokens: 512, timeoutMs: 240000, out: '', probe: 'text' };
  for (const arg of argv) {
    if (arg === '--all') out.all = true;
    else if (arg.startsWith('--models=')) out.models = arg.slice(9).split(',').map((s) => s.trim()).filter(Boolean);
    else if (arg.startsWith('--router=')) out.router = arg.slice(9).replace(/\/+$/, '');
    else if (arg.startsWith('--max-tokens=')) out.maxTokens = Math.max(16, Number(arg.slice(13)) || 512);
    else if (arg.startsWith('--timeout-ms=')) out.timeoutMs = Math.max(5000, Number(arg.slice(13)) || 240000);
    else if (arg.startsWith('--out=')) out.out = arg.slice(6);
    else if (arg.startsWith('--probe=')) {
      const probe = arg.slice(8).trim();
      if (!['text', 'tool', 'tool-loop'].includes(probe)) throw new Error(`неизвестный режим --probe=${probe}; допустимо text, tool или tool-loop`);
      out.probe = probe;
    }
    else if (arg === '--help') out.help = true;
    else throw new Error(`неизвестный аргумент: ${arg}`);
  }
  return out;
}

export function buildProbeBody(alias, maxTokens = 512, probe = 'text') {
  const body = {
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
  if (probe !== 'tool' && probe !== 'tool-loop') return body;
  return {
    ...body,
    tools: [{
      type: 'function',
      function: {
        name: TOOL_PROBE_NAME,
        description: 'Вернуть три времени года, которые следуют после зимы в выбранном полушарии.',
        parameters: {
          type: 'object',
          properties: {
            hemisphere: { type: 'string', enum: ['north', 'south'], description: 'Полушарие запроса' },
          },
          required: ['hemisphere'],
          additionalProperties: false,
        },
      },
    }],
    tool_choice: 'required',
    messages: [
      { role: 'system', content: 'Ты — голосовой ассистент. Для вопроса о временах года обязательно вызови инструмент; не подменяй его текстовым ответом.' },
      { role: 'user', content: 'Какие три времени года идут после зимы в северном полушарии? Вызови инструмент с hemisphere=north.' },
    ],
  };
}

export function validateToolCallProbe(toolCalls) {
  const calls = Array.isArray(toolCalls) ? toolCalls : [];
  if (!calls.length) return { ok: false, error: 'модель не вернула tool call при tool_choice=required' };
  const names = calls.map((call) => String(call?.function?.name || call?.name || ''));
  const match = calls.find((call) => String(call?.function?.name || call?.name || '') === TOOL_PROBE_NAME);
  if (!match) return { ok: false, error: `вызван не тот инструмент: ${names.join(', ') || 'без имени'}` };
  let args = match?.function?.arguments ?? match?.arguments ?? {};
  if (typeof args === 'string') {
    try { args = JSON.parse(args || '{}'); } catch { return { ok: false, error: 'аргументы tool call не являются JSON' }; }
  }
  const hemisphere = String(args?.hemisphere || '').trim().toLowerCase();
  if (!['north', 'south'].includes(hemisphere)) {
    return { ok: false, error: `в аргументах нет hemisphere=north/south: ${JSON.stringify(args).slice(0, 160)}` };
  }
  if (hemisphere !== 'north') return { ok: false, error: `для северного полушария ожидалось hemisphere=north, передано hemisphere=${hemisphere}` };
  return { ok: true, error: '', args: { hemisphere } };
}

export function buildToolFollowupBody(alias, maxTokens, assistantContent, toolCalls) {
  const base = buildProbeBody(alias, maxTokens, 'tool-loop');
  const calls = (Array.isArray(toolCalls) ? toolCalls : []).map((call, index) => ({
    id: String(call?.id || `call_probe_${index + 1}`),
    type: String(call?.type || 'function'),
    function: {
      name: String(call?.function?.name || call?.name || ''),
      arguments: typeof call?.function?.arguments === 'string'
        ? call.function.arguments
        : JSON.stringify(call?.function?.arguments ?? call?.arguments ?? {}),
    },
  }));
  const toolMessages = calls.map((call) => ({
    role: 'tool',
    tool_call_id: call.id,
    name: call.function.name,
    content: JSON.stringify(call.function.name === TOOL_PROBE_NAME
      ? { ok: true, hemisphere: 'north', seasons: ['весна', 'лето', 'осень'] }
      : { ok: false, error: 'в smoke-проверке исполняется только get_season_order' }),
  }));
  return {
    ...base,
    tool_choice: 'auto',
    messages: [
      ...base.messages,
      { role: 'assistant', content: String(assistantContent || ''), tool_calls: calls },
      ...toolMessages,
    ],
  };
}

export function validateToolFollowup(content) {
  const text = String(content || '').toLowerCase().replace(/ё/g, 'е');
  const hits = ['весн', 'лет', 'осен'].filter((root) => text.includes(root));
  // The fixture result contains exactly three seasons. Two out of three is
  // an incomplete answer (a real model returned "Весна, Лето, Ось"), not ok.
  if (hits.length === 3) return { ok: true, error: '', hits };
  const missing = ['весн', 'лет', 'осен'].filter((root) => !hits.includes(root));
  return { ok: false, error: `ответ после tool result не использует сезоны из результата: нужны все три сезона; нет: ${missing.join(', ')}; ${String(content || '').slice(0, 160)}`, hits, missing };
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

export async function probeModel(router, alias, { maxTokens = 512, timeoutMs = 240000, probe = 'text' } = {}) {
  const started = Date.now();
  let headersAt = null;
  let partials = 0;
  let sentences = 0;
  let result = {
    alias, probe, outcome: 'error', startedAt: new Date(started).toISOString(),
    msTotal: 0, msToHeaders: null, finishReason: '', chars: 0, reasoningChars: 0,
    degeneration: null, preview: '', error: '',
  };
  try {
    const timeout = AbortSignal.timeout(timeoutMs);
    const response = await fetch(`${router}/v1/chat/completions`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      signal: timeout, body: JSON.stringify(buildProbeBody(alias, maxTokens, probe)),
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
      toolNames: (parsed.tool_calls || []).map((call) => String(call?.function?.name || call?.name || '')),
      msTotal: Date.now() - started,
    };
    if (parsed.degeneration?.degenerate) result.outcome = 'degenerate';
    else if (parsed.finishReason === 'length') result.outcome = 'truncated';
    else if (probe === 'tool' || probe === 'tool-loop') {
      const toolCheck = validateToolCallProbe(parsed.tool_calls);
      if (toolCheck.ok && probe === 'tool') result.outcome = 'ok';
      else if (!toolCheck.ok) {
        result.outcome = (parsed.tool_calls || []).length ? 'bad_tool_call' : 'missing_tool_call';
        result.error = toolCheck.error;
      } else {
        const followupBody = buildToolFollowupBody(alias, maxTokens, parsed.content, parsed.tool_calls);
        const secondTimeout = AbortSignal.timeout(timeoutMs);
        const secondStarted = Date.now();
        const secondResponse = await fetch(`${router}/v1/chat/completions`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          signal: secondTimeout, body: JSON.stringify(followupBody),
        });
        result.secondMsToHeaders = Date.now() - secondStarted;
        if (!secondResponse.ok) {
          result.outcome = 'second_http_error';
          result.error = (await secondResponse.text()).slice(0, 1200);
          result.msTotal = Date.now() - started;
          return result;
        }
        if (!String(secondResponse.headers.get('content-type') || '').includes('text/event-stream') || !secondResponse.body) {
          result.outcome = 'second_not_sse';
          result.error = `second content-type=${secondResponse.headers.get('content-type') || ''}`;
          result.msTotal = Date.now() - started;
          return result;
        }
        const second = await parseOperatorSseResponse(secondResponse, () => { sentences += 1; }, () => { partials += 1; }, { signal: secondTimeout });
        result = {
          ...result,
          firstChars: parsed.content.length,
          firstFinishReason: parsed.finishReason || '',
          chars: second.content.length,
          finishReason: second.finishReason || '',
          reasoningChars: result.reasoningChars + (Number(second.reasoningChars) || 0),
          degeneration: second.degeneration || null,
          preview: second.content.slice(0, 240),
          toolCallsAfter: (second.tool_calls || []).length,
          partials, sentences,
          msTotal: Date.now() - started,
        };
        if (second.degeneration?.degenerate) result.outcome = 'degenerate_after_tool';
        else if (second.finishReason === 'length') result.outcome = 'truncated_after_tool';
        else if (!second.content.trim()) result.outcome = 'missing_followup';
        else {
          const followup = validateToolFollowup(second.content);
          result.outcome = followup.ok ? 'ok' : 'wrong_followup';
          result.error = followup.error;
        }
      }
    }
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
    'Использование: node model-runtime-smoke.mjs --models=alias1,alias2 [--probe=text|tool|tool-loop] [--max-tokens=512] [--timeout-ms=240000] [--out=file.json]',
    '                 node model-runtime-smoke.mjs --all',
    'text: короткий потоковый ответ; tool: обязательный get_season_order(hemisphere=north); tool-loop: затем fake tool result и второй запрос.',
    'Это smoke транспорта/протокола, а не оценка качества модели.',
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
    console.log(JSON.stringify({ alias, probe: result.probe, outcome: result.outcome, msTotal: result.msTotal, msToHeaders: result.msToHeaders,
      chars: result.chars, finishReason: result.finishReason, tools: result.toolNames || [], degenerate: !!result.degeneration, error: result.error.slice(0, 240) }));
  }
  const summary = {
    generatedAt: new Date().toISOString(), router: opts.router, probe: opts.probe, maxTokens: opts.maxTokens,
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
