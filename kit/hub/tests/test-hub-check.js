#!/usr/bin/env node
'use strict';

/**
 * Тест проверки возраста сводки: нет файла — пересборка, свежая — кэш,
 * старая — пересборка. Запуск: node kit/tests/test-hub-check.js
 */

const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const СКРИПТ = path.join(__dirname, '..', 'tools', 'сводка-check.js');
const DIGEST_REL = path.join('workspace','n0001_ai_tech','n0001_workspace','artifacts', 'hub', 'state', 'digest_latest.json');

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'watcher-check-'));
  fs.mkdirSync(path.join(root, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'hub', 'state'), { recursive: true });
  fs.mkdirSync(path.join(root, 'kit', 'knowledge'), { recursive: true });
  fs.mkdirSync(path.join(root, 'inbox', 'requests'), { recursive: true });
  fs.mkdirSync(path.join(root, 'inbox', 'answers'), { recursive: true });
  return root;
}

const run = (root) => execFileSync(process.execPath, [СКРИПТ, '--корень', root], {
  encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
});

const waitFor = async (file, limitMs = 15000) => {
  const started = Date.now();
  while (Date.now() - started < limitMs) {
    if (fs.existsSync(file)) return true;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
};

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
  const digest = path.join(root, DIGEST_REL);

  await check('без файла сводка пересобирается', async () => {
    const out = run(root);
    assert.match(out, /файла не было/);
    assert.ok(await waitFor(digest), 'digest не появился');
    const data = JSON.parse(fs.readFileSync(digest, 'utf8'));
    assert.ok(data.generated_at, 'нет generated_at');
  });

  await check('свежая сводка не пересобирается', async () => {
    const before = fs.readFileSync(digest, 'utf8');
    const out = run(root);
    assert.match(out, /сводка свежая/);
    assert.strictEqual(fs.readFileSync(digest, 'utf8'), before);
  });

  await check('старая сводка пересобирается', async () => {
    const data = JSON.parse(fs.readFileSync(digest, 'utf8'));
    data.generated_at = '2026-01-01T00:00:00+03:00';
    fs.writeFileSync(digest, JSON.stringify(data), 'utf8');
    const out = run(root);
    assert.match(out, /возраст/);
    const started = Date.now();
    while (Date.now() - started < 15000) {
      const fresh = JSON.parse(fs.readFileSync(digest, 'utf8'));
      if (fresh.generated_at !== '2026-01-01T00:00:00+03:00') return;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error('сводка не обновилась');
  });

  fs.rmSync(root, { recursive: true, force: true });
  console.log(failures ? `\nпровалов: ${failures}` : '\nпроверка возраста: все проверки прошли');
  process.exitCode = failures ? 1 : 0;
}

main();
