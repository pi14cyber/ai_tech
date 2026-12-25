import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dispatchOnce } from '../tools/repair-dispatch.mjs';
import { announcePromptTransfer, escapeTelegramHtml, formatPromptTransferMessages, sendTelegramText } from '../tools/prompt-transfer-notice.mjs';

const now = () => new Date().toISOString();

test('prompt transfer messages show from, to and the complete prompt split under Telegram limit', () => {
  const prompt = 'Начало промпта.\n' + 'строка промпта — детали заявки; '.repeat(220) + '\nКОНЕЦ';
  const record = {
    kind: 'repair_ticket', ticketId: 'rep_0001',
    from: { sessionId: 'session-source-1234', title: 'Голосовой ассистент' },
    to: { sessionId: 'session-repair-5678', title: 'Служба ремонта' },
    prompt,
  };
  const messages = formatPromptTransferMessages(record);
  assert.ok(messages.length >= 2);
  for (const message of messages) {
    assert.ok(message.length <= 4096, `message too long: ${message.length}`);
    assert.match(message, /Передача промпта между сессиями/);
    assert.match(message, /Откуда: Голосовой ассистент · session-source-1234/);
    assert.match(message, /Куда: Служба ремонта · session-repair-5678/);
    assert.match(message, /Тип: заявка в ремонт · rep_0001/);
  }
  const reconstructed = messages.map((m) => m.split('\n').slice(7).join('\n')).join('');
  assert.equal(reconstructed, prompt);
  assert.ok(messages[1].includes('(2/'));
});

test('announcePromptTransfer records full prompt and notice message ids; failure is reported, not thrown', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tech-transfer-'));
  try {
    const sent = [];
    const ok = await announcePromptTransfer({
      root, kind: 'repair_ticket', ticketId: 'rep_0007', prompt: 'ПОЛНЫЙ ПРОМПТ', fromSessionId: 'session-from', fromLabel: 'Источник', toSessionId: 'session-to', toLabel: 'Служба ремонта',
      sendText: async (text) => { sent.push(text); return { ok: true, messageId: 500 + sent.length }; },
    });
    assert.equal(ok.ok, true);
    assert.deepEqual(ok.noticeMessageIds, [501]);
    assert.match(sent.join('\n'), /ПОЛНЫЙ ПРОМПТ/);
    const ledgerFile = path.join(root, 'hub', '.state', 'prompt-transfers', 'journal.jsonl');
    const row = JSON.parse(fs.readFileSync(ledgerFile, 'utf8').trim().split('\n').at(-1));
    assert.equal(row.delivered, true);
    assert.equal(row.prompt, 'ПОЛНЫЙ ПРОМПТ');
    assert.equal(row.from.sessionId, 'session-from');
    assert.equal(row.to.sessionId, 'session-to');
    assert.equal(row.noticeMessageIds[0], 501);

    const failed = await announcePromptTransfer({
      root, kind: 'repair_ticket', ticketId: 'rep_0008', prompt: 'ТЕКСТ', fromSessionId: 'session-from', toSessionId: 'session-to',
      sendText: async () => ({ ok: false, reason: 'telegram down' }),
    });
    assert.equal(failed.ok, false);
    assert.match(failed.deliveryError, /telegram down/);
    const last = JSON.parse(fs.readFileSync(ledgerFile, 'utf8').trim().split('\n').at(-1));
    assert.equal(last.delivered, false);
    assert.equal(last.deliveryError, 'telegram down');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('repair dispatch sends one transfer notice with source, target and ticket prompt, then stores notice ids', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tech-dispatch-notice-'));
  try {
    const tdir = path.join(root, 'hub', '.state', 'repair', 'tickets');
    fs.mkdirSync(tdir, { recursive: true });
    const t = { schema: 1, id: 'rep_0001', title: 'Тест ремонта', symptom: 'падает проверка', expected: 'проверка зелёная', verification: 'python -c "print(1)"', evidence: 'exit 1', scope: ['kit/x.py'], service: 'result-gate:session-from', requestedBy: 'session-from', status: 'queued', createdAt: now(), updatedAt: now(), history: [] };
    fs.writeFileSync(path.join(tdir, 'rep_0001.json'), JSON.stringify(t));
    const sent = []; const notices = [];
    const deps = {
      ensureSession: async () => 'session-repair-test',
      send: async (sid, text) => { sent.push({ sid, text }); return { ok: true, messageId: 'm-1' }; },
      notifyTransfer: async (data) => { notices.push(data); return { ok: true, noticeMessageIds: [901] }; },
    };
    const r = await dispatchOnce(root, () => {}, deps);
    assert.equal(r.dispatched, 1);
    assert.equal(sent.length, 1);
    assert.equal(notices.length, 1);
    assert.equal(notices[0].kind, 'repair_ticket');
    assert.equal(notices[0].ticketId, 'rep_0001');
    assert.equal(notices[0].fromSessionId, 'session-from');
    assert.equal(notices[0].toSessionId, 'session-repair-test');
    assert.equal(notices[0].prompt, sent[0].text);
    assert.match(notices[0].prompt, /\[ремонт\] Новая заявка rep_0001/);
    const saved = JSON.parse(fs.readFileSync(path.join(tdir, 'rep_0001.json'), 'utf8'));
    assert.equal(saved.promptTransferNotice.ok, true);
    assert.deepEqual(saved.promptTransferNotice.messageIds, [901]);
    const again = await dispatchOnce(root, () => {}, deps);
    assert.equal(again.dispatched, 0);
    assert.equal(notices.length, 1, 'retry must not send the same transfer notice twice');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('fake send without notifyTransfer never calls real Telegram', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tech-dispatch-silent-'));
  try {
    const tdir = path.join(root, 'hub', '.state', 'repair', 'tickets');
    fs.mkdirSync(tdir, { recursive: true });
    const t = { schema: 1, id: 'rep_0001', title: 'Тихий тест', symptom: 'x', expected: 'y', verification: 'true', evidence: '', scope: [], service: 'test', requestedBy: 'session-from', status: 'queued', createdAt: now(), updatedAt: now(), history: [] };
    fs.writeFileSync(path.join(tdir, 'rep_0001.json'), JSON.stringify(t));
    const deps = { ensureSession: async () => 'session-repair-test', send: async () => ({ ok: true, messageId: 'm-1' }) };
    const r = await dispatchOnce(root, () => {}, deps);
    assert.equal(r.dispatched, 1);
    assert.equal(fs.existsSync(path.join(root, 'hub', '.state', 'prompt-transfers')), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('long prompt chunks never start mid-line: paths and URLs stay in one piece', () => {
  const lines = Array.from({ length: 70 }, (_, i) =>
    `Строка ${i}: log=pathlib.Path(r'C:/Users/misha/.dsh/voice-operator/dsh-restart-${i}.log'); url=https://example.test/doc/${i}?q=${'a'.repeat(35)}`);
  const prompt = lines.join('\n');
  const messages = formatPromptTransferMessages({
    kind: 'repair_ticket', ticketId: 'rep_0007',
    from: { sessionId: 'session-from', title: 'Голосовой ассистент' },
    to: { sessionId: 'session-to', title: 'Служба ремонта' }, prompt,
  });
  assert.ok(messages.length >= 2);
  const bodies = messages.map((m) => m.split('\n').slice(7).join('\n'));
  for (const body of bodies) {
    assert.ok(body === '' || body.startsWith('Строка '), `часть начинается посреди строки: ${JSON.stringify(body.slice(0, 80))}`);
  }
  for (const message of messages) assert.ok(message.length <= 4096, `сообщение длиннее лимита: ${message.length}`);
  assert.equal(bodies.join(''), prompt, 'склейка частей даёт исходный текст без потерь');
});

test('plain prompt is sent as escaped HTML: markdown **, ~~ and [] cannot trigger ENTITY_BOUNDS_INVALID', async () => {
  const raw = 'trace **unbalanced ~~mark~~ [code] & <tag> C:/Users/misha/file.log';
  assert.equal(escapeTelegramHtml(raw), 'trace **unbalanced ~~mark~~ [code] &amp; &lt;tag&gt; C:/Users/misha/file.log');
  const oldFetch = global.fetch;
  let sent = null;
  global.fetch = async (url, init) => {
    sent = { url, body: JSON.parse(init.body) };
    return { ok: true, json: async () => ({ ok: true, result: { message_id: 77 } }) };
  };
  try {
    const r = await sendTelegramText(raw, { token: 'test', chatId: '42', relayUrl: 'http://relay.test' });
    assert.deepEqual(r, { ok: true, messageId: 77 });
    assert.equal(sent.body.parse_mode, 'HTML');
    assert.equal(sent.body.text, escapeTelegramHtml(raw));
    assert.ok(!sent.body.text.includes('<tag>'));
  } finally { global.fetch = oldFetch; }
});


test('длинный промпт судьи уходит в TG в свёрнутой HTML-цитате с экранированием', () => {
  const prompt = 'Начало <важно> & конец\n' + 'строка промпта; '.repeat(400);
  const record = { kind: 'acceptance_judge', quote: true, from: { sessionId: 'session-a', title: 'Автор' }, to: { sessionId: 'session-b', title: 'Судья' }, prompt };
  const messages = formatPromptTransferMessages(record, 3000);
  assert.ok(messages.length >= 1);
  for (const m of messages) { assert.ok(m.length <= 4096, 'message too long: ' + m.length); assert.ok(m.includes('<blockquote expandable>')); assert.ok(m.includes('</blockquote>')); assert.ok(!m.includes('Начало <важно>')); }
  assert.ok(messages[0].includes('Начало &lt;важно&gt; &amp; конец'));
  const plain = formatPromptTransferMessages({ ...record, quote: false });
  assert.ok(!plain.some((m) => m.includes('<blockquote')));
});
