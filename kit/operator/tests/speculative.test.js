import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  SpeculativeController,
  detectSpeculativeIntent,
  disposeShadowWorktree,
  normalizeSpeculativeText,
  prepareShadowWorktree,
} from '../lib/speculative.js';
import { resolveConfig } from '../lib/core.js';

function fakeAdapter(overrides = {}) {
  const calls = { l0: [], l1: [], dispose: [] };
  return {
    calls,
    prefetchL0: async (args) => {
      calls.l0.push(args);
      return {
        ok: true, candidates: 4,
        matched: { sessionId: 's-alpha', title: 'Проект Альфа', workspacePath: 'C:/work/alpha' },
        historyMessages: 2, trajectoryEvents: 3,
        draft: { draftOnly: true, goal: args.prefix },
      };
    },
    prepareL1: async (args) => {
      calls.l1.push(args);
      return { ok: true, path: `C:/state/speculation/worktrees/${args.speechId}`, baseCommit: 'abc123' };
    },
    disposeL1: async (args) => { calls.dispose.push(args); return { ok: true }; },
    ...overrides,
  };
}

const PREFIXES = [
  'открой про',
  'открой проект альфа',
  'открой проект альфа и сделаем',
  'открой проект альфа и сделаем правки в файле',
];

async function drivePrefixes(controller, prefixes = PREFIXES) {
  await controller.handleEvent({ type: 'speech-start', at: 1000 });
  for (let i = 0; i < prefixes.length; i += 1) {
    await controller.handleEvent({ type: 'transcript-partial', text: prefixes[i], at: 1010 + i * 10 });
  }
  await controller.whenIdle();
}

test('normalization and deterministic intent recognition', () => {
  assert.equal(normalizeSpeculativeText('  Открой, пожалуйста,  ПРОЕКТ «А-льфа»! '), 'открой пожалуйста проект а льфа');
  assert.deepEqual(detectSpeculativeIntent('открой про'), { type: 'read', verb: 'открой', targetKind: '', query: '', explicitTarget: false, namesCurrent: false });
  const read = detectSpeculativeIntent('открой проект альфа');
  assert.equal(read.type, 'read');
  assert.equal(read.query, 'альфа');
  assert.equal(read.explicitTarget, true);
  const mutate = detectSpeculativeIntent('открой проект альфа и сделаем правки в файле');
  assert.equal(mutate.type, 'mutate');
  assert.equal(mutate.verb, 'сделаем');
  assert.equal(detectSpeculativeIntent('просто расскажи анекдот'), null);
  assert.equal(detectSpeculativeIntent('какие сессии сегодня'), null);
});

test('config defaults enable safe preflight but keep worktree clean guard', () => {
  const config = resolveConfig({});
  assert.equal(config.speculative.enabled, true);
  assert.equal(config.speculative.worktreeRequireClean, true);
  assert.equal(config.speculative.worktreeTtlMs, 30 * 60 * 1000);
  assert.equal(resolveConfig({ speculative: { enabled: false } }).speculative.enabled, false);
});

test('LocalAgreement-2 confirms only common prefix and prepares L0 then isolated L1', async () => {
  const adapter = fakeAdapter();
  const controller = new SpeculativeController({ enabled: true, adapter, now: () => 1000 });
  await controller.handleEvent({ type: 'speech-start', at: 1000 });
  let snap = await controller.handleEvent({ type: 'transcript-partial', text: 'открой про', at: 1001 });
  assert.equal(snap.active.stablePrefix, '');
  assert.equal(adapter.calls.l0.length, 0);
  snap = await controller.handleEvent({ type: 'transcript-partial', text: 'открой проект альфа', at: 1002 });
  assert.equal(snap.active.stablePrefix, 'открой');
  snap = await controller.handleEvent({ type: 'transcript-partial', text: 'открой проект альфа и сделаем', at: 1003 });
  assert.equal(snap.active.stablePrefix, 'открой проект альфа');
  await controller.whenIdle();
  assert.equal(adapter.calls.l0.length, 1);
  assert.equal(adapter.calls.l1.length, 0, 'read-so-far must not prepare a worktree');
  snap = await controller.handleEvent({ type: 'transcript-partial', text: 'открой проект альфа и сделаем правки в файле', at: 1004 });
  await controller.whenIdle();
  assert.equal(adapter.calls.l1.length, 1);
  assert.equal(adapter.calls.l1[0].workspace, 'C:/work/alpha');
  assert.equal(adapter.calls.l1[0].prefix, 'открой проект альфа и сделаем');
  const final = await controller.handleEvent({ type: 'transcript', text: 'Открой проект Альфа и сделаем правки в файле.', at: 1005 });
  assert.equal(final.last.phase, 'finalized');
  assert.equal(final.last.outcome, 'confirmed-prefix');
  assert.ok(final.last.branches.find((branch) => branch.tier === 'L0' && branch.status === 'ready'));
  assert.ok(final.last.branches.find((branch) => branch.tier === 'L1' && branch.status === 'ready'));
  assert.match(final.lastFinalHint, /worktree/i);
  assert.match(final.lastFinalHint, /не разрешение на L2/i);
  assert.equal(final.metrics.l0Prepared, 1);
  assert.equal(final.metrics.l1Prepared, 1);
  assert.equal(final.metrics.l2Executed || 0, 0, 'speculative layer exposes no L2 executor');
  const hint = controller.consumeFinalHint();
  assert.match(hint, /Проект Альфа/);
  assert.equal(controller.consumeFinalHint(), '', 'hint is consumed once');
});

test('revisions при → привет → привет! stay speculative and cannot become commands', async () => {
  const adapter = fakeAdapter();
  const controller = new SpeculativeController({ enabled: true, adapter, now: () => 2000 });
  await controller.handleEvent({ type: 'speech-start', at: 2000 });
  let snap = await controller.handleEvent({ type: 'transcript-partial', text: 'при', at: 2010 });
  assert.equal(snap.active.stablePrefix, '', 'one short hypothesis is not stable');
  snap = await controller.handleEvent({ type: 'transcript-partial', text: 'привет', at: 2020 });
  assert.equal(snap.active.stablePrefix, '', 'three agreed characters are below the four-char threshold');
  snap = await controller.handleEvent({ type: 'transcript-partial', text: 'привет!', at: 2030 });
  assert.equal(snap.active.stablePrefix, 'привет');
  await controller.whenIdle();
  assert.equal(adapter.calls.l0.length, 0, 'greeting has no speculative action intent');
  assert.equal(adapter.calls.l1.length, 0);
  const final = await controller.handleEvent({ type: 'transcript', text: 'Привет!', at: 2040 });
  assert.equal(final.last.phase, 'finalized');
  assert.equal(controller.consumeFinalHint(), '', 'partial revisions do not create assistant context or permissions');
});

test('read-only utterance prefetches L0 but never creates L1', async () => {
  const adapter = fakeAdapter();
  const controller = new SpeculativeController({ adapter });
  await drivePrefixes(controller, ['покажи про', 'покажи проект альфа', 'покажи проект альфа сейчас']);
  const snap = await controller.handleEvent({ type: 'transcript', text: 'покажи проект альфа сейчас' });
  assert.equal(adapter.calls.l0.length, 1);
  assert.equal(adapter.calls.l1.length, 0);
  assert.equal(snap.last.outcome, 'confirmed-prefix');
  assert.ok(snap.last.branches.every((branch) => branch.tier !== 'L1'));
});

test('final contradiction discards all branches and disposes prepared L1', async () => {
  const adapter = fakeAdapter();
  const controller = new SpeculativeController({ adapter });
  await drivePrefixes(controller);
  assert.equal(adapter.calls.l1.length, 1);
  const snap = await controller.handleEvent({ type: 'transcript', text: 'Отмени всё, закрой проект Альфа.' });
  assert.equal(snap.last.outcome, 'prefix-contradicted');
  assert.equal(snap.metrics.contradictedPrefixes, 1);
  assert.equal(adapter.calls.dispose.length, 1);
  assert.equal(adapter.calls.dispose[0].reason, 'final-contradicts-prefix');
  assert.equal(snap.lastFinalHint, '');
  assert.ok(snap.last.branches.every((branch) => ['discarded', 'cancelled'].includes(branch.status)));
});

test('new speech and speech errors cancel in-flight branches and abort adapter work', async () => {
  let release;
  const adapter = fakeAdapter({
    prefetchL0: async (args) => {
      adapter.calls.l0.push(args);
      await new Promise((resolve) => { release = resolve; });
      return { ok: true, matched: { sessionId: 'late', workspacePath: 'C:/late' } };
    },
  });
  const controller = new SpeculativeController({ adapter });
  await controller.handleEvent({ type: 'speech-start' });
  await controller.handleEvent({ type: 'transcript-partial', text: 'открой про' });
  await controller.handleEvent({ type: 'transcript-partial', text: 'открой проект альфа' });
  const pending = controller.handleEvent({ type: 'transcript-partial', text: 'открой проект альфа и' });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(adapter.calls.l0.length, 1);
  assert.equal(adapter.calls.l0[0].signal.aborted, false);
  const next = await controller.handleEvent({ type: 'speech-start' });
  assert.equal(adapter.calls.l0[0].signal.aborted, true);
  assert.equal(next.active.revision, 0);
  release();
  await pending;
  await controller.whenIdle();
  const after = controller.snapshot();
  assert.equal(after.last.outcome, 'superseded-by-new-speech');
  assert.equal(after.metrics.cancelledSpeeches, 1);
  // The late L0 result is ignored and no L1 follows it.
  assert.equal(after.active.branches.length, 0);
  const ended = await controller.handleEvent({ type: 'transcript-error' });
  assert.equal(ended.active, null);
  assert.equal(ended.last.outcome, 'transcript-error');
});

test('disabled preflight is a no-op and never calls adapters', async () => {
  const adapter = fakeAdapter();
  const controller = new SpeculativeController({ enabled: false, adapter });
  await controller.handleEvent({ type: 'speech-start' });
  await controller.handleEvent({ type: 'transcript-partial', text: 'открой проект альфа' });
  const snap = await controller.handleEvent({ type: 'transcript', text: 'открой проект альфа' });
  assert.equal(snap.enabled, false);
  assert.equal(snap.active, null);
  assert.equal(snap.last, null);
  assert.equal(adapter.calls.l0.length + adapter.calls.l1.length, 0);
});

test('stale final/error from an older utterance cannot affect the new active utterance', async () => {
  const adapter = fakeAdapter();
  const controller = new SpeculativeController({ adapter });
  const first = await controller.handleEvent({ type: 'speech-start', utteranceId: 'utt-a', at: 100 });
  assert.equal(first.active.id, 'u-utt-a');
  // A duplicate start for the same utterance is idempotent.
  const duplicate = await controller.handleEvent({ type: 'speech-start', utteranceId: 'utt-a', at: 101 });
  assert.equal(duplicate.active.id, 'u-utt-a');
  const second = await controller.handleEvent({ type: 'speech-start', utteranceId: 'utt-b', at: 200 });
  assert.equal(second.active.id, 'u-utt-b');
  // Delayed final and error from the interrupted utterance are ignored.
  const staleFinal = await controller.handleEvent({ type: 'transcript', utteranceId: 'utt-a', text: 'открой проект альфа' });
  assert.equal(staleFinal.active.id, 'u-utt-b');
  assert.equal(staleFinal.last.outcome, 'superseded-by-new-speech');
  const staleError = await controller.handleEvent({ type: 'transcript-error', utteranceId: 'utt-a' });
  assert.equal(staleError.active.id, 'u-utt-b');
  assert.equal(staleError.metrics.cancelledSpeeches, 1);
  const final = await controller.handleEvent({ type: 'transcript', utteranceId: 'utt-b', text: 'просто ответь' });
  assert.equal(final.active, null);
  assert.equal(final.last.id, 'u-utt-b');
});

test('real L1 helper creates detached worktree from clean repo and removes it on dispose', () => {
  const temp = mkdtempSync(join(tmpdir(), 'voice-spec-git-'));
  const repo = join(temp, 'repo');
  const stateDir = join(temp, 'voice-operator');
  mkdirSync(repo, { recursive: true });
  writeFileSync(join(repo, 'app.txt'), 'base\n', 'utf8');
  const git = (...args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(git('init').status, 0);
  assert.equal(git('add', 'app.txt').status, 0);
  assert.equal(git('-c', 'user.name=Voice Test', '-c', 'user.email=voice@example.invalid', 'commit', '-m', 'base').status, 0);
  try {
    const prepared = prepareShadowWorktree({ workspace: repo, stateDir, speechId: 'spec-test', requireClean: true });
    assert.equal(prepared.ok, true, JSON.stringify(prepared));
    assert.equal(existsSync(join(prepared.path, 'app.txt')), true);
    assert.equal(readFileSync(join(repo, 'app.txt'), 'utf8'), 'base\n');
    assert.equal(git('status', '--porcelain').stdout.trim(), '', 'main checkout stays untouched');
    // A dirty checkout must not produce a stale HEAD-only preparation.
    writeFileSync(join(repo, 'app.txt'), 'dirty user work\n', 'utf8');
    const dirty = prepareShadowWorktree({ workspace: repo, stateDir, speechId: 'spec-dirty', requireClean: true });
    assert.equal(dirty.ok, false);
    assert.equal(dirty.skipped, 'workspace_dirty');
    const disposed = disposeShadowWorktree({ stateDir, result: prepared });
    assert.equal(disposed.ok, true);
    assert.equal(existsSync(prepared.path), false);
  } finally {
    try { rmSync(temp, { recursive: true, force: true }); } catch { /* Windows may briefly hold a git file */ }
  }
});
