import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { parseOperatorSseResponse } from '../lib/runtime-stream.js';

const sse = (delta, finish = '') => `data: ${JSON.stringify({ choices: [{ delta, finish_reason: finish }] })}\n\n`;
const greeting = 'Приветствую вас, хозяин! Готова к работе. Что будем делать сегодня? ';

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`timeout: ${label}`)), ms).unref()),
  ]);
}

async function streamingServer(payloads, delayMs = 8) {
  let timer = null;
  let resolveClosed;
  const closed = new Promise((resolve) => { resolveClosed = resolve; });
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' });
    res.flushHeaders?.();
    let sent = 0;
    res.once('close', () => resolveClosed({ sent, ended: !!res.writableEnded }));
    // A late payload makes premature client cancellation observable.
    timer = setInterval(() => {
      if (res.destroyed || res.writableEnded) return;
      if (sent >= payloads.length) { clearInterval(timer); res.end(); return; }
      res.write(payloads[sent]);
      sent += 1;
    }, delayMs);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  return {
    url: `http://127.0.0.1:${address.port}/stream`,
    closed,
    async dispose() {
      if (timer) clearInterval(timer);
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

function responseFromStrings(parts) {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(encoder.encode(part));
      controller.close();
    },
  }), { headers: { 'content-type': 'text/event-stream' } });
}

test('real SSE transport is cancelled on visible degeneration before late tail arrives', async () => {
  const payloads = Array.from({ length: 30 }, (_, i) => sse({
    content: i === 25 ? 'ХВОСТ-НЕ-ДОЛЖЕН-БЫТЬ-ПРОЧИТАН ' : greeting,
  }));
  const server = await streamingServer(payloads);
  try {
    const response = await fetch(server.url);
    let partials = 0;
    let sentences = 0;
    const parsed = await parseOperatorSseResponse(response, () => { sentences += 1; }, () => { partials += 1; });
    assert.equal(parsed.degeneration?.degenerate, true);
    assert.equal(parsed.degeneration.channel, 'content');
    assert.match(parsed.degeneration.reason, /repeated_ngram/);
    assert.ok(partials > 0 && partials < 30, 'some partial was emitted, but not the whole runaway');
    assert.ok(sentences < 30);
    assert.equal(parsed.content.includes('ХВОСТ-НЕ-ДОЛЖЕН-БЫТЬ-ПРОЧИТАН'), false);
    const close = await withTimeout(server.closed, 1500, 'server close after guard');
    assert.equal(close.ended, false, 'client disconnected instead of consuming the complete stream');
    assert.ok(close.sent < 25, `server stopped early, sent=${close.sent}`);
  } finally {
    await server.dispose();
  }
});

test('stream guard still works in no-callback mode and separates hidden reasoning channel', async () => {
  const visible = responseFromStrings(Array.from({ length: 14 }, () => sse({ content: greeting })));
  const visibleResult = await parseOperatorSseResponse(visible);
  assert.equal(visibleResult.degeneration?.degenerate, true);
  assert.equal(visibleResult.degeneration.channel, 'content');

  const hidden = responseFromStrings(Array.from({ length: 14 }, () => sse({ reasoning_content: greeting })));
  const hiddenResult = await parseOperatorSseResponse(hidden);
  assert.equal(hiddenResult.content, '');
  assert.equal(hiddenResult.degeneration?.degenerate, true);
  assert.equal(hiddenResult.degeneration.channel, 'reasoning');
  assert.ok(hiddenResult.reasoningChars > 0);
  assert.equal(hiddenResult.reasoningText.length, hiddenResult.reasoningChars);
  assert.equal(hiddenResult.reasoningText.includes('Привет'), true, 'the complete hidden text is retained for the private conversation journal');
});

test('finish_reason=length remains visible to the caller and is not mislabeled as repetition', async () => {
  const normal = responseFromStrings([
    sse({ content: 'Короткий связный ответ без повторов. ' }),
    sse({}, 'length'),
  ]);
  const parsed = await parseOperatorSseResponse(normal);
  assert.equal(parsed.finishReason, 'length');
  assert.equal(parsed.degeneration, null);
  assert.match(parsed.content, /Короткий связный ответ/);
});

test('aborting during a partial callback stops parsing buffered SSE and disconnects upstream', async () => {
  const payloads = Array.from({ length: 20 }, (_, i) => sse({
    content: `Связная фраза номер ${i} с уникальными словами протокола ${i * 13 + 7}. `,
  }));
  const server = await streamingServer(payloads, 10);
  try {
    const controller = new AbortController();
    const response = await fetch(server.url, { signal: controller.signal });
    let partials = 0;
    await assert.rejects(
      parseOperatorSseResponse(response, undefined, () => {
        partials += 1;
        controller.abort();
      }, { signal: controller.signal }),
      (error) => error?.name === 'AbortError',
    );
    assert.equal(partials, 1, 'no buffered deltas are processed after the in-callback abort');
    const close = await withTimeout(server.closed, 1500, 'server close after abort');
    assert.equal(close.ended, false);
    assert.ok(close.sent < payloads.length, `upstream stopped early, sent=${close.sent}`);
  } finally {
    await server.dispose();
  }
});

test('a stalled visible generation is cut by the diagnostic timeout and disconnects upstream', async () => {
  let timer = null;
  let resolveClosed;
  const closed = new Promise((resolve) => { resolveClosed = resolve; });
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    res.flushHeaders?.();
    res.write(sse({ content: 'Здравствуйте, хозяин. ' }));
    // Deliberately never end: this is the hang a debug timeout must expose.
    timer = setInterval(() => { if (!res.destroyed) res.write(': keepalive\n\n'); }, 30);
    res.once('close', () => resolveClosed({ ended: !!res.writableEnded }));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const port = server.address().port;
    const signal = AbortSignal.timeout(120);
    const started = Date.now();
    const response = await fetch(`http://127.0.0.1:${port}/stalled`, { signal });
    let partials = 0;
    await assert.rejects(
      parseOperatorSseResponse(response, undefined, () => { partials += 1; }, { signal }),
      (error) => ['TimeoutError', 'AbortError'].includes(error?.name),
      'stalled stream rejects with the timeout abort instead of hanging forever',
    );
    assert.ok(Date.now() - started < 1500, 'diagnostic timeout returned promptly');
    assert.ok(partials >= 1, 'the visible beginning was observed before the hang');
    const result = await withTimeout(closed, 1500, 'socket closed after diagnostic timeout');
    assert.equal(result.ended, false, 'upstream did not finish its own stream');
  } finally {
    if (timer) clearInterval(timer);
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(() => resolve()));
  }
});
