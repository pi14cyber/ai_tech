#!/usr/bin/env node
'use strict';

/**
 * Тест журнала заданий: отправка, идемпотентность, запрет чужого репозитория,
 * повторы на EPERM. Запуск: node kit/tests/test-задание.js
 */

const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const СКРИПТ = path.join(__dirname, '..', 'tools', 'задание.js');

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'watcher-задание-'));
  const target = path.join(root, 'чужой');
  fs.mkdirSync(path.join(root, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'hub', 'state'), { recursive: true });
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(root, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'hub', 'state', 'парк.json'), JSON.stringify([
    { repo: 'чужой', path: target, writable: true, tasks: 'inbox/tasks' },
    { repo: 'закрытый', path: path.join(root, 'закрытый'), writable: false, tasks: null },
  ]), 'utf8');
  return { root, target };
}

function run(root, argv, env = {}) {
  try {
    const out = execFileSync(process.execPath, [СКРИПТ, '--корень', root, ...argv], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...env },
    });
    return { status: 0, out };
  } catch (error) {
    return { status: error.status, out: String(error.stdout || '') + String(error.stderr || '') };
  }
}

const base = ['--репо', 'чужой', '--проект', 'p', '--цель', 'проверить', '--критерий', 'факт добавлен'];
const { root, target } = fixture();
let failures = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log('ok   — ' + name);
  } catch (error) {
    failures += 1;
    console.log('FAIL — ' + name + ': ' + error.message);
  }
};

check('задание уходит в queued и журнал получает строку', () => {
  const res = run(root, base);
  assert.strictEqual(res.status, 0, res.out);
  const queued = fs.readdirSync(path.join(target, 'inbox', 'tasks', 'queued'));
  assert.strictEqual(queued.length, 1);
  const task = JSON.parse(fs.readFileSync(path.join(target, 'inbox', 'tasks', 'queued', queued[0]), 'utf8'));
  assert.match(task.id, /^w2a-\d{8}-001$/);
  assert.strictEqual(task.source_repo, 'watcher');
  assert.strictEqual(task.target_repo, 'чужой');
  assert.ok(task.idempotency_key.startsWith('sha256:'));
  const journal = fs.readFileSync(path.join(root, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'hub', 'state', 'outbox_log.ndjson'), 'utf8').trim().split('\n');
  assert.strictEqual(journal.length, 1);
  assert.strictEqual(JSON.parse(journal[0]).status, 'queued');
  assert.ok(!fs.existsSync(path.join(target, 'inbox', 'tasks', 'tmp', queued[0])), 'tmp должен быть пуст');
});

check('повтор с теми же полями второй файл не создаёт', () => {
  const res = run(root, base);
  assert.strictEqual(res.status, 0, res.out);
  assert.match(res.out, /уже отправлено/);
  const queued = fs.readdirSync(path.join(target, 'inbox', 'tasks', 'queued'));
  assert.strictEqual(queued.length, 1);
});

check('новые критерии дают новое задание с номером 002', () => {
  const res = run(root, [...base, '--критерий', 'второй критерий']);
  assert.strictEqual(res.status, 0, res.out);
  const queued = fs.readdirSync(path.join(target, 'inbox', 'tasks', 'queued')).sort();
  assert.strictEqual(queued.length, 2);
  assert.match(queued[1], /-002\.json$/);
});

check('запись в закрытый репозиторий отклоняется', () => {
  const res = run(root, ['--репо', 'закрытый', '--проект', 'p', '--цель', 'x', '--критерий', 'y']);
  assert.strictEqual(res.status, 1);
  assert.match(res.out, /запрещена/);
});

check('неизвестный репозиторий отклоняется', () => {
  const res = run(root, ['--репо', 'нет-такого', '--проект', 'p', '--цель', 'x', '--критерий', 'y']);
  assert.strictEqual(res.status, 1);
  assert.match(res.out, /не описан/);
});

check('без критериев задание не создаётся', () => {
  const res = run(root, ['--репо', 'чужой', '--проект', 'p', '--цель', 'x']);
  assert.strictEqual(res.status, 1);
});

check('после двух EPERM перенос проходит с третьей попытки', () => {
  const secondTarget = path.join(root, 'второй');
  fs.mkdirSync(secondTarget, { recursive: true });
  const parkPath = path.join(root, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'hub', 'state', 'парк.json');
  const park = JSON.parse(fs.readFileSync(parkPath, 'utf8'));
  park.push({ repo: 'второй', path: secondTarget, writable: true, tasks: 'inbox/tasks' });
  fs.writeFileSync(parkPath, JSON.stringify(park), 'utf8');
  const res = run(root, ['--репо', 'второй', '--проект', 'p', '--цель', 'retry', '--критерий', 'c'],
    { WATCHER_TASK_FAIL_FIRST: '2' });
  assert.strictEqual(res.status, 0, res.out);
  const queued = fs.readdirSync(path.join(secondTarget, 'inbox', 'tasks', 'queued'));
  assert.strictEqual(queued.length, 1);
});

check('если перенос не удался, журнал не получает строку', () => {
  const thirdTarget = path.join(root, 'третий');
  fs.mkdirSync(thirdTarget, { recursive: true });
  const parkPath = path.join(root, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'hub', 'state', 'парк.json');
  const park = JSON.parse(fs.readFileSync(parkPath, 'utf8'));
  park.push({ repo: 'третий', path: thirdTarget, writable: true, tasks: 'inbox/tasks' });
  fs.writeFileSync(parkPath, JSON.stringify(park), 'utf8');
  const before = fs.readFileSync(path.join(root, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'hub', 'state', 'outbox_log.ndjson'), 'utf8');
  const res = run(root, ['--репо', 'третий', '--проект', 'p', '--цель', 'fail', '--критерий', 'c'],
    { WATCHER_TASK_FAIL_FIRST: '9' });
  assert.strictEqual(res.status, 1);
  assert.match(res.out, /перенос/);
  assert.strictEqual(fs.readFileSync(path.join(root, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'hub', 'state', 'outbox_log.ndjson'), 'utf8'), before);
  const queued = path.join(thirdTarget, 'inbox', 'tasks', 'queued');
  assert.ok(!fs.existsSync(queued) || fs.readdirSync(queued).length === 0);
});

fs.rmSync(root, { recursive: true, force: true });

console.log(failures ? `\nпровалов: ${failures}` : '\nзадание: все проверки прошли');
process.exitCode = failures ? 1 : 0;
