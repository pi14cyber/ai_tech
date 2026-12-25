import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decideGate, gatePath, gateSteerMessage, createGateEnforcer, registerResultGate } from '../lib/result-gate.js';

const SID = 'session-result-gate-test';
const at = (s) => Date.parse(s);

function gate(status, updatedAt) {
  return { status, updatedAt, goal: 'g', expectedResult: 'r', checkCommand: 'node --test' };
}

test('result gate decision: missing, active/verified and stale closed gates block', () => {
  const turn = at('2026-12-24T12:00:00Z');
  assert.equal(decideGate(null, turn).allow, false);
  assert.equal(decideGate(gate('active', '2026-12-24T11:59:00Z'), turn).allow, false);
  assert.equal(decideGate(gate('verified', '2026-12-24T11:59:00Z'), turn).allow, false);
  const stale = decideGate(gate('done', '2026-12-24T11:59:00Z'), turn);
  assert.equal(stale.allow, false);
  assert.match(stale.reason, /stale done/);
  assert.equal(decideGate(gate('done', '2026-12-24T12:00:02Z'), turn).allow, true);
  assert.equal(decideGate(gate('cancelled', '2026-12-24T12:00:02Z'), turn).allow, true);
  assert.equal(decideGate(gate('cancelled', '2026-12-24T11:59:00Z'), turn).allow, false);
  for (const status of ['waiting_external', 'waiting_repair', 'waiting_user', 'waiting_acceptance']) {
    assert.equal(decideGate(gate(status, '2026-12-24T11:00:00Z'), turn).allow, true);
  }
});

test('result gate Stop hook: active gate forces check and finish via agent.steer', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tech-gate-hook-'));
  try {
    const dir = path.dirname(gatePath(root, SID));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(gatePath(root, SID), JSON.stringify(gate('active', '2026-12-24T11:59:00Z')));
    const steered = [];
    const agent = { id: SID, steer(message) { steered.push(message); } };
    let clock = at('2026-12-24T12:00:00Z');
    const e = createGateEnforcer({ root, now: () => clock });
    await e.onTurnStopping({ agent, turn: 3 });
    assert.equal(steered.length, 1);
    assert.equal(steered[0].role, 'user');
    assert.equal(steered[0].content[0].type, 'text');
    assert.match(steered[0].content[0].text, /проверить --сессия session-result-gate-test/);
    assert.match(steered[0].content[0].text, /завершить --сессия session-result-gate-test/);
    assert.equal(steered[0].source.kind, 'plugin:dsh-harness-wave1');
    assert.equal('plugin' in steered[0].source, false, 'v3 plugin wrapper is forbidden in format v4');
    const audit = fs.readFileSync(path.join(root, 'hub', '.state', 'result-gate', 'enforcer.jsonl'), 'utf8');
    assert.match(audit, /"event":"blocked"/);
    assert.match(audit, /"gateStatus":"active"/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('result gate Stop hook: verified asks for finish; no gate asks for open; done from same turn allows', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tech-gate-hook-'));
  try {
    const dir = path.dirname(gatePath(root, SID));
    fs.mkdirSync(dir, { recursive: true });
    let steered = [];
    const agent = { id: SID, steer(message) { steered.push(message); } };
    let clock = at('2026-12-24T12:00:00Z');
    const e = createGateEnforcer({ root, now: () => clock });
    await e.onTurnStopping({ agent, turn: 1 });
    assert.equal(steered.length, 1);
    assert.match(steered[0].content[0].text, /открыть --сессия session-result-gate-test/);
    assert.match(steered[0].content[0].text, /--без-автозаявки/);

    fs.writeFileSync(gatePath(root, SID), JSON.stringify(gate('verified', '2026-12-24T11:59:00Z')));
    steered = [];
    await e.onTurnStopping({ agent, turn: 2 });
    assert.equal(steered.length, 1);
    assert.match(steered[0].content[0].text, /завершить --сессия session-result-gate-test/);

    e.onSessionEvent({ id: SID }, { type: 'turn/start', data: { turn: 3 } });
    fs.writeFileSync(gatePath(root, SID), JSON.stringify(gate('done', '2026-12-24T12:00:05Z')));
    steered = [];
    await e.onTurnStopping({ agent, turn: 3 });
    assert.equal(steered.length, 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('result gate registration listens to session/event and agent/turn-stopping', () => {
  const listeners = new Map();
  const ctx = { on(ev, fn) { listeners.set(ev, fn); } };
  const root = path.resolve('.');
  const enforcer = registerResultGate(ctx, { root, log: () => {} });
  assert.equal(typeof listeners.get('session/event'), 'function');
  assert.equal(typeof listeners.get('agent/turn-stopping'), 'function');
  assert.equal(enforcer.main, root);
  assert.match(gateSteerMessage(root, SID, null, 'no gate'), /result_gate\.py/);
});

test('result gate Stop hook fails the turn instead of allowing a normal finish after repeated refusal', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tech-gate-hook-'));
  try {
    const steered = [];
    const agent = { id: SID, steer(message) { steered.push(message); } };
    const e = createGateEnforcer({ root });
    for (let i = 0; i < 6; i += 1) await e.onTurnStopping({ agent, turn: 1 });
    assert.equal(steered.length, 6);
    await assert.rejects(() => e.onTurnStopping({ agent, turn: 1 }), /ход не завершён/);
    assert.equal(steered.length, 6);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('result gate Stop hook: stale done gate is allowed for a service verdict notice, but a real user message still requires a new gate', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tech-gate-hook-origin-'));
  try {
    const dir = path.dirname(gatePath(root, SID));
    fs.mkdirSync(dir, { recursive: true });
    const agent = { id: SID, steer() { throw new Error('must not steer'); } };
    const clock = at('2026-12-25T12:00:00Z');
    const e = createGateEnforcer({ root, now: () => clock });
    fs.writeFileSync(gatePath(root, SID), JSON.stringify(gate('done', '2026-12-25T11:59:00Z')));
    e.onSessionEvent({ id: SID }, { type: 'turn/start', data: { turn: 10 } });
    e.onSessionEvent({ id: SID }, { type: 'user/message', data: { source: { kind: 'plugin:result-gate-service', form: 'result_gate_acceptance', gateId: 'g', round: 1, verdictId: 'v' }, content: [{ type: 'text', text: 'Служебный вердикт: продолжение текущего гейта' }] } });
    await e.onTurnStopping({ agent, turn: 10 });
    const audit = fs.readFileSync(path.join(root, 'hub', '.state', 'result-gate', 'enforcer.jsonl'), 'utf8');
    assert.match(audit, /service notice after done/);

    // Настоящий человек после тех же старых ворот по-прежнему обязан открыть новые.
    const steered = [];
    const humanAgent = { id: SID, steer(message) { steered.push(message); } };
    e.onSessionEvent({ id: SID }, { type: 'turn/start', data: { turn: 11 } });
    e.onSessionEvent({ id: SID }, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Новый человеческий запрос' }] } });
    await e.onTurnStopping({ agent: humanAgent, turn: 11 });
    assert.equal(steered.length, 1);
    assert.match(steered[0].content[0].text, /нужны новые ворота/);

    // А если ворота еще active, служебное уведомление не позволяет их бросить.
    fs.writeFileSync(gatePath(root, SID), JSON.stringify(gate('active', '2026-12-25T11:59:00Z')));
    const activeSteered = [];
    const activeAgent = { id: SID, steer(message) { activeSteered.push(message); } };
    e.onSessionEvent({ id: SID }, { type: 'turn/start', data: { turn: 12 } });
    e.onSessionEvent({ id: SID }, { type: 'user/message', data: { source: { kind: 'plugin:result-gate-service', form: 'result_gate_acceptance', gateId: 'g', round: 1, verdictId: 'v' }, content: [{ type: 'text', text: 'Служебный вердикт: продолжаем тот же гейт' }] } });
    await e.onTurnStopping({ agent: activeAgent, turn: 12 });
    assert.equal(activeSteered.length, 1);
    assert.match(activeSteered[0].content[0].text, /проверить --сессия/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('result gate Stop hook: judge prompt is not a new human task and needs no own gate', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tech-gate-hook-judge-'));
  try {
    const steered = [];
    const agent = { id: SID, steer(message) { steered.push(message); } };
    const e = createGateEnforcer({ root });
    e.onSessionEvent({ id: SID }, { type: 'turn/start', data: { turn: 1 } });
    e.onSessionEvent({ id: SID }, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '# Типовой промт независимого судьи приёмки (v2)\nТы — независимый судья-приёмщик…' }] } });
    await e.onTurnStopping({ agent, turn: 1 });
    assert.equal(steered.length, 0, 'судья не обязан открывать собственные ворота');
    const audit = fs.readFileSync(path.join(root, 'hub', '.state', 'result-gate', 'enforcer.jsonl'), 'utf8');
    assert.match(audit, /non-human service notice does not require a new gate/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
