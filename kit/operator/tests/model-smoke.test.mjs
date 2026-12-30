import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { TOOL_PROBE_NAME, buildProbeBody, parseArgs, probeModel, validateToolCallProbe } from '../tools/model-runtime-smoke.mjs';

test('model smoke CLI requires explicit selection and doesn’t silently run all models', () => {
  assert.deepEqual(parseArgs(['--models=a,b', '--max-tokens=128']).models, ['a', 'b']);
  assert.equal(parseArgs(['--models=a', '--max-tokens=128']).maxTokens, 128);
  assert.equal(parseArgs(['--all']).all, true);
  assert.equal(parseArgs(['--models=a']).maxTokens, 512, 'default smoke matches warmup budget for reasoning-heavy models');
  assert.throws(() => parseArgs(['--unknown']), /неизвестный аргумент/);
  assert.equal(buildProbeBody('m').max_tokens, 512);
  const body = buildProbeBody('m', 128);
  assert.equal(body.max_tokens, 128);
  assert.equal(body.reasoning_effort, 'off');
  assert.deepEqual(body.chat_template_kwargs, { enable_thinking: false, reasoning_effort: 'off' });
  assert.equal(body.frequency_penalty, 0.6);
  assert.equal(body.presence_penalty, 0.4);
});

test('optional tool probe requires the named tool with correct hemisphere argument', () => {
  const opts = parseArgs(['--models=m', '--probe=tool']);
  assert.equal(opts.probe, 'tool');
  assert.throws(() => parseArgs(['--probe=magic']), /неизвестный режим/);
  const body = buildProbeBody('m', 512, 'tool');
  assert.equal(body.tool_choice, 'required');
  assert.equal(body.tools[0].function.name, TOOL_PROBE_NAME);
  assert.deepEqual(body.tools[0].function.parameters.required, ['hemisphere']);
  const good = [{ type: 'function', function: { name: TOOL_PROBE_NAME, arguments: '{"hemisphere":"north"}' } }];
  assert.equal(validateToolCallProbe(good).ok, true);
  assert.equal(validateToolCallProbe([]).ok, false);
  assert.match(validateToolCallProbe([{ function: { name: 'other', arguments: '{}' } }]).error, /не тот инструмент/);
  assert.match(validateToolCallProbe([{ function: { name: TOOL_PROBE_NAME, arguments: '{"hemisphere":"south"}' } }]).error, /north/);
  assert.match(validateToolCallProbe([{ function: { name: TOOL_PROBE_NAME, arguments: 'not-json' } }]).error, /не являются JSON/);
});

test('model smoke probes a streaming response with host-like settings and classifies ok', async () => {
  let seen = null;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      seen = JSON.parse(raw);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Весна, лето, осень.' } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await probeModel(`http://127.0.0.1:${server.address().port}`, 'fake-model', { maxTokens: 99, timeoutMs: 5000 });
    assert.equal(result.outcome, 'ok');
    assert.equal(result.chars, 'Весна, лето, осень.'.length);
    assert.equal(result.finishReason, 'stop');
    assert.equal(result.degeneration, null);
    assert.equal(seen.model, 'fake-model');
    assert.equal(seen.max_tokens, 99);
    assert.equal(seen.reasoning_effort, 'off');
    assert.equal(seen.stream, true);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});
