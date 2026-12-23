#!/usr/bin/env node
'use strict';

/**
 * Активность за сегодня из ActivityWatch: активные минуты, приложения, AFK.
 * Читает REST на 127.0.0.1:5600; если сервис не отвечает — пишет «недоступен»
 * и код 1, сводка при этом продолжает собираться.
 *
 * node kit/tools/активность.js [--корень <каталог>] [--url http://127.0.0.1:5600]
 */

const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : def;
};

const ROOT = path.resolve(opt('--корень', path.join(__dirname, '..', '..', '..')));
const STATE = path.join(ROOT, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'hub', 'state');
const OUT = path.join(STATE, 'активность.json');
const BASE = opt('--url', process.env.AW_URL || 'http://127.0.0.1:5600');

const readJson = (p) => {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
};

function getJson(url) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const lib = parsed.protocol === 'https:' ? https : http;
    const req = lib.get({
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port,
      path: parsed.pathname + parsed.search,
      rejectUnauthorized: false,
      timeout: 15000,
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        try {
          resolve(JSON.parse(text));
        } catch (error) {
          reject(new Error('ответ не JSON: ' + text.slice(0, 120)));
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('таймаут ActivityWatch')));
  });
}

function startOfDay() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
}

function pickBucket(buckets, prefix) {
  return Object.keys(buckets || {}).find((id) => id.startsWith(prefix)) || null;
}

function overlaps(event, intervals) {
  const start = Date.parse(event.timestamp);
  const end = start + Number(event.duration || 0) * 1000;
  let seconds = 0;
  for (const [from, to] of intervals) {
    const left = Math.max(start, from);
    const right = Math.min(end, to);
    if (right > left) seconds += (right - left) / 1000;
  }
  return seconds;
}

async function main() {
  const start = startOfDay();
  const end = new Date().toISOString();
  let info;
  try {
    info = await getJson(`${BASE}/api/0/info`);
  } catch (error) {
    fs.mkdirSync(STATE, { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify({
      generated_at: new Date().toISOString(),
      доступен: false,
      причина: String(error.message || error),
    }, null, 2) + '\n', 'utf8');
    console.error('ActivityWatch недоступен: ' + error.message);
    process.exitCode = 1;
    return;
  }

  const buckets = await getJson(`${BASE}/api/0/buckets/`);
  const windowId = pickBucket(buckets, 'aw-watcher-window_');
  const afkId = pickBucket(buckets, 'aw-watcher-afk_');
  const query = (id) => `${BASE}/api/0/buckets/${encodeURIComponent(id)}/events`
    + `?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}&limit=-1`;

  const windows = windowId ? await getJson(query(windowId)) : [];
  const afk = afkId ? await getJson(query(afkId)) : [];
  const active = afk
    .filter((event) => event.data && event.data.status === 'not-afk')
    .map((event) => {
      const from = Date.parse(event.timestamp);
      return [from, from + Number(event.duration || 0) * 1000];
    });

  const byApp = new Map();
  let activeSeconds = 0;
  for (const event of windows) {
    const seconds = active.length ? overlaps(event, active) : Number(event.duration || 0);
    if (seconds <= 0) continue;
    activeSeconds += seconds;
    const app = (event.data && (event.data.app || event.data.title)) || 'неизвестно';
    byApp.set(app, (byApp.get(app) || 0) + seconds);
  }
  const приложения = [...byApp.entries()]
    .map(([приложение, секунд]) => ({ приложение, секунд: Math.round(секунд) }))
    .sort((a, b) => b.секунд - a.секунд)
    .slice(0, 5);

  const state = {
    generated_at: new Date().toISOString(),
    доступен: true,
    версия: info.version || null,
    хост: info.hostname || null,
    активно_секунд: Math.round(activeSeconds),
    afk_секунд: Math.round(afk
      .filter((event) => event.data && event.data.status === 'afk')
      .reduce((sum, event) => sum + Number(event.duration || 0), 0)),
    приложения,
  };
  fs.mkdirSync(STATE, { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(state, null, 2) + '\n', 'utf8');
  console.log(`активность: ${Math.round(activeSeconds / 60)} мин, приложений ${приложения.length}`
    + (приложения[0] ? `, топ ${приложения[0].приложение}` : ''));
}

main();
