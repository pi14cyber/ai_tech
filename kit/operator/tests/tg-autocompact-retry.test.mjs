import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';

// Интеграционный регресс по РЕАЛЬНОМУ module.js Telegram-модуля:
// max-tokens -> onTurnEnd -> /compact -> (только при compacted:true) /inject
// с ровно последним пользовательским текстом. Сеть подменена локальной шиной.
const MODULE_JS = process.env.TG_MODULE_JS || 'C:/Users/misha/Documents/deepseek-harness/default-workspace/tg-bridge/module.js';
const SID = 'session-autocompact-retry-12345678';
const USER_TEXT = 'Повтори именно этот последний пользовательский текст после сжатия.';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('реальный module.js: max-tokens → успешный /compact → /inject последнего пользовательского текста', async (t) => {
  if (!fs.existsSync(MODULE_JS)) return t.skip('module.js недоступен: ' + MODULE_JS);
  const source = fs.readFileSync(MODULE_JS, 'utf8');
  assert.match(source, /void main\(\);\s*$/, 'ожидается штатная точка входа module.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-autocompact-retry-'));
  const calls = [];
  let order = 0;
  const server = http.createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    let body = null; try { body = raw ? JSON.parse(raw) : null; } catch {}
    const entry = { order: ++order, method: req.method, path: req.url, body, at: Date.now() };
    calls.push(entry);
    res.setHeader('content-type', 'application/json');
    if (req.url === '/compact') {
      await wait(80); // /inject обязан ждать успешный ответ compact
      res.end(JSON.stringify({ ok: true, compacted: true }));
    } else if (req.url === '/inject') {
      res.end(JSON.stringify({ ok: true, sessionId: SID, messageId: 'retry-test-message' }));
    } else if (commonBotRoute(req.url)) {
      calls[calls.length - 1].bot = true;
      res.end(JSON.stringify({ ok: true, result: { message_id: 7000 + order } }));
    } else {
      res.end(JSON.stringify({ ok: true }));
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = server.address().port;
  const base = 'http://127.0.0.1:' + port;
  const cfg = path.join(tmp, 'module-config.json');
  fs.writeFileSync(cfg, JSON.stringify({
    enabled: true, notifyChatId: 520681058, allowedChatIds: [520681058], settleMs: 10,
    logLevel: 'info', digestToolLimit: 12, digestButton: false, autoCompactOnMaxTokens: true,
  }), 'utf8');
  const saved = {};
  const env = {
    TG_MODULE_CONFIG: cfg, TG_MODULE_LOG: path.join(tmp, 'module.log'),
    TG_MODULE_CARDS: path.join(tmp, 'prompt-cards.json'), TG_MODULE_PENDING: path.join(tmp, 'pending-injections.json'),
    TG_BRIDGE_URL: base, TG_BUS_URL: base, TG_BUS_TOKEN_FILE: path.join(tmp, 'bus-token.txt'),
    TG_CREDENTIALS_FILE: path.join(tmp, 'credentials.yaml'), DSH_HOME: tmp, TELEGRAM_BOT_TOKEN: 'test-token',
  };
  fs.writeFileSync(env.TG_BUS_TOKEN_FILE, 'test-bus-token', 'utf8');
  for (const [k, v] of Object.entries(env)) { saved[k] = process.env[k]; process.env[k] = v; }
  t.after(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } fs.rmSync(tmp, { recursive: true, force: true }); });
  // Запускаем реальный исходник без main(), с тестовым botToken и доступом к onFrame.
  const instrumented = source.replace(/void main\(\);\s*$/, `module.exports.__tgTest = { onFrame, stateFor }; botToken = 'test-token';`);
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', '__dirname', '__filename', instrumented)(
    createRequire(MODULE_JS), mod, mod.exports, path.dirname(MODULE_JS), MODULE_JS);
  const tg = mod.exports.__tgTest;
  assert.equal(typeof tg.onFrame, 'function');

  // Отрицательный контроль: обычный completed-ход не запускает compact/retry.
  await tg.onFrame({ seq: 1, sessionId: SID, type: 'user/message', data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Обычный запрос без переполнения.' }] } });
  await tg.onFrame({ seq: 2, sessionId: SID, type: 'turn/end', data: { turn: 10, reason: { kind: 'completed' } } });
  await wait(500);
  assert.equal(calls.filter((c) => c.path === '/compact').length, 0, 'completed не вызывает compact');
  assert.equal(calls.filter((c) => c.path === '/inject').length, 0, 'completed не повторяет ввод');

  // Боевой путь: user/message -> turn/end max-tokens -> /compact -> /inject.
  const beforeMax = calls.length;
  await tg.onFrame({ seq: 3, sessionId: SID, type: 'user/message', data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: USER_TEXT }] } });
  await tg.onFrame({ seq: 4, sessionId: SID, type: 'turn/end', data: { turn: 147, reason: { kind: 'max-tokens' } } });
  await wait(1000);
  const after = calls.slice(beforeMax);
  const compact = after.filter((c) => c.path === '/compact');
  const inject = after.filter((c) => c.path === '/inject');
  assert.equal(compact.length, 1, 'max-tokens порождает ровно один /compact');
  assert.deepEqual(compact[0].body, { sessionId: SID });
  assert.equal(inject.length, 1, 'успешный compact порождает ровно один повторный /inject');
  assert.equal(inject[0].body.sessionId, SID);
  assert.equal(inject[0].body.text, USER_TEXT, 'повторяется ровно последний пользовательский текст');
  assert.ok(compact[0].order < inject[0].order, '/inject отправлен только после запроса compact');
  assert.ok(inject[0].at - compact[0].at >= 70, '/inject дождался ответа compact');
  const bot = after.filter((c) => c.bot);
  assert.ok(bot.some((c) => c.body && /Достигнут лимит токенов/.test(String(c.body.text || ''))), 'штатная TG-диагностика max-tokens сохранена');
  const logText = fs.readFileSync(env.TG_MODULE_LOG, 'utf8');
  assert.match(logText, /max-tokens → запрашиваю \/compact/);
  assert.match(logText, /compact выполнен, повторяю последний запрос/);
  assert.match(logText, /повтор после compact отправлен/);
  const witness = {
    module: MODULE_JS, moduleSha256: createHash('sha256').update(source).digest('hex'),
    sessionId: SID, lastUserText: USER_TEXT,
    calls: after.map(({ order, method, path: url, body, at, bot }) => ({ order, method, path: url, body, at, bot: !!bot })),
  };
  console.log('WITNESS_AUTOCOMPACT ' + JSON.stringify(witness));
});

function commonBotRoute(url) { return typeof url === 'string' && /^\/bot[^/]+\/(sendMessage|editMessageText|answerCallbackQuery|setMyCommands)$/.test(url); }
