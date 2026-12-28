#!/usr/bin/env node
'use strict';

/**
 * Регресс rep_0014: запрос из активной сессии получает владельца при
 * регистрации, без владельца регистрация и внешняя отработка отказывают,
 * а готовый ответ доставляется нотификатором ровно в сессию-заказчика.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawnSync } = require('node:child_process');
const REPO = path.resolve(__dirname, '..', '..', '..');
const N = require('../../inbox/src/research/inbox-notify');
const RUNNER = path.join(REPO, 'kit', 'hub', 'tools', 'отработать-инбокс.js');
const README = [
  '# Входящие',
  '',
  '| Дата | Файл | Что взято | Депозит | Кейс | Куда выехал | Статус |',
  '|---|---|---|---|---|---|---|',
  '',
].join('\n');

function makeRoot(t, id) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-inbox-autobind-'));
  for (const rel of ['inbox/requests', 'inbox/answers', 'hub/.state/inbox-claims',
    'hub/knowledge/research', 'kit/checks/tests']) {
    fs.mkdirSync(path.join(root, rel), { recursive: true });
  }
  for (const name of ['inbox.py', 'inbox_owner.py', 'review_claims.py']) {
    fs.copyFileSync(path.join(REPO, 'kit', 'checks', 'tests', name),
      path.join(root, 'kit', 'checks', 'tests', name));
  }
  fs.writeFileSync(path.join(root, 'inbox', 'README.md'), README, 'utf8');
  fs.writeFileSync(path.join(root, 'inbox', 'requests', `${id}.md`),
    `# Запрос ${id}\n\nПроверка владельца и доставки.\n`, 'utf8');
  fs.writeFileSync(path.join(root, 'inbox', 'answers', `${id}.answer.md`),
    '# Ответ\n\n**Статус обработки:** в очереди\n', 'utf8');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function runPy(root, script, args, sid) {
  const env = { ...process.env };
  delete env.DSH_SESSION_ID;
  if (sid !== undefined && sid !== null) env.DSH_SESSION_ID = sid;
  return spawnSync('python', ['-X', 'utf8', path.join(root, 'kit', 'checks', 'tests', script), ...args],
    { cwd: root, env, encoding: 'utf8', timeout: 20000 });
}

test('DSH_SESSION_ID автоматически закрепляет запрос, и notifier доставляет готовый ответ владельцу', async (t) => {
  const id = 'req_auto_owned';
  const sid = 'session-owner-auto';
  const root = makeRoot(t, id);
  const reg = runPy(root, 'inbox.py', ['запрос', id, '--тема', 'Автопривязка заказчика'], sid);
  assert.equal(reg.status, 0, reg.stderr || reg.stdout);
  assert.match(reg.stdout, new RegExp(`владелец сессии: ${sid}`));
  const claimPath = path.join(root, 'hub', '.state', 'inbox-claims', `${id}.json`);
  assert.equal(JSON.parse(fs.readFileSync(claimPath, 'utf8')).sessionId, sid);
  const st = runPy(root, 'inbox_owner.py', ['статус', '--json', '--session', sid]);
  assert.equal(st.status, 0, st.stderr || st.stdout);
  const shown = JSON.parse(st.stdout).claims;
  assert.equal(shown.length, 1);
  assert.equal(shown[0].requestId, id);
  assert.equal(shown[0].sessionId, sid);

  // Внешний watcher записал готовый ответ и манифест — событие окончания.
  const now = Date.now();
  const baseline = now - 1000;
  const answer = '# Ответ\n\n**Статус обработки:** получен — на проверке\n\nГотовый ответ для владельца.\n';
  const answerPath = path.join(root, 'inbox', 'answers', `${id}.answer.md`);
  fs.writeFileSync(answerPath, answer, 'utf8');
  const manifestPath = path.join(root, 'hub', 'knowledge', 'research', id, 'манифест.json');
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, JSON.stringify({
    id, статус: 'ответ записан', завершено: new Date(baseline).toISOString(),
    поиск: { этапы: [{ id: '1', завершён: new Date(now - 60000).toISOString() }] },
    ответ: { записан: new Date(baseline).toISOString(), sha256: N.хэшОтвета(answer), байт: Buffer.byteLength(answer), автор: 'watcher' },
  }), 'utf8');

  const injects = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {};
      res.setHeader('content-type', 'application/json');
      if (req.method === 'GET' && req.url === '/sessions') {
        res.end(JSON.stringify({ ok: true, sessions: [{ id: sid, running: false, hasAgent: true }] }));
      } else if (req.method === 'POST' && req.url === '/inject') {
        injects.push(body);
        res.end(JSON.stringify({ ok: true, sessionId: body.sessionId, messageId: 'msg-autobind-1' }));
      } else {
        res.statusCode = 404;
        res.end(JSON.stringify({ ok: false }));
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const busUrl = `http://127.0.0.1:${server.address().port}`;
  const result = await N.обработатьГотовые(root, { busUrl, token: '', now, retryMs: 0 });
  assert.equal(result.length, 1);
  assert.equal(result[0].action, 'delivered');
  assert.equal(result[0].sessionId, sid);
  assert.equal(injects.length, 1);
  assert.equal(injects[0].sessionId, sid);
  assert.match(injects[0].text, new RegExp(`^\\[inbox\\] Ответ по ${id} готов и записан\\.`));
  const notifierState = JSON.parse(fs.readFileSync(path.join(root, 'hub', '.state', 'inbox-notifier', 'state.json'), 'utf8'));
  assert.equal(notifierState.records[id].status, 'delivered');
  assert.equal(notifierState.records[id].sessionId, sid);
  assert.equal(notifierState.records[id].messageId, 'msg-autobind-1');
  const journal = fs.readFileSync(path.join(root, 'hub', '.state', 'inbox-notifier', 'journal.jsonl'), 'utf8')
    .trim().split(/\r?\n/).map((line) => JSON.parse(line));
  assert.ok(journal.some((e) => e.event === 'delivered' && e.requestId === id && e.sessionId === sid && e.messageId === 'msg-autobind-1'));
  assert.ok(!journal.some((e) => e.event === 'unrouted' && e.requestId === id));
});

test('без DSH_SESSION_ID запрос не регистрируется, а внешний runner отказывает без владельца', (t) => {
  const id = 'req_no_owner';
  const root = makeRoot(t, id);
  const before = fs.readFileSync(path.join(root, 'inbox', 'README.md'), 'utf8');
  const denied = runPy(root, 'inbox.py', ['запрос', id, '--тема', 'Без владельца'], null);
  assert.notEqual(denied.status, 0, 'старая версия молча возвращала 0 и оставляла unrouted');
  assert.match(denied.stdout + denied.stderr, /DSH_SESSION_ID/);
  assert.match(denied.stdout + denied.stderr, /--session/);
  assert.match(denied.stdout + denied.stderr, /не зарегистрирован/);
  const claimPath = path.join(root, 'hub', '.state', 'inbox-claims', `${id}.json`);
  assert.ok(!fs.existsSync(claimPath), 'отказ не должен оставлять claim');
  assert.equal(fs.readFileSync(path.join(root, 'inbox', 'README.md'), 'utf8'), before, 'отказ не должен добавлять строку журнала');

  // Даже если пара файлов уже лежит в инбоксе без claim, runner не запускает
  // внешнюю отработку, пока владелец явно не закреплён.
  const runner = spawnSync(process.execPath, [RUNNER, `--корень=${root}`, `--id=${id}`],
    { encoding: 'utf8', timeout: 10000 });
  assert.equal(runner.status, 9, runner.stderr || runner.stdout);
  assert.match(runner.stderr, /не закреплён/);
  assert.match(runner.stderr, /inbox_owner\.py взять/);
  assert.ok(!fs.existsSync(path.join(root, 'hub', 'knowledge', 'research', id)), 'runner не должен начинать сбор без владельца');

  // Для инструмента без наследования env (cua_run_code) владелец задаётся явно.
  const explicit = runPy(root, 'inbox.py', ['запрос', id, '--тема', 'Явный владелец', '--session', 'session-explicit-owner'], null);
  assert.equal(explicit.status, 0, explicit.stderr || explicit.stdout);
  assert.match(explicit.stdout, /владелец сессии: session-explicit-owner/);
  assert.equal(JSON.parse(fs.readFileSync(claimPath, 'utf8')).sessionId, 'session-explicit-owner');
});

test('запрос не перехватывает чужую сессию и не регистрируется при ошибке закрепления', (t) => {
  const id = 'req_claim_conflict';
  const root = makeRoot(t, id);
  const claimPath = path.join(root, 'hub', '.state', 'inbox-claims', `${id}.json`);
  fs.writeFileSync(claimPath, JSON.stringify({ requestId: id, sessionId: 'session-other', status: 'waiting' }), 'utf8');
  const beforeClaim = fs.readFileSync(claimPath, 'utf8');
  const beforeJournal = fs.readFileSync(path.join(root, 'inbox', 'README.md'), 'utf8');
  const denied = runPy(root, 'inbox.py', ['запрос', id, '--тема', 'Чужая заявка'], 'session-intruder');
  assert.notEqual(denied.status, 0, 'старая версия возвращала 0 после проглоченной ошибки claim');
  assert.match(denied.stdout + denied.stderr, /не удалось закрепить/);
  assert.equal(fs.readFileSync(claimPath, 'utf8'), beforeClaim);
  assert.equal(fs.readFileSync(path.join(root, 'inbox', 'README.md'), 'utf8'), beforeJournal);
});
