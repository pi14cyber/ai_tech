// Проверка общего планировщика сети: пауза с джиттером на хост, persisted-бюджет,
// backoff на 403/429/503/5xx, Retry-After, сброс после успеха и интеграция с сеть.js.
// Запуск: node kit/hub/tests/test-планировщик.js
'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'planner-test-'));
process.env.HUB_DATA = path.join(tempRoot, 'hub-data');
const { создатьПланировщик, разобратьRetryAfter } = require('../src/collectors/планировщик');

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
      базаBackoffМс: 1000, максBackoffМс: 60000, джиттерBackoffМс: 0, максRetryAfterМс: 3600000,
    }, () => 0);
    await b.sched.ожидатьСлот('https://blocked.example/1');
    const r1 = await b.sched.зафиксироватьИсход('https://blocked.example/1', { ok: false, status: 403 });
    ok('403 — терминальная блокировка без backoff', r1.blocked === true && r1.backoffUntil === 0);
    await assert.rejects(() => b.sched.ожидатьСлот('https://blocked.example/next'), (e) => e.код === 'blocked_host');
    ok('заблокированный по 403 хост не получает новый слот', b.sched.проверитьBackoff('https://blocked.example/next').reason === 'blocked');
    await b.sched.ожидатьСлот('https://throttle.example/1');
    const r2 = await b.sched.зафиксироватьИсход('https://throttle.example/1', { ok: false, status: 429, retryAfter: '7' });
    ok('429 с Retry-After 7s: экспонента 1s не перебивает заголовок', r2.backoffUntil === b.now + 7000 && r2.failures === 1);
    const waited = await b.sched.ожидатьСлот('https://throttle.example/2');
    ok('следующий слот ждёт backoff хоста', waited.waitMs >= 7000);
    const r3 = await b.sched.зафиксироватьИсход('https://throttle.example/2', { ok: true });
    ok('успех сбрасывает failures и backoff', r3.failures === 0 && r3.backoffUntil === 0);
    const noWait = await b.sched.ожидатьСлот('https://throttle.example/3');
    ok('после успеха backoff снят', noWait.waitMs === 0);
    const r404 = await b.sched.зафиксироватьИсход('https://throttle.example/3', { ok: false, status: 404 });
    ok('404 не включает ban-backoff', r404.failures === 0 && r404.backoffUntil === 0);
    const r502 = await b.sched.зафиксироватьИсход('https://throttle.example/3', { ok: false, status: 502 });
    ok('502 включает backoff', r502.failures === 1 && r502.backoffUntil > b.now);
    await b.sched.ожидатьСлот('https://cap.example/1');
    const r413 = await b.sched.зафиксироватьИсход('https://cap.example/1', { ok: false, status: 413 });
    ok('413 включает backoff даже без Retry-After', r413.failures === 1 && r413.backoffUntil > b.now);
    const rBig = await b.sched.зафиксироватьИсход('https://cap.example/2', { ok: false, status: 429, retryAfter: '999999' });
    ok('Retry-After ограничен максRetryAfterМс', rBig.backoffUntil === b.now + 3600000);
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
    const сеть = require('../src/collectors/сеть');
    const планировщик = require('../src/collectors/планировщик');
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

  console.log('\nпроверка backoff без сна и пакетный обход заблокированного хоста');
  {
    const b = newBox('deferred-check', { интервалХостаМс: 0, джиттерХостаМс: 0, базаBackoffМс: 10000, максBackoffМс: 60000, джиттерBackoffМс: 0 }, () => 0);
    await b.sched.ожидатьСлот('https://throttled.example/a');
    await b.sched.зафиксироватьИсход('https://throttled.example/a', { ok: false, status: 429 });
    const before = b.sched.сколькоЗаЧас();
    const check = b.sched.проверитьBackoff('https://throttled.example/b');
    ok('активный backoff виден без ожидания и не тратит слот', check.отложен === true && check.waitMs > 0 && b.sched.сколькоЗаЧас() === before);
    ok('другой хост не отложен', b.sched.проверитьBackoff('https://clean.example/b').отложен === false);
    b.advance(check.waitMs + 1);
    ok('после истечения backoff хост снова доступен', b.sched.проверитьBackoff('https://throttled.example/b').отложен === false);
    const blocked = newBox('blocked-403', { интервалХостаМс: 0, джиттерХостаМс: 0 }, () => 0);
    await blocked.sched.ожидатьСлот('https://waf.example/a');
    await blocked.sched.зафиксироватьИсход('https://waf.example/a', { ok: false, status: 403 });
    blocked.advance(365 * 24 * 3600 * 1000);
    ok('403 не разблокируется сам по времени', blocked.sched.проверитьBackoff('https://waf.example/b').reason === 'blocked');
    await assert.rejects(() => blocked.sched.ожидатьСлот('https://waf.example/b'), (e) => e.код === 'blocked_host');
  }
  {
    const box = fs.mkdtempSync(path.join(os.tmpdir(), 'planner-batch-'));
    try {
      const data = path.join(box, 'hubdata');
      const stateDir = path.join(data, 'state');
      fs.mkdirSync(stateDir, { recursive: true });
      fs.writeFileSync(path.join(stateDir, 'планировщик-сети.json'), JSON.stringify({
        version: 1, запросы: [], хосты: {
          'example.org': { lastAt: 0, failures: 1, backoffUntil: Date.now() + 10 * 60 * 1000 },
        },
      }), 'utf8');
      const queue = path.join(box, 'queue.json');
      fs.writeFileSync(queue, JSON.stringify([
        { url: 'https://example.org/blocked.pdf' },
        { url: 'https://127.0.0.1:1/second.pdf' },
      ]), 'utf8');
      const report = path.join(box, 'report.json');
      const started = Date.now();
      const res = spawnSync(process.execPath, [
        path.join(__dirname, '..', 'tools', 'первоисточник.js'),
        `--из=${queue}`, '--проект=ai_tech', '--источник=test_defer', '--вид=авто',
        `--корень=${data}`, `--архив=${path.join(data, 'archive')}`, `--отчёт=${report}`,
      ], { encoding: 'utf8', timeout: 15000, env: { ...process.env, HUB_DATA: data, HUB_ARCHIVE: path.join(data, 'archive') } });
      const elapsed = Date.now() - started;
      const reportData = JSON.parse(fs.readFileSync(report, 'utf8'));
      const retryFile = `${report}.отложенные.json`;
      const retryList = JSON.parse(fs.readFileSync(retryFile, 'utf8'));
      ok('заблокированный URL отложен и не ждёт 10 минут backoff',
        reportData.deferredCount === 1 && reportData.deferred[0].url === 'https://example.org/blocked.pdf' && elapsed < 8000);
      ok('остальные URL пачки обработаны', reportData.results.length === 1 && reportData.results[0].url === 'https://127.0.0.1:1/second.pdf');
      ok('отдельный список на повтор записан и содержит URL', Array.isArray(retryList) && retryList.length === 1 && retryList[0].url === 'https://example.org/blocked.pdf' && reportData.retryQueue === retryFile);
      ok('код возврата сообщает о неполной пачке (4: ошибка второго URL)', res.status === 4 && !res.error);
      const onlyQueue = path.join(box, 'only-blocked.json');
      const onlyReport = path.join(box, 'only-report.json');
      fs.writeFileSync(onlyQueue, JSON.stringify([{ url: 'https://example.org/blocked.pdf' }]), 'utf8');
      const onlyRes = spawnSync(process.execPath, [
        path.join(__dirname, '..', 'tools', 'первоисточник.js'),
        `--из=${onlyQueue}`, '--проект=ai_tech', '--источник=test_defer', '--вид=авто',
        `--корень=${data}`, `--архив=${path.join(data, 'archive')}`, `--отчёт=${onlyReport}`,
      ], { encoding: 'utf8', timeout: 15000, env: { ...process.env, HUB_DATA: data, HUB_ARCHIVE: path.join(data, 'archive') } });
      const onlyData = JSON.parse(fs.readFileSync(onlyReport, 'utf8'));
      ok('пачка только из отложенных даёт код 5 и не ждёт backoff', onlyRes.status === 5 && onlyData.deferredCount === 1 && onlyData.results.length === 0);
    } finally {
      fs.rmSync(box, { recursive: true, force: true });
    }
  }

  console.log('\nCrawl-delay из robots поднимает интервал хоста');
  {
    const b = newBox('crawl-delay', { интервалХостаМс: 1000, джиттерХостаМс: 0, максНаХостЗаЧас: 20 }, () => 0);
    await b.sched.ожидатьСлот('https://crawl.example/a');
    await b.sched.установитьCrawlDelay('crawl.example', 3);
    const next = await b.sched.ожидатьСлот('https://crawl.example/b');
    ok('crawl-delay 3s даёт паузу 3000ms вместо 1000ms', next.waitMs === 3000);
    const other = await b.sched.ожидатьСлот('https://other.example/a');
    ok('crawl-delay не влияет на другой хост', other.waitMs === 0);
    await b.sched.установитьCrawlDelay('crawl.example', 0);
    const afterReset = await b.sched.ожидатьСлот('https://crawl.example/c');
    ok('сброс crawl-delay возвращает базовый интервал', afterReset.waitMs === 1000);
  }

  fs.rmSync(tempRoot, { recursive: true, force: true });
  console.log(`\nИТОГ: пройдено ${passed}, провалено 0`);
})().catch((error) => {
  console.error(error && error.stack || error);
  try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch { /* */ }
  console.error('\nИТОГ: провалено');
  process.exit(1);
});
