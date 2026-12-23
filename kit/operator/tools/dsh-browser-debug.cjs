'use strict';

/**
 * Долгоживущий отладочный Chrome (CDP 9222) под внешним runtime-supervisor.
 * Запускается при входе в Windows, переживает перезапуск DSH. Если Chrome
 * уже слушает порт (например, лаунчер перезапустили отдельно), второй
 * экземпляр не создаётся. При падении Chrome поднимает его снова.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const http = require('node:http');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const CHROME = process.env.DSH_DEBUG_CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = Number(process.env.DSH_DEBUG_CHROME_PORT) || 9222;
const PROFILE = process.env.DSH_DEBUG_CHROME_PROFILE
  || path.join(ROOT, 'workspace', 'n0001_ai_tech', 'n0001_workspace', 'artifacts', '.hub-profile');

let child = null;
let последнийЛог = 0;
const лог = (текст) => {
  const сейчас = Date.now();
  if (сейчас - последнийЛог > 30000 || /started|exited|error/.test(текст)) {
    console.log(new Date(сейчас).toISOString(), текст);
    последнийЛог = сейчас;
  }
};

function портЖив() {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path: '/json/version', timeout: 1500 }, (res) => {
      res.resume();
      resolve(res.statusCode >= 200 && res.statusCode < 300);
    });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}

function запустить() {
  if (!fs.existsSync(CHROME)) throw new Error(`не найден Chrome: ${CHROME}`);
  fs.mkdirSync(PROFILE, { recursive: true });
  child = spawn(CHROME, [
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${PROFILE}`,
    '--no-first-run', '--no-default-browser-check', '--mute-audio',
    '--window-size=1440,1000', '--do-not-de-elevate', 'about:blank',
  ], { detached: true, stdio: 'ignore', windowsHide: false });
  лог(`started Chrome pid=${child.pid} port=${PORT}`);
  child.on('error', (error) => { лог(`error ${error.message}`); child = null; });
  child.on('exit', (code) => { лог(`exited Chrome code=${code}`); child = null; });
  child.unref();
}

async function шаг() {
  const жив = await портЖив();
  if (жив) {
    if (child && (child.exitCode !== null || child.signalCode !== null)) child = null;
    return;
  }
  if (child && (child.exitCode !== null || child.signalCode !== null)) child = null;
  if (!child) {
    try { запустить(); } catch (error) { лог(`error ${error.message}`); }
  }
}

// SIGTERM от supervisor означает перезапуск/остановку лаунчера, но не Chrome:
// намеренно не убиваем detached-браузер, он остаётся доступен для DSH.
process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));

(async () => {
  await шаг();
  setInterval(() => { шаг().catch((error) => лог(`error ${error.message}`)); }, 3000);
})().catch((error) => { console.error(error); process.exit(1); });
