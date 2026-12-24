#!/usr/bin/env node
'use strict';

const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const W = require('../../inbox/src/research/external-wait');

let tick;
before(async () => {
  ({ tick } = await import('../../operator/tools/result-gate-service.mjs'));
});

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function makeRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tech-external-wait-'));
}

function writeJournal(root, requestId, lines) {
  const dir = path.join(root, 'hub', 'knowledge', 'research', requestId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'журнал.log'), `${lines.join('\n')}\n`, 'utf8');
}

function writeGate(root, { sid = 'session-owner', rid = 'req_synthetic', since }) {
  const file = path.join(root, 'hub', '.state', 'result-gate', 'gates', `${sid}.json`);
  writeJson(file, {
    schema: 1,
    sessionId: sid,
    goal: 'проверить внешнее ожидание',
    expectedResult: 'терминальный статус и заявка ремонта',
    checkCommand: 'python -c "print(1)"',
    checkTimeoutSec: 300,
    status: 'waiting_external',
    waiting: { kind: 'external', requestId: rid, since },
    createdAt: since,
    updatedAt: since,
    lastCheck: null,
    lastCheckAt: null,
    result: null,
    notifyCount: 0,
    lastNotifyAt: null,
    repairIds: [],
  });
  return file;
}

function gateJournal(root) {
  const file = path.join(root, 'hub', '.state', 'result-gate', 'journal.jsonl');
  try {
    return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

function repairTickets(root) {
  const dir = path.join(root, 'hub', '.state', 'repair', 'tickets');
  try {
    return fs.readdirSync(dir).filter((name) => /^rep_\d+\.json$/.test(name)).sort();
  } catch {
    return [];
  }
}

test('external wait: старый журнал ожидания — timeout/stuck, свежий прогресс и терминал снимают ожидание', () => {
  const root = makeRoot();
  const rid = 'req_synthetic';
  const now = Date.now();
  const old = new Date(now - 2 * 60 * 60 * 1000).toISOString();
  const recent = new Date(now - 5 * 1000).toISOString();
  const journal = path.join(root, 'hub', 'knowledge', 'research', rid, 'журнал.log');
  writeJournal(root, rid, [`${old} проход 1: ожидаю ответ или явную ошибку; предел без прогресса 1800 с`]);

  let info = W.проверитьЗависание(root, rid, { now });
  assert.equal(info.зависло, true);
  assert.equal(info.lastProgressAt, old);
  assert.match(info.lastProgress, /ожидаю ответ/);
  assert.ok(info.idleMs >= 60 * 60 * 1000);

  fs.appendFileSync(journal, `${recent} проход 1: ожидание продолжается: есть прогресс (длина текста 42, кнопок копирования 0)\n`, 'utf8');
  info = W.проверитьЗависание(root, rid, { now });
  assert.equal(info.зависло, false, 'свежий прогресс сбрасывает ожидание');
  assert.equal(info.lastProgressAt, recent);

  fs.appendFileSync(journal, `${new Date(now - 1000).toISOString()} ответ записан: inbox/answers/${rid}.answer.md\n`, 'utf8');
  info = W.проверитьЗависание(root, rid, { now });
  assert.equal(info.ожидание, false);
  assert.equal(info.зависло, false);
});

test('external wait: хаб использует явный предел и больше не пишет «без таймаута»', () => {
  const root = path.resolve(__dirname, '..', '..', '..');
  const config = readJson(path.join(root, 'kit', 'hub', 'config', 'research.json'));
  assert.ok(Number(config.limits.externalProgressTimeoutSec) > 0);
  const source = fs.readFileSync(path.join(root, 'kit', 'hub', 'tools', 'отработать-инбокс.js'), 'utf8');
  assert.match(source, /externalProgressTimeoutSec/);
  assert.match(source, /терминальный статус timeout \(stuck\)/);
  assert.match(source, /if \(кодОшибки === 'таймаут'\) throw ошибка/);
  assert.match(source, /if \(!первыйЗаход \|\| принудительныйНовыйЧат \|\| арг\.перезапуск\) \{/);
  assert.doesNotMatch(source, /\(без таймаута\)/);
});

test('external wait: дребезг индикатора не считается прогрессом, рост ответа считается', () => {
  const base = { длина: 1000, копии: 0, ошибокИИ: 0, ready: 'complete', естьПоле: true };
  assert.equal(W.значимыйПрогресс(base, { ...base, длина: 1002 }), false);
  assert.equal(W.значимыйПрогресс(base, { ...base, длина: 995 }), false);
  assert.equal(W.значимыйПрогресс(base, { ...base, длина: 1020 }), true);
  assert.equal(W.значимыйПрогресс(base, { ...base, копии: 1 }), true);
  assert.equal(W.значимыйПрогресс(base, { ...base, ошибокИИ: 1 }), true);
});

test('external wait: watchdog переводит ворота в ремонт, пишет диагностику и один раз уведомляет владельца', async () => {
  const root = makeRoot();
  const sid = 'session-owner';
  const rid = 'req_synthetic';
  const now = Date.now();
  const old = new Date(now - 2 * 60 * 60 * 1000).toISOString();
  const gateFile = writeGate(root, { sid, rid, since: old });
  writeJournal(root, rid, [`${old} проход 1: ожидаю ответ или явную ошибку; предел без прогресса 1800 с`]);
  const calls = [];
  const deps = {
    now,
    sessions: [{ id: sid, running: false }],
    inject: async (sessionId, text) => {
      calls.push({ sessionId, text });
      return { ok: true, messageId: `msg-${calls.length}` };
    },
  };

  const first = await tick(root, deps);
  assert.ok(first.summary.some((x) => x.action === 'timeout_escalated' && x.requestId === rid));
  const gate = readJson(gateFile);
  assert.equal(gate.status, 'waiting_repair');
  assert.match(gate.waiting.ticketId, /^rep_\d+$/);
  const tid = gate.waiting.ticketId;
  assert.ok(gate.repairIds.includes(tid));
  assert.equal(gate.externalTimeout.notifyPending, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].sessionId, sid);
  assert.match(calls[0].text, /timeout\/stuck/);
  assert.ok(calls[0].text.includes(tid));
  assert.ok(calls[0].text.includes(old));

  const ticket = readJson(path.join(root, 'hub', '.state', 'repair', 'tickets', `${tid}.json`));
  assert.equal(ticket.status, 'queued');
  assert.match(ticket.title, /req_synthetic/);
  assert.ok(ticket.symptom.includes(old));
  assert.match(ticket.symptom, /timeout\/stuck/);
  assert.equal(ticket.verification, 'node kit/hub/tests/run-tests.js');

  const mfFile = path.join(root, 'hub', 'knowledge', 'research', rid, 'манифест.json');
  const mf = readJson(mfFile);
  assert.equal(mf.статус, 'timeout');
  assert.equal(mf.watchdog.status, 'timeout');
  assert.equal(mf.watchdog.kind, 'stuck');
  assert.equal(mf.watchdog.lastProgressAt, old);
  assert.equal(mf.watchdog.repairTicketId, tid);
  assert.equal(mf.watchdog.ownerNotification.sessionId, sid);
  assert.ok(mf.watchdog.ownerNotification.notifiedAt);

  const journalText = fs.readFileSync(path.join(root, 'hub', 'knowledge', 'research', rid, 'журнал.log'), 'utf8');
  assert.match(journalText, /watchdog: терминальный статус timeout \(stuck\)/);
  assert.ok(journalText.includes(old));
  assert.ok(journalText.includes(tid));

  const events = gateJournal(root);
  assert.equal(events.filter((x) => x.event === 'external_wait_timeout').length, 1);
  assert.equal(events.filter((x) => x.event === 'external_wait_timeout_notified').length, 1);
  const diagnostic = events.find((x) => x.event === 'external_wait_timeout');
  assert.equal(diagnostic.requestId, rid);
  assert.equal(diagnostic.ticketId, tid);
  assert.equal(diagnostic.lastProgressAt, old);
  assert.equal(diagnostic.status, 'timeout');
  assert.equal(diagnostic.kind, 'stuck');

  // Повторный тик не плодит заявки, диагностические события и уведомления.
  await tick(root, deps);
  assert.equal(repairTickets(root).length, 1);
  assert.equal(calls.length, 1);
  assert.equal(gateJournal(root).filter((x) => x.event === 'external_wait_timeout').length, 1);
  assert.equal(readJson(gateFile).status, 'waiting_repair');
});

test('external wait: зависший запрос без result gate всё равно заводит заявку и уведомляет владельца из claim', async () => {
  const root = makeRoot();
  const sid = 'session-owner-ungated';
  const rid = 'req_ungated';
  const now = Date.now();
  const old = new Date(now - 3 * 60 * 60 * 1000).toISOString();
  writeJournal(root, rid, [`${old} проход 2: ожидаю ответ или явную ошибку; предел без прогресса 1800 с`]);
  writeJson(path.join(root, 'hub', '.state', 'inbox-claims', `${rid}.json`), {
    requestId: rid, sessionId: sid, status: 'waiting', claimedAt: old,
  });
  const calls = [];
  const deps = {
    now,
    sessions: [{ id: sid, running: false }],
    inject: async (sessionId, text) => {
      calls.push({ sessionId, text });
      return { ok: true, messageId: 'msg-ungated' };
    },
  };

  await tick(root, deps);
  assert.equal(repairTickets(root).length, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].sessionId, sid);
  assert.match(calls[0].text, /timeout\/stuck/);
  const mf = readJson(path.join(root, 'hub', 'knowledge', 'research', rid, 'манифест.json'));
  assert.equal(mf.статус, 'timeout');
  assert.equal(mf.watchdog.kind, 'stuck');
  assert.ok(mf.watchdog.ownerNotification.notifiedAt);

  await tick(root, deps);
  assert.equal(repairTickets(root).length, 1);
  assert.equal(calls.length, 1, 'повторный тик не дублирует уведомление');
  assert.equal(gateJournal(root).filter((x) => x.event === 'external_wait_timeout').length, 1);
});

test('external wait: worker успел записать timeout/stuck — watchdog эскалирует по манифесту', async () => {
  const root = makeRoot();
  const rid = 'req_worker_timeout';
  const sid = 'session-worker-owner';
  const now = Date.now();
  const old = new Date(now - 40 * 60 * 1000).toISOString();
  writeJson(path.join(root, 'hub', 'knowledge', 'research', rid, 'манифест.json'), {
    id: rid,
    статус: 'timeout',
    ошибка: `таймаут ожидания без прогресса; последний прогресс ${old}`,
    завершено: new Date(now - 1000).toISOString(),
    watchdog: {
      status: 'timeout', kind: 'stuck', detectedAt: new Date(now - 1000).toISOString(),
      lastProgressAt: old, lastProgress: 'длина текста 120, кнопок копирования 0',
      idleMs: 40 * 60 * 1000, thresholdSec: 1800, source: 'worker',
    },
  });
  writeJournal(root, rid, [`${old} проход 1: ожидаю ответ или явную ошибку; предел без прогресса 1800 с`]);
  writeJson(path.join(root, 'hub', '.state', 'inbox-claims', `${rid}.json`), {
    requestId: rid, sessionId: sid, status: 'waiting', claimedAt: old,
  });
  const calls = [];
  const deps = {
    now,
    sessions: [{ id: sid, running: false }],
    inject: async (sessionId, text) => {
      calls.push({ sessionId, text });
      return { ok: true, messageId: 'msg-worker' };
    },
  };

  await tick(root, deps);
  assert.equal(repairTickets(root).length, 1);
  assert.equal(calls.length, 1);
  const mf = readJson(path.join(root, 'hub', 'knowledge', 'research', rid, 'манифест.json'));
  assert.equal(mf.watchdog.source, 'worker');
  assert.match(mf.watchdog.repairTicketId, /^rep_\d+$/);
});

test('external wait: свежий прогресс не эскалируется, а сбой уведомления повторяется без дубля заявки', async () => {
  const rootFresh = makeRoot();
  const now = Date.now();
  const old = new Date(now - 2 * 60 * 60 * 1000).toISOString();
  const fresh = new Date(now - 10 * 1000).toISOString();
  const sidFresh = 'session-fresh';
  writeGate(rootFresh, { sid: sidFresh, rid: 'req_fresh', since: old });
  writeJournal(rootFresh, 'req_fresh', [
    `${old} проход 1: ожидаю ответ или явную ошибку; предел без прогресса 1800 с`,
    `${fresh} проход 1: ожидание продолжается: есть прогресс (длина текста 314, кнопок копирования 0)`,
  ]);
  const freshCalls = [];
  await tick(rootFresh, {
    now,
    sessions: [{ id: sidFresh, running: false }],
    inject: async (id, text) => { freshCalls.push({ id, text }); return { ok: true, messageId: 'm' }; },
  });
  assert.equal(readJson(path.join(rootFresh, 'hub', '.state', 'result-gate', 'gates', `${sidFresh}.json`)).status, 'waiting_external');
  assert.equal(repairTickets(rootFresh).length, 0);
  assert.equal(freshCalls.length, 0);

  const root = makeRoot();
  const sid = 'session-retry';
  const gateFile = writeGate(root, { sid, rid: 'req_retry', since: old });
  writeJournal(root, 'req_retry', [`${old} проход 1: ожидаю ответ или явную ошибку; предел без прогресса 1800 с`]);
  let fail = true;
  const calls = [];
  const deps = {
    now,
    sessions: [{ id: sid, running: false }],
    inject: async (sessionId, text) => {
      calls.push({ sessionId, text });
      return fail ? { ok: false, error: 'bus unavailable' } : { ok: true, messageId: 'msg-retry' };
    },
  };
  await tick(root, deps);
  let gate = readJson(gateFile);
  const tid = gate.waiting.ticketId;
  assert.equal(gate.status, 'waiting_repair');
  assert.equal(gate.externalTimeout.notifyPending, true);
  assert.equal(repairTickets(root).length, 1);
  assert.equal(readJson(path.join(root, 'hub', 'knowledge', 'research', 'req_retry', 'манифест.json')).watchdog.ownerNotification.pending, true);

  fail = false;
  await tick(root, deps);
  gate = readJson(gateFile);
  assert.equal(gate.status, 'waiting_repair');
  assert.equal(gate.waiting.ticketId, tid);
  assert.equal(gate.externalTimeout.notifyPending, false);
  assert.equal(gate.notifyCount, 1);
  assert.equal(calls.length, 2);
  assert.equal(repairTickets(root).length, 1, 'повтор после сбоя шины использует ту же заявку');
  const mf = readJson(path.join(root, 'hub', 'knowledge', 'research', 'req_retry', 'манифест.json'));
  assert.ok(mf.watchdog.ownerNotification.notifiedAt);
  assert.equal(mf.watchdog.ownerNotification.pending, false);
});
