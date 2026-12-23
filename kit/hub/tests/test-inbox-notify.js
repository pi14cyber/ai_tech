#!/usr/bin/env node
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const N = require('../../inbox/src/research/inbox-notify');

function mockBus(initial = {}) {
  const state = {
    sessions: [{ id: 'session-owner', running: false, hasAgent: true }],
    injectCalls: [],
    createCalls: [],
    failInject: 0,
    missingOwner: false,
    newSession: 'session-successor',
    ...initial,
  };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch { /* ignore */ }
      const send = (code, value) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
      if (req.method === 'GET' && req.url === '/sessions') return send(200, { ok: true, sessions: state.sessions });
      if (req.method === 'POST' && req.url === '/inject') {
        state.injectCalls.push(body);
        if (state.missingOwner && body.sessionId === 'session-owner') return send(500, { ok: false, error: 'session has no live agent to receive a message' });
        if (state.failInject > 0) { state.failInject -= 1; return send(503, { ok: false, error: 'bus unavailable' }); }
        return send(200, { ok: true, sessionId: body.sessionId, messageId: `msg-${state.injectCalls.length}` });
      }
      if (req.method === 'POST' && req.url === '/sessions/create') {
        state.createCalls.push(body);
        state.sessions.push({ id: state.newSession, running: true, hasAgent: true });
        return send(200, { ok: true, sessionId: state.newSession, hasAgent: true });
      }
      return send(404, { ok: false, error: 'no route' });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({ server, state, url: `http://127.0.0.1:${port}` });
    });
  });
}

function makeRoot({ id = 'req_test', sessionId = 'session-owner', claimStatus = 'waiting', answer = 'Секретный ответ-черновик: 42', manifestStatus = 'ответ записан', stageAtMs = Date.now() - 60000 } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-inbox-notify-'));
  const inbox = path.join(root, 'inbox');
  const work = path.join(root, 'workspace','n0001_ai_tech','n0001_workspace','artifacts');
  fs.mkdirSync(path.join(inbox, 'requests'), { recursive: true });
  fs.mkdirSync(path.join(inbox, 'answers'), { recursive: true });
  fs.mkdirSync(path.join(work, 'inbox-claims'), { recursive: true });
  fs.mkdirSync(path.join(work, 'research', id), { recursive: true });
  fs.writeFileSync(path.join(inbox, 'requests', `${id}.md`), `# Запрос ${id}\n\nЗачем это нужно: проверить тестовый сценарий.\n`, 'utf8');
  const answerText = `# Ответ\n\n**Статус обработки:** получен — на проверке\n**Импакт:** нет — тест\n\n${answer}\n`;
  const answerPath = path.join(inbox, 'answers', `${id}.answer.md`);
  const manifestPath = path.join(work, 'research', id, 'манифест.json');
  fs.writeFileSync(answerPath, answerText, 'utf8');
  fs.utimesSync(answerPath, new Date(stageAtMs), new Date(stageAtMs));
  fs.writeFileSync(manifestPath, JSON.stringify({
    статус: manifestStatus,
    завершено: new Date(stageAtMs).toISOString(),
    первоисточники: { ссылок: 2, сохранено: 0 },
    поиск: {
      тип: 'тестовый-поиск',
      этапы: [
        { id: '1', название: 'этап A', модель: 'Модель-A', завершён: new Date(stageAtMs - 60000).toISOString(), sha256: N.хэшОтвета('этап A') },
        { id: '2', название: 'этап B', модель: 'Модель-B', завершён: new Date(stageAtMs).toISOString(), sha256: N.хэшОтвета('этап B') },
      ],
    },
    ответ: { записан: new Date(stageAtMs).toISOString(), sha256: N.хэшОтвета(answerText), байт: Buffer.byteLength(answerText, 'utf8'), автор: 'watcher' },
  }, null, 2), 'utf8');
  fs.utimesSync(manifestPath, new Date(stageAtMs), new Date(stageAtMs));
  if (claimStatus !== null) {
    fs.writeFileSync(path.join(work, 'inbox-claims', `${id}.json`), JSON.stringify({ requestId: id, sessionId, title: 'Запрос: тестовый сценарий', status: claimStatus, claimedAt: new Date().toISOString() }, null, 2), 'utf8');
  }
  return { root, id, inbox, work, stageAtMs };
}

function patchAnswer(root, id, text, atMs = Date.now()) {
  const p = path.join(root, 'inbox', 'answers', `${id}.answer.md`);
  fs.writeFileSync(p, `# Ответ\n\n**Статус обработки:** получен — на проверке\n**Импакт:** нет — тест\n\n${text}\n`, 'utf8');
  fs.utimesSync(p, new Date(atMs), new Date(atMs));
}

test('готовый ответ сразу доставляет промпт владельцу без флагов в ответе', async (t) => {
  const bus = await mockBus();
  t.after(() => bus.server.close());
  const { root, id } = makeRoot();
  const before = fs.readFileSync(path.join(root, 'inbox', 'answers', `${id}.answer.md`), 'utf8');
  const r = await N.уведомитьОГотовности({ root, requestId: id, busUrl: bus.url, now: Date.now() });
  assert.equal(r.ok, true);
  assert.equal(r.итог[0].action, 'delivered');
  assert.equal(bus.state.injectCalls.length, 1);
  assert.equal(bus.state.injectCalls[0].sessionId, 'session-owner');
  assert.match(bus.state.injectCalls[0].text, /\[inbox\]/);
  assert.match(bus.state.injectCalls[0].text, /req_test/);
  assert.ok(!bus.state.injectCalls[0].text.includes('Секретный ответ'));
  assert.equal(fs.readFileSync(path.join(root, 'inbox', 'answers', `${id}.answer.md`), 'utf8'), before);
  const st = N.состояние(root);
  assert.equal(st.records[id].status, 'delivered');
  assert.equal(st.records[id].messageId, 'msg-1');
  const second = await N.уведомитьОГотовности({ root, requestId: id, busUrl: bus.url, now: Date.now() + 1000 });
  assert.equal(second.итог[0].action, 'delivered_waiting');
  assert.equal(bus.state.injectCalls.length, 1);
});

test('владелец сам правит ответ — повторного промпта нет; новый владелец — новый цикл', async (t) => {
  const bus = await mockBus();
  t.after(() => bus.server.close());
  const { root, id } = makeRoot();
  const now = Date.now();
  await N.уведомитьОГотовности({ root, requestId: id, busUrl: bus.url, now });
  patchAnswer(root, id, 'Это уже исправленная версия ответа');
  await N.уведомитьОГотовности({ root, requestId: id, busUrl: bus.url, now: now + 2000 });
  assert.equal(bus.state.injectCalls.length, 1);
  assert.equal(N.состояние(root).records[id].status, 'delivered');
  const claimPath = path.join(root, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'inbox-claims', `${id}.json`);
  const claim = JSON.parse(fs.readFileSync(claimPath, 'utf8'));
  claim.sessionId = 'session-owner-2';
  fs.writeFileSync(claimPath, JSON.stringify(claim, null, 2));
  bus.state.sessions.push({ id: 'session-owner-2', running: false, hasAgent: true });
  await N.уведомитьОГотовности({ root, requestId: id, busUrl: bus.url, now: now + 3000 });
  assert.equal(bus.state.injectCalls.length, 2);
  assert.equal(bus.state.injectCalls[1].sessionId, 'session-owner-2');
});

test('сбой шины оставляет pending и успешно повторяет с тем же событием', async (t) => {
  const bus = await mockBus();
  t.after(() => bus.server.close());
  const { root, id } = makeRoot();
  const now = Date.now();
  bus.state.failInject = 1;
  const first = await N.уведомитьОГотовности({ root, requestId: id, busUrl: bus.url, now, retryMs: 0 });
  assert.equal(first.итог[0].action, 'pending');
  assert.equal(N.состояние(root).records[id].status, 'pending');
  const second = await N.уведомитьОГотовности({ root, requestId: id, busUrl: bus.url, now: now + 1000, retryMs: 0 });
  assert.equal(second.итог[0].action, 'delivered');
  assert.equal(bus.state.injectCalls.length, 2);
});

test('закрытый claim и отсутствующий владелец дают resolved/unrouted и не шлют промпт', async (t) => {
  const bus = await mockBus();
  t.after(() => bus.server.close());
  const closed = makeRoot({ id: 'req_closed', claimStatus: 'closed' });
  const r1 = await N.уведомитьОГотовности({ root: closed.root, requestId: closed.id, busUrl: bus.url });
  assert.equal(r1.итог[0].action, 'resolved');
  const noClaim = makeRoot({ id: 'req_unowned', claimStatus: null });
  const r2 = await N.уведомитьОГотовности({ root: noClaim.root, requestId: noClaim.id, busUrl: bus.url });
  assert.equal(r2.итог[0].action, 'unrouted');
  assert.equal(bus.state.injectCalls.length, 0);
});

test('одно напоминание после 10 минут; дубль — только через 5 часов после последнего этапа поиска', async (t) => {
  const bus = await mockBus();
  t.after(() => bus.server.close());
  const stageAtMs = Date.now() - 60000;
  const { root, id } = makeRoot({ stageAtMs });
  const t0 = Date.now();
  const first = await N.уведомитьОГотовности({ root, requestId: id, busUrl: bus.url, now: t0, remindMin: 10, duplicateMin: 300 });
  assert.equal(first.итог[0].action, 'delivered');
  const remind = await N.уведомитьОГотовности({ root, requestId: id, busUrl: bus.url, now: t0 + 11 * 60000, remindMin: 10, duplicateMin: 300 });
  assert.equal(remind.итог[0].action, 'reminded');
  assert.match(bus.state.injectCalls[1].text, /\[inbox-reminder\]/);
  // Возрастных напоминаний больше нет.
  const quiet = await N.уведомитьОГотовности({ root, requestId: id, busUrl: bus.url, now: t0 + 60 * 60000, remindMin: 10, duplicateMin: 300 });
  assert.equal(quiet.итог[0].action, 'delivered_waiting');
  assert.equal(bus.state.injectCalls.length, 2);
  assert.equal(bus.state.createCalls.length, 0);
  // До 5 часов после завершения последнего этапа дубля нет.
  const before = await N.уведомитьОГотовности({ root, requestId: id, busUrl: bus.url, now: stageAtMs + 299 * 60000, remindMin: 10, duplicateMin: 300 });
  assert.equal(before.итог[0].action, 'delivered_waiting');
  assert.equal(bus.state.injectCalls.length, 2);
  // Через 5 часов — один дублирующий промпт тому же владельцу; новую сессию не создаём.
  const dup = await N.уведомитьОГотовности({ root, requestId: id, busUrl: bus.url, now: stageAtMs + 300 * 60000 + 1000, remindMin: 10, duplicateMin: 300 });
  assert.equal(dup.итог[0].action, 'duplicated');
  assert.equal(dup.итог[0].kind, 'duplicate');
  assert.equal(bus.state.injectCalls.length, 3);
  assert.equal(bus.state.injectCalls[2].sessionId, 'session-owner');
  assert.match(bus.state.injectCalls[2].text, /\[inbox-duplicate\]/);
  assert.match(bus.state.injectCalls[2].text, /После завершения последнего этапа поиска/);
  assert.equal(bus.state.createCalls.length, 0);
  // После единственного дубля — больше ничего.
  await N.уведомитьОГотовности({ root, requestId: id, busUrl: bus.url, now: stageAtMs + 700 * 60000, remindMin: 10, duplicateMin: 300 });
  assert.equal(bus.state.injectCalls.length, 3);
});

test('правка владельца после автогенерации: после 10 минут не трогаем; один дубль через 5 часов после последней правки', async (t) => {
  const bus = await mockBus();
  t.after(() => bus.server.close());
  const stageAtMs = Date.now() - 60000;
  const { root, id } = makeRoot({ stageAtMs });
  const t0 = Date.now();
  const first = await N.уведомитьОГотовности({ root, requestId: id, busUrl: bus.url, now: t0, remindMin: 10, duplicateMin: 300 });
  assert.equal(first.итог[0].action, 'delivered');
  const editAt = t0 + 5 * 60000;
  patchAnswer(root, id, 'Владелец сам доработал ответ', editAt);
  // Прошло 11 минут после правки владельца — это не повод для напоминания.
  const waiting = await N.уведомитьОГотовности({ root, requestId: id, busUrl: bus.url, now: editAt + 11 * 60000, remindMin: 10, duplicateMin: 300 });
  assert.equal(waiting.итог[0].action, 'owner_editing_waiting');
  assert.equal(bus.state.injectCalls.length, 1);
  const before = await N.уведомитьОГотовности({ root, requestId: id, busUrl: bus.url, now: editAt + 299 * 60000, remindMin: 10, duplicateMin: 300 });
  assert.equal(before.итог[0].action, 'owner_editing_waiting');
  assert.equal(bus.state.injectCalls.length, 1);
  const dup = await N.уведомитьОГотовности({ root, requestId: id, busUrl: bus.url, now: editAt + 300 * 60000 + 1000, remindMin: 10, duplicateMin: 300 });
  assert.equal(dup.итог[0].action, 'duplicated');
  assert.equal(dup.итог[0].kind, 'duplicate_edited');
  assert.equal(bus.state.injectCalls.length, 2);
  assert.equal(bus.state.injectCalls[1].sessionId, 'session-owner');
  assert.match(bus.state.injectCalls[1].text, /\[inbox-duplicate\]/);
  assert.match(bus.state.injectCalls[1].text, /уже обрабатывался/);
  assert.ok(!bus.state.injectCalls[1].text.includes('Секретный ответ'));
  assert.equal(bus.state.createCalls.length, 0);
  await N.уведомитьОГотовности({ root, requestId: id, busUrl: bus.url, now: editAt + 800 * 60000, remindMin: 10, duplicateMin: 300 });
  assert.equal(bus.state.injectCalls.length, 2);
});

test('если владелец уже правил ответ до первого прохода, стартовый промпт не шлём', async (t) => {
  const bus = await mockBus();
  t.after(() => bus.server.close());
  const stageAtMs = Date.now() - 3600000;
  const { root, id } = makeRoot({ stageAtMs });
  const editAt = Date.now() - 60000;
  patchAnswer(root, id, 'Ответ уже доработан владельцем', editAt);
  const r = await N.уведомитьОГотовности({ root, requestId: id, busUrl: bus.url, now: Date.now(), remindMin: 10, duplicateMin: 300 });
  assert.equal(r.итог[0].action, 'owner_editing_seen');
  assert.equal(bus.state.injectCalls.length, 0);
  assert.equal(N.состояние(root).records[id].status, 'owner_editing');
  const dup = await N.уведомитьОГотовности({ root, requestId: id, busUrl: bus.url, now: editAt + 300 * 60000 + 1000, remindMin: 10, duplicateMin: 300 });
  assert.equal(dup.итог[0].action, 'duplicated');
  assert.equal(dup.итог[0].kind, 'duplicate_edited');
  assert.equal(bus.state.injectCalls.length, 1);
});

test('работающая сессия-владелец не получает напоминаний и дублей', async (t) => {
  const bus = await mockBus({ sessions: [{ id: 'session-owner', running: true, hasAgent: true }] });
  t.after(() => bus.server.close());
  const { root, id } = makeRoot();
  const t0 = Date.now();
  const first = await N.уведомитьОГотовности({ root, requestId: id, busUrl: bus.url, now: t0, remindMin: 10, duplicateMin: 300 });
  assert.equal(first.итог[0].action, 'delivered');
  // Владелец всё ещё работает спустя 6 часов: ни напоминания, ни дубля.
  const busy = await N.уведомитьОГотовности({ root, requestId: id, busUrl: bus.url, now: t0 + 360 * 60000, remindMin: 10, duplicateMin: 300 });
  assert.equal(busy.итог[0].action, 'owner_running');
  assert.equal(bus.state.injectCalls.length, 1);
  assert.equal(bus.state.createCalls.length, 0);
});

test('дублирование отключается нулём: после напоминания больше ничего не отправляется', async (t) => {
  const bus = await mockBus();
  t.after(() => bus.server.close());
  const { root, id } = makeRoot();
  const t0 = Date.now();
  await N.уведомитьОГотовности({ root, requestId: id, busUrl: bus.url, now: t0, remindMin: 10, duplicateMin: 0 });
  await N.уведомитьОГотовности({ root, requestId: id, busUrl: bus.url, now: t0 + 11 * 60000, remindMin: 10, duplicateMin: 0 });
  assert.equal(bus.state.injectCalls.length, 2);
  await N.уведомитьОГотовности({ root, requestId: id, busUrl: bus.url, now: t0 + 24 * 3600000, remindMin: 10, duplicateMin: 0 });
  assert.equal(bus.state.injectCalls.length, 2);
  assert.equal(bus.state.createCalls.length, 0);
});

test('если исходная сессия пропала, новая создаётся сразу и владение переносится', async (t) => {
  const bus = await mockBus({ missingOwner: true });
  t.after(() => bus.server.close());
  const { root, id } = makeRoot();
  const now = Date.now();
  const r = await N.уведомитьОГотовности({ root, requestId: id, busUrl: bus.url, now });
  assert.equal(r.итог[0].action, 'recovered');
  assert.equal(bus.state.createCalls.length, 1);
  assert.equal(bus.state.injectCalls.length, 2);
  assert.equal(bus.state.injectCalls[0].sessionId, 'session-owner');
  assert.equal(bus.state.injectCalls[1].sessionId, 'session-successor');
  assert.match(bus.state.injectCalls[1].text, /\[inbox-recovery\]/);
  const claim = JSON.parse(fs.readFileSync(path.join(root, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'inbox-claims', `${id}.json`), 'utf8'));
  assert.equal(claim.sessionId, 'session-successor');
});

test('сухой прогон ничего не отправляет и не меняет состояние', async (t) => {
  const bus = await mockBus();
  t.after(() => bus.server.close());
  const { root, id } = makeRoot();
  const r = await N.уведомитьОГотовности({ root, requestId: id, busUrl: bus.url, dryRun: true });
  assert.equal(r.итог[0].action, 'would_send');
  assert.equal(bus.state.injectCalls.length, 0);
  assert.equal(fs.existsSync(N.пути(root).state), false);
});
