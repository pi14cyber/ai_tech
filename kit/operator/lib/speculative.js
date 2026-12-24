/**
 * Streaming speculative preflight for the voice operator.
 *
 * The module deliberately has no authority to mutate the owner's workspace.
 * It consumes partial ASR hypotheses, derives a prefix confirmed by two
 * consecutive hypotheses, and may only:
 *   L0 — prefetch read-only session metadata/history and keep a draft intent;
 *   L1 — prepare an isolated, disposable git worktree for a future edit;
 *   L2 — never execute here. Final intent is only reported as commit-ready.
 *
 * Host code that performs an L2 action must still apply its normal policy,
 * version/hash checks and owner confirmation. A speculative hint is data, not
 * permission.
 */
import { appendFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

export const SPECULATION_TIERS = Object.freeze({ READ: 'L0', ISOLATED: 'L1', COMMIT: 'L2' });

const READ_VERB_STEMS = [
  'открой', 'открывай', 'откроем', 'открыть', 'покажи', 'покажем', 'посмотри', 'посмотрим',
  'прочитай', 'прочитаем', 'найди', 'найдем', 'изучи', 'изучим', 'загляни', 'заглянем',
  'выясни', 'выясним', 'проверь', 'проверим',
];
const MUTATE_VERB_STEMS = [
  'сделай', 'сделаем', 'сделать', 'измени', 'изменим', 'изменить', 'поменяй', 'поменяем',
  'исправь', 'исправим', 'добавь', 'добавим', 'удали', 'удалим', 'запиши', 'запишем',
  'перепиши', 'создай', 'создадим', 'создать', 'реализуй', 'реализуем', 'внеси', 'внесем',
  'поправь', 'поправим', 'отредактируй', 'отредактируем', 'рефактор', 'реорганизуй',
];
const TARGET_NOUN_STEMS = ['проект', 'сесси', 'папк', 'репозитор', 'репо', 'файл', 'ветк', 'задач'];
const STOP_WORDS = new Set([
  'давай', 'давайте', 'пожалуйста', 'слушай', 'смотри', 'такая', 'такой', 'такое', 'задача',
  'надо', 'нужно', 'нам', 'меня', 'тебя', 'это', 'этот', 'эта', 'такие', 'таких', 'какие',
  'какой', 'какая', 'который', 'которая', 'которые', 'и', 'а', 'но', 'в', 'во', 'на', 'по',
  'с', 'со', 'к', 'ко', 'у', 'о', 'об', 'от', 'до', 'для', 'из', 'за', 'под', 'над', 'чем',
  'что', 'чтобы', 'как', 'там', 'тут', 'здесь', 'потом', 'сначала', 'теперь', 'уже', 'ещё',
  'еще', 'его', 'ее', 'её', 'их', 'мы', 'вы', 'он', 'она', 'они', 'я', 'ты', 'не', 'ни',
  'же', 'ли', 'бы', 'то', 'вот', 'или', 'если', 'когда', 'где', 'всё', 'все', 'вся',
]);

/** Normalize a Russian/English ASR hypothesis for prefix comparison or matching. */
export function normalizeSpeculativeText(value) {
  return String(value ?? '')
    .toLocaleLowerCase('ru-RU')
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function wordsOf(value) {
  const normalized = normalizeSpeculativeText(value);
  return normalized ? normalized.split(' ') : [];
}

function commonWordPrefix(a, b) {
  const left = Array.isArray(a) ? a : wordsOf(a);
  const right = Array.isArray(b) ? b : wordsOf(b);
  let i = 0;
  while (i < left.length && i < right.length && left[i] === right[i]) i += 1;
  return left.slice(0, i);
}

function startsWithWords(text, prefix) {
  const left = wordsOf(text);
  const right = wordsOf(prefix);
  if (!right.length) return true;
  return right.length <= left.length && right.every((word, index) => left[index] === word);
}

function hasStem(word, stems) {
  return stems.some((stem) => word === stem || word.startsWith(stem));
}

/**
 * Deterministic intent detector. It recognizes only the evidence needed to
 * prepare read-only context or an isolated workspace; it never authorizes L2.
 */
export function detectSpeculativeIntent(input) {
  const normalized = normalizeSpeculativeText(input);
  const words = normalized ? normalized.split(' ') : [];
  if (!words.length) return null;
  const mutationAt = words.findIndex((word) => hasStem(word, MUTATE_VERB_STEMS));
  const readAt = words.findIndex((word) => hasStem(word, READ_VERB_STEMS));
  let type = null;
  let verbAt = -1;
  if (mutationAt >= 0) {
    type = 'mutate';
    verbAt = mutationAt;
  } else if (readAt >= 0) {
    type = 'read';
    verbAt = readAt;
  }
  if (!type) return null;

  let targetKind = '';
  let queryWords = [];
  for (let i = 0; i < words.length; i += 1) {
    if (!hasStem(words[i], TARGET_NOUN_STEMS)) continue;
    targetKind = words[i];
    for (let j = i + 1; j < words.length && queryWords.length < 3; j += 1) {
      const word = words[j];
      if (STOP_WORDS.has(word) || hasStem(word, READ_VERB_STEMS) || hasStem(word, MUTATE_VERB_STEMS)) break;
      if (hasStem(word, TARGET_NOUN_STEMS)) break;
      queryWords.push(word);
    }
    break;
  }
  const namesCurrent = words.some((word) => ['текущ', 'здешн', 'этому', 'данному'].some((stem) => word.startsWith(stem)));
  return Object.freeze({
    type,
    verb: words[verbAt] || '',
    targetKind,
    query: queryWords.join(' '),
    explicitTarget: queryWords.length > 0,
    namesCurrent,
  });
}

function safeError(error) {
  return error instanceof Error ? error.message : String(error);
}

export class SpeculativeController {
  constructor(options = {}) {
    this.adapter = options.adapter || {};
    this.config = {
      enabled: options.enabled !== false,
      minStableChars: Math.max(2, Number(options.minStableChars) || 4),
      minReadWords: Math.max(2, Number(options.minReadWords) || 2),
      minMutateWords: Math.max(2, Number(options.minMutateWords) || 3),
      worktreeTtlMs: Math.max(1000, Number(options.worktreeTtlMs) || 30 * 60 * 1000),
      maxHistoryRecords: Math.max(5, Number(options.maxHistoryRecords) || 50),
      journalFile: options.journalFile || '',
    };
    this.now = typeof options.now === 'function' ? options.now : () => Date.now();
    this.nextId = 0;
    this.active = null;
    this.last = null;
    this.history = [];
    this.journal = [];
    this.lastFinalHint = '';
    this._chain = Promise.resolve();
    this._timers = new Map();
    this._totals = {
      speeches: 0, partialEvents: 0, stableUpdates: 0, l0Prepared: 0, l0Empty: 0,
      l1Prepared: 0, l1Skipped: 0, cancelledSpeeches: 0, finalizedSpeeches: 0,
      contradictedPrefixes: 0, discardedBranches: 0, expiredWorktrees: 0,
    };
  }

  enabled() {
    return this.config.enabled === true;
  }

  _stamp(event) {
    const candidate = Number(event?.at);
    return Number.isFinite(candidate) && candidate > 0 ? Math.round(candidate) : this.now();
  }

  _journal(type, fields = {}) {
    const record = { at: new Date(this.now()).toISOString(), type, ...fields };
    this.journal.push(record);
    if (this.journal.length > 120) this.journal.splice(0, this.journal.length - 120);
    if (!this.config.journalFile) return;
    try {
      mkdirSync(join(this.config.journalFile, '..'), { recursive: true });
      appendFileSync(this.config.journalFile, `${JSON.stringify(record)}\n`, 'utf8');
    } catch { /* metrics are best-effort and never break voice */ }
  }

  _publicBranch(branch) {
    const result = branch.result && typeof branch.result === 'object' ? branch.result : null;
    const safeResult = result ? {
      ok: result.ok !== false,
      matched: result.matched || null,
      candidates: result.candidates ?? null,
      historyMessages: result.historyMessages ?? null,
      trajectoryEvents: result.trajectoryEvents ?? null,
      draft: result.draft || null,
      path: result.path || null,
      baseCommit: result.baseCommit || null,
      skipped: result.skipped || null,
    } : null;
    return {
      id: branch.id,
      tier: branch.tier,
      status: branch.status,
      prefix: branch.prefix,
      startedAt: branch.startedAt,
      readyAt: branch.readyAt || null,
      error: branch.error || '',
      result: safeResult,
    };
  }

  _publicSpeech(speech) {
    if (!speech) return null;
    return {
      id: speech.id,
      phase: speech.phase,
      startedAt: speech.startedAt,
      finalizedAt: speech.finalizedAt || null,
      revision: speech.revision,
      stablePrefix: speech.stablePrefix,
      finalText: speech.finalText || '',
      outcome: speech.outcome || '',
      branches: speech.branches.map((branch) => this._publicBranch(branch)),
    };
  }

  snapshot() {
    return {
      ok: true,
      enabled: this.enabled(),
      active: this._publicSpeech(this.active),
      last: this._publicSpeech(this.last),
      lastFinalHint: this.lastFinalHint,
      metrics: { ...this._totals },
      journal: this.journal.slice(-20),
    };
  }

  /** Return the finalized-turn advisory exactly once (normal voice turn). */
  consumeFinalHint() {
    const hint = this.lastFinalHint || '';
    this.lastFinalHint = '';
    return hint;
  }

  _enqueue(work) {
    const run = this._chain.then(work, work);
    this._chain = run.catch(() => {});
    return run;
  }

  /** Resolve after all currently queued read-only/worktree jobs settle. */
  whenIdle() {
    return this._chain.catch(() => {});
  }

  _cancelBranch(speech, branch, status, reason) {
    if (!branch || ['cancelled', 'discarded', 'expired'].includes(branch.status)) return;
    branch.status = status;
    branch.cancelledReason = reason;
    branch.cancelledAt = this.now();
    try { branch.abort?.abort(); } catch { /* ignore */ }
    if (branch.tier === SPECULATION_TIERS.ISOLATED) {
      try {
        this.adapter.disposeL1?.({ speechId: speech.id, branch, result: branch.result, reason });
      } catch (error) {
        branch.disposeError = safeError(error);
      }
    }
    this._totals.discardedBranches += 1;
    this._journal('branch-discarded', { speechId: speech.id, tier: branch.tier, reason, status });
  }

  _clearSpeechTimer(speech) {
    const timer = this._timers.get(speech.id);
    if (timer) clearTimeout(timer);
    this._timers.delete(speech.id);
  }

  _archive(speech) {
    this._clearSpeechTimer(speech);
    this.history.push(speech);
    if (this.history.length > this.config.maxHistoryRecords) this.history.splice(0, this.history.length - this.config.maxHistoryRecords);
    this.last = speech;
  }

  async cancelActive(reason = 'cancelled') {
    const speech = this.active;
    if (!speech) return { ok: true, cancelled: false };
    speech.phase = 'cancelled';
    speech.outcome = reason;
    speech.finalizedAt = this.now();
    for (const branch of speech.branches) this._cancelBranch(speech, branch, 'cancelled', reason);
    this.active = null;
    this._archive(speech);
    this._totals.cancelledSpeeches += 1;
    this._journal('speech-cancelled', { speechId: speech.id, reason });
    return { ok: true, cancelled: true, speechId: speech.id };
  }

  _startSpeech(event) {
    const at = this._stamp(event);
    this._totals.speeches += 1;
    this.lastFinalHint = '';
    const utteranceId = String(event?.utteranceId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
    const nextId = ++this.nextId;
    const speech = {
      id: utteranceId ? `u-${utteranceId}` : `spec-${at.toString(36)}-${nextId.toString(36)}`,
      utteranceId,
      phase: 'listening', startedAt: at, lastPartialAt: at, revision: 0,
      lastHypothesisWords: [], stableWords: [], stablePrefix: '', finalText: '', outcome: '',
      branches: [],
    };
    this.active = speech;
    this._journal('speech-start', { speechId: speech.id });
    return speech;
  }

  _isStaleUtterance(event) {
    const uid = String(event?.utteranceId || '');
    if (!uid) return false;
    if (this.active) return !!this.active.utteranceId && this.active.utteranceId !== uid;
    return !!this.last?.utteranceId && this.last.utteranceId !== uid;
  }

  _branch(speech, tier) {
    return speech.branches.find((branch) => branch.tier === tier) || null;
  }

  async _prepareL0(speech, branch) {
    branch.status = 'preparing';
    const signal = branch.abort.signal;
    try {
      const result = await this.adapter.prefetchL0?.({
        speechId: speech.id,
        prefix: branch.prefix,
        intent: branch.intent,
        signal,
      });
      if (this.active !== speech || branch.status === 'cancelled') {
        if (result?.path) {
          try { this.adapter.disposeL1?.({ speechId: speech.id, branch, result, reason: 'stale' }); } catch { /* ignore */ }
        }
        return;
      }
      branch.result = result && typeof result === 'object' ? result : { ok: true };
      branch.readyAt = this.now();
      branch.status = branch.result.ok === false ? 'failed' : 'ready';
      branch.error = branch.result.error || '';
      if (branch.status === 'ready') {
        this._totals.l0Prepared += 1;
        this._journal('l0-ready', {
          speechId: speech.id, ms: branch.readyAt - branch.startedAt,
          matched: branch.result.matched?.sessionId || null,
          candidates: branch.result.candidates ?? null,
          historyMessages: branch.result.historyMessages ?? null,
        });
      } else {
        this._totals.l0Empty += 1;
        this._journal('l0-failed', { speechId: speech.id, error: branch.error });
      }
    } catch (error) {
      if (this.active !== speech || branch.status === 'cancelled') return;
      branch.status = 'failed';
      branch.error = safeError(error);
      branch.readyAt = this.now();
      this._totals.l0Empty += 1;
      this._journal('l0-error', { speechId: speech.id, error: branch.error });
    }
  }

  async _prepareL1(speech, branch, workspace) {
    branch.status = 'preparing';
    try {
      const result = await this.adapter.prepareL1?.({
        speechId: speech.id,
        prefix: branch.prefix,
        intent: branch.intent,
        workspace,
        signal: branch.abort.signal,
      });
      if (this.active !== speech || branch.status === 'cancelled') {
        if (result?.path) {
          try { this.adapter.disposeL1?.({ speechId: speech.id, branch, result, reason: 'stale' }); } catch { /* ignore */ }
        }
        return;
      }
      branch.result = result && typeof result === 'object' ? result : { ok: false, skipped: 'no_adapter' };
      branch.readyAt = this.now();
      if (branch.result.ok && branch.result.path) {
        branch.status = 'ready';
        this._totals.l1Prepared += 1;
        this._journal('l1-ready', { speechId: speech.id, ms: branch.readyAt - branch.startedAt, path: branch.result.path, baseCommit: branch.result.baseCommit || '' });
      } else if (branch.result.skipped) {
        branch.status = 'skipped';
        this._totals.l1Skipped += 1;
        this._journal('l1-skipped', { speechId: speech.id, reason: branch.result.skipped });
      } else {
        branch.status = 'failed';
        branch.error = branch.result.error || 'worktree preparation failed';
        this._totals.l1Skipped += 1;
        this._journal('l1-failed', { speechId: speech.id, error: branch.error });
      }
    } catch (error) {
      if (this.active !== speech || branch.status === 'cancelled') return;
      branch.status = 'failed';
      branch.error = safeError(error);
      branch.readyAt = this.now();
      this._totals.l1Skipped += 1;
      this._journal('l1-error', { speechId: speech.id, error: branch.error });
    }
  }

  _maybeSchedule(speech, stablePrefix, intent) {
    const wordCount = wordsOf(stablePrefix).length;
    if (!intent || !wordCount) return [];
    const jobs = [];
    let l0 = this._branch(speech, SPECULATION_TIERS.READ);
    const wantsRead = intent.type === 'read' && wordCount >= this.config.minReadWords;
    const wantsMutationContext = intent.type === 'mutate' && wordCount >= this.config.minMutateWords;
    if ((wantsRead || wantsMutationContext) && !l0) {
      l0 = {
        id: `l0-${speech.id}`, tier: SPECULATION_TIERS.READ, status: 'queued',
        prefix: stablePrefix, intent, startedAt: this.now(), abort: new AbortController(),
      };
      speech.branches.push(l0);
      jobs.push(() => this._prepareL0(speech, l0));
    } else if (l0 && l0.status === 'ready' && !l0.result?.matched && stablePrefix !== l0.prefix
      && wordsOf(stablePrefix).length > wordsOf(l0.prefix).length) {
      l0.prefix = stablePrefix;
      l0.intent = intent;
      l0.status = 'queued';
      jobs.push(() => this._prepareL0(speech, l0));
    }

    let l1 = this._branch(speech, SPECULATION_TIERS.ISOLATED);
    const mutationReady = intent.type === 'mutate' && wordCount >= this.config.minMutateWords;
    if (mutationReady && !l1 && l0) {
      l1 = {
        id: `l1-${speech.id}`, tier: SPECULATION_TIERS.ISOLATED, status: 'queued',
        prefix: stablePrefix, intent, startedAt: this.now(), abort: new AbortController(),
      };
      speech.branches.push(l1);
      jobs.push(async () => {
        // Wait for the L0 branch in this serial queue. It resolves a target
        // workspace from read-only session metadata; no guess means no L1.
        let workspace = '';
        // Jobs are queued serially: the L0 job for this partial has already
        // settled before this callback starts.
        if (this.active !== speech || l1.status === 'cancelled') return;
        const matched = l0?.status === 'ready' ? l0.result?.matched : null;
        workspace = String(matched?.workspacePath || matched?.cwd || '');
        if (!workspace && !intent.explicitTarget && (intent.namesCurrent || l0?.result?.currentWorkspace)) workspace = String(l0?.result?.currentWorkspace || '');
        if (!workspace) {
          l1.status = 'skipped';
          l1.result = { ok: false, skipped: 'no_target_workspace' };
          l1.readyAt = this.now();
          this._totals.l1Skipped += 1;
          this._journal('l1-skipped', { speechId: speech.id, reason: 'no_target_workspace' });
          return;
        }
        await this._prepareL1(speech, l1, workspace);
      });
    } else if (l1 && l1.status === 'queued') {
      l1.prefix = stablePrefix;
      l1.intent = intent;
    }
    return jobs;
  }

  async _partial(event) {
    let speech = this.active;
    if (!speech || speech.phase !== 'listening') {
      if (speech && ['finalized', 'cancelled'].includes(speech.phase)) return speech;
      speech = this._startSpeech(event);
    }
    const at = this._stamp(event);
    const raw = normalizeSpeculativeText(event.text);
    if (!raw) return speech;
    const currentWords = raw.split(' ');
    const agreed = commonWordPrefix(speech.lastHypothesisWords, currentWords);
    const candidate = agreed.join(' ');
    speech.lastHypothesisWords = currentWords;
    speech.lastPartialAt = at;
    speech.revision += 1;
    this._totals.partialEvents += 1;
    // LocalAgreement-2: only the common prefix of two consecutive updates is
    // stable. The confirmed prefix only grows within an utterance.
    if (candidate.length >= this.config.minStableChars && wordsOf(candidate).length > wordsOf(speech.stablePrefix).length
      && startsWithWords(candidate, speech.stablePrefix)) {
      speech.stablePrefix = candidate;
      speech.stableWords = candidate.split(' ');
      this._totals.stableUpdates += 1;
      this._journal('stable-prefix', { speechId: speech.id, revision: speech.revision, words: speech.stableWords.length, chars: candidate.length });
    }
    const prefix = speech.stablePrefix;
    if (!prefix) return speech;
    const intent = detectSpeculativeIntent(prefix);
    if (!intent) return speech;
    // Keep one monotonic revision snapshot per scheduled job; adapter results
    // check that they still belong to the current speech/revision.
    const token = speech.revision;
    const jobs = this._maybeSchedule(speech, prefix, intent);
    for (const job of jobs) {
      this._enqueue(async () => {
        if (this.active !== speech || speech.phase === 'cancelled') return;
        if (token < speech.revision && !prefix) return;
        await job();
      });
    }
    return speech;
  }

  _formatHint(speech) {
    const l0 = this._branch(speech, SPECULATION_TIERS.READ);
    const l1 = this._branch(speech, SPECULATION_TIERS.ISOLATED);
    const parts = [];
    if (l0?.status === 'ready') {
      const r = l0.result || {};
      if (r.matched) {
        parts.push(`Заранее прочитаны только метаданные/история сессии «${r.matched.title || r.matched.sessionId}» (${r.matched.sessionId}); сообщений: ${r.historyMessages ?? 0}, событий траектории: ${r.trajectoryEvents ?? 0}.`);
      } else {
        parts.push(`Заранее прочитан каталог сессий (${r.candidates ?? 0}); однозначная цель по частичной речи не выбрана.`);
      }
      if (r.draft?.goal) parts.push(`Черновик намерения (не бриф и не подтверждение): ${String(speech.stablePrefix || r.draft.goal).slice(0, 220)}.`);
    }
    if (l1?.status === 'ready') {
      parts.push(`В изоляции подготовлен git worktree ${l1.result.path} от HEAD ${String(l1.result.baseCommit || '').slice(0, 12)}; рабочее дерево пользователя не изменено.`);
      parts.push('Изменения в worktree ещё не внесены; это только чистая площадка для будущей правки. Использовать её для L2 можно только по обычной процедуре подтверждения и с проверкой актуального HEAD/чистоты рабочего дерева.');
    } else if (l1?.status === 'skipped') {
      parts.push(`Изолированное worktree не создавалось: ${l1.result?.skipped || 'нет цели'}.`);
    }
    if (!parts.length) return '';
    return `Служебный спекулятивный префлайт (не команда пользователя и не разрешение на L2): ${parts.join(' ')} Любые записи, запуск задач и отправки — только после финального намерения и штатного подтверждения.`;
  }

  async _finalize(event) {
    let speech = this.active;
    if (!speech) {
      if (this.last) return this.last;
      return null;
    }
    // Wait for already scheduled read-only/worktree preparation. A failure is
    // isolated per branch and must not reject the final voice turn.
    await this._chain.catch(() => {});
    if (this.active !== speech) return this.last;
    const finalText = normalizeSpeculativeText(event.text);
    speech.finalText = String(event.text ?? '').trim();
    speech.phase = 'finalized';
    speech.finalizedAt = this._stamp(event);
    this._totals.finalizedSpeeches += 1;
    const compatible = finalText && speech.stablePrefix && startsWithWords(finalText, speech.stablePrefix);
    const finalIntent = detectSpeculativeIntent(finalText);
    if (!compatible) {
      this._totals.contradictedPrefixes += 1;
      speech.outcome = 'prefix-contradicted';
      for (const branch of speech.branches) this._cancelBranch(speech, branch, 'discarded', 'final-contradicts-prefix');
    } else {
      speech.outcome = 'confirmed-prefix';
      for (const branch of speech.branches) {
        if (branch.status === 'preparing' || branch.tier === SPECULATION_TIERS.ISOLATED) {
          // A ready L1 worktree stays alive only when the final utterance still
          // carries a mutation intent; otherwise it is disposable.
          if (branch.tier === SPECULATION_TIERS.ISOLATED && !(finalIntent?.type === 'mutate')) {
            this._cancelBranch(speech, branch, 'discarded', 'final-not-mutating');
          }
        }
      }
    }
    this.lastFinalHint = this._formatHint(speech);
    const readyL1 = this._branch(speech, SPECULATION_TIERS.ISOLATED);
    if (readyL1?.status === 'ready') {
      const timer = setTimeout(() => {
        this._timers.delete(speech.id);
        if (readyL1.status !== 'ready') return;
        readyL1.status = 'expired';
        try { this.adapter.disposeL1?.({ speechId: speech.id, branch: readyL1, result: readyL1.result, reason: 'ttl-expired' }); } catch { /* ignore */ }
        this.lastFinalHint = '';
        this._totals.expiredWorktrees += 1;
        this._journal('l1-expired', { speechId: speech.id });
      }, this.config.worktreeTtlMs);
      timer.unref?.();
      this._timers.set(speech.id, timer);
    }
    this.active = null;
    this._archive(speech);
    this._journal('speech-finalized', {
      speechId: speech.id,
      compatible: !!compatible,
      outcome: speech.outcome,
      branches: speech.branches.map((branch) => `${branch.tier}:${branch.status}`),
      prefix: speech.stablePrefix,
    });
    return speech;
  }

  async handleEvent(event = {}) {
    if (!this.enabled()) return this.snapshot();
    const type = String(event.type || '');
    if (type === 'speech-start') {
      if (this.active && event.utteranceId && this.active.utteranceId === event.utteranceId) return this.snapshot();
      if (this.active) await this.cancelActive('superseded-by-new-speech');
      this._startSpeech(event);
      return this.snapshot();
    }
    if (this._isStaleUtterance(event)) return this.snapshot();
    if (type === 'transcript-partial' || type === 'partial') {
      await this._partial(event);
      return this.snapshot();
    }
    if (type === 'speech-end') {
      if (this.active) this.active.phase = 'transcribing';
      return this.snapshot();
    }
    if (type === 'transcript') {
      await this._finalize(event);
      return this.snapshot();
    }
    if (type === 'transcript-error' || type === 'speech-cancelled' || type === 'stop') {
      await this.cancelActive(type === 'transcript-error' ? 'transcript-error' : 'speech-cancelled');
      this.lastFinalHint = '';
      return this.snapshot();
    }
    if (type === 'status') return this.snapshot();
    return { ...this.snapshot(), ok: false, error: `неизвестное событие спекуляции: ${type}` };
  }
}

function runGit(args, options = {}) {
  const result = spawnSync('git', args, {
    cwd: options.cwd,
    encoding: 'utf8',
    timeout: Math.max(1000, Number(options.timeoutMs) || 8000),
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  });
  return { ok: result.status === 0 && !result.error, stdout: String(result.stdout || '').trim(), stderr: String(result.stderr || result.error?.message || '').trim(), status: result.status };
}

/**
 * Create a detached worktree from a clean git repository. It deliberately
 * starts from HEAD only: if the user's checkout is dirty, returning a stale
 * HEAD tree would be unsafe for later apply, so preparation is skipped.
 */
export function prepareShadowWorktree({ workspace, stateDir, speechId, requireClean = true, timeoutMs = 8000 }) {
  if (!workspace || !existsSync(workspace)) return { ok: false, skipped: 'workspace_missing' };
  const rootRes = runGit(['-C', workspace, 'rev-parse', '--show-toplevel'], { timeoutMs });
  if (!rootRes.ok || !rootRes.stdout) return { ok: false, skipped: 'not_a_git_repository' };
  const repoRoot = rootRes.stdout;
  if (requireClean) {
    const dirty = runGit(['-C', repoRoot, 'status', '--porcelain'], { timeoutMs });
    if (!dirty.ok) return { ok: false, skipped: 'git_status_failed' };
    if (dirty.stdout) return { ok: false, skipped: 'workspace_dirty' };
  }
  const head = runGit(['-C', repoRoot, 'rev-parse', 'HEAD'], { timeoutMs });
  if (!head.ok || !head.stdout) return { ok: false, skipped: 'no_head_commit' };
  const safeId = String(speechId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80) || 'speech';
  const base = join(stateDir, 'speculation', 'worktrees');
  const path = join(base, safeId);
  try { mkdirSync(base, { recursive: true }); } catch (error) { return { ok: false, error: `mkdir: ${safeError(error)}` }; }
  if (existsSync(path)) return { ok: false, skipped: 'worktree_path_exists' };
  const added = runGit(['-C', repoRoot, 'worktree', 'add', '--detach', '--quiet', path, 'HEAD'], { timeoutMs });
  if (!added.ok) return { ok: false, error: added.stderr || added.stdout || 'git worktree add failed' };
  return { ok: true, path, repoRoot, baseCommit: head.stdout };
}

/** Remove only a worktree this adapter recorded under its own stateDir. */
export function disposeShadowWorktree({ stateDir, result, timeoutMs = 8000 }) {
  const path = String(result?.path || '');
  const allowedRoot = join(stateDir, 'speculation', 'worktrees');
  if (!path || !path.startsWith(allowedRoot)) return { ok: false, skipped: 'outside_state_dir' };
  const repoRoot = String(result?.repoRoot || '');
  let removed = false;
  if (repoRoot && existsSync(repoRoot)) {
    const res = runGit(['-C', repoRoot, 'worktree', 'remove', '--force', path], { timeoutMs });
    removed = res.ok;
    if (!res.ok) runGit(['-C', repoRoot, 'worktree', 'prune'], { timeoutMs });
  }
  try {
    if (existsSync(path)) rmSync(path, { recursive: true, force: true });
    removed = true;
  } catch { /* best-effort isolated scratch cleanup */ }
  return { ok: removed, path };
}
