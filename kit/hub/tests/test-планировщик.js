// Проверка общего планировщика сети: пауза с джиттером на хост, persisted-бюджет,
// backoff на 403/429/503/5xx, Retry-After, сброс после успеха и интеграция с сеть.js.
// Запуск: node kit/hub/tests/test-планировщик.js
'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'planner-test-'));
process.env.HUB_DATA = path.join(tempRoot, 'hub-data');
const { создатьПланировщик, разобратьRetryAfter } = require('../src/планировщик');

let passed = 0;
function ok(name, condition) {
  assert.ok(condition, name);
  passed += 1;
  console.log(`  ✓ ${name}`);
}

function newBox(name, settings = {}, random = () => 0.5) {
  const file = path.join(tempRoot, `${name}.json`);
  let now = Date.parse('2026-12-22T12:00:00Z');
  const waits = [];
  const sched = создатьПланировщик({
    файл: file,
    настройки: settings,
    сейчас: () => now,
    ждать: async (ms) => { waits.push(ms); now += ms; },
    случайного: random,
  });
  return { file, sched, waits, get now() { return now; }, advance(ms) { now += ms; } };
}

(async () => {
  console.log('пауза с джиттером и независимость хостов');
  {
    const b = newBox('jitter', { интервалХостаМс: 1000, джиттерХостаМс: 600, максНаХостЗаЧас: 20 }, () => 0.5);
    const first = await b.sched.ожидатьСлот('https://example.org/a');
    const second = await b.sched.ожидатьСлот('https://example.org/b');
    const other = await b.sched.ожидатьСлот('https://other.org/x');
    ok('первый запрос на хост без ожидания', first.waitMs === 0);
    ok('второй запрос на тот же хост ждёт 1000 + джиттер 300', second.waitMs === 1300 && b.waits[0] === 1300);
    ok('другой хост не ждёт паузу первого', other.waitMs === 0 && other.host === 'other.org');
  }

  console.log('\npersisted-состояние переживает новый экземпляр');
  {
    const b = newBox('persist', { интервалХостаМс: 1000, джиттерХостаМс: 0, максНаХостЗаЧас: 20 });
    await b.sched.ожидатьСлот('https://example.org/a');
    const before = b.now;
    const sched2 = создатьПланировщик({
      файл: b.file,
      настройки: { интервалХостаМс: 1000, джиттерХостаМс: 0, максНаХостЗаЧас: 20 },
      сейчас: () => before,
      ждать: async () => {},
      случайного: () => 0,
    });
    const next = await sched2.ожидатьСлот('https://example.org/b');
    ok('новый экземпляр видит прошлый запрос хоста и ждёт интервал', next.waitMs === 1000);
    ok('файл состояния и глобальный журнал сохранены', fs.existsSync(b.file) && sched2.сколькоЗаЧас() === 2);
  }

  console.log('\nчасовые бюджеты: глобальный и на хост');
  {
    const b = newBox('budget-global', { интервалХостаМс: 0, джиттерХостаМс: 0, максЗаЧас: 3, максНаХостЗаЧас: 10 });
    await b.sched.ожидатьСлот('https://a.org/1');
    await b.sched.ожидатьСлот('https://b.org/1');
    await b.sched.ожидатьСлот('https://c.org/1');
    await assert.rejects(() => b.sched.ожидатьСлот('https://d.org/1'), /часовой бюджет сети исчерпан/);
    ok('после 3 глобальных слотов четвёртый отклонён', true);
    b.advance(60 * 60 * 1000 + 1);
    const after = await b.sched.ожидатьСлот('https://d.org/1');
    ok('после окна в час бюджет освобождается', after.waitMs === 0);

    const h = newBox('budget-host', { интервалХостаМс: 0, джиттерХостаМс: 0, максЗаЧас: 10, максНаХостЗаЧас: 2 });
    await h.sched.ожидатьСлот('https://a.org/1');
    await h.sched.ожидатьСлот('https://a.org/2');
    await assert.rejects(() => h.sched.ожидатьСлот('https://a.org/3'), /часовой бюджет хоста/);
    const okOther = await h.sched.ожидатьСлот('https://b.org/1');
    ok('исчерпание хоста не блокирует другой хост', okOther.waitMs === 0);
  }

  console.log('\nbackoff, Retry-After и сброс после успеха');
  {
    const b = newBox('backoff', {
      интервалХостаМс: 0, джиттерХостаМс: 0, максНаХостЗаЧас: 20,
      базаBackoffМс: 1000, максBackoffМс: 60000, джиттерBackoffМс: 0,
    }, () => 0);
    await b.sched.ожидатьСлот('https://example.org/1');
    const r1 = await b.sched.зафиксироватьИсход('https://example.org/1', { ok: false, status: 403 });
    ok('403 даёт base backoff', r1.backoffUntil === b.now + 1000 && r1.failures === 1);
    const r2 = await b.sched.зафиксироватьИсход('https://example.org/2', { ok: false, status: 429, retryAfter: '7' });
    ok('429 с Retry-After 7s: экспонента 2s не перебивает заголовок', r2.backoffUntil === b.now + 7000 && r2.failures === 2);
    const waited = await b.sched.ожидатьСлот('https://example.org/3');
    ok('следующий слот ждёт backoff хоста', waited.waitMs >= 7000);
    const r3 = await b.sched.зафиксироватьИсход('https://example.org/3', { ok: true });
    ok('успех сбрасывает failures и backoff', r3.failures === 0 && r3.backoffUntil === 0);
    const noWait = await b.sched.ожидатьСлот('https://example.org/4');
    ok('после успеха backoff снят', noWait.waitMs === 0);
    const r404 = await b.sched.зафиксироватьИсход('https://example.org/4', { ok: false, status: 404 });
    ok('404 не включает ban-backoff', r404.failures === 0 && r404.backoffUntil === 0);
    const r502 = await b.sched.зафиксироватьИсход('https://example.org/4', { ok: false, status: 502 });
    ok('502 включает backoff', r502.failures === 1 && r502.backoffUntil > b.now);
  }

  console.log('\nразбор Retry-After');
  {
    const now = Date.parse('2026-12-22T12:00:00Z');
    ok('секунды', разобратьRetryAfter('120', now) === 120000);
    ok('HTTP-дата', разобратьRetryAfter('Tue, 22 Dec 2026 12:01:00 GMT', now) === 60000);
    ok('пустое значение', разобратьRetryAfter('', now) === 0 && разобратьRetryAfter('мусор', now) === 0);
  }

  console.log('\nинтеграция с сеть.js: 429 пишет backoff и Retry-After');
  {
    const сеть = require('../src/сеть');
    const планировщик = require('../src/планировщик');
    сеть.сброситьСчётчики();
    const originalFetch = global.fetch;
    try {
      global.fetch = async () => new Response('limit', { status: 429, headers: { 'retry-after': '3', 'content-type': 'text/plain' } });
      await assert.rejects(() => сеть.получить('https://example.org/limited'), /HTTP 429/);
      const st = JSON.parse(fs.readFileSync(планировщик.файл, 'utf8'));
      const h = st.хосты['example.org'];
      ok('сеть.получить записал хост, статус backoff и Retry-After', Boolean(h) && h.failures === 1 && h.backoffUntil >= Date.now() + 2500);
      global.fetch = async () => new Response('ok', { status: 200, headers: { 'content-type': 'text/plain' } });
      сеть.сброситьСчётчики();
      const res = await сеть.получить('https://example.org/ok');
      ok('успешный GET возвращает тело и считает запрос', res.статус === 200 && res.тело === 'ok' && сеть.сколькоЗаЧас() === 1);
    } finally {
      global.fetch = originalFetch;
    }
  }

  fs.rmSync(tempRoot, { recursive: true, force: true });
  console.log(`\nИТОГ: пройдено ${passed}, провалено 0`);
})().catch((error) => {
  console.error(error && error.stack || error);
  try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch { /* */ }
  console.error('\nИТОГ: провалено');
  process.exit(1);
});
