#!/usr/bin/env node
'use strict';

/**
 * Тест сводки на фикстуре: числа из реестра и аудита, порядок секций,
 * лимиты объёма, работа лока. Запуск: node kit/tests/test-сводка.js
 */

const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const СКРИПТ = path.join(__dirname, '..', 'tools', 'сводка.js');

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'watcher-сводка-'));
  const mk = (...p) => fs.mkdirSync(path.join(root, ...p), { recursive: true });
  const wr = (rel, data) => {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, typeof data === 'string' ? data : JSON.stringify(data, null, 2));
  };
  mk('workspace','n0001_ai_tech','n0001_workspace','artifacts', 'hub', 'state');
  mk('hub', 'knowledge', 'facts');
  mk('hub', 'knowledge', 'hypotheses');
  mk('hub', 'collection', 'sources');
  mk('workspace','n0001_ai_tech','n0001_workspace','artifacts', 'hub', 'проекты', 'A');
  mk('workspace','n0001_ai_tech','n0001_workspace','artifacts', 'hub', 'проекты', 'B');
  mk('inbox', 'requests');
  mk('inbox', 'answers');

  wr('workspace/n0001_ai_tech/n0001_workspace/artifacts/hub/проекты/A/реестр.json', {
    project: 'A',
    sources: [
      { name: 'a1', status: 'active', records: 10, lastRun: '2026-12-01T10:00:00Z' },
      { name: 'a2', status: 'archived', records: 5 },
    ],
    requests: { queued: 1, applied: 0, rejected: 0, всего: 1 },
  });
  wr('workspace/n0001_ai_tech/n0001_workspace/artifacts/hub/проекты/A/стор/аудит.json', {
    сформирован: '2026-12-15T10:00:00Z',
    всего: 10,
    сОшибкой: 1,
    источники: [{ проект: 'A', источник: 'a1', ошибка: 'HTTP 429' }],
  });
  wr('workspace/n0001_ai_tech/n0001_workspace/artifacts/hub/проекты/B/реестр.json', {
    project: 'B',
    sources: [{ name: 'b1', status: 'active', records: 0 }],
    requests: { queued: 0, applied: 1, rejected: 0, всего: 1 },
  });
  wr('inbox/requests/req_test.md', '# запрос\n');
  wr('inbox/answers/README.md', '# ответы\n');
  wr('hub/knowledge/facts/facts.yaml', [
    'facts:',
    '  - id: F-001',
    '    claim: "первый"',
    '    status: подтверждён',
    '  - id: F-002',
    '    claim: "второй"',
    '    status: открыт',
    '',
  ].join('\n'));
  wr('hub/knowledge/hypotheses/hypotheses.yaml', 'hypotheses:\n');
  return root;
}

function run(root) {
  return execFileSync(process.execPath, [СКРИПТ, '--корень', root], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function runStatus(root) {
  try {
    execFileSync(process.execPath, [СКРИПТ, '--корень', root], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return 0;
  } catch (error) {
    return error.status;
  }
}

const root = fixture();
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

check('сводка собирается с кодом 0', () => {
  const out = run(root);
  assert.match(out, /сводка: источников 3/);
});

const digestPath = path.join(root, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'hub', 'state', 'digest_latest.json');
const digest = JSON.parse(fs.readFileSync(digestPath, 'utf8'));

check('секции идут в заданном порядке', () => {
  assert.deepStrictEqual(digest.sections, ['сбои', 'источники', 'заявки', 'инбокс', 'гипотезы', 'факты']);
});

check('источники посчитаны из реестров', () => {
  assert.strictEqual(digest.источники.всего, 3);
  assert.strictEqual(digest.источники.архив, 1);
  assert.strictEqual(digest.источники.записей, 15);
});

check('сбой из аудита попал в раздел сбои', () => {
  assert.strictEqual(digest.сбои.length, 1);
  assert.match(digest.сбои[0].причина, /429/);
});

check('заявки сложены по проектам', () => {
  assert.strictEqual(digest.заявки.queued, 1);
  assert.strictEqual(digest.заявки.applied, 1);
});

check('инбокс считает запрос без ответа', () => {
  assert.strictEqual(digest.инбокс.ждёт_ответа, 1);
});

check('факты посчитаны по статусам', () => {
  assert.strictEqual(digest.факты.всего, 2);
  assert.strictEqual(digest.факты['подтверждён'], 1);
  assert.strictEqual(digest.факты['открыт'], 1);
});

check('voice_summary не длиннее 600 символов', () => {
  assert.ok(digest.voice_summary.length <= 600);
  assert.match(digest.voice_summary, /Сводка на/);
});

check('JSON не больше 4 КБ, MD не больше 800 слов', () => {
  const raw = fs.readFileSync(digestPath);
  assert.ok(raw.length <= 4096, 'JSON ' + raw.length + ' байт');
  const md = fs.readFileSync(path.join(root, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'hub', 'state', 'digest_latest.md'), 'utf8');
  assert.ok(md.split(/\s+/).filter(Boolean).length <= 800);
});

check('журнал сводок получил строку', () => {
  const lines = fs.readFileSync(path.join(root, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'hub', 'state', 'журнал-сводок.ndjson'), 'utf8')
    .trim().split('\n');
  assert.strictEqual(lines.length, 1);
  const row = JSON.parse(lines[0]);
  assert.strictEqual(row.источников, 3);
});

check('живой лок даёт код 2 и не перезаписывает сводку', () => {
  const lock = path.join(root, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'hub', 'state', 'hub.lock');
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, started_at: new Date().toISOString() }));
  const before = fs.readFileSync(digestPath, 'utf8');
  const status = runStatus(root);
  fs.rmSync(lock, { force: true });
  assert.strictEqual(status, 2);
  assert.strictEqual(fs.readFileSync(digestPath, 'utf8'), before);
});

check('мёртвый лок не мешает сборке', () => {
  const lock = path.join(root, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'hub', 'state', 'hub.lock');
  fs.writeFileSync(lock, JSON.stringify({ pid: 999999, started_at: '2026-01-01T00:00:00Z' }));
  const status = runStatus(root);
  assert.strictEqual(status, 0);
  assert.ok(!fs.existsSync(lock));
});

fs.rmSync(root, { recursive: true, force: true });

console.log(failures ? `\nпровалов: ${failures}` : '\nсводка: все проверки прошли');
process.exitCode = failures ? 1 : 0;
