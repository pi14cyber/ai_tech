#!/usr/bin/env node
'use strict';

/**
 * Тест подключения к ActivityWatch: агрегация активных минут по приложениям,
 * недоступность сервиса видна в файле и коде возврата.
 * Запуск: node kit/tests/test-активность.js
 */

const assert = require('node:assert');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const СКРИПТ = path.join(__dirname, '..', 'tools', 'активность.js');

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'watcher-активность-'));
  fs.mkdirSync(path.join(root, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'hub', 'state'), { recursive: true });
  return root;
}

function run(root, url) {
  return new Promise((resolve) => {
    execFile(process.execPath, [СКРИПТ, '--корень', root, '--url', url],
      { encoding: 'utf8', timeout: 30000 },
      (error, stdout, stderr) => resolve({
        status: error ? (error.code ?? 1) : 0,
        out: String(stdout || '') + String(stderr || ''),
      }));
  });
}

function startServer() {
  return new Promise((resolve) => {
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 0, 0).toISOString();
    const handlers = {
      '/api/0/info': () => ({ version: 'v0.13.2', hostname: 'T' }),
      '/api/0/buckets/': () => ({ 'aw-watcher-window_T': {}, 'aw-watcher-afk_T': {} }),
      '/api/0/buckets/aw-watcher-window_T/events': () => [
        { timestamp: start, duration: 300, data: { app: 'Code.exe', title: 'x' } },
        { timestamp: start, duration: 60, data: { app: 'chrome.exe', title: 'y' } },
      ],
      '/api/0/buckets/aw-watcher-afk_T/events': () => [
        { timestamp: start, duration: 300, data: { status: 'not-afk' } },
        { timestamp: start, duration: 60, data: { status: 'afk' } },
      ],
    };
    const server = http.createServer((req, res) => {
      const key = req.url.split('?')[0];
      const handler = handlers[key];
      if (!handler) {
        res.writeHead(404);
        res.end('{}');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(handler()));
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

let failures = 0;
const check = async (name, fn) => {
  try {
    await fn();
    console.log('ok   — ' + name);
  } catch (error) {
    failures += 1;
    console.log('FAIL — ' + name + ': ' + error.message);
  }
};

async function main() {
  const root = fixture();
  const server = await startServer();
  const url = `http://127.0.0.1:${server.address().port}`;

  await check('активные минуты считаются только по not-afk', async () => {
    const res = await run(root, url);
    assert.strictEqual(res.status, 0, res.out);
    const state = JSON.parse(fs.readFileSync(path.join(root, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'hub', 'state', 'активность.json'), 'utf8'));
    assert.strictEqual(state.доступен, true);
    assert.strictEqual(state.версия, 'v0.13.2');
    assert.strictEqual(state.активно_секунд, 360);
    assert.strictEqual(state.приложения[0].приложение, 'Code.exe');
    assert.strictEqual(state.приложения[0].секунд, 300);
    assert.strictEqual(state.приложения[1].приложение, 'chrome.exe');
    assert.strictEqual(state.приложения[1].секунд, 60);
  });

  server.close();

  await check('недоступный сервис пишет причину и даёт код 1', async () => {
    const res = await run(root, 'http://127.0.0.1:1');
    assert.strictEqual(res.status, 1);
    const state = JSON.parse(fs.readFileSync(path.join(root, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'hub', 'state', 'активность.json'), 'utf8'));
    assert.strictEqual(state.доступен, false);
    assert.ok(state.причина);
  });

  fs.rmSync(root, { recursive: true, force: true });
  console.log(failures ? `\nпровалов: ${failures}` : '\nактивность: все проверки прошли');
  process.exitCode = failures ? 1 : 0;
}

main();
