import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBudgetHandoff, handoffPrompt, lastAssistantSummary } from '../lib/budget-successor.js';
import { apply } from '../index.js';

function fixture({ goal = true, promptError = null, pauseError = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'budget-handoff-'));
  const calls = [];
  const oldAgent = {
    id: 'session-old-12345678',
    session: {
      header: { cwd: '/repo', agentPreset: 'standard' },
      snapshotEvents: () => [
        { type: 'user/message', data: { content: [{ type: 'text', text: 'Доведи оценку моделей до конца.' }] } },
        { type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'Готово: IQ4_XS ещё не оценена, дальше следующая модель.' }] } } },
      ],
    },
  };
  const newAgent = { id: 'session-new-87654321' };
  const goalView = { id: 'goal-1', revision: 4, objective: 'Довести voice-test-ledger до полной оценки моделей', phase: 'active', activation: 'armed', maxGoalRounds: 6, roundsStarted: 2 };
  const goals = {
    get(agent) { calls.push(['goal.get', agent.id]); return goal ? goalView : undefined; },
    async create(agent, request) { calls.push(['goal.create', agent.id, request]); return { id: 'goal-2', revision: 1, phase: 'active' }; },
    async pause(agent, ref) { calls.push(['goal.pause', agent.id, ref]); if (pauseError) throw new Error(pauseError); return { ...goalView, phase: 'paused' }; },
    async resume() { calls.push(['goal.resume']); },
    block(agent, ref, reason) { calls.push(['goal.block', agent.id, ref, reason]); return { ...goalView, phase: 'blocked', blockedReason: reason }; },
  };
  const sessions = {
    async create(request) { calls.push(['session.create', request]); return { sessionId: newAgent.id }; },
    async resolveAgent(id) { calls.push(['session.resolveAgent', id]); return { agent: newAgent }; },
    async prompt(request, signal) { calls.push(['session.prompt', request, signal]); if (promptError) throw new Error(promptError); return { accepted: true }; },
    async cancel(request) { calls.push(['session.cancel', request]); return { accepted: true }; },
    async rename(request) { calls.push(['session.rename', request]); return { title: request.title, seq: 1 }; },
  };
  const services = {
    goals,
    sessionController: sessions,
    sessionTitle: { get(session) { calls.push(['title.get', session.header.cwd]); return { title: 'voice-test-ledger' }; } },
    workingDirectory: { get() { return '/repo'; } },
    agentPresets: { presetForSession() { return 'standard'; } },
    workspaceRegistry: { async resolveByPath(cwd) { calls.push(['workspace.resolve', cwd]); return { id: 'ws-1' }; } },
    agents: { get(id) { return id === newAgent.id ? newAgent : undefined; } },
  };
  const ctx = { get(name) { return services[name]; } };
  const logs = [];
  const h = createBudgetHandoff({ ctx, root, log: (s) => logs.push(s), now: () => '2026-12-31T13:00:00.000Z' });
  return { root, calls, oldAgent, newAgent, h, logs, services, ctx };
}

test('budget handoff creates fresh session, transfers active Goal, prompts successor with saved-state instructions, pauses old and cancels exhausted turn', async () => {
  const f = fixture();
  try {
    const hit = { used: 501, max: 500, exceeded: true };
    const result = await f.h.handle(f.oldAgent, hit);
    assert.equal(result.ok, true, result.error);
    assert.equal(result.oldSessionId, f.oldAgent.id);
    assert.equal(result.newSessionId, f.newAgent.id);
    assert.equal(result.oldGoalStopped, true);
    assert.equal(result.oldTurnCancelled, true);
    const create = f.calls.find((c) => c[0] === 'session.create');
    assert.deepEqual(create[1], { workspaceId: 'ws-1', agentPreset: 'standard' });
    const goalCreate = f.calls.find((c) => c[0] === 'goal.create');
    assert.equal(goalCreate[1], f.newAgent.id);
    assert.deepEqual(goalCreate[2], { objective: 'Довести voice-test-ledger до полной оценки моделей', maxGoalRounds: 6 });
    const prompt = f.calls.find((c) => c[0] === 'session.prompt')[1];
    assert.equal(prompt.sessionId, f.newAgent.id);
    assert.equal(prompt.mode, 'queue');
    assert.match(prompt.content[0].text, /Автоматическое наследование/);
    assert.match(prompt.content[0].text, /voice-test-ledger/);
    assert.match(prompt.content[0].text, /session-old-12345678/);
    assert.match(prompt.content[0].text, /500/);
    assert.match(prompt.content[0].text, /сохранённое состояние/i);
    assert.match(prompt.content[0].text, /оставляй резерв/i);
    assert.match(prompt.content[0].text, /handoff-файл/i);
    assert.ok(prompt.content[0].text.length < 1500, 'successor prompt is short');
    const handoffPath = path.join(f.root, 'hub', '.state', 'harness-wave1', 'handoffs', 'session-old-12345678.md');
    const handoff = fs.readFileSync(handoffPath, 'utf8');
    assert.match(handoff, /Довести voice-test-ledger до полной оценки моделей/);
    assert.match(handoff, /IQ4_XS ещё не оценена/);
    assert.match(handoff, /Доведи оценку моделей до конца/);
    assert.match(handoff, /voice-test-ledger/);
    const pause = f.calls.find((c) => c[0] === 'goal.pause');
    assert.deepEqual(pause[2], { id: 'goal-1', revision: 4 });
    assert.deepEqual(f.calls.find((c) => c[0] === 'session.cancel')[1], { sessionId: f.oldAgent.id });
    assert.equal(f.calls.find((c) => c[0] === 'session.rename')[1].title, 'Наследник: voice-test-ledger');
    const file = path.join(f.root, 'hub', '.state', 'harness-wave1', 'budget-handoffs.jsonl');
    const row = JSON.parse(fs.readFileSync(file, 'utf8').trim());
    assert.equal(row.status, 'ok'); assert.equal(row.oldSessionId, f.oldAgent.id); assert.equal(row.newSessionId, f.newAgent.id);
    assert.equal(row.oldTitle, 'voice-test-ledger');
    assert.equal(row.handoffPath, handoffPath.replace(/\\/g, '/'));

    // Повторные отказы после первого исчерпания не создают новых сессий.
    const before = f.calls.length;
    const again = await f.h.handle(f.oldAgent, { used: 502, max: 500, exceeded: true });
    assert.equal(again.newSessionId, f.newAgent.id);
    assert.equal(f.calls.length, before);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('budget handoff without active Goal does not create/cancel anything', async () => {
  const f = fixture({ goal: false });
  try {
    const result = await f.h.handle(f.oldAgent, { used: 501, max: 500, exceeded: true });
    assert.equal(result.ok, false);
    assert.match(result.error, /нет активной цели/);
    assert.equal(f.calls.some((c) => c[0] === 'session.create'), false);
    assert.equal(f.calls.some((c) => c[0] === 'session.cancel'), false);
    assert.equal(f.calls.some((c) => c[0] === 'goal.pause'), false);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('failed prompt keeps old session/Goal intact and does not retry creating another successor', async () => {
  const f = fixture({ promptError: 'inject failed' });
  try {
    const hit = { used: 501, max: 500, exceeded: true };
    const result = await f.h.handle(f.oldAgent, hit);
    assert.equal(result.ok, false);
    assert.match(result.error, /inject failed/);
    assert.equal(f.calls.some((c) => c[0] === 'session.create'), true);
    assert.equal(f.calls.some((c) => c[0] === 'goal.pause'), false);
    assert.equal(f.calls.some((c) => c[0] === 'session.cancel'), false);
    const creates = f.calls.filter((c) => c[0] === 'session.create').length;
    const again = await f.h.handle(f.oldAgent, { used: 502, max: 500, exceeded: true });
    assert.equal(again.ok, false);
    assert.equal(f.calls.filter((c) => c[0] === 'session.create').length, creates);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('pause failure falls back to blocking old Goal; handoff prompt can stand alone', async () => {
  const f = fixture({ pauseError: 'stale revision' });
  try {
    const result = await f.h.handle(f.oldAgent, { used: 501, max: 500, exceeded: true });
    assert.equal(result.ok, true, result.error);
    assert.equal(result.oldGoalStopped, true);
    assert.equal(f.calls.some((c) => c[0] === 'goal.block'), true);
    assert.equal(f.calls.some((c) => c[0] === 'session.cancel'), true);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('handoffPrompt and lastAssistantSummary bound optional context', () => {
  const text = handoffPrompt({ oldSessionId: 's1', oldTitle: 'Цель', handoffPath: 'D:/x.md', used: 501, max: 500 });
  assert.ok(text.includes('D:/x.md'));
  assert.ok(text.includes('Цель'));
  assert.ok(text.length < 8000);
  const a = { session: { snapshotEvents: () => [{ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'y'.repeat(5000) }] } } }] } };
  assert.ok(lastAssistantSummary(a).length <= 2500);
});

test('apply: the tool budget hook triggers handoff on the first exceeded call', async () => {
  const f = fixture();
  try {
    const events = [];
    const ctx = {
      logger: { info() {} },
      get(name) { return f.services[name]; },
      on(ev, fn) { events.push([ev, fn]); },
      effect(fn) { fn(); },
      commands: { register() { return () => {}; } },
      systemPrompt: { section() {} },
      tools: { guard() { return () => {}; } },
    };
    apply(ctx, { policyDir: path.join(f.root, 'no-policy'), hooksFile: path.join(f.root, 'no-hooks.json'), memoryDir: f.root, lessonsFile: path.join(f.root, 'lessons.jsonl'), maxToolCalls: 1, budgetHandoffRoot: f.root });
    const pre = events.filter((e) => e[0] === 'tools/pre-execute').map((e) => e[1]);
    const listener = pre[pre.length - 1];
    let nextCalls = 0;
    const next = async () => { nextCalls += 1; return 'next'; };
    const execution = { name: 'read', arguments: { path: 'x' }, agent: f.oldAgent };
    assert.equal(await listener(execution, next), 'next');
    const denied = await listener(execution, next);
    assert.equal(denied.kind, 'deny');
    assert.match(denied.reason, /автоматически передана в новую сессию/);
    assert.equal(nextCalls, 1);
    assert.equal(f.calls.filter((c) => c[0] === 'session.create').length, 1);
    assert.equal(f.calls.find((c) => c[0] === 'goal.create')[1], f.newAgent.id);
    assert.ok(fs.existsSync(path.join(f.root, 'hub', '.state', 'harness-wave1', 'handoffs', 'session-old-12345678.md')));
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});
