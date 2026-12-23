#!/usr/bin/env node
'use strict';

/**
 * Проверка возраста сводки для хука старта сессии: если digest_latest.json
 * старше N часов или его нет — запускает сборку отделённым процессом.
 * Резидентов и планировщика нет.
 *
 * node kit/tools/сводка-check.js [--корень <каталог>] [--часы 4]
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : def;
};

const ROOT = path.resolve(opt('--корень', path.join(__dirname, '..', '..', '..')));
const DIGEST = path.join(ROOT, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'hub', 'state', 'digest_latest.json');
const HOURS = Number(opt('--часы', 4));
const СБОРКА = path.join(__dirname, 'сводка.js');

function ageHours() {
  try {
    const digest = JSON.parse(fs.readFileSync(DIGEST, 'utf8'));
    const stamp = Date.parse(digest.generated_at);
    if (!Number.isFinite(stamp)) return null;
    return (Date.now() - stamp) / 3600000;
  } catch {
    return null;
  }
}

const age = ageHours();
if (age !== null && age < HOURS) {
  console.log(`сводка свежая: ${age.toFixed(1)} ч, порог ${HOURS} ч`);
  process.exitCode = 0;
} else {
  const child = spawn(process.execPath, [СБОРКА, '--корень', ROOT], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
  console.log(age === null
    ? 'сводка пересобрана: файла не было'
    : `сводка пересобрана: возраст ${age.toFixed(1)} ч, порог ${HOURS} ч`);
  process.exitCode = 0;
}
