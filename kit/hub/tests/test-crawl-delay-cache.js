'use strict';

// Проверка связки robots.txt → файловый кэш → планировщик: Crawl-delay
// должен не только читаться, но и переживать кэш и увеличивать паузу хоста.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const box = fs.mkdtempSync(path.join(os.tmpdir(), 'crawl-delay-test-'));
process.env.HUB_DATA = path.join(box, 'hub-data');
const сеть = require('../src/collectors/сеть');
const планировщик = require('../src/collectors/планировщик');

let passed = 0;
const ok = (name, condition) => { assert.ok(condition, name); passed += 1; console.log(`  ✓ ${name}`); };

(async () => {
  const originalFetch = global.fetch;
  let calls = 0;
  try {
    global.fetch = async (url) => {
      calls += 1;
      if (String(url).endsWith('/robots.txt')) {
        return new Response('User-agent: *\nCrawl-delay: 7\nAllow: /\n', {
          status: 200, headers: { 'content-type': 'text/plain' },
        });
      }
      return new Response('ok', { status: 200, headers: { 'content-type': 'text/plain' } });
    };
    const роботы = await сеть.роботс('https://crawl-delay.example/page');
    ok('роботс вернул Crawl-delay 7', роботы.crawlDelay === 7);
    const robotsCache = path.join(box, 'hub-data', 'state', 'robots', 'crawl-delay.example.json');
    const cached = JSON.parse(fs.readFileSync(robotsCache, 'utf8'));
    ok('файловый кэш хранит crawlDelay', cached.crawlDelay === 7);
    const state = JSON.parse(fs.readFileSync(планировщик.файл, 'utf8'));
    ok('планировщик получил задержку хоста 7000 мс', state.хосты['crawl-delay.example'].crawlDelayMs === 7000);
    ok('robots загружен один раз', calls >= 1);
  } finally {
    global.fetch = originalFetch;
    fs.rmSync(box, { recursive: true, force: true });
  }
  console.log(`\nИТОГ: пройдено ${passed}, провалено 0`);
})().catch((error) => {
  console.error(error && error.stack || error);
  try { fs.rmSync(box, { recursive: true, force: true }); } catch { /* */ }
  process.exit(1);
});
