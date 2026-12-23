#!/usr/bin/env node
'use strict';

/**
 * Задание в чужой репозиторий: файл в <target>/inbox/tasks/queued + строка
 * в kit/state/outbox_log.ndjson. Запись атомарная (tmp → queued) с повторами
 * на EPERM/EBUSY/EACCES; повтор с тем же idempotency_key второй файл не создаёт.
 *
 * node kit/tools/задание.js --репо ai_tech --проект 77k-documents \
 *   --цель "…" --критерий "…" [--критерий "…"] [--срок 2026-12-22] \
 *   [--refs F-001,S-007] [--корень <каталог>]
 *
 * Коды: 0 — отправлено или уже отправлено; 1 — отказ (чужой репозиторий,
 * неизвестный репозиторий, нет обязательных полей, перенос не удался).
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : def;
};
const optAll = (name) => {
  const out = [];
  args.forEach((value, i) => {
    if (value === name && args[i + 1]) out.push(args[i + 1]);
  });
  return out;
};

const ROOT = path.resolve(opt('--корень', path.join(__dirname, '..', '..', '..')));
const STATE = path.join(ROOT, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'hub', 'state');
const PARK = path.join(STATE, 'парк.json');
const JOURNAL = path.join(STATE, 'outbox_log.ndjson');
const FAIL_FIRST = Number(process.env.WATCHER_TASK_FAIL_FIRST || 0);

const readJson = (p) => {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
};

const sleep = (ms) => {
  const view = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(view, 0, 0, ms);
};

function fail(message) {
  console.error('отказ: ' + message);
  process.exitCode = 1;
}

function localIso(date = new Date()) {
  const pad = (n) => String(Math.abs(n)).padStart(2, '0');
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    + `${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
}

function nextNumber(stamp) {
  let max = 0;
  try {
    for (const line of fs.readFileSync(JOURNAL, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      const row = JSON.parse(line);
      const m = new RegExp('^w2a-' + stamp + '-(\\d+)$').exec(row.id || '');
      if (m) max = Math.max(max, Number(m[1]));
    }
  } catch {
    // журнала ещё нет
  }
  return max + 1;
}

function alreadySent(key) {
  try {
    for (const line of fs.readFileSync(JOURNAL, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      const row = JSON.parse(line);
      if (row.idempotency_key === key && ['queued', 'applied'].includes(row.status)) {
        return row;
      }
    }
  } catch {
    // журнала нет
  }
  return null;
}

function moveWithRetry(from, to) {
  let synthetic = FAIL_FIRST;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    try {
      if (synthetic > 0) {
        synthetic -= 1;
        const error = new Error('EPERM: artificial failure for test');
        error.code = 'EPERM';
        throw error;
      }
      fs.renameSync(from, to);
      return;
    } catch (error) {
      const retriable = ['EPERM', 'EBUSY', 'EACCES'].includes(error.code);
      if (!retriable || attempt === 5) throw error;
      sleep(20 * attempt);
    }
  }
}

function main() {
  const repoName = opt('--репо');
  const project = opt('--проект');
  const goal = opt('--цель');
  const criteria = optAll('--критерий');
  const deadline = opt('--срок', null);
  const refs = (opt('--refs', '') || '').split(',').map((s) => s.trim()).filter(Boolean);

  if (!repoName || !project || !goal || criteria.length === 0) {
    fail('нужны --репо, --проект, --цель и хотя бы один --критерий');
    return;
  }
  const park = readJson(PARK);
  if (!Array.isArray(park)) {
    fail('нет ' + PARK);
    return;
  }
  const target = park.find((entry) => entry.repo === repoName);
  if (!target) {
    fail('репозиторий ' + repoName + ' не описан в парк.json');
    return;
  }
  if (!target.writable) {
    fail('запись в ' + repoName + ' запрещена (writable: false)');
    return;
  }

  const key = 'sha256:' + crypto.createHash('sha256')
    .update([repoName, project, goal, criteria.join('|')].join('|'))
    .digest('hex');
  const sent = alreadySent(key);
  if (sent) {
    console.log('уже отправлено: ' + sent.id + ' (' + sent.status + ')');
    return;
  }

  const stamp = localIso().slice(0, 10).replace(/-/g, '');
  const number = String(nextNumber(stamp)).padStart(3, '0');
  const id = `w2a-${stamp}-${number}`;
  const tasks = target.tasks || 'inbox/tasks';
  const base = path.join(target.path, tasks);
  const tmpDir = path.join(base, 'tmp');
  const queueDir = path.join(base, 'queued');
  fs.mkdirSync(tmpDir, { recursive: true });
  fs.mkdirSync(queueDir, { recursive: true });

  const task = {
    id,
    idempotency_key: key,
    source_repo: 'watcher',
    target_repo: repoName,
    project,
    created_at: localIso(),
    deadline,
    goal,
    acceptance_criteria: criteria,
    refs,
    return: `inbox/tasks/rejected/${id}.json при отказе, applied/${id}.json при исполнении`,
  };
  const tmpPath = path.join(tmpDir, id + '.json');
  const queuePath = path.join(queueDir, id + '.json');
  fs.writeFileSync(tmpPath, JSON.stringify(task, null, 2) + '\n', 'utf8');
  try {
    moveWithRetry(tmpPath, queuePath);
  } catch (error) {
    fs.rmSync(tmpPath, { force: true });
    fail('перенос в queued не удался: ' + error.code + ' ' + error.message);
    return;
  }

  fs.mkdirSync(STATE, { recursive: true });
  fs.appendFileSync(JOURNAL, JSON.stringify({
    ts: task.created_at,
    id,
    target: repoName,
    path: path.posix.join(tasks, 'queued', id + '.json'),
    idempotency_key: key,
    status: 'queued',
  }) + '\n', 'utf8');
  console.log(`отправлено: ${id} → ${repoName}/${path.posix.join(tasks, 'queued', id + '.json')}`);
}

main();
