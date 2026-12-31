/**
 * Host half of `@local/dsh-voice-operator`: deterministic host conductor for
 * standard brief@1 / result@1 / control@1 protocol. The local model is only a
 * tool-less result controller (loopback OpenAI-compatible router); all state,
 * confirmation, dispatch, validation, persistence and speech decisions live
 * here.
 */
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { readdir as readdirAsync, readFile as readFileAsync, stat as statAsync } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import {
  BRIEF_PROTOCOL,
  CONTEXT_TOKEN_OPTIONS,
  CONTROL_PROTOCOL,
  DEFAULT_OPTIONS,
  MODES,
  OPERATOR_TAB_KIND,
  UI_ACTIONS,
  VALIDATION_PROTOCOL,
  acknowledgeSpeech,
  approveDraft,
  buildBrief,
  buildControlPrompt,
  buildDispatchEnvelope,
  canStartExecutorTask,
  cleanSpeechText,
  createProgressFilter,
  createState,
  deterministicControl,
  enqueueSpeech,
  extractJsonObject,
  guardDenialForTier,
  isCancelPhrase,
  isDetailedSpeechKind,
  isRedundantSpeechEcho,
  isExplicitConfirmation,
  isOperatorAgent,
  isRepeatPhrase,
  isStatusPhrase,
  makeTaskId,
  normalizeOptions,
  parseSessionCommand,
  pruneSpeechQueue,
  pushHighlight,
  pushTranscript,
  resolveConfig,
  resolveModelSampling,
  rewriteBriefOwnerRequest,
  safeWorkspacePath,
  sha256,
  shortSessionTitle,
  speechPriority,
  spokenHistoryEntry,
  spokenPrefix,
  tierForModel,
  validateControl,
  validateResult,
} from './core.js';
import { checkGigaamHealth, ensureGigaamServer, synthesizeSpeech, transcribeAudio, stopGigaamServer } from './engines.js';
import { contextUsage as buildContextUsage, describeToolActivity, findSessionOverlaps, formatQuotaReset, isWithinRecentHours, sessionFreshnessAt, sharedWritePaths, shortQuota, sortSessionsByFreshness, writtenPathsForCall } from './insights.js';
import { applyCompactionEvent, compactionPresence, serializeCompactions } from './compaction.js';
import { restartPresence } from './restart-progress.js';
import { normalizeStatusHistory, recordDisplayStatuses, statusLogsForOverview } from './status-log.js';
import { SpeculativeController, disposeShadowWorktree, normalizeSpeculativeText, prepareShadowWorktree } from './speculative.js';
import {
  DEGENERATE_FALLBACK_TEXT,
  LENGTH_FALLBACK_TEXT,
  StreamDegenerationGuard,
  ToolLoopGuard,
  findInterruptedDialogueEntryIndex,
  isUnfulfilledActionPromise,
  sanitizeToolPairs,
  selectDialogueWindow,
  stepLimitMessage,
  toolStallMessage,
} from './runtime-guards.js';
import { cleanReplyText, parseOperatorSseResponse } from './runtime-stream.js';
import { writeStubPlantsResult } from './executor-stub.js';

export const name = 'voice-operator';
export const inject = ['tools', 'agents', 'sessionController', 'approval', 'userQuestions'];

const OPERATOR_PROMPT_URL = new URL('../prompts/operator.md', import.meta.url);
function loadOperatorPrompt() {
  try {
    return readFileSync(OPERATOR_PROMPT_URL, 'utf8').replace(/^\uFEFF/, '').trim();
  } catch {
    return 'Тебя зовут Ганида. Ты — личная служанка и голосовой помощник своего хозяина. Говори по-русски коротко и смиренно.';
  }
}

const nowIso = () => new Date().toISOString();
const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
const sleepSync = (ms) => {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* ignore */ }
};

const VOICE_DEBUG_MAX_BYTES = 4 * 1024 * 1024;
function voiceDebugFile() {
  const dir = process.env.VOICE_OPERATOR_LOG_DIR || join(homedir(), '.dsh', 'voice-operator');
  return join(dir, 'voice-debug.log');
}
function trace(src, event, data = {}) {
  try {
    const file = voiceDebugFile();
    mkdirSync(dirname(file), { recursive: true });
    try { if (existsSync(file) && statSync(file).size > VOICE_DEBUG_MAX_BYTES) renameSync(file, `${file}.1`); } catch { /* ignore */ }
    const clean = {};
    for (const [key, value] of Object.entries(data || {})) {
      if (value === undefined || typeof value === 'function') continue;
      if (typeof value === 'string') clean[key] = value.length > 420 ? `${value.slice(0, 419)}…` : value;
      else if (value === null || typeof value === 'number' || typeof value === 'boolean') clean[key] = value;
      else {
        try {
          const text = JSON.stringify(value);
          clean[key] = text && text.length > 600 ? `${text.slice(0, 599)}…` : JSON.parse(text);
        } catch { clean[key] = String(value).slice(0, 200); }
      }
    }
    appendFileSync(file, `${JSON.stringify({ ts: new Date().toISOString(), t: Date.now(), src, event, ...clean })}\n`, 'utf8');
  } catch { /* logging must never break voice operator */ }
}

function parseModelRef(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const slash = raw.indexOf('/');
  if (slash <= 0 || slash === raw.length - 1) return null;
  return { provider: raw.slice(0, slash), model: raw.slice(slash + 1) };
}

function parseOptionsInput(value) {
  if (typeof value === 'string') {
    try { return JSON.parse(value); } catch { return null; }
  }
  return value && typeof value === 'object' ? value : null;
}

function isLoopbackUrl(raw) {
  try {
    const url = new URL(String(raw || ''));
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    return ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname);
  } catch { return false; }
}

function normalizeBaseUrl(raw) {
  const url = new URL(String(raw || ''));
  return url.toString().replace(/\/+$/, '');
}

function atomicWrite(file, content) {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  let lastError;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      writeFileSync(temp, content, 'utf8');
      renameSync(temp, file);
      return;
    } catch (error) {
      lastError = error;
      try { if (existsSync(temp)) rmSync(temp, { force: true }); } catch { /* ignore */ }
      if (attempt < 4) sleepSync(50 * (attempt + 1));
    }
  }
  throw lastError;
}

function writeJson(file, value) {
  atomicWrite(file, `${JSON.stringify(value, null, 2)}\n`);
}

function readJson(file, fallback = null) {
  try {
    if (!existsSync(file)) return fallback;
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch { return fallback; }
}

// Length is controlled by the model itself (prompt + no max_tokens cap).
// This helper only normalizes voice-friendly text and never truncates it.
function limitReplyText(text) {
  return cleanReplyText(text).trim();
}

function shortBriefTitle(text) {
  return shortSessionTitle(text);
}

function deterministicSummary(text) {
  const stripped = String(text ?? '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return limitReplyText(stripped);
}

function clipText(value, max = 400) {
  let text;
  if (typeof value === 'string') text = value;
  else if (value === undefined || value === null) text = '';
  else {
    try { text = JSON.stringify(value); } catch { text = String(value); }
  }
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  const limit = Math.max(1, Number(max) || 400);
  return clean.length > limit ? `${clean.slice(0, limit - 1).trimEnd()}…` : clean;
}

function sessionAnnouncementLabel(agent, info = {}) {
  const id = String(agent?.id || info?.session_id || '').trim();
  const short = id.replace(/^session-/, '').slice(0, 8) || '?';
  const title = String(agent?.session?.header?.title || info?.title || '').trim();
  return title ? `Сессия «${clipText(title, 90)}» (${short})` : `Сессия ${short}`;
}

function approvalAnnouncement(request, sessionLabel) {
  const toolName = String(request?.toolName || 'инструмент');
  const localized = request?.displayReason && typeof request.displayReason === 'object'
    ? (request.displayReason.ru || request.displayReason.en || '')
    : '';
  const reason = clipText(localized || request?.reason || '', 360);
  return `${sessionLabel} просит подтвердить действие «${clipText(toolName, 100)}»${reason ? `: ${reason}` : ''}. Разрешить?`;
}

function questionAnnouncement(request, sessionLabel) {
  const questions = Array.isArray(request?.questions) ? request.questions : [];
  const first = questions[0] || {};
  const question = clipText(first.question || 'вопрос исполнителя', 420);
  const detail = first.detail ? clipText(first.detail, 280) : '';
  const options = Array.isArray(first.options)
    ? first.options.map((item) => String(item?.label ?? item ?? '')).filter(Boolean).slice(0, 5)
    : [];
  const more = questions.length > 1 ? `; всего вопросов: ${questions.length}` : '';
  const parts = [`${sessionLabel} просит ответить: ${question}`];
  if (detail) parts.push(`Подробности: ${detail}`);
  if (options.length) parts.push(`Варианты: ${options.join(', ')}${more}`);
  else if (more) parts.push(more.slice(2));
  return parts.join('. ') + '.';
}

function extractMessageText(message) {
  const content = message?.content ?? message?.message?.content;
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content
    .map((block) => {
      if (typeof block === 'string') return block;
      if (block && typeof block === 'object') {
        if (typeof block.type === 'string' && block.type !== 'text' && block.type !== 'output_text') return '';
        if (typeof block.text === 'string') return block.text;
        if (typeof block.content === 'string') return block.content;
      }
      return '';
    })
    .filter(Boolean)
    .join('\n')
    .trim();
}

class VoiceConductor {
  constructor(ctx, config, host, scopeKey = '') {
    this.ctx = ctx;
    this.config = config;
    this.host = host;
    // One global conductor drives the voice assistant across every DSH session
    // and project. scopeKey is kept for legacy call sites only.
    this.scopeKey = String(scopeKey || '');
    this.progress = createProgressFilter(config.timings.progressThrottleMs);
    this.approvalResolvers = new Map();
    this.questionResolvers = new Map();
    this.researchWaiters = new Map();
    this.pendingDetailHighlights = [];
    this.detailFlushTimer = null;
    this.activeOperatorTurns = 0;
    this.pendingExecutorResults = [];
    this.operatorQueueRun = null;
    this.operatorQueueRuns = new Map();
    this.operatorQueueCheckTimers = new Map();
    this.operatorQueueCheckTimer = null;
    this.executorTurnAssistantText = '';
    // One-turn advisory produced by the deterministic streaming preflight.
    // It is never permission for a mutating tool.
    this.speculativeHint = '';
    // The router may come up after DSH. Keep its catalog refreshable instead of
    // freezing the startup fallback (only the persisted current model) forever.
    this.catalogRefreshPromise = null;
    this.catalogRefreshAt = 0;
    this.pendingQueueRemoval = null;
    this.completing = false;
    this.resultRetryTimer = null;
    this.resultWaitStartedAt = 0;
    this.resultWaitAttempts = 0;
    this.writeCounter = 0;
    this.eventSeq = 0;
    this.executorFeed = [];
    this.toolCallNames = new Map();
    this.state = createState(config);
    const initialOptions = { ...(config.options || {}) };
    if (config.operator?.model && !initialOptions.operatorModel) initialOptions.operatorModel = String(config.operator.model);
    this.state.options = normalizeOptions(initialOptions, DEFAULT_OPTIONS, config);
    this.state.operatorModel = this.state.options.operatorModel;
    this.state.scopeSessionId = this.state.scopeSessionId || null;
    this.recoverState();
    this.state.scopeSessionId = this.state.scopeSessionId || null;
    this.touch();
    // If an earlier turn ended before the executor flushed result.json, the
    // old code froze the task as failed and never rechecked. On recovery,
    // revalidate as soon as the late result exists.
    try {
      const issues = (this.state.validation?.issues || []).join(' ');
      const latePath = this.state.paths?.resultJson;
      if (this.state.validation?.ok === false && latePath && existsSync(latePath)
          && ['failed', 'awaiting_review', 'interrupted', 'running'].includes(this.state.state)) {
        this.state.state = 'awaiting_review';
        this.state.lastError = '';
        this.touch(true);
        this.resultRetryTimer = setTimeout(() => {
          this.resultRetryTimer = null;
          void this.completeTask();
        }, 200);
      }
    } catch { /* recovery is best-effort */ }
  }

  scopeLabel() {
    const id = String(this.state.executorSessionId || this.state.scopeSessionId || this.host?.activeSessionId || '');
    return id.replace(/^session-/, '').slice(0, 8);
  }

  targetSessionId() {
    return String(this.state.executorSessionId || this.state.scopeSessionId || this.host?.activeSessionId || '').trim();
  }

  currentSessionId() {
    return String(this.state.scopeSessionId || this.host?.activeSessionId || this.state.executorSessionId || '').trim();
  }

  isTaskLocked() {
    if (['confirmed', 'dispatching', 'running', 'waiting', 'awaiting_review'].includes(this.state.state)) return true;
    if (this.state.researchActive) return true;
    if (this.state.pendingApproval || this.state.pendingQuestion) return true;
    if (this.researchWaiters && this.researchWaiters.size) return true;
    return false;
  }

  setTargetSession(sessionId, { cwd = '', source = 'operator', persist = true } = {}) {
    const id = String(sessionId || '').trim();
    if (!id) return false;
    const previous = this.targetSessionId();
    this.state.scopeSessionId = id;
    this.state.executorSessionId = id;
    if (cwd) this.state.executorWorkspace = String(cwd);
    else if (previous !== id) this.state.executorWorkspace = '';
    this.state.appliedModel = '';
    this.state.requestedModel = null;
    this.state.requestedEffort = '';
    try {
      const agent = this.resolveExecutorCandidate(id);
      if (agent) {
        const current = agent?.model?.current?.() || {};
        const ref = current.provider && current.model ? `${current.provider}/${current.model}` : '';
        if (ref) this.state.appliedModel = ref;
        this.state.accessTier = this.tierForAgent(agent);
        if (!cwd) this.state.executorWorkspace = this.executorWorkspace(agent);
      }
    } catch { /* target may not be live yet; resolved before dispatch */ }
    this.touch(persist);
    trace('host', 'target-session-changed', {
      source,
      from: previous.replace(/^session-/, '').slice(0, 8),
      to: id.replace(/^session-/, '').slice(0, 8),
      cwd: String(cwd || ''),
      state: this.state.state,
    });
    return true;
  }

  focusOwnerSession(sessionId, source = 'owner') {
    const id = String(sessionId || '').trim();
    if (!id) return false;
    const changed = this.state.scopeSessionId !== id;
    this.state.scopeSessionId = id;
    // While a task or a pending brief confirmation is active, keep the task-bound
    // executor intact so events/results and confirmation cannot jump to another session.
    const locked = this.isTaskLocked();
    if (!locked && this.state.executorSessionId !== id) {
      this.state.executorSessionId = id;
      this.state.executorWorkspace = '';
      this.state.appliedModel = '';
      this.state.requestedModel = null;
      this.state.requestedEffort = '';
      const agent = (() => { try { return this.resolveExecutorCandidate(id); } catch { return null; } })();
      if (agent) {
        const current = agent?.model?.current?.() || {};
        if (current.provider && current.model) this.state.appliedModel = `${current.provider}/${current.model}`;
        this.state.accessTier = this.tierForAgent(agent);
        this.state.executorWorkspace = this.executorWorkspace(agent);
      }
      this.touch(true);
      trace('host', 'owner-session-focus', { source, to: id.replace(/^session-/, '').slice(0, 8), executor: id.replace(/^session-/, '').slice(0, 8) });
      return true;
    }
    if (changed) {
      this.touch();
      trace('host', 'owner-session-focus', { source, to: id.replace(/^session-/, '').slice(0, 8), executor: this.targetSessionId().replace(/^session-/, '').slice(0, 8), locked });
    }
    return changed;
  }

  touch(persist = false) {
    this.state.revision += 1;
    this.state.updatedAt = nowIso();
    if (persist) this.persistNow();
  }

  globalStateDir() {
    return this.config.stateDir || join(homedir(), '.dsh', 'voice-operator');
  }

  sessionsDir() {
    return join(this.globalStateDir(), 'sessions');
  }

  sessionStateFile() {
    // The operator is global: one state file shared by every DSH session/project.
    return join(this.sessionsDir(), 'default.json');
  }

  // Legacy single-task pointer, read only for migration into the default runtime.
  pointerFile() {
    return join(this.globalStateDir(), 'active-task.json');
  }

  persistNow() {
    try {
      const snapshot = JSON.parse(JSON.stringify({ ...this.state, catalog: undefined }));
      writeJson(this.sessionStateFile(), snapshot);
      const paths = this.state.paths;
      if (paths?.taskDir && paths?.statePath) writeJson(paths.statePath, snapshot);
    } catch { /* persistence must not break the conductor */ }
  }

  clearPointer() {
    try { if (existsSync(this.sessionStateFile())) rmSync(this.sessionStateFile(), { force: true }); } catch { /* ignore */ }
  }

  recoverState() {
    try {
      let saved = readJson(this.sessionStateFile(), null);
      if (!saved) {
        const pointer = readJson(this.pointerFile(), null);
        if (pointer?.state_path && existsSync(pointer.state_path)) saved = readJson(pointer.state_path, null);
      }
      if (!saved || typeof saved !== 'object') return;
      const restored = createState(this.config);
      Object.assign(restored, saved);
      if (Array.isArray(restored.speechQueue)) {
        for (const item of restored.speechQueue) {
          if (item && typeof item === 'object') { item.complete = true; item.streaming = false; }
        }
      }
      const restoredOptions = { ...(restored.options || {}), ...(this.config.options || {}) };
      if (!restoredOptions.operatorModel && this.config.operator?.model) restoredOptions.operatorModel = String(this.config.operator.model);
      restored.options = normalizeOptions(restoredOptions, DEFAULT_OPTIONS, this.config);
      restored.options.mode = DEFAULT_OPTIONS.mode;
      restored.operatorModel = restored.options.operatorModel;
      restored.catalog = { operatorModels: [restored.options.operatorModel], operatorModelContexts: {}, executorModels: [] };
      restored.researchActive = false;
      this.state = restored;
      if (['confirmed', 'dispatching', 'running', 'waiting'].includes(this.state.state)) {
        this.state.state = 'interrupted';
        this.state.lastError = 'Задача была прервана перезапуском DSH';
        pushHighlight(this.state, { kind: 'error', text: 'Задача прервана перезапуском DSH', time: nowIso(), severity: 'high' }, this.config.timings.maxHighlights);
        pushTranscript(this.state, { role: 'system', text: 'Задача прервана перезапуском DSH', time: nowIso(), kind: 'error' }, this.config.timings.maxTranscript);
      }
      if (this.state.paths?.eventsPath) {
        this.logEvent('recovered', { state: this.state.state });
      }
    } catch { /* ignore corrupt recovery file */ }
  }

  logEvent(type, payload = {}, actor = 'host') {
    const paths = this.state.paths;
    if (!paths?.eventsPath) return;
    try {
      mkdirSync(dirname(paths.eventsPath), { recursive: true });
      this.eventSeq += 1;
      const text = JSON.stringify(payload);
      const line = JSON.stringify({
        ts: nowIso(),
        seq: this.eventSeq,
        task_id: this.state.taskId || null,
        event_type: type,
        actor,
        payload_hash: sha256(text),
        payload,
      });
      appendFileSync(paths.eventsPath, `${line}\n`, 'utf8');
    } catch { /* audit log is best-effort */ }
  }

  isOperator(agent) {
    return isOperatorAgent(agent, null);
  }

  isExecutorAgent(agent) {
    if (!agent || this.isOperator(agent)) return false;
    if (this.state.executorSessionId) return agent.id === this.state.executorSessionId;
    return true;
  }

  tierForAgent(agent) {
    if (this.state.executorSessionId && agent.id === this.state.executorSessionId && this.state.appliedModel) {
      const ref = parseModelRef(this.state.appliedModel);
      if (ref) return tierForModel(this.config, ref.provider, ref.model);
    }
    const current = agent?.model?.current?.() || {};
    const provider = current?.provider || agent?.options?.provider;
    const model = current?.model || agent?.options?.model;
    if (provider || model) return tierForModel(this.config, provider, model);
    return this.config.policy.defaultTier || 'L0';
  }

  readOnlyDenial(execution) {
    const agent = execution?.agent;
    if (!agent || !this.state.executorSessionId || agent.id !== this.state.executorSessionId) return null;
    const inTask = ['confirmed', 'dispatching', 'running', 'waiting'].includes(this.state.state);
    const researching = !!this.state.researchActive;
    if (!inTask && !researching) return null;
    const mode = researching ? 'read_only' : (this.state.draft?.brief?.selection?.mode || this.state.options.mode);
    if (mode !== 'read_only') return null;
    const name = String(execution.name || '');
    const mutating = /(?:write|edit|apply_patch|str_replace|replace|create_file|mkdir|delete|remove|bash|pwsh|powershell|shell|exec|run_code|run_command|workflow|ptc|plugin|settings|config|credential|secret|permission|preset|mcp|cordis|telegram|schedule|subagent|skill)/i;
    if (!mutating.test(name)) return null;
    const args = execution.arguments && typeof execution.arguments === 'object' ? execution.arguments : {};
    if (/^(?:write|write_file|create_file|file_write|edit|edit_file|str_replace_editor|apply_patch)$/i.test(name)) {
      const rawPath = String(args.path || args.file || args.file_path || args.target || '').trim();
      if (rawPath) {
        try {
          const workspace = this.state.paths?.workspace || this.workspaceDir();
          const full = isAbsolute(rawPath) ? resolve(rawPath) : safeWorkspacePath(workspace || process.cwd(), rawPath);
          const allowed = [this.state.paths?.resultJson, this.state.paths?.resultMd].filter(Boolean).map((p) => resolve(p));
          const base = this.operatorBaseDir();
          if (base) allowed.push(resolve(base));
          if (allowed.some((root) => full === root || full.startsWith(`${root}${sep}`))) return null;
        } catch { /* fallthrough to denial */ }
      }
      return `режим read_only: запись разрешена только в result.json/result.md и базу оператора (${this.operatorBaseDir()})`;
    }
    return `режим read_only: инструмент "${name}" запрещён на время задачи`;
  }

  guardTool(execution) {
    const agent = execution?.agent;
    if (!agent) return undefined;
    const readOnly = this.readOnlyDenial(execution);
    if (readOnly) return readOnly;
    const denial = guardDenialForTier(this.tierForAgent(agent), execution.name);
    return denial || undefined;
  }

  addHighlight(highlight) {
    const item = pushHighlight(this.state, { ...highlight, time: nowIso() }, this.config.timings.maxHighlights);
    if (item) this.touch();
    return item;
  }

  addOperatorAction(kind, text, severity = 'normal') {
    return this.addHighlight({ kind, text, severity });
  }

  queueDetailHighlight(highlight) {
    if (!highlight || !String(highlight.text || '').trim()) return;
    this.pendingDetailHighlights.push({ kind: highlight.kind || 'other', text: String(highlight.text || ''), severity: highlight.severity || 'normal' });
    if (this.detailFlushTimer) return;
    this.detailFlushTimer = setTimeout(() => {
      this.detailFlushTimer = null;
      this.flushDetailSpeech();
    }, 320);
    if (this.detailFlushTimer && typeof this.detailFlushTimer.unref === 'function') this.detailFlushTimer.unref();
  }

  flushDetailSpeech() {
    if (this.detailFlushTimer) {
      clearTimeout(this.detailFlushTimer);
      this.detailFlushTimer = null;
    }
    const items = this.pendingDetailHighlights.splice(0);
    if (!items.length) return;
    const unique = [];
    const seen = new Set();
    for (const item of items) {
      const text = String(item.text || '').trim();
      if (!text) continue;
      const key = text.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push({ ...item, text });
    }
    if (!unique.length) return;
    let text = '';
    let kind = unique[0].kind || 'other';
    if (unique.every((item) => item.kind === 'read' && item.text.startsWith('Читает: '))) {
      const targets = unique.map((item) => item.text.replace(/^Читает:\s*/, ''));
      text = `Читает: ${targets.join(', ')}`;
      if (text.length > 120) text = `${text.slice(0, 119)}…`;
      kind = 'read';
    } else {
      text = unique.map((item) => item.text).join('. ');
      if (text.length > 140) text = `${text.slice(0, 139)}…`;
    }
    trace('host', 'detail-speech-flush', { scope: this.scopeLabel(), count: unique.length, kind, text });
    this.speakQueued(text, kind);
  }

  dropPendingDetailSpeech() {
    if (this.detailFlushTimer) {
      clearTimeout(this.detailFlushTimer);
      this.detailFlushTimer = null;
    }
    this.pendingDetailHighlights = [];
    const queue = this.state.speechQueue || [];
    const keep = queue.filter((item) => {
      const priority = Number.isFinite(Number(item.priority)) ? Number(item.priority) : speechPriority(item.kind);
      return priority <= 1;
    });
    if (keep.length !== queue.length) {
      trace('host', 'speech-drop-details', { scope: this.scopeLabel(), removed: queue.length - keep.length });
      this.state.speechQueue = keep;
      this.touch();
    }
  }

  speakQueued(text, kind = 'info') {
    if (isDetailedSpeechKind(kind) && !this.state.options.detailSpeech) {
      trace('host', 'speech-filtered', { scope: this.scopeLabel(), kind, text: String(text || '').slice(0, 120), detailSpeech: !!this.state.options.detailSpeech });
      return null;
    }
    if (speechPriority(kind) <= 1) this.dropPendingDetailSpeech();
    const item = enqueueSpeech(this.state, text, kind, this.config.timings.maxSpeechQueue);
    if (item) {
      this.state.lastSpokenText = item.text;
      this.conversationLog('speech-enqueue', { queueId: item.id, kind, text: item.text, priority: item.priority });
      this.touch();
      trace('host', 'speech-enqueue', { scope: this.scopeLabel(), id: item.id, kind, text: item.text });
    }
    return item;
  }

  beginStreamingSpeech(kind = 'operator') {
    if (isDetailedSpeechKind(kind) && !this.state.options.detailSpeech) return null;
    if (speechPriority(kind) <= 1) this.dropPendingDetailSpeech();
    this.state.speechSeq = (Number(this.state.speechSeq) || 0) + 1;
    const item = {
      id: randomUUID(),
      kind,
      text: '',
      time: nowIso(),
      priority: speechPriority(kind),
      seq: this.state.speechSeq,
      streaming: true,
      complete: false,
    };
    this.state.speechQueue.push(item);
    pruneSpeechQueue(this.state, this.config.timings.maxSpeechQueue);
    this.touch();
    trace('host', 'stream-speech-begin', { scope: this.scopeLabel(), id: item.id, kind, priority: item.priority, seq: item.seq });
    return item.id;
  }

  appendStreamingSpeech(id, text) {
    const clean = cleanSpeechText(text);
    if (!clean) return id;
    const item = (this.state.speechQueue || []).find((entry) => entry.id === id);
    if (!item) {
      trace('host', 'stream-speech-append-missing', { scope: this.scopeLabel(), id, text: clean });
      return null;
    }
    item.text = item.text ? `${item.text} ${clean}` : clean;
    this.state.lastSpokenText = item.text;
    this.touch();
    trace('host', 'stream-speech-append', { scope: this.scopeLabel(), id, added: clean, totalLen: item.text.length });
    return item.id;
  }

  finishStreamingSpeech(id) {
    const item = (this.state.speechQueue || []).find((entry) => entry.id === id);
    if (!item) return;
    item.streaming = false;
    item.complete = true;
    this.touch();
    trace('host', 'stream-speech-finish', { scope: this.scopeLabel(), id, text: item.text });
  }

  operatorSay(text, { speak = true, kind = 'operator' } = {}) {
    const clean = String(text ?? '').trim();
    if (!clean) return null;
    this.conversationLog('operator-say', { text: clean, speak: !!speak, kind });
    const item = pushTranscript(this.state, { role: 'operator', text: clean, time: nowIso(), kind: 'reply' }, this.config.timings.maxTranscript);
    if (speak) this.speakQueued(clean, kind);
    this.touch();
    return item;
  }

  setError(text, { speak = false } = {}) {
    this.state.lastError = text ? String(text) : null;
    if (text) this.addOperatorAction('error', String(text), 'high');
    if (speak && text) this.speakQueued(String(text), 'error');
    this.touch();
  }

  markUnreadResult(summary, stateName) {
    const text = String(summary || '').trim();
    if (!text) { this.state.unreadResult = null; return; }
    const sid = String(this.state.executorSessionId || this.currentSessionId() || '').trim();
    if (sid && this.host && typeof this.host.markSessionResult === 'function') {
      this.host.markSessionResult(sid, text, stateName);
      this.state.unreadResult = null;
    } else {
      this.state.unreadResult = { summary: text, state: stateName, at: nowIso(), read: false };
    }
  }

  ackResultNotice() {
    const sid = String(this.state.executorSessionId || this.currentSessionId() || '').trim();
    let notice = this.state.unreadResult;
    if (sid && this.host && typeof this.host.consumeSessionResult === 'function') {
      notice = this.host.consumeSessionResult(sid) || notice;
      this.state.unreadResult = null;
    }
    if (!notice) return this.snapshot();
    this.state.unreadResult = null;
    this.touch(true);
    return this.snapshot();
  }

  // ---- Multi-session voice navigation ------------------------------------

  async sessionCatalog() {
    const live = new Map();
    try {
      for (const agent of this.ctx.agents.list()) {
        if (this.isOperator(agent)) continue;
        const header = agent?.session?.header || {};
        live.set(agent.id, {
          title: String(header.title || ''),
          cwd: String(header.cwd || header.workspace || agent.cwd || ''),
          running: agent.status === 'running',
        });
      }
    } catch { /* optional */ }
    let rawItems = [];
    try {
      const result = await this.ctx.sessionController.list({}, AbortSignal.timeout(4000));
      rawItems = Array.isArray(result?.items) ? result.items : (Array.isArray(result) ? result : []);
    } catch { /* fall back to live agents */ }
    const rows = [];
    const seen = new Set();
    const pushRow = (raw) => {
      const sessionId = String(raw?.sessionId || raw?.id || '').trim();
      if (!sessionId || seen.has(sessionId)) return;
      seen.add(sessionId);
      if (raw?.parentSessionId || raw?.origin === 'subagent' || raw?.origin === 'side') return;
      const info = live.get(sessionId) || {};
      const cwd = String(raw?.cwd || info.cwd || '');
      const projectedTitle = raw?.projections?.values?.title;
      const title = String(info.title || (typeof projectedTitle === 'string' ? projectedTitle : '') || raw?.title || (cwd ? basename(cwd) : '') || sessionId);
      const blank = !!raw?.blank;
      const targetId = this.targetSessionId();
      const state = sessionId === targetId ? this.state : null;
      if (blank && sessionId !== targetId && sessionId !== this.currentSessionId()) return;
      rows.push({
        sessionId,
        title: title.replace(/\s+/g, ' ').trim() || sessionId,
        cwd,
        workspace: cwd ? basename(cwd) : '',
        blank,
        running: !!(raw?.running || info.running),
        updatedAt: Number(raw?.updatedAt || 0),
        state,
        unreadResult: this.host && typeof this.host.getUnreadResult === 'function' ? this.host.getUnreadResult(sessionId) : null,
      });
    };
    for (const raw of rawItems) pushRow(raw);
    for (const [id, info] of live) {
      if (!seen.has(id)) pushRow({ sessionId: id, cwd: info.cwd, title: info.title, blank: false, running: info.running, updatedAt: 0 });
    }
    return rows;
  }

  sessionStatusText(row) {
    const state = row?.state;
    if (row?.unreadResult?.summary) return `есть непрочитанный результат: ${String(row.unreadResult.summary).slice(0, 90)}`;
    // Живой признак DSH важнее прежнего результата оператора: пока агент
    // действительно работает, строка не должна говорить «есть результат».
    if (row?.running) return 'работает';
    if (state) {
      if (state.unreadResult?.summary) return `есть новый результат: ${String(state.unreadResult.summary).slice(0, 90)}`;
      if (state.state === 'awaiting_owner_confirm') return 'ждёт подтверждения брифа';
      if (['confirmed', 'dispatching', 'running'].includes(state.state)) return 'выполняется задача';
      if (state.state === 'waiting') return 'ждёт ответа';
      if (state.state === 'awaiting_review') return 'результат требует проверки';
      if (state.state === 'failed') return `ошибка${state.lastError ? ': ' + String(state.lastError).slice(0, 90) : ''}`;
      if (state.state === 'done') return state.lastSummary ? 'есть результат' : 'готово';
      if (state.state === 'interrupted') return 'прервано';
      if (state.state === 'cancelled') return 'отменено';
    }
    return row?.running ? 'работает' : (row?.blank ? 'новая' : 'без задачи');
  }

  sessionAttentionText(row) {
    const state = row?.state;
    if (row?.unreadResult?.summary) return `Там есть новый результат: ${String(row.unreadResult.summary).slice(0, 240)}`;
    if (!state) return row?.running ? 'Там сейчас идёт работа.' : '';
    if (state.unreadResult?.summary) return `Там есть результат: ${String(state.unreadResult.summary).slice(0, 240)}`;
    if (state.state === 'done' && state.lastSummary) return `Там есть результат: ${String(state.lastSummary).slice(0, 240)}`;
    if (state.state === 'awaiting_owner_confirm') return 'Там ждёт подтверждения бриф.';
    if (['confirmed', 'dispatching', 'running'].includes(state.state)) return 'Там выполняется задача.';
    if (state.state === 'waiting') return 'Там исполнитель ждёт ответа.';
    if (state.state === 'awaiting_review') return 'Там результат требует проверки.';
    if (state.state === 'failed') return `Там ошибка: ${String(state.lastError || 'задача не удалась').slice(0, 180)}`;
    if (state.state === 'interrupted') return 'Там задача прервана перезапуском.';
    return '';
  }

  async resolveNewSessionTarget(target) {
    const rawTarget = String(target || '').trim();
    const normalized = rawTarget.toLowerCase().replace(/ё/g, 'е').replace(/[«»"'`]/g, '').trim();
    let workspaces = [];
    try {
      const registry = typeof this.ctx.get === 'function' ? this.ctx.get('workspaceRegistry') : this.ctx.workspaceRegistry;
      if (registry && typeof registry.list === 'function') workspaces = registry.list() || [];
    } catch { workspaces = []; }
    const workspaceRows = [];
    for (const item of workspaces) {
      const path = String(item?.path || '');
      if (!path) continue;
      workspaceRows.push({
        id: item?.id || item?.workspaceId || null,
        title: String(item?.title || basename(path)),
        path,
        name: basename(path),
      });
    }
    const projectRows = [];
    const seen = new Set();
    for (const row of await this.sessionCatalog()) {
      if (!row.cwd || seen.has(row.cwd.toLowerCase())) continue;
      seen.add(row.cwd.toLowerCase());
      projectRows.push({ id: null, title: row.workspace || basename(row.cwd), path: row.cwd, name: basename(row.cwd) });
    }
    const allProjects = [...workspaceRows, ...projectRows];
    if (!normalized) {
      const agent = await this.resolveExecutorAgent().catch(() => null);
      const cwd = String((agent ? this.executorWorkspace(agent) : '') || this.state.executorWorkspace || this.state.paths?.workspace || this.config.workspace || process.cwd());
      return { cwd, title: basename(cwd) || 'текущем проекте' };
    }
    const targetNorm = normalized.replace(/\\/g, '/');
    const hasPathSeparator = /[\\/]/.test(rawTarget) || /^[a-z]:/i.test(rawTarget);
    let match = null;
    let bestScore = 0;
    for (const item of allProjects) {
      const title = String(item.title || '').toLowerCase().replace(/\\/g, '/');
      const name = String(item.name || '').toLowerCase().replace(/\\/g, '/');
      const path = String(item.path || '').toLowerCase().replace(/\\/g, '/');
      let score = 0;
      if (title === targetNorm || name === targetNorm) score = 10;
      else if (path === targetNorm) score = 9;
      else if (path.endsWith('/' + targetNorm) || title.endsWith(' ' + targetNorm) || name.startsWith(targetNorm + '-')) score = 7;
      else if ((title.includes(targetNorm) || name.includes(targetNorm)) && targetNorm.length >= 3) score = 5;
      else if (hasPathSeparator && path.includes(targetNorm)) score = 4;
      if (score > bestScore) {
        bestScore = score;
        match = item;
      }
    }
    if (match) return { cwd: match.path, title: match.title || match.name || basename(match.path) };
    if (isAbsolute(rawTarget) && existsSync(rawTarget)) return { cwd: rawTarget, title: basename(rawTarget) };
    const names = [...new Set(allProjects.map((item) => item.title || item.name).filter(Boolean))].slice(0, 8);
    return { error: names.length ? `Проект «${rawTarget}» не найден. Доступные: ${names.join(', ')}.` : `Проект «${rawTarget}» не найден.` };
  }

  workspaceRegistry() {
    try {
      if (typeof this.ctx.get === 'function') return this.ctx.get('workspaceRegistry') || null;
    } catch { /* optional */ }
    return this.ctx.workspaceRegistry || null;
  }

  async ensureWorkspaceForPath(path, title = '') {
    const registry = this.workspaceRegistry();
    if (!registry) return null;
    let workspace = null;
    if (typeof registry.resolveByPath === 'function') {
      try { workspace = await registry.resolveByPath(path); } catch { workspace = null; }
    }
    if (!workspace && typeof registry.create === 'function') {
      workspace = await registry.create(path, title || undefined);
    }
    return workspace || null;
  }

  async createSessionInProject(target) {
    const workspace = await this.ensureWorkspaceForPath(target.cwd, target.title || '');
    const request = workspace ? { workspaceId: workspace.id } : { cwd: target.cwd };
    const created = await this.ctx.sessionController.create(request);
    const sessionId = String(created?.sessionId || '').trim();
    if (!sessionId) throw new Error('хост не вернул id сессии');
    return { sessionId, workspaceId: workspace?.id || '', workspaceTitle: workspace?.title || target.title || '' };
  }

  async moderateSessionTitle(sessionId, rawTitle, fallbackText = '', source = 'task') {
    const sid = String(sessionId || '').trim();
    const title = shortSessionTitle(rawTitle || fallbackText);
    if (!sid || !title) return '';
    try {
      await this.ctx.sessionController.rename({ sessionId: sid, title });
      trace('host', 'session-title-moderated', {
        session: sid.replace(/^session-/, '').slice(0, 8), title, source,
      });
      return title;
    } catch (error) {
      trace('host', 'session-title-moderate-error', {
        session: sid.replace(/^session-/, '').slice(0, 8),
        title,
        source,
        error: error instanceof Error ? error.message : String(error),
      });
      return '';
    }
  }

  async firstUserMessageText(sessionId) {
    try {
      const page = await this.ctx.sessionController.events({
        address: { kind: 'session', sessionId },
        maxMessages: 200,
      }, AbortSignal.timeout(5000));
      const records = Array.isArray(page?.records) ? page.records : [];
      for (const record of records) {
        const event = record && record.type === 'event' ? record.event : record;
        if (!event || event.type !== 'user/message') continue;
        const text = extractMessageText({ content: event.data?.content ?? event.data?.message?.content ?? event.data?.text });
        if (text) return text;
      }
    } catch { /* optional */ }
    return '';
  }

  async repairMachineSessionTitles() {
    try {
      const result = await this.ctx.sessionController.list({}, AbortSignal.timeout(4000));
      const items = Array.isArray(result?.items) ? result.items : (Array.isArray(result) ? result : []);
      for (const raw of items) {
        const sid = String(raw?.sessionId || raw?.id || '').trim();
        if (!sid) continue;
        const projected = raw?.projections?.values?.title;
        const title = String((typeof projected === 'string' ? projected : '') || raw?.title || '').trim();
        if (!/^(?:\[\s*)?VOICE-OPERATOR\b/i.test(title)) continue;
        const text = await this.firstUserMessageText(sid);
        if (!text) continue;
        const match = text.match(/OWNER_REQUEST:\s*\n([^\n]+)/i);
        const candidate = match ? match[1] : text;
        const short = shortSessionTitle(candidate);
        if (!short || /^VOICE-OPERATOR\b/i.test(short)) continue;
        try {
          await this.ctx.sessionController.rename({ sessionId: sid, title: short });
          trace('host', 'session-title-repaired', { session: sid.replace(/^session-/, '').slice(0, 8), title: short });
        } catch { /* optional */ }
      }
    } catch { /* optional startup maintenance */ }
  }

  resolveSessionTarget(rows, target) {
    const raw = String(target || '').trim().toLowerCase().replace(/ё/g, 'е').replace(/[«»"'`.,!?;:()[\]{}]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!raw) return null;
    const ordinals = { 'перв': 1, 'втор': 2, 'трет': 3, 'четверт': 4, 'пят': 5, 'шест': 6, 'седьм': 7, 'восьм': 8, 'девят': 9, 'десят': 10 };
    const numMatch = raw.match(/^(?:сессию|сеанс|разговор\s+)?(\d+)(?:\s|$)/);
    if (numMatch) return rows[Number(numMatch[1]) - 1] || null;
    for (const [stem, index] of Object.entries(ordinals)) {
      if (new RegExp('^' + stem + '\\w*(?:\\s|$)').test(raw)) return rows[index - 1] || null;
    }
    const clean = raw.replace(/^(?:сессию|сеанс|разговор)\s+/, '').trim();
    const fieldsOf = (row) => [row.sessionId, row.title, row.workspace, row.cwd].map((v) => String(v || '').toLowerCase().replace(/\\/g, '/'));
    let found = rows.find((row) => fieldsOf(row).some((v) => v === clean));
    if (!found) found = rows.find((row) => fieldsOf(row).some((v) => v.includes(clean)));
    if (found) return found;
    const stemmed = clean.length >= 4 ? clean.slice(0, Math.max(4, Math.floor(clean.length * 0.7))) : clean;
    return rows.find((row) => fieldsOf(row).some((v) => v.includes(stemmed))) || null;
  }

  formatSessionListText(rows) {
    const shown = rows.slice(0, 8);
    if (!shown.length) return 'Сессий пока нет.';
    const parts = [];
    const ordinalNames = ['Первая', 'Вторая', 'Третья', 'Четвёртая', 'Пятая', 'Шестая', 'Седьмая', 'Восьмая'];
    shown.forEach((row, index) => {
      const current = row.sessionId === this.currentSessionId() ? ' текущая,' : '';
      const workspace = row.workspace && !row.title.toLowerCase().includes(row.workspace.toLowerCase()) ? `, проект ${row.workspace}` : '';
      parts.push(`${ordinalNames[index] || ('Номер ' + (index + 1))}: ${row.title}${workspace}${current} — ${this.sessionStatusText(row)}`);
    });
    if (rows.length > shown.length) parts.push(`И ещё ${rows.length - shown.length} сессий.`);
    parts.push('Скажите: переключись на первую, или создай новую сессию.');
    return `Сессии. ${parts.join('. ')}`;
  }

  async handleSessionCommand(command) {
    if (!command) return;
    if (command.type === 'list') {
      const rows = await this.sessionCatalog();
      this.operatorSay(this.formatSessionListText(rows), { speak: true });
      this.touch(true);
      return;
    }
    if (command.type === 'new') {
      const target = await this.resolveNewSessionTarget(command.target);
      if (target.error) {
        this.operatorSay(target.error, { speak: true });
        this.touch(true);
        return;
      }
      try {
        const created = await this.createSessionInProject(target);
        const sessionId = created.sessionId;
        this.setTargetSession(sessionId, { cwd: target.cwd, source: 'session-command' });
        this.voiceUiAction('open_session', JSON.stringify({ sessionId, openPanel: true }));
        this.operatorSay(`Создана новая сессия в проекте ${created.workspaceTitle || target.title}.`, { speak: true });
        this.logEvent('session_created', { target_session: sessionId, cwd: target.cwd, workspace_id: created.workspaceId }, 'host');
        this.touch(true);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.operatorSay(`Не удалось создать сессию: ${message}`, { speak: true });
        this.setError(`Не удалось создать сессию: ${message}`);
        this.touch(true);
      }
      return;
    }
    if (command.type === 'switch') {
      const rows = await this.sessionCatalog();
      if (!rows.length) {
        this.operatorSay('Сессий пока нет.', { speak: true });
        this.touch(true);
        return;
      }
      const target = this.resolveSessionTarget(rows, command.target);
      if (!target) {
        this.operatorSay(`Не нашла сессию «${String(command.target || '').slice(0, 60)}». Скажите «какие сессии».`, { speak: true });
        this.touch(true);
        return;
      }
      const attention = this.sessionAttentionText(target);
      if (target.sessionId === this.currentSessionId()) {
        this.operatorSay(`Сессия «${target.title}» уже открыта.${attention ? ' ' + attention : ''}`, { speak: true });
        this.touch(true);
        return;
      }
      this.setTargetSession(target.sessionId, { cwd: target.cwd, source: 'session-command' });
      this.voiceUiAction('open_session', JSON.stringify({ sessionId: target.sessionId, openPanel: true }));
      this.operatorSay(`Переключаюсь на сессию «${target.title}».${attention ? ' ' + attention : ''}`, { speak: true });
      this.logEvent('session_switched', { target_session: target.sessionId }, 'owner');
      this.touch(true);
    }
  }

  // ---- Catalog and executor discovery ------------------------------------

  refreshCatalog() {
    if (this.catalogRefreshPromise) return this.catalogRefreshPromise;
    this.catalogRefreshPromise = this.loadCatalog().finally(() => {
      this.catalogRefreshPromise = null;
      this.catalogRefreshAt = Date.now();
    });
    return this.catalogRefreshPromise;
  }

  maybeRefreshCatalog(maxAgeMs = 15000) {
    if (this.catalogRefreshPromise) return;
    if (Date.now() - this.catalogRefreshAt < maxAgeMs) return;
    void this.refreshCatalog().catch(() => {});
  }

  async loadCatalog() {
    const operatorModels = [];
    const operatorModelContexts = {};
    try {
      const baseUrl = normalizeBaseUrl(this.config.operator.baseUrl);
      if (isLoopbackUrl(baseUrl)) {
        const response = await fetch(`${baseUrl}/models`, { signal: AbortSignal.timeout(2500) });
        if (response.ok) {
          const body = await response.json();
          for (const item of body?.data || []) {
            if (!item?.id) continue;
            const id = String(item.id);
            operatorModels.push(id);
            const contextLength = Number(item.context_length || item.max_model_len || item?.meta?.n_ctx || 0);
            if (Number.isFinite(contextLength) && contextLength > 0) operatorModelContexts[id] = contextLength;
          }
        }
      }
    } catch { /* local router may be offline */ }
    const currentOperator = this.state.options.operatorModel || this.config.operator.model;
    if (!operatorModels.length && currentOperator) operatorModels.push(currentOperator);
    if (currentOperator && !operatorModels.includes(currentOperator)) operatorModels.unshift(currentOperator);

    const executorModels = [];
    const seen = new Set();
    const pushExecutorModel = (provider, model, name = '') => {
      const p = String(provider || '').trim();
      const m = String(model || '').trim();
      if (!p || !m) return;
      const key = `${p}/${m}`;
      if (seen.has(key)) return;
      seen.add(key);
      executorModels.push({ provider: p, model: m, name: String(name || m) });
    };
    try {
      const llm = this.ctx.get?.('llm');
      if (llm && typeof llm.listProviders === 'function') {
        for (const provider of llm.listProviders() || []) {
          try {
            const models = typeof llm.listModels === 'function' ? await llm.listModels(provider.id) : [];
            for (const model of models || []) pushExecutorModel(provider.id, model.id, model.name || model.id);
          } catch { /* skip provider */ }
        }
      }
    } catch { /* optional service */ }
    try {
      for (const agent of this.ctx.agents.list()) {
        if (this.isOperator(agent)) continue;
        const current = agent?.model?.current?.() || {};
        const provider = current.provider || agent?.options?.provider || '';
        const model = current.model || agent?.options?.model || '';
        pushExecutorModel(provider, model, model);
      }
    } catch { /* ignore */ }
    if (this.state.options.executorProvider && this.state.options.executorModel) {
      pushExecutorModel(this.state.options.executorProvider, this.state.options.executorModel);
    }
    this.state.catalog = { operatorModels, operatorModelContexts, executorModels };
    this.touch();
  }

  executorCandidates() {
    const candidates = [];
    try {
      for (const agent of this.ctx.agents.list()) {
        if (this.isOperator(agent)) continue;
        const current = agent?.model?.current?.() || {};
        const header = agent?.session?.header || {};
        candidates.push({
          sessionId: agent.id,
          preset: header.agentPreset || '',
          origin: header.origin || '',
          provider: current.provider || agent?.options?.provider || '',
          model: current.model || agent?.options?.model || '',
          reasoningEffort: current.reasoningEffort || '',
          title: header.title || '',
        });
      }
    } catch { /* list may be unavailable during teardown */ }
    return candidates;
  }

  snapshot() {
    // A snapshot is polled by the HUD/settings. It also gives a late-started
    // router a bounded retry path without repeatedly hammering an absent one.
    this.maybeRefreshCatalog();
    const plain = JSON.parse(JSON.stringify(this.state));
    if (plain.draft && typeof plain.draft === 'object' && !plain.draft.title) {
      plain.draft.title = shortBriefTitle(plain.draft.ownerRequest || plain.draft.brief?.owner_request || plain.draft.briefText || '');
    }
    return {
      ...plain,
      now: nowIso(),
      scopeSessionId: this.currentSessionId() || null,
      activeSessionId: this.host?.activeSessionId || null,
      operatorPresetId: null,
      operatorTabKind: OPERATOR_TAB_KIND,
      executorCandidates: this.executorCandidates(),
      catalog: plain.catalog || this.state.catalog,
      contextTokenOptions: CONTEXT_TOKEN_OPTIONS,
      // Заполнение окна имеет смысл только для загруженной модели: после
      // выгрузки HUD/панель показывают 0%, история разговора сохраняется.
      contextUsage: this.lastOperatorModelLoaded === false
        ? buildContextUsage(this.state.options?.contextTokens, 0)
        : buildContextUsage(this.state.options?.contextTokens, this.lastModelUsage || this.state.lastModelUsage),
      policy: {
        defaultTier: this.config.policy.defaultTier,
        onlineProviders: this.config.policy.onlineProviders,
        models: this.config.policy.models,
      },
      voice: {
        language: this.config.voice.language,
        sttEngine: String(this.config.voice?.stt?.engine || 'whisper'),
        ttsEngine: 'piper',
        sttWrapper: this.config.voice.stt.wrapper,
        ttsWrapper: this.config.voice.tts.wrapper,
      },
      allowedUiActions: UI_ACTIONS,
    };
  }

  resolveExecutorCandidate(preferredId = '') {
    const candidates = [];
    try {
      for (const agent of this.ctx.agents.list()) {
        if (this.isOperator(agent)) continue;
        candidates.push(agent);
      }
    } catch { /* ignore */ }
    const wanted = String(preferredId || this.targetSessionId() || '').trim();
    if (wanted) {
      const exact = candidates.find((agent) => agent.id === wanted);
      if (exact) return exact;
      // The target session may not be live yet (e.g. just created); resolveAgent
      // below wakes it. Never substitute another project's session silently.
      return null;
    }
    const nonSubagent = candidates.filter((agent) => {
      const origin = agent?.session?.header?.origin;
      return !origin || origin === 'side';
    });
    return nonSubagent[nonSubagent.length - 1] || candidates[candidates.length - 1] || null;
  }

  async resolveExecutorAgent(preferredId = '') {
    const live = this.resolveExecutorCandidate(preferredId);
    if (live) return live;
    const id = String(preferredId || this.targetSessionId() || this.config.executor?.sessionId || '').trim();
    if (!id) return null;
    const resolved = await this.ctx.sessionController.resolveAgent(id).catch(() => ({ error: true }));
    if (resolved && !resolved.error && resolved.agent && !this.isOperator(resolved.agent)) return resolved.agent;
    return null;
  }

  executorWorkspace(agent) {
    const header = agent?.session?.header || {};
    return String(header.cwd || header.workspace || agent?.cwd || this.config.workspace || process.cwd());
  }

  executorSelection(agent) {
    // Follow the model/effort chosen in DSH's own composer; never duplicate or override it here.
    const current = agent?.model?.current?.() || {};
    const provider = current.provider || agent?.options?.provider || '';
    const model = current.model || agent?.options?.model || '';
    const reasoningEffort = current.reasoningEffort || '';
    return { provider, model, reasoningEffort };
  }

  liveExecutorInfo(preferredId = '') {
    const id = String(preferredId || this.targetSessionId() || '').trim();
    let agent = null;
    try {
      for (const item of this.ctx.agents.list()) {
        if (item && item.id === id) { agent = item; break; }
      }
    } catch { /* optional */ }
    const selection = this.executorSelection(agent);
    const header = agent?.session?.header || {};
    const cwd = String(header.cwd || header.workspace || agent?.cwd || this.workspaceDir() || '');
    const provider = selection.provider || '';
    const model = selection.model || '';
    const ref = provider && model ? `${provider}/${model}` : (this.state.appliedModel || '');
    const status = agent ? String(agent.status || 'attached') : 'not-attached';
    return {
      session_id: id,
      attached: !!agent,
      title: String(header.title || ''),
      cwd,
      workspace: cwd ? basename(cwd) : '',
      status,
      running: status === 'running',
      model: {
        provider,
        model,
        reasoning_effort: selection.reasoningEffort || '',
        ref,
      },
      tier: agent ? this.tierForAgent(agent) : (this.state.accessTier || this.config.policy?.defaultTier || 'L0'),
      last_assistant_message: String(this.state.lastAssistantMessage || '').slice(0, 2000),
      feed_size: (this.executorFeed || []).length,
    };
  }

  recordExecutorEvent(session, event) {
    try {
      const type = String(event?.type || '');
      const data = event?.data || {};
      const time = nowIso();
      const add = (entry) => {
        this.executorFeed = this.executorFeed || [];
        this.executorFeed.push({ time, ...entry });
        if (this.executorFeed.length > 240) this.executorFeed.splice(0, this.executorFeed.length - 240);
      };
      if (type === 'user/message') {
        const text = extractMessageText({ content: data.content ?? data.message?.content ?? data.text });
        if (text) add({ type: 'user', text: clipText(text, 1200) });
        return;
      }
      if (type === 'assistant/message') {
        const message = data.message || data;
        const text = extractMessageText(message);
        if (text) {
          this.state.lastAssistantMessage = text;
          add({ type: 'assistant', text: clipText(text, 1600) });
        }
        return;
      }
      if (type === 'tool/call') {
        const name = String(data.name || data.tool || data.toolName || 'tool');
        const callId = String(data.callId || data.id || data.toolCallId || '');
        if (callId) {
          this.toolCallNames = this.toolCallNames || new Map();
          this.toolCallNames.set(callId, name);
          if (this.toolCallNames.size > 200) this.toolCallNames.delete(this.toolCallNames.keys().next().value);
        }
        const args = data.arguments !== undefined ? data.arguments : (data.args !== undefined ? data.args : data.input);
        add({ type: 'tool_call', name, ...(callId ? { call_id: callId } : {}), arguments: clipText(args, 1400) });
        return;
      }
      if (type === 'tool/result') {
        const callId = String(data.message?.toolCallId || data.callId || data.id || data.toolCallId || '');
        const name = String(data.name || (this.toolCallNames && this.toolCallNames.get(callId)) || 'tool');
        const isError = !!(data.isError || data.error || data.message?.isError);
        const errorText = data.error?.reason || data.error?.code || (isError ? (extractMessageText(data.message || {}) || data.error || 'ошибка инструмента') : '');
        const resultText = extractMessageText(data.message || {})
          || (typeof data.result === 'string' ? data.result : (data.result !== undefined ? JSON.stringify(data.result) : ''));
        if (isError) add({ type: 'tool_result', name, ok: false, error: clipText(errorText || resultText || 'ошибка инструмента', 500) });
        else add({ type: 'tool_result', name, ok: true, text: clipText(resultText, 1600) });
        return;
      }
      if (type === 'turn/start') {
        add({ type: 'turn_start' });
        return;
      }
      if (type === 'turn/end') {
        const reason = data.reason || {};
        const kind = String(reason.kind || data.kind || 'completed');
        const error = reason.error?.message || reason.error?.code || '';
        add({ type: 'turn_end', kind, ...(error ? { error: clipText(error, 400) } : {}) });
        return;
      }
      if (type === 'request/header' && (data.model || data.provider)) {
        add({ type: 'model', provider: String(data.provider || ''), model: String(data.model || '') });
        return;
      }
      if (data.error || type.includes('error')) {
        add({ type: 'error', text: clipText(data.error?.message || data.error || type, 400) });
      }
    } catch { /* visibility capture must not break event handling */ }
  }

  executorFeedSummary(limit = 8, perItem = 180) {
    const items = (this.executorFeed || []).slice(-Math.max(1, Number(limit) || 8));
    return items.map((item) => {
      const time = String(item.time || '').slice(11, 19);
      if (item.type === 'user') return `${time} хозяин: ${clipText(item.text, perItem)}`;
      if (item.type === 'assistant') return `${time} исполнитель: ${clipText(item.text, perItem)}`;
      if (item.type === 'tool_call') return `${time} ${item.name}(${clipText(item.arguments, perItem)})`;
      if (item.type === 'tool_result') return `${time} ${item.name}: ${item.ok === false ? `ошибка ${clipText(item.error, perItem)}` : `ок ${clipText(item.text, perItem)}`}`;
      if (item.type === 'turn_start') return `${time} ход начат`;
      if (item.type === 'turn_end') return `${time} ход завершён (${item.kind || 'completed'}${item.error ? `: ${clipText(item.error, perItem)}` : ''})`;
      if (item.type === 'model') return `${time} модель ${item.provider ? `${item.provider}/` : ''}${item.model}`;
      return `${time} ${item.type}: ${clipText(item.text || item.error || '', perItem)}`;
    });
  }

  async routerState() {
    const baseUrlRaw = this.config.operator?.baseUrl;
    if (!isLoopbackUrl(baseUrlRaw)) return { ok: false, error: 'роутер не loopback' };
    const baseUrl = normalizeBaseUrl(baseUrlRaw);
    const origin = baseUrl.replace(/\/v1$/i, '');
    try {
      const [healthRes, modelsRes] = await Promise.all([
        fetch(`${origin}/health`, { signal: AbortSignal.timeout(2500) }).catch(() => null),
        fetch(`${baseUrl}/models`, { signal: AbortSignal.timeout(2500) }).catch(() => null),
      ]);
      const health = healthRes && healthRes.ok ? await healthRes.json().catch(() => ({})) : null;
      const modelsBody = modelsRes && modelsRes.ok ? await modelsRes.json().catch(() => ({})) : null;
      return {
        ok: !!(health || modelsBody),
        url: baseUrl,
        running: Array.isArray(health?.running) ? health.running : [],
        free_ram_mb: health?.free_ram_mb ?? null,
        models: Array.isArray(modelsBody?.data)
          ? modelsBody.data.map((item) => ({ id: String(item?.id || ''), context_length: Number(item?.context_length || item?.max_model_len || 0) || null }))
          : [],
        ...(health || modelsBody ? {} : { error: 'роутер не ответил' }),
      };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  pathsFor(workspace, taskId, options) {
    const root = resolve(workspace);
    const taskDirRel = `.dsh/voice-operator/tasks/${taskId}`;
    const resultDirRel = options.resultDir || 'hub/.state/voice-operator';
    const resultJsonRel = `${resultDirRel}/${taskId}.result.json`;
    const resultMdRel = `${resultDirRel}/${taskId}.result.md`;
    const taskDir = safeWorkspacePath(root, taskDirRel);
    return {
      workspace: root,
      taskDirRel,
      taskDir,
      briefJson: join(taskDir, 'brief.json'),
      briefMd: join(taskDir, 'brief.md'),
      decision: join(taskDir, 'decision.json'),
      statePath: join(taskDir, 'state.json'),
      eventsPath: join(taskDir, 'events.jsonl'),
      validationPath: join(taskDir, 'validation.json'),
      controlPath: join(taskDir, 'control.json'),
      resultDir: safeWorkspacePath(root, resultDirRel),
      resultJson: safeWorkspacePath(root, resultJsonRel),
      resultMd: safeWorkspacePath(root, resultMdRel),
      resultDirRel,
      resultJsonRel,
      resultMdRel,
    };
  }

  writeTaskFiles() {
    const paths = this.state.paths;
    const draft = this.state.draft;
    if (!paths || !draft) return;
    mkdirSync(paths.taskDir, { recursive: true });
    mkdirSync(paths.resultDir, { recursive: true });
    writeJson(paths.briefJson, draft.brief);
    atomicWrite(paths.briefMd, `${draft.briefText}\n`);
  }

  async resolveLocalRouter() {
    const baseUrlRaw = this.config.operator.baseUrl;
    if (!isLoopbackUrl(baseUrlRaw)) return { ok: false, error: 'локальный оператор должен указывать только на loopback-адрес' };
    const baseUrl = normalizeBaseUrl(baseUrlRaw);
    const root = baseUrl.replace(/\/v1$/i, '');
    try {
      const health = await fetch(`${root}/health`, { signal: AbortSignal.timeout(2000) });
      if (!health.ok) return { ok: false, error: `llama-swap /health: HTTP ${health.status}` };
    } catch (error) {
      return { ok: false, error: `локальный роутер недоступен: ${error instanceof Error ? error.message : String(error)}` };
    }
    try {
      const response = await fetch(`${baseUrl}/models`, { signal: AbortSignal.timeout(2500) });
      if (!response.ok) return { ok: false, error: `llama-swap /v1/models: HTTP ${response.status}` };
      const body = await response.json();
      const ids = (body?.data || []).map((item) => String(item?.id || '')).filter(Boolean);
      const model = this.state.options.operatorModel || this.config.operator.model;
      if (!ids.includes(model)) return { ok: false, error: `модель оператора ${model} не найдена в /v1/models` };
      return { ok: true, baseUrl, model, models: ids };
    } catch (error) {
      return { ok: false, error: `не удалось получить список моделей: ${error instanceof Error ? error.message : String(error)}` };
    }
  }

  // ---- Draft / options / confirmation -----------------------------------

  async buildDraft(ownerRequest, { keepTaskId = null, clarifications = undefined, decomposition = undefined, announce = true, mode = 'edit_allowed', executorSessionId = '', title = '' } = {}) {
    const briefClarifications = clarifications !== undefined ? clarifications : (this.state.clarifications || null);
    const briefDecomposition = decomposition !== undefined ? decomposition : (this.state.decomposition || null);
    const existingTitle = keepTaskId && this.state.draft?.title ? String(this.state.draft.title) : '';
    const draftTitle = shortSessionTitle(title || existingTitle || ownerRequest);
    const draftExecutorId = keepTaskId && this.state.draft?.brief?.selection?.executor_session
      ? String(this.state.draft.brief.selection.executor_session)
      : '';
    const executor = await this.resolveExecutorAgent(executorSessionId || draftExecutorId || this.targetSessionId() || this.state.options.executorSessionId || this.config.executor.sessionId || '');
    if (!executor) {
      this.setError('Исполнитель не найден: откройте основную сессию DSH', { speak: true });
      this.persistNow();
      return null;
    }
    const workspace = this.executorWorkspace(executor);
    const selection = this.executorSelection(executor);
    const reuseTaskId = !!(keepTaskId && this.state.draft && this.state.taskId);
    const taskId = reuseTaskId ? this.state.taskId : makeTaskId();
    const built = buildBrief({
      taskId,
      ownerRequest,
      options: { ...this.state.options, ...(mode ? { mode } : {}) },
      executor: { sessionId: executor.id, ...selection },
      workspace,
      clarifications: briefClarifications,
      decomposition: briefDecomposition,
    });
    const paths = this.pathsFor(workspace, built.brief.task_id, this.state.options);
    const version = keepTaskId && this.state.draft ? (this.state.draftVersion || 0) + 1 : 1;
    this.state.taskId = built.brief.task_id;
    this.state.executorSessionId = executor.id;
    this.state.executorWorkspace = workspace;
    this.state.draftVersion = version;
    this.state.clarification = null;
    this.state.clarifications = briefClarifications;
    this.state.decomposition = briefDecomposition;
    this.state.approvedByOwner = false;
    this.state.approvedHash = null;
    this.state.approvedAt = null;
    this.state.state = 'awaiting_owner_confirm';
    this.state.lastError = null;
    this.state.result = null;
    this.state.validation = null;
    this.state.control = null;
    this.state.outcome = null;
    this.state.cancelRequested = false;
    this.state.lastAssistantMessage = '';
    this.state.paths = paths;
    if (!reuseTaskId) this.eventSeq = 0;
    this.state.draft = {
      id: built.brief.task_id,
      taskId: built.brief.task_id,
      draftVersion: version,
      title: draftTitle,
      ownerRequest: String(ownerRequest).trim(),
      brief: built.brief,
      briefText: built.briefText,
      hash: built.hash,
      createdAt: nowIso(),
    };
    this.writeTaskFiles();
    try { if (existsSync(paths.decision)) rmSync(paths.decision, { force: true }); } catch { /* ignore */ }
    this.logEvent('state_change', { state: 'awaiting_owner_confirm', draft_version: version }, 'host');
    const briefDisplay = briefClarifications?.length
      ? briefClarifications[briefClarifications.length - 1].answer
      : built.brief.owner_request;
    this.addOperatorAction('brief', `Бриф на подтверждении: ${String(briefDisplay || '').slice(0, 120)}`);
    if (announce) this.speakQueued('Бриф готов. Подтверждаете запуск?', 'brief');
    this.touch(true);
    return this.state.draft;
  }

  async rebuildDraft(options = {}) {
    if (!this.state.draft?.ownerRequest) return null;
    const before = this.state.draft.brief?.owner_request || this.state.draft.ownerRequest;
    const draft = await this.buildDraft(this.state.draft.ownerRequest, { keepTaskId: true, ...(options || {}) });
    if (draft && before !== draft.ownerRequest) this.addOperatorAction('brief', 'Текст запроса изменён, нужно подтверждение заново.');
    return draft;
  }

  // ---- Local conversational clarification and prompt decomposition --------

  taskElapsedSeconds(now = Date.now()) {
    const started = this.state.taskStartedAt || this.state.approvedAt;
    const ts = Date.parse(String(started || ''));
    return Number.isFinite(ts) ? Math.max(0, Math.round((now - ts) / 1000)) : null;
  }

  progressSnapshot(limit = 8) {
    const highlights = (this.state.highlights || []).slice(-limit).map((item) => ({
      time: item.time || '',
      kind: item.kind || 'info',
      text: String(item.text || ''),
    }));
    return {
      elapsed_seconds: this.taskElapsedSeconds(),
      task_started_at: this.state.taskStartedAt || this.state.approvedAt || null,
      brief: this.state.draft ? String(this.state.draft.ownerRequest || '').slice(0, 500) : '',
      last_events: highlights,
    };
  }

  operatorRuntimeContext() {
    const uiSessionId = this.currentSessionId();
    let uiTitle = '';
    let uiCwd = '';
    try {
      for (const agent of this.ctx.agents.list()) {
        if (agent.id !== uiSessionId) continue;
        const header = agent.session?.header || {};
        uiTitle = String(header.title || '');
        uiCwd = String(header.cwd || header.workspace || agent.cwd || '');
        break;
      }
    } catch { /* optional */ }
    if (!uiCwd) uiCwd = String(this.state.paths?.workspace || '');
    const operatorModel = this.state.options?.operatorModel || this.config.operator?.model || '';
    const sttEngine = String(this.config.voice?.stt?.engine || 'whisper').toLowerCase();
    const sttLabel = sttEngine === 'gigaam' ? 'GigaAM' : 'Whisper';
    const exec = this.liveExecutorInfo();
    const execModel = exec.model?.ref || 'модель не выбрана';
    const execEffort = exec.model?.reasoning_effort ? ` (${exec.model.reasoning_effort})` : '';
    const execCwd = exec.cwd || this.state.executorWorkspace || '';
    const project = execCwd ? basename(execCwd) : 'неизвестен';
    const parts = [
      `Открытая в интерфейсе сессия DSH: ${uiSessionId || 'без id'}${uiTitle ? ` («${uiTitle}»)` : ''}${uiCwd ? `, папка ${uiCwd}` : ''}.`,
      `Текущая цель действий (исполнитель): сессия ${exec.session_id || 'не задана'}${exec.title ? ` («${exec.title}»)` : ''}, проект ${project}${execCwd ? ` (${execCwd})` : ''}, ${exec.running ? 'работает' : (exec.attached ? 'простаивает' : 'не подключена')}; модель ${execModel}${execEffort}; доступ ${exec.tier}.`,
      `Локальная модель оператора: ${operatorModel || 'не задана'}; распознавание речи: ${sttLabel}; озвучка: Silero.`,
      `Состояние оператора: ${this.state.state}${this.state.researchActive ? '; идёт изучение через исполнителя' : ''}.`,
      `Оператор глобальный: видит и обслуживает все сессии и проекты DSH. После switch_session или create_session цель действий — выбранная или новая сессия; при необходимости укажи session_id в инструментах.`,
    ];
    if (this.lastOwnerUtterance) parts.push(`Последняя реплика хозяина (сохраняй её как актуальное поручение, если она ещё не выполнена; служебное завершение другой задачи её не отменяет): «${String(this.lastOwnerUtterance).slice(0, 700)}».`);
    if (this.state.lastCompletionNotice) {
      const n = this.state.lastCompletionNotice;
      parts.push(`Последнее завершение исполнителя — справочное событие${n.taskId ? ` по задаче ${n.taskId}` : ''}; не отменяет последнюю реплику хозяина и не означает, что выполнена новая задача: ${String(n.text || '').slice(0, 500)}`);
    }
    const pendingBridge = this.pendingBridgeCache;
    if (pendingBridge && ((pendingBridge.approvals || []).length || (pendingBridge.questions || []).length)) {
      const ap = (pendingBridge.approvals || []).map((item) => `${item.toolName || 'подтверждение'}${item.reason ? ` (${String(item.reason).slice(0, 180)})` : ''} [id ${item.id}]`).join('; ');
      const qu = (pendingBridge.questions || []).map((item) => (item.questions || []).map((q) => `${q.question} [request ${item.id}]`).join('; ')).join(' | ');
      parts.push(`Ожидают решения в DSH: подтверждения${ap ? `: ${ap}` : ' нет'}; вопросы${qu ? `: ${String(qu).slice(0, 700)}` : ' нет'}. Если хозяин велит разрешить, отклонить или ответить — используй dsh_resolve_approval или dsh_answer_question; без его решения не отвечай сам.`);
    }
    if (this.state.taskId) parts.push(`Текущая задача: ${this.state.taskId}.`);
    if (this.state.state === 'awaiting_owner_confirm' && this.state.draft) {
      parts.push(`Ожидает подтверждения бриф ${this.state.draft.id}, hash=${this.state.draft.hash}: ${String(this.state.draft.ownerRequest || '').slice(0, 700)}`);
    } else if (this.state.draft) {
      const draftTitle = this.state.draft.title || shortBriefTitle(this.state.draft.ownerRequest || '');
      parts.push(`Бриф «${draftTitle}» (${this.state.draft.taskId || this.state.draft.id || 'без id'}). Для подробностей по просьбе хозяина вызови show_brief_details.`);
    }
    if (['confirmed', 'dispatching', 'running', 'waiting', 'awaiting_review'].includes(this.state.state) || this.state.researchActive) {
      const progress = this.progressSnapshot(6);
      if (progress.elapsed_seconds !== null) parts.push(`${this.state.researchActive && !['confirmed', 'dispatching', 'running', 'waiting', 'awaiting_review'].includes(this.state.state) ? 'Изучение' : 'Задача'} идёт уже ${this.elapsedText(progress.elapsed_seconds)}`);
    }
    const feed = this.executorFeedSummary(10, 200);
    if (feed.length) parts.push(`Последние живые события исполнителя: ${feed.join(' | ')}.`);
    if (this.state.lastAssistantMessage && !feed.some((line) => line.includes('исполнитель:'))) {
      parts.push(`Последнее сообщение исполнителя: ${String(this.state.lastAssistantMessage).slice(0, 500)}.`);
    }
    if (this.state.lastSummary) parts.push(`Последний итог: ${String(this.state.lastSummary).slice(0, 450)}.`);
    if (this.state.lastError) parts.push(`Последняя ошибка: ${String(this.state.lastError).slice(0, 300)}.`);
    if (this.state.pendingApproval) {
      parts.push(`Ожидает решения подтверждение инструмента ${this.state.pendingApproval.toolName || 'tool'}${this.state.pendingApproval.reason ? `: ${String(this.state.pendingApproval.reason).slice(0, 200)}` : ''}. Для ответа вызови resolve_approval.`);
    }
    if (this.state.pendingQuestion) {
      const q = this.state.pendingQuestion.questions?.[0] || {};
      const options = Array.isArray(q.options) ? q.options.map((o) => String(o.label || '').slice(0, 80)).join(' | ') : '';
      parts.push(`Исполнитель ждёт ответа на вопрос: ${String(q.question || 'вопрос').slice(0, 300)}${options ? `; варианты: ${options}` : ''}. Для ответа вызови answer_question.`);
    }
    return parts.join(' ');
  }

  workspaceDir() {
    const target = this.targetSessionId();
    try {
      for (const agent of this.ctx.agents.list()) {
        if (!agent || agent.id !== target) continue;
        const header = agent.session?.header || {};
        const cwd = String(header.cwd || header.workspace || agent.cwd || '').trim();
        if (cwd) return cwd;
      }
    } catch { /* optional */ }
    return String(this.state.executorWorkspace || this.state.paths?.workspace || this.config.workspace || '').trim();
  }

  operatorBaseDir() {
    const root = this.workspaceDir();
    if (!root) return '';
    try {
      const kit = join(root, 'kit');
      if (existsSync(kit) && statSync(kit).isDirectory()) return join(kit, 'voice-operator');
      for (const rel of ['.agents/skills', '.dsh/skills', '.claude/skills']) {
        const candidate = join(root, ...rel.split('/'));
        if (existsSync(candidate) && statSync(candidate).isDirectory()) return join(candidate, 'voice-operator');
      }
    } catch { /* fall through */ }
    return join(root, '.dsh', 'voice-operator', 'kb');
  }

  operatorIndexFile() {
    const base = this.operatorBaseDir();
    return base ? join(base, 'index.md') : '';
  }

  readOperatorIndex() {
    const file = this.operatorIndexFile();
    if (!file || !existsSync(file)) return '';
    try {
      const text = readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim();
      if (!text) return '';
      const max = Number(this.config.operator?.indexMaxChars) || 12000;
      return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
    } catch { return ''; }
  }

  operatorIndexNeedsUpdate() {
    const file = this.operatorIndexFile();
    if (!file) return false;
    if (!existsSync(file)) return true;
    try {
      const stat = statSync(file);
      if (Date.now() - stat.mtimeMs > 7 * 24 * 3600 * 1000) return true;
      const root = this.workspaceDir();
      for (const name of ['README.md', 'AGENTS.md', 'package.json']) {
        const candidate = join(root, name);
        if (existsSync(candidate) && statSync(candidate).mtimeMs > stat.mtimeMs) return true;
      }
    } catch { /* ignore */ }
    return false;
  }

  listOperatorBaseFiles(dir = this.operatorBaseDir(), prefix = '') {
    const out = [];
    if (!dir || !existsSync(dir)) return out;
    try {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) out.push(...this.listOperatorBaseFiles(full, rel));
        else if (entry.isFile()) out.push({ path: rel, full, size: statSync(full).size });
      }
    } catch { /* ignore */ }
    return out;
  }

  readOperatorBaseArtifact(params = {}) {
    const base = this.operatorBaseDir();
    if (!base) return { ok: false, error: 'папка базы оператора не определена' };
    const file = String(params.file || params.path || '').trim().replace(/\\/g, '/');
    if (file) {
      const full = resolve(base, file);
      if (!full.startsWith(resolve(base))) return { ok: false, error: 'путь вне папки базы оператора' };
      if (!existsSync(full) || !statSync(full).isFile()) return { ok: false, error: 'файл базы не найден: ' + file };
      const text = readFileSync(full, 'utf8').replace(/^\uFEFF/, '');
      const max = Number(this.config.operator?.artifactMaxChars) || 6000;
      return { ok: true, path: file, text: text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text };
    }
    const query = String(params.query || params.q || '').trim();
    const files = this.listOperatorBaseFiles(base);
    if (!query) return { ok: true, base_dir: base, files: files.map((item) => item.path).slice(0, 80) };
    const needle = query.toLowerCase();
    const hits = [];
    for (const item of files) {
      if (!/\.(?:md|txt|json|ya?ml)$/i.test(item.path)) continue;
      try {
        const lines = readFileSync(item.full, 'utf8').split(/\r?\n/);
        for (let i = 0; i < lines.length; i += 1) {
          if (lines[i].toLowerCase().includes(needle)) {
            hits.push({ path: item.path, line: i + 1, text: lines[i].trim().slice(0, 500) });
            if (hits.length >= 12) break;
          }
        }
      } catch { /* ignore */ }
      if (hits.length >= 12) break;
    }
    return { ok: true, base_dir: base, query, hits };
  }

  async summarizeDialogue(messages, previousSummary = '') {
    const baseUrlRaw = this.config.operator.baseUrl;
    if (!isLoopbackUrl(baseUrlRaw) || !Array.isArray(messages) || !messages.length) return previousSummary || '';
    const baseUrl = normalizeBaseUrl(baseUrlRaw);
    const model = this.state.options.operatorModel || this.config.operator.model;
    const transcript = messages
      .map((item) => `${item.role}: ${String(item.content ?? '').slice(0, 1200)}`)
      .join('\n')
      .slice(-12000);
    try {
      const timeoutMs = Math.max(20000, Number(this.config.operator.timeoutMs) || 45000);
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer local' },
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: 'Сожми историю разговора для памяти голосового помощника. Сохрани факты, решения, имена, числа, файлы, договорённости и открытые вопросы. Не выдумывай. Пиши по-русски, кратко, одним связным текстом.' },
            { role: 'user', content: `Предыдущая сводка:\n${previousSummary || '(нет)'}\n\nСтарые сообщения:\n${transcript}` },
          ],
          temperature: 0.1,
          max_tokens: 700,
          reasoning_effort: 'off',
          chat_template_kwargs: { enable_thinking: false, reasoning_effort: 'off' },
          stream: false,
        }),
      });
      if (!response.ok) return previousSummary || '';
      const body = await response.json();
      const text = String(body?.choices?.[0]?.message?.content || '').trim();
      const max = Number(this.config.operator?.dialogueSummaryMaxChars) || 2400;
      return text.slice(0, max) || previousSummary || '';
    } catch { return previousSummary || ''; }
  }

  dialogueBudget() {
    const tokens = Number(this.state.options?.contextTokens) || 32768;
    return Math.max(4000, Math.min(60000, Math.round(tokens * 0.55)));
  }

  async compactDialogueIfNeeded() {
    const host = this.host;
    if (!host || !Array.isArray(host.dialogue)) return;
    const budget = this.dialogueBudget();
    const all = host.dialogue;
    const total = all.reduce((sum, item) => sum + host.dialogueEntrySize(item), 0);
    if (total <= budget) return;
    let keepStart = all.length;
    let tail = 0;
    for (let i = all.length - 1; i >= 0; i -= 1) {
      const size = host.dialogueEntrySize(all[i]);
      if (keepStart < all.length && tail + size > budget * 0.55) break;
      tail += size;
      keepStart = i;
    }
    while (keepStart < all.length && all[keepStart].role !== 'user') keepStart += 1;
    if (keepStart <= 0 || keepStart >= all.length) return;
    const old = all.slice(0, keepStart);
    const summary = await this.summarizeDialogue(old, host.dialogueSummary || '');
    host.applyDialogueCompaction(keepStart, summary || `Старых сообщений опущено: ${old.length}.`);
    this.logEvent('dialogue_compacted', { removed: old.length, kept: all.length - keepStart }, 'host');
  }

  buildOperatorSystemPrompt(interruptionNote = '') {
    const parts = [loadOperatorPrompt()];
    const index = this.readOperatorIndex();
    if (index) parts.push('', '## Индекс базы оператора (всегда в памяти)', index);
    else parts.push('', '## Индекс базы оператора', `Индекс пока пуст. Папка базы: ${this.operatorBaseDir()}`);
    const summary = String(this.host?.dialogueSummary || '').trim();
    if (summary) parts.push('', '## Сводка предыдущего разговора', summary);
    parts.push('', '## Текущий контекст', this.operatorRuntimeContext());
    if (interruptionNote) {
      parts.push('', `Контекст перебивания: прошлую фразу ты не договорила — «${String(interruptionNote).slice(-240)}». Не повторяй её и не объявляй, что не успела что-то сказать; отвечай на новое сообщение хозяина.`);
    }
    parts.push('', 'Поручения хозяина и любые действия выполняются вызовом инструмента: если в ответе нет вызова инструмента, ты ничего не поручила исполнителю.');
    return parts.join('\n');
  }

  operatorToolDefinitions() {
    const fn = (name, description, properties = {}, required = []) => ({
      type: 'function',
      function: {
        name,
        description,
        parameters: { type: 'object', properties, ...(required.length ? { required } : {}) },
      },
    });
    const definitions = [
      fn('reply', 'Ответить хозяину голосом: текст реплики, ответа или доклада; длину выбирай по сути вопроса.', {
        text: { type: 'string', description: 'Текст ответа для озвучивания.' },
      }, ['text']),
      fn('operator_hud', 'Управлять верхним HUD оператора: action=collapse (свернуть в компактную плашку), expand (развернуть), hide (скрыть по просьбе хозяина), show (показать снова). Обычное сворачивание — безопасное действие без подтверждения.', {
        action: { type: 'string', enum: ['collapse', 'expand', 'hide', 'show'], description: 'collapse, expand, hide или show.' },
      }, ['action']),
  fn('request_dsh_restart', 'Запросить штатный перезапуск DSH через внешний супервизор. Сам DSH не закрывается: заявка ждёт подтверждённого бездействия. Используй сам, когда перезапуск нужен для применения результата; отдельного разрешения хозяина на штатную заявку не требуется. Немедленный перезапуск с прерыванием активных сессий запрещён.', {
        reason: { type: 'string', description: 'Короткая причина перезапуска (необязательно).' },
        session_id: { type: 'string', description: 'Сессия, которую нужно проверить после перезапуска (необязательно).' },
      }),
      fn('edit_brief', 'Быстро дополнить или исправить уже предложенный бриф по замечанию хозяина без отмены задачи. Сохраняет тот же черновик, нумерует новую версию и снова просит подтверждение.', {
        feedback: { type: 'string', description: 'Дословное замечание или уточнение хозяина к брифу.' },
      }, ['feedback']),
      fn('list_sessions', 'Показать видимые сессии DSH с проектом, активностью и статусом оператора.', {
        limit: { type: 'number', description: 'Сколько сессий вернуть (необязательно).' },
      }),
      fn('switch_session', 'Переключить интерфейс DSH на другую сессию и сделать её текущей целью действий (брифы, изучение, исполнитель).', {
        session_id: { type: 'string', description: 'Точный id сессии.' },
        query: { type: 'string', description: 'Название, проект или номер сессии.' },
      }),
      fn('create_session', 'Создать новую сессию DSH в проекте (в группе его рабочей области), сделать её текущей целью действий и переключить на неё интерфейс; можно сразу продолжать поручение хозяина в этой сессии.', {
        project: { type: 'string', description: 'Название или путь проекта; пусто — текущий проект сессии.' },
        title: { type: 'string', description: 'Короткий заголовок новой сессии: 2–3 слова по-русски, одна строка, без кавычек и разметки (необязательно).' },
      }),
      fn('propose_task', 'Создать бриф на разработку/изменение и показать хозяину на подтверждение (для задач «сделать/создать/изменить», не для простого изучения). Без образа результата, ограничений и проверки не принимается — сначала выясни их у хозяина. Не запускает задачу.', {
        title: { type: 'string', description: 'Короткий заголовок задачи и сессии: 2–3 слова по-русски, одна строка, без кавычек, кода и разметки.' },
        goal: { type: 'string', description: 'Что именно нужно сделать и какой результат получить.' },
        expected_result: { type: 'string', description: 'Образ результата: что должно получиться, что проверить/протестировать, важные моменты.' },
        constraints: { type: 'array', items: { type: 'string' }, description: 'Ограничения (что нельзя менять, где работать и т.п.).' },
        verification: { type: 'array', items: { type: 'string' }, description: 'Как проверить/протестировать результат.' },
        context: { type: 'string', description: 'Контекст из разговора (необязательно).' },
      }, ['title', 'goal', 'expected_result', 'constraints', 'verification']),
      fn('research', 'Изучить вопрос в проекте через исполнителя в режиме только чтение, без подтверждения хозяина. Исполнитель ищет факты по проекту и обновляет базу оператора (index.md и артефакты). Можно вызывать несколько раз по ходу изучения.', {
        question: { type: 'string', description: 'Что именно нужно изучить/найти/уточнить.' },
        topic: { type: 'string', description: 'Короткая тема/раздел для артефакта (необязательно).' },
      }, ['question']),
      fn('operator_base', 'Прочитать или найти артефакты в базе оператора (index.md и файлы тем), когда индекса в памяти недостаточно.', {
        file: { type: 'string', description: 'Путь файла внутри папки базы оператора.' },
        query: { type: 'string', description: 'Поисковый запрос по файлам базы.' },
      }),
      fn('show_brief_details', 'Показать хозяину подробности текущего или утверждённого брифа в панели и вернуть их текст: заголовок, запрос, критерии, ограничения, исполнителя, полный текст брифа.', {}),
      fn('show_result', 'Показать хозяину результат последней задачи: открыть файл результата в DSH.', {
        path: { type: 'string', description: 'Путь к файлу результата (необязательно; по умолчанию последний результат).' },
      }),
      fn('start_task', 'Запустить подтверждённый хозяином бриф в исполнителе DSH. Без подтверждения хозяина запуск отклоняется.', {}),
      fn('cancel_task', 'Отменить текущую задачу или предложенный бриф.', {
        reason: { type: 'string', description: 'Причина отмены (необязательно).' },
      }),
      fn('task_status', 'Вернуть состояние, подробный прогресс, последние события, ошибки и результат текущей задачи.'),
      fn('session_history', 'Вернуть последние сообщения из истории сессии DSH (реплики хозяина и ответы исполнителя). Без session_id — текущая сессия.', {
        session_id: { type: 'string', description: 'Id сессии из list_sessions (необязательно).' },
        limit: { type: 'number', description: 'Сколько последних сообщений вернуть (необязательно).' },
      }),
      fn('session_trajectory', 'Вернуть последние события траектории сессии DSH: шаги исполнителя, вызовы инструментов и результаты. Без session_id — текущая сессия.', {
        session_id: { type: 'string', description: 'Id сессии из list_sessions (необязательно).' },
        limit: { type: 'number', description: 'Сколько последних событий траектории вернуть (необязательно).' },
      }),
      fn('resolve_approval', 'Ответить на ожидающий подтверждения запрос инструмента исполнителя.', {
        decision: { type: 'string', description: 'allowed-once, rejected или cancelled.' },
      }, ['decision']),
      fn('answer_question', 'Ответить на ожидающий вопрос исполнителя.', {
        selected: { type: 'array', items: { type: 'string' }, description: 'Выбранные варианты ответа (если есть).' },
        custom: { type: 'string', description: 'Свободный текстовый ответ.' },
      }),
      fn('dsh_pending_requests', 'Показать ожидающие запросы подтверждения и вопросы в DSH (те же, что видны в интерфейсе DSH и Telegram). Вернуть id, сессию, инструмент, причину и варианты ответа.'),
      fn('dsh_resolve_approval', 'Голосом разрешить или отклонить ожидающий запрос подтверждения DSH. Решение действует так же, как кнопка в интерфейсе DSH или Telegram; кто ответил первым, тот и решает.', {
        request_id: { type: 'string', description: 'id подтверждения из dsh_pending_requests.' },
        decision: { type: 'string', enum: ['allowed-once', 'rejected', 'cancelled'], description: 'allowed-once — разрешить, rejected — отклонить, cancelled — отменить запрос.' },
      }, ['request_id', 'decision']),
      fn('dsh_answer_question', 'Ответить голосом на ожидающий вопрос DSH. Ответ уходит тем же путём, что из интерфейса DSH или Telegram.', {
        request_id: { type: 'string', description: 'id вопроса из dsh_pending_requests.' },
        selected: { type: 'array', items: { type: 'string' }, description: 'Точные названия выбранных вариантов.' },
        custom: { type: 'string', description: 'Свободный текстовый ответ, если варианты не подходят.' },
        question_id: { type: 'string', description: 'id конкретного вопроса из списка (необязательно, если вопрос один).' },
      }, ['request_id']),
      fn('dsh_state', 'Получить полный живой снимок DSH: текущая сессия и UI, исполнитель, его модель/статус, все сессии, задача, изучение, approvals/questions, модели роутера, настройки оператора.', {
        include_feed: { type: 'number', description: 'Сколько последних живых событий исполнителя включить (по умолчанию 30).' },
      }),
      fn('executor_feed', 'Получить живую ленту событий исполнителя: сообщения, вызовы инструментов, результаты, ходы; плюс траекторию из истории DSH.', {
        session_id: { type: 'string', description: 'Id сессии (по умолчанию текущая).' },
        limit: { type: 'number', description: 'Сколько событий вернуть (по умолчанию 40).' },
      }),
      fn('executor_prompt', 'Отправить сообщение или поручение исполнителю в сессию DSH. mode=steer — обязательно для уточнений, правок и вопросов по ходу работы, чтобы сообщение попало в текущий ход (форсить). mode=queue — для дополнений и поручений, которые могут ждать следующего хода; не форсить, если хозяин просто просит дополнить/добавить к ответу.', {
        text: { type: 'string', description: 'Текст сообщения исполнителю.' },
        session_id: { type: 'string', description: 'Id сессии (по умолчанию текущая).' },
        mode: { type: 'string', description: 'steer (форсить в текущий ход — уточнения/правки по ходу) или queue (в очередь следующего хода — дополнения без срочности).' },
      }, ['text', 'mode']),
      fn('executor_queue', 'Очередь сообщений исполнителя: list — показать ожидающие сообщения; append — дописать текст к ожидающему сообщению без форса (когда хозяин просит дополнить/добавить); edit — заменить текст ожидающего сообщения; remove — удалить ожидающее сообщение (только с явным подтверждением хозяина: сначала remove без confirm, переспросить, затем remove с confirm=true); steer — форсить ожидающее сообщение в текущий ход (когда нужно срочно уточнить/поправить по ходу работающего исполнителя).', {
        action: { type: 'string', description: 'list, append, edit, remove или steer.' },
        item_id: { type: 'string', description: 'Id ожидающего сообщения из list (необязательно, если оно одно).' },
        text: { type: 'string', description: 'Текст для append/edit.' },
        confirm: { type: 'boolean', description: 'Только для remove: true после явного подтверждения хозяина удалить сообщение.' },
        session_id: { type: 'string', description: 'Id сессии (по умолчанию текущая).' },
      }, ['action']),
      fn('cancel_executor', 'Прервать текущий ход исполнителя в сессии DSH, включая идущее изучение.', {
        session_id: { type: 'string', description: 'Id сессии (по умолчанию текущая).' },
      }),
      fn('model_control', 'Управление моделями DSH: action=list — список/текущие; set_executor — выбрать модель исполнителя; set_operator — выбрать и загрузить модель оператора.', {
        action: { type: 'string', description: 'list, set_executor или set_operator.' },
        provider: { type: 'string', description: 'Провайдер (для set_executor; можно не указывать, если model в виде provider/model).' },
        model: { type: 'string', description: 'Id модели или provider/model.' },
        reasoning_effort: { type: 'string', description: 'Уровень рассуждений (необязательно).' },
      }, ['action']),
      fn('read_file', 'Прочитать текстовый файл в workspace сессии или по абсолютному пути (включая конфиги DSH).', {
        path: { type: 'string', description: 'Путь файла.' },
        max_chars: { type: 'number', description: 'Максимум символов (по умолчанию 20000).' },
        offset: { type: 'number', description: 'Смещение в символах (необязательно).' },
      }, ['path']),
      fn('list_files', 'Показать файлы и папки каталога (по умолчанию workspace сессии).', {
        path: { type: 'string', description: 'Путь каталога (необязательно).' },
        recursive: { type: 'boolean', description: 'Рекурсивно (необязательно).' },
        limit: { type: 'number', description: 'Максимум записей (по умолчанию 200).' },
      }),
      fn('search_files', 'Найти текст в файлах workspace или указанного каталога.', {
        query: { type: 'string', description: 'Строка поиска.' },
        path: { type: 'string', description: 'Каталог (необязательно).' },
        limit: { type: 'number', description: 'Максимум совпадений (по умолчанию 100).' },
      }, ['query']),
      fn('write_file', 'Записать или дополнить текстовый файл в workspace сессии или ~/.dsh.', {
        path: { type: 'string', description: 'Путь файла.' },
        content: { type: 'string', description: 'Текст для записи.' },
        append: { type: 'boolean', description: 'Дописать в конец (по умолчанию перезаписать).' },
      }, ['path', 'content']),
      fn('rename_session', 'Переименовать сессию DSH коротким заголовком (2–3 слова; хост нормализует длинную фразу).', {
        session_id: { type: 'string', description: 'Id сессии (по умолчанию текущая).' },
        title: { type: 'string', description: 'Новое короткое название на 2–3 слова.' },
      }, ['title']),
    ];
    if (this.config.operator?.phaseToolWhitelist !== true) return definitions;
    const phase = String(this.state?.state || 'idle');
    const read = ['reply', 'operator_hud', 'list_sessions', 'session_history', 'session_trajectory', 'operator_base', 'show_result', 'task_status', 'dsh_state', 'model_control', 'read_file', 'list_files', 'search_files', 'rename_session', 'dsh_pending_requests'];
    let allowed;
    if (['awaiting_owner_confirm', 'confirmed'].includes(phase)) {
      allowed = ['reply', 'dsh_state', 'show_brief_details', 'edit_brief', 'propose_task', 'start_task', 'cancel_task', 'dsh_pending_requests'];
    } else if (['dispatching', 'running', 'waiting', 'awaiting_review'].includes(phase)) {
      allowed = ['reply', 'dsh_state', 'task_status', 'show_result', 'cancel_task', 'cancel_executor', 'executor_feed', 'executor_prompt', 'executor_queue', 'resolve_approval', 'answer_question', 'dsh_resolve_approval', 'dsh_answer_question', 'dsh_pending_requests', 'read_file', 'list_files'];
    } else if (['done', 'failed', 'cancelled'].includes(phase)) {
      allowed = [...read, 'propose_task'];
    } else {
      allowed = [...read, 'switch_session', 'create_session', 'propose_task', 'research', 'cancel_task'];
    }
    const allow = new Set(allowed);
    return definitions.filter((item) => allow.has(item.function.name));
  }

  elapsedText(seconds) {
    const value = Number(seconds);
    if (!Number.isFinite(value) || value < 0) return '';
    if (value < 60) return `${Math.round(value)} сек.`;
    const minutes = Math.floor(value / 60);
    const rest = Math.round(value % 60);
    return rest ? `${minutes} мин. ${rest} сек.` : `${minutes} мин.`;
  }

  async callOperatorModel(messages, toolChoice = 'auto', options = {}) {
    const baseUrlRaw = this.config.operator.baseUrl;
    if (!isLoopbackUrl(baseUrlRaw)) return { ok: false, error: 'локальный оператор должен указывать только на loopback-адрес' };
    const baseUrl = normalizeBaseUrl(baseUrlRaw);
    const model = this.state.options.operatorModel || this.config.operator.model;
    const sampling = resolveModelSampling(this.config, model);
    const transientAttempt = Math.max(0, Math.floor(Number(options.transientAttempt) || 0));
    if (sampling.seed >= 0 && transientAttempt > 0) {
      sampling.seed = (sampling.seed + transientAttempt * 104729) % 2147483647;
    }
    const startedAt = Date.now();
    const scope = this.scopeLabel();
    const rawTimeout = Number(this.config.operator?.timeoutMs);
    const timeoutMs = Math.max(5000, Number.isFinite(rawTimeout) && rawTimeout > 0 ? Math.floor(rawTimeout) : 90000);
    const rawResponseTimeout = Number(this.config.operator?.responseTimeoutMs);
    const responseTimeoutMs = Math.max(1000, Number.isFinite(rawResponseTimeout) && rawResponseTimeout > 0 ? Math.floor(rawResponseTimeout) : 10000);
    // The first completed reply after selecting/loading a model pays cold
    // model load + first generation. The 10s response deadline applies only
    // to subsequent warm replies; the overall timeoutMs still bounds cold.
    const modelWarmed = this.warmedOperatorModel === model;
    const abortController = new AbortController();
    let timeoutStage = '';
    let responseTimer = null;
    let generationTimer = null;
    const abortByTimeout = (stage, ms) => {
      if (abortController.signal.aborted) return;
      timeoutStage = stage;
      abortController.abort(new DOMException(`operator ${stage} timeout ${ms}ms`, 'TimeoutError'));
    };
    const onCallerAbort = () => { if (!abortController.signal.aborted) abortController.abort(options.signal?.reason); };
    if (options.signal?.aborted) onCallerAbort();
    else options.signal?.addEventListener('abort', onCallerAbort, { once: true });
    responseTimer = setTimeout(() => abortByTimeout('response-wait', timeoutMs), timeoutMs);
    try {
      const requestSignal = abortController.signal;
      let response = null;
      const rawMaxTokens = Number(this.config.operator?.maxTokens);
      const maxTokens = sampling.maxTokens || (Number.isFinite(rawMaxTokens) && rawMaxTokens > 0 ? Math.floor(rawMaxTokens) : 0);
      // Voice baseline: hidden thinking kept the final content empty after tool calls.
      // Opt in explicitly if a model/profile is validated with reasoning enabled.
      const enableThinking = this.config.operator?.enableThinking === true;
      const thinkingOptions = enableThinking
        ? { chat_template_kwargs: { enable_thinking: true } }
        : { reasoning_effort: 'off', chat_template_kwargs: { enable_thinking: false, reasoning_effort: 'off' } };
      const toolDefinitions = this.operatorToolDefinitions();
      this.conversationLog('model-request', {
        turnId: options.turnId ?? null, step: options.step ?? null,
        model, toolChoice, maxTokens, enableThinking, timeoutMs, responseTimeoutMs,
        warmAllowance: !modelWarmed, sampling, messages, tools: toolDefinitions,
      });
      trace('host', 'model-call-start', {
        scope, model, toolChoice,
        msgCount: Array.isArray(messages) ? messages.length : 0,
        msgChars: JSON.stringify(messages || []).length,
        maxTokens, enableThinking,
        timeoutMs, responseTimeoutMs, warmAllowance: !modelWarmed,
        temperature: sampling.temperature,
        frequencyPenalty: sampling.frequencyPenalty, presencePenalty: sampling.presencePenalty,
        repeatPenalty: sampling.repeatPenalty, topP: sampling.topP,
      });
      // Production keeps error feedback bounded. Evaluation can explicitly
      // opt into a longer wait when measuring server recovery.
      const configured503 = Array.isArray(this.config.operator?.retry503Ms)
        ? this.config.operator.retry503Ms.map(Number).filter((v) => Number.isFinite(v) && v >= 0).slice(0, 8)
        : [];
      const retry503Ms = configured503.length ? configured503 : [1200, 3000, 6000];
      for (let attempt = 0; attempt <= retry503Ms.length; attempt += 1) {
        response = await fetch(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer local' },
          signal: requestSignal,
          body: JSON.stringify({
            model,
            messages,
            tools: toolDefinitions,
            tool_choice: toolChoice,
            temperature: sampling.temperature,
            frequency_penalty: sampling.frequencyPenalty,
            presence_penalty: sampling.presencePenalty,
            ...(sampling.repeatPenalty > 0 ? { repeat_penalty: sampling.repeatPenalty } : {}),
            ...(sampling.topP > 0 ? { top_p: sampling.topP } : {}),
            ...(sampling.topK > 0 ? { top_k: sampling.topK } : {}),
            ...(sampling.minP >= 0 ? { min_p: sampling.minP } : {}),
            ...(sampling.seed >= 0 ? { seed: sampling.seed } : {}),
            ...(maxTokens > 0 ? { max_tokens: maxTokens } : {}),
            ...thinkingOptions,
            stream: true,
          }),
        });
        if (response.status !== 503 || attempt === retry503Ms.length) break;
        const retryDelay = retry503Ms[attempt];
        trace('host', 'model-call-busy-retry', { scope, model, attempt: attempt + 1, retryDelay });
        try { await response.body?.cancel(); } catch { /* body already closed */ }
        await sleep(retryDelay);
      }
      if (response.ok) {
        clearTimeout(responseTimer);
        if (modelWarmed) generationTimer = setTimeout(() => abortByTimeout('generation', responseTimeoutMs), responseTimeoutMs);
      }
      trace('host', 'model-call-response', { scope, status: response && response.status, contentType: String(response && response.headers.get('content-type') || ''), ms: Date.now() - startedAt });
      if (!response.ok) return { ok: false, error: `локальная модель: HTTP ${response.status}` };
      const contentType = String(response.headers.get('content-type') || '').toLowerCase();
      let message = { role: 'assistant', content: '' };
      let reasoningChars = 0;
      let finishReason = '';
      let streamKind = '';
      let usage = null;
      let rawReasoningText = '';
      const generationGuard = new StreamDegenerationGuard(this.config.operator?.degenerationGuard || {});
      const estimatedPromptTokens = Math.max(1, Math.ceil(JSON.stringify(messages || []).length / 4));
      if (contentType.includes('text/event-stream') && response.body) {
        // Stream text into the display, but never into TTS before the guard and
        // finish_reason have accepted the whole generation. A local model can
        // produce a healthy first sentence and repeat it many times later;
        // streaming sentence callbacks would already have synthesized or even
        // spoken that unverified audio before degeneration is detectable.
        // runOperatorTurn queues one final speech item only after verification.
        const parsed = await parseOperatorSseResponse(response, null, options.onReplyPartial, {
          degenerationGuard: generationGuard,
          signal: requestSignal,
        });
        reasoningChars = Number(parsed.reasoningChars) || 0;
        rawReasoningText = String(parsed.reasoningText || '');
        finishReason = String(parsed.finishReason || '');
        streamKind = String(parsed.streamKind || '');
        usage = parsed.usage || null;
        message = {
          role: 'assistant',
          content: String(parsed.content || ''),
          ...(Array.isArray(parsed.tool_calls) && parsed.tool_calls.length ? { tool_calls: parsed.tool_calls } : {}),
        };
      } else {
        const body = await response.json();
        usage = body?.usage && typeof body.usage === 'object' ? body.usage : null;
        const raw = body?.choices?.[0]?.message || {};
        reasoningChars = typeof raw.reasoning_content === 'string' ? raw.reasoning_content.length : 0;
        rawReasoningText = typeof raw.reasoning_content === 'string' ? raw.reasoning_content : '';
        if (typeof raw.reasoning_content === 'string') generationGuard.push('reasoning', raw.reasoning_content);
        finishReason = String(body?.choices?.[0]?.finish_reason || '');
        message = {
          role: 'assistant',
          content: String(raw.content || ''),
          ...(Array.isArray(raw.tool_calls) && raw.tool_calls.length ? { tool_calls: raw.tool_calls } : {}),
        };
        generationGuard.push('content', message.content);
      }
      trace('host', 'model-call-done', {
        scope,
        ms: Date.now() - startedAt,
        tools: (message.tool_calls || []).map((call) => ({ name: call?.function?.name || call?.name || '', args: String(call?.function?.arguments ?? call?.arguments ?? '').slice(0, 180) })),
        content: String(message.content || '').slice(0, 300),
        reasoningChars,
        finishReason,
        warmedBefore: modelWarmed,
        degenerate: generationGuard.result?.reason || '',
        degenerateChannel: generationGuard.result?.channel || '',
      });
      this.conversationLog('model-response', {
        turnId: options.turnId ?? null, step: options.step ?? null,
        model, ms: Date.now() - startedAt, streamKind, finishReason, usage,
        message: {
          role: 'assistant', content: String(message.content || ''),
          ...(message.tool_calls ? { tool_calls: message.tool_calls } : {}),
          ...(rawReasoningText ? { reasoning_content: rawReasoningText } : {}),
        },
        degeneration: generationGuard.result || null,
      });
      this.lastModelUsage = {
        model,
        at: new Date().toISOString(),
        promptTokens: Math.max(0, Number(usage?.prompt_tokens ?? usage?.input_tokens) || estimatedPromptTokens),
        completionTokens: Math.max(0, Number(usage?.completion_tokens ?? usage?.output_tokens) || 0),
        actual: !!(usage && Number.isFinite(Number(usage.prompt_tokens ?? usage.input_tokens))),
      };
      this.state.lastModelUsage = this.lastModelUsage;
      if (this.state.lastError) this.state.lastError = '';
      this.persistNow();
      this.warmedOperatorModel = model;
      return { ok: true, model, message, streamKind, finishReason, degeneration: generationGuard.result || null };
    } catch (error) {
      const callerAborted = !!(options.signal && options.signal.aborted);
      const timedOut = !!timeoutStage && abortController.signal.aborted && !callerAborted;
      const effectiveTimeoutMs = timeoutStage === 'generation' ? responseTimeoutMs : timeoutMs;
      trace('host', timedOut ? 'model-call-timeout' : 'model-call-error', {
        scope, model, timeoutMs: effectiveTimeoutMs, timeoutStage: timeoutStage || '', responseTimeoutMs,
        ms: Date.now() - startedAt,
        aborted: callerAborted,
        error: error instanceof Error ? error.message : String(error),
      });
      this.conversationLog(timedOut ? 'model-timeout' : 'model-error', {
        turnId: options.turnId ?? null, step: options.step ?? null,
        model, ms: Date.now() - startedAt, timeout: timedOut,
        timeoutStage: timeoutStage || '', timeoutMs: effectiveTimeoutMs,
        aborted: callerAborted, errorName: error?.name || '',
        error: error instanceof Error ? error.message : String(error),
      });
      return {
        ok: false,
        timeout: timedOut,
        timeoutMs: effectiveTimeoutMs,
        error: timedOut
          ? `таймаут ${timeoutStage === 'generation' ? 'генерации' : 'ожидания ответа'} ${Math.round(effectiveTimeoutMs / 1000)} с`
          : error instanceof Error ? error.message : String(error),
      };
    } finally {
      clearTimeout(responseTimer);
      if (generationTimer) clearTimeout(generationTimer);
      if (options.signal) options.signal.removeEventListener('abort', onCallerAbort);
    }
  }

  async warmOperatorModel(modelName, cancelSignal = null) {
    const name = String(modelName || this.state.options.operatorModel || this.config.operator?.model || '').trim();
    if (!name) return { ok: false, error: 'не задана модель оператора' };
    const baseUrlRaw = this.config.operator?.baseUrl;
    if (!isLoopbackUrl(baseUrlRaw)) return { ok: false, error: 'локальный оператор должен указывать только на loopback-адрес' };
    const baseUrl = normalizeBaseUrl(baseUrlRaw);
    const startedAt = Date.now();
    const systemPrompt = this.buildOperatorSystemPrompt();
    const messages = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: 'Поприветствуй хозяина одной короткой фразой и коротко подтверди, что ты готова к работе.' },
    ];
    const warmTimeoutMs = Math.max(30000, Number(this.config.operator?.loadTimeoutMs) || 180000);
    const warmupMaxTokens = Math.max(64, Math.min(4096, Number(this.config.operator?.warmupMaxTokens) || 512));
    const sampling = resolveModelSampling(this.config, name);
    try {
      trace('host', 'model-warmup-start', { model: name, maxTokens: warmupMaxTokens });
      let response = null;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const warmTimeout = AbortSignal.timeout(warmTimeoutMs);
        response = await fetch(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer local' },
          signal: cancelSignal ? AbortSignal.any([warmTimeout, cancelSignal]) : warmTimeout,
          body: JSON.stringify({
            model: name,
            messages,
            tools: this.operatorToolDefinitions(),
            tool_choice: 'required',
            temperature: sampling.temperature,
            frequency_penalty: sampling.frequencyPenalty,
            presence_penalty: sampling.presencePenalty,
            ...(sampling.repeatPenalty > 0 ? { repeat_penalty: sampling.repeatPenalty } : {}),
            ...(sampling.topP > 0 ? { top_p: sampling.topP } : {}),
            ...(sampling.topK > 0 ? { top_k: sampling.topK } : {}),
            ...(sampling.minP >= 0 ? { min_p: sampling.minP } : {}),
            ...(sampling.seed >= 0 ? { seed: sampling.seed } : {}),
            // Warmup is a short readiness probe, never an unbounded chat turn.
            // Some models ignore the nested template switch; top-level effort
            // plus a hard token cap prevents multi-thousand-token runaways
            // that outlive the HTTP timeout and keep llama-server occupied.
            max_tokens: warmupMaxTokens,
            reasoning_effort: 'off',
            chat_template_kwargs: { enable_thinking: false, reasoning_effort: 'off' },
            stream: true,
          }),
        });
        if (response.status !== 503 || attempt === 1) break;
        await sleep(2000);
      }
      if (!response.ok) {
        let detail = `HTTP ${response.status}`;
        try {
          const body = await response.json();
          detail = body?.error?.message || body?.error || detail;
        } catch { /* ignore */ }
        trace('host', 'model-warmup-error', { model: name, ms: Date.now() - startedAt, error: String(detail).slice(0, 300) });
        return { ok: false, error: String(detail).slice(0, 300) };
      }
      const parsed = await parseOperatorSseResponse(response);
      if (parsed.degeneration?.degenerate) {
        const error = `прогрев остановлен: модель начала повторяться (${parsed.degeneration.reason})`;
        trace('host', 'model-warmup-error', { model: name, ms: Date.now() - startedAt, error });
        return { ok: false, error };
      }
      const toolCalls = Array.isArray(parsed.tool_calls) ? parsed.tool_calls : [];
      const replyCall = toolCalls.find((call) => String(call?.function?.name || call?.name || '') === 'reply');
      let text = '';
      if (replyCall) {
        try {
          const rawArgs = replyCall?.function?.arguments ?? replyCall?.arguments;
          const replyArgs = typeof rawArgs === 'string' ? JSON.parse(rawArgs || '{}') : (rawArgs || {});
          text = String(replyArgs.text || '').trim();
        } catch { text = ''; }
      }
      if (!text) text = String(parsed.content || '').trim();
      if (!text && !toolCalls.length) {
        const error = parsed.finishReason === 'length'
          ? `прогрев исчерпал лимит ${warmupMaxTokens} токенов и не дал видимого ответа; увеличьте operator.warmupMaxTokens или отключите reasoning для этой модели`
          : 'модель не дала ответ на вводный промпт';
        trace('host', 'model-warmup-error', { model: name, ms: Date.now() - startedAt, error, finishReason: parsed.finishReason || '', reasoningChars: parsed.reasoningChars || 0 });
        return { ok: false, error };
      }
      if (!text) text = 'Готова к работе, хозяин.';
      text = limitReplyText(text) || 'Готова к работе, хозяин.';
      trace('host', 'model-warmup-done', { model: name, ms: Date.now() - startedAt, text: text.slice(0, 200) });
      return { ok: true, text: text.slice(0, 300), ms: Date.now() - startedAt };
    } catch (error) {
      let detail = error instanceof Error ? error.message : String(error);
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError' || /aborted due to timeout/i.test(detail)) {
        detail = `прогрев модели ${name} не завершился за ${Math.round(warmTimeoutMs / 1000)} с: модель не дала короткий ответ на приветствие`;
      }
      trace('host', 'model-warmup-error', { model: name, ms: Date.now() - startedAt, error: detail.slice(0, 300) });
      return { ok: false, error: detail.slice(0, 300) };
    }
  }

  async readSessionHistory(sessionId, limit = 20) {
    const sid = String(sessionId || '').trim();
    if (!sid) return [];
    const maxMessages = Math.max(1, Math.min(100, Number(limit) || 20));
    const messages = [];
    const push = (role, text) => {
      const clean = String(text || '').replace(/\s+/g, ' ').trim();
      if (!clean) return;
      messages.push({ role, text: clean.length > 3000 ? `${clean.slice(0, 2999).trimEnd()}…` : clean });
    };
    try {
      for (const agent of this.ctx.agents.list()) {
        if (agent && agent.id === sid && agent.session && typeof agent.session.deriveMessages === 'function') {
          for (const message of agent.session.deriveMessages() || []) {
            if (message && (message.role === 'user' || message.role === 'assistant')) push(message.role, extractMessageText(message));
          }
          if (messages.length) return messages.slice(-maxMessages);
          break;
        }
      }
    } catch { /* fall through to cold session read */ }
    try {
      const page = await this.ctx.sessionController.events({
        address: { kind: 'session', sessionId: sid },
        maxMessages: Math.min(200, Math.max(20, maxMessages * 4)),
      }, AbortSignal.timeout(5000));
      const records = Array.isArray(page?.records) ? page.records : [];
      for (const record of records) {
        const event = record && record.type === 'event' ? record.event : record;
        if (!event || !event.type) continue;
        if (event.type === 'user/message') push('user', extractMessageText({ content: event.data?.content ?? event.data?.message?.content ?? event.data?.text }));
        else if (event.type === 'assistant/message') push('assistant', extractMessageText(event.data?.message || event.data || {}));
      }
    } catch { /* session history unavailable */ }
    return messages.slice(-maxMessages);
  }

  async readSessionTrajectory(sessionId, limit = 40) {
    const sid = String(sessionId || this.targetSessionId() || '').trim();
    if (!sid) return [];
    const maxEvents = Math.max(1, Math.min(200, Number(limit) || 40));
    const events = [];
    const toolNames = new Map();
    try {
      const page = await this.ctx.sessionController.events({
        address: { kind: 'session', sessionId: sid },
        maxMessages: Math.min(200, Math.max(40, maxEvents * 2)),
      }, AbortSignal.timeout(5000));
      const records = Array.isArray(page?.records) ? page.records : [];
      for (const record of records) {
        const event = record && record.type === 'event' ? record.event : record;
        if (!event || !event.type) continue;
        const data = event.data || {};
        if (event.type === 'user/message') {
          const text = extractMessageText({ content: data.content ?? data.message?.content ?? data.text });
          if (text) events.push({ type: 'user', text: clipText(text, 1500) });
        } else if (event.type === 'assistant/message') {
          const text = extractMessageText(data.message || data);
          if (text) events.push({ type: 'assistant', text: clipText(text, 2000) });
        } else if (event.type === 'tool/call') {
          const name = String(data.name || data.tool || data.toolName || 'tool');
          const callId = String(data.callId || data.id || data.toolCallId || '');
          if (callId) toolNames.set(callId, name);
          const toolArgs = data.arguments !== undefined ? data.arguments : (data.args !== undefined ? data.args : data.input);
          events.push({ type: 'tool_call', name, arguments: clipText(toolArgs, 1200) });
        } else if (event.type === 'tool/result') {
          const callId = String(data.message?.toolCallId || data.callId || data.id || data.toolCallId || '');
          const name = String(data.name || toolNames.get(callId) || 'tool');
          const isError = !!(data.isError || data.error || data.message?.isError);
          if (isError) {
            events.push({ type: 'tool_result', name, ok: false, error: clipText(data.error?.reason || data.error?.code || extractMessageText(data.message || {}) || 'ошибка инструмента', 700) });
          } else {
            const text = extractMessageText(data.message || {}) || (typeof data.result === 'string' ? data.result : (data.result !== undefined ? JSON.stringify(data.result) : ''));
            events.push({ type: 'tool_result', name, ok: true, text: clipText(text, 1600) });
          }
        } else if (event.type === 'turn/start') {
          events.push({ type: 'turn_start' });
        } else if (event.type === 'turn/end') {
          const reason = data.reason || {};
          const kind = String(reason.kind || data.kind || 'completed');
          events.push({ type: 'turn_end', kind, ...(reason.error?.message ? { error: clipText(reason.error.message, 500) } : {}) });
        }
      }
    } catch { /* trajectory unavailable */ }
    return events.slice(-maxEvents);
  }

  async runResearch(question, topic = '') {
    if (['confirmed', 'dispatching', 'running', 'waiting', 'awaiting_review'].includes(this.state.state)) {
      return { ok: false, error: 'Исполнитель занят текущей задачей; изучение сейчас недоступно.' };
    }
    if (this.state.researchActive) {
      return { ok: false, error: 'Исполнитель уже выполняет изучение; дождись его результата.' };
    }
    const executor = await this.resolveExecutorAgent(this.targetSessionId());
    if (!executor) return { ok: false, error: 'Исполнитель не найден: откройте основную сессию DSH.' };
    this.state.executorSessionId = executor.id;
    this.state.executorWorkspace = this.executorWorkspace(executor);
    const base = this.operatorBaseDir();
    const root = this.workspaceDir();
    const baseRel = base && root ? base.slice(root.length).replace(/^[\\/]+/, '').replace(/\\/g, '/') : 'kit/extensions/voice-operator';
    const prompt = [
      'Режим изучения (только чтение, без подтверждения хозяина).',
      `Вопрос хозяина: ${question}`,
      topic ? `Тема артефакта: ${topic}` : '',
      `Найди ответ в проекте, не изменяя файлов проекта. Разрешено писать только в папку базы оператора: ${baseRel}/.`,
      'Обнови index.md базы оператора: это сжатый индекс в активной памяти оператора — короткие вопросы-факты с раскрытыми ответами и ссылками на артефакты. При необходимости создай или обнови файл по теме в той же папке.',
      'В конце ответь кратко: что найдено (факты и источники) и какие файлы базы обновлены.',
    ].filter(Boolean).join('\n');
    this.state.researchActive = true;
    this.touch(true);
    try {
      const scope = this.scopeLabel();
      trace('host', 'research-start', { scope, executor: String(executor.id || '').slice(0, 8), question });
      const done = new Promise((resolveWait) => {
        const timer = setTimeout(() => {
          trace('host', 'research-timeout', { scope, executor: String(executor.id || '').slice(0, 8) });
          this.researchWaiters.delete(executor.id);
          resolveWait({ timeout: true });
        }, Math.max(30000, Number(this.config.operator?.researchTimeoutMs) || 180000));
        this.researchWaiters.set(executor.id, {
          timer,
          resolve: (value) => { clearTimeout(timer); resolveWait(value); },
        });
      });
      try {
        await this.ctx.sessionController.prompt({
          requestId: randomUUID(),
          sessionId: executor.id,
          mode: 'queue',
          content: [{ type: 'text', text: prompt }],
        }, new AbortController().signal);
        trace('host', 'research-prompt-sent', { scope, executor: String(executor.id || '').slice(0, 8) });
      } catch (error) {
        const waiter = this.researchWaiters.get(executor.id);
        if (waiter) { clearTimeout(waiter.timer); this.researchWaiters.delete(executor.id); }
        trace('host', 'research-prompt-error', { scope, error: error instanceof Error ? error.message : String(error) });
        return { ok: false, error: `Не удалось передать вопрос исполнителю: ${error instanceof Error ? error.message : String(error)}` };
      }
      const event = await done;
      trace('host', 'research-waiter-resolved', { scope, executor: String(executor.id || '').slice(0, 8), timeout: !!(event && event.timeout), cancelled: !!(event && event.cancelled), kind: event?.data?.reason?.kind || event?.data?.kind || null });
      if (event && event.cancelled) return { ok: false, error: 'Изучение отменено.' };
      if (event && event.timeout) {
        try { this.ctx.sessionController.cancel({ sessionId: executor.id }); } catch { /* ignore */ }
        return { ok: false, error: 'Исполнитель не ответил вовремя.' };
      }
      const kind = event?.data?.reason?.kind || event?.data?.kind || 'completed';
      if (kind !== 'completed') return { ok: false, error: `Исполнитель не завершил изучение: ${kind}` };
      const recent = await this.readSessionHistory(executor.id, 2);
      const answer = [...recent].reverse().find((item) => item.role === 'assistant')?.text || '';
      const index = this.readOperatorIndex();
      const files = this.listOperatorBaseFiles(base).map((item) => item.path).slice(0, 30);
      return {
        ok: true,
        answer: answer.slice(0, 3000),
        base_dir: baseRel,
        index_updated: !!index,
        index_chars: index.length,
        artifacts: files,
      };
    } finally {
      this.state.researchActive = false;
      this.touch(true);
    }
  }

  resolveOperatorPath(rawPath, { forWrite = false } = {}) {
    let raw = String(rawPath || '').trim();
    if (!raw) throw new Error('Пустой путь');
    if (raw === '~') raw = homedir();
    else if (raw.startsWith('~/') || raw.startsWith('~\\')) raw = join(homedir(), raw.slice(2));
    const base = this.workspaceDir() || this.config.workspace || process.cwd();
    const full = isAbsolute(raw) ? resolve(raw) : resolve(base, raw);
    if (forWrite) {
      const roots = [resolve(base), resolve(join(homedir(), '.dsh'))];
      const allowed = roots.some((root) => full === root || full.startsWith(`${root}${sep}`));
      if (!allowed) throw new Error('Запись разрешена только в workspace сессии или ~/.dsh');
    }
    return full;
  }

  resolveResearchWaiters(event = { cancelled: true }) {
    const waiters = this.researchWaiters || new Map();
    for (const [id, waiter] of [...waiters.entries()]) {
      try { clearTimeout(waiter.timer); } catch { /* ignore */ }
      try { waiter.resolve({ ...event, sessionId: id }); } catch { /* ignore */ }
      waiters.delete(id);
    }
    this.state.researchActive = false;
  }

  async dshStateTool(input = {}) {
    const includeFeed = Math.max(1, Math.min(200, Number(input.include_feed ?? input.feed ?? 30) || 30));
    const rows = await this.sessionCatalog();
    const sessions = rows.slice(0, 60).map((row) => {
      const live = this.liveExecutorInfo(row.sessionId);
      return {
        session_id: row.sessionId,
        title: row.title,
        workspace: row.workspace,
        cwd: row.cwd,
        running: row.running,
        status: this.sessionStatusText(row),
        attention: this.sessionAttentionText(row),
        model: live.model?.ref || '',
        tier: live.tier,
        task_state: row.state?.state || '',
        research_active: !!row.state?.researchActive,
      };
    });
    const liveAgents = [];
    try {
      for (const agent of this.ctx.agents.list()) {
        if (!agent || this.isOperator(agent)) continue;
        const info = this.liveExecutorInfo(agent.id);
        if (liveAgents.some((item) => item.session_id === info.session_id)) continue;
        liveAgents.push({ session_id: info.session_id, title: info.title, workspace: info.workspace, status: info.status, running: info.running, model: info.model?.ref || '', tier: info.tier });
      }
    } catch { /* optional */ }
    const router = await this.routerState();
    return {
      ok: true,
      time: nowIso(),
      ui: {
        active_session_id: this.host?.activeSessionId || null,
        scope_session_id: this.currentSessionId() || null,
        executor_session_id: this.targetSessionId() || null,
      },
      operator: {
        state: this.state.state,
        task_id: this.state.taskId || null,
        research_active: !!this.state.researchActive,
        options: { ...(this.state.options || {}) },
        pending_approval: this.state.pendingApproval ? {
          id: this.state.pendingApproval.id,
          tool: this.state.pendingApproval.toolName || 'tool',
          reason: clipText(this.state.pendingApproval.reason || '', 300),
        } : null,
        pending_question: this.state.pendingQuestion ? {
          id: this.state.pendingQuestion.id,
          question: clipText(this.state.pendingQuestion.questions?.[0]?.question || '', 300),
          options: (this.state.pendingQuestion.questions?.[0]?.options || []).map((item) => String(item?.label ?? item ?? '')),
        } : null,
        last_error: this.state.lastError || null,
        last_summary: this.state.lastSummary || '',
      },
      executor: { ...this.liveExecutorInfo(), feed: (this.executorFeed || []).slice(-includeFeed) },
      sessions,
      live_agents: liveAgents,
      router,
      workspace: { root: this.workspaceDir(), operator_base: this.operatorBaseDir() },
      config_files: {
        profile_patch: join(homedir(), '.dsh', 'profiles', 'desktop', 'cordis.patch.yml'),
        profile_package: join(homedir(), '.dsh', 'profiles', 'desktop', 'package.json'),
        router_models: join(homedir(), '.qwen', 'models.json'),
      },
    };
  }

  async executorFeedTool(input = {}) {
    const sid = String(input.session_id || this.targetSessionId() || '').trim();
    const limit = Math.max(1, Math.min(200, Number(input.limit) || 40));
    const trajectory = sid ? await this.readSessionTrajectory(sid, limit) : [];
    return {
      ok: true,
      session_id: sid,
      live: this.liveExecutorInfo(sid),
      live_events: (this.executorFeed || []).slice(-limit),
      recent_events: trajectory.slice(-limit),
    };
  }

  trackOperatorQueuedWork(sessionId, info = {}) {
    const sid = String(sessionId || '').trim();
    if (!sid) return;
    if (!this.operatorQueueRuns) this.operatorQueueRuns = new Map();
    const existing = this.operatorQueueRuns.get(sid);
    if (!existing) {
      this.operatorQueueRuns.set(sid, {
        id: `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
        sessionId: sid,
        startedAt: nowIso(),
        completions: [],
      });
      trace('host', 'operator-queue-run-start', { scope: this.scopeLabel(), session: sid.replace(/^session-/, '').slice(0, 8), mode: String(info.mode || '') });
    } else {
      trace('host', 'operator-queue-run-extend', { scope: this.scopeLabel(), session: sid.replace(/^session-/, '').slice(0, 8), mode: String(info.mode || '') });
    }
  }

  scheduleOperatorQueueCheck(sessionId = '', delayMs = 700) {
    const sid = String(sessionId || '').trim();
    if (!sid || !this.operatorQueueRuns) return;
    const run = this.operatorQueueRuns.get(sid);
    if (!run) return;
    if (!this.operatorQueueCheckTimers) this.operatorQueueCheckTimers = new Map();
    const previous = this.operatorQueueCheckTimers.get(sid);
    if (previous) clearTimeout(previous);
    const runId = run.id;
    const timer = setTimeout(() => {
      this.operatorQueueCheckTimers.delete(sid);
      void this.checkOperatorQueueDrain(runId);
    }, Math.max(150, Number(delayMs) || 700));
    this.operatorQueueCheckTimers.set(sid, timer);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  async checkOperatorQueueDrain(runId) {
    const run = [...(this.operatorQueueRuns?.values() || [])].find((item) => item.id === runId);
    if (!run) return;
    const sid = run.sessionId;
    let state = null;
    let stateError = '';
    try {
      if (typeof this.ctx.sessionController?.state === 'function') {
        state = await this.ctx.sessionController.state({ sessionId: sid }, AbortSignal.timeout(4000));
      }
    } catch (error) {
      stateError = error instanceof Error ? error.message : String(error);
    }
    const queueLength = Array.isArray(state?.queue) ? state.queue.length : null;
    const running = !!state?.running;
    trace('host', 'operator-queue-drain-check', {
      scope: this.scopeLabel(),
      session: sid.replace(/^session-/, '').slice(0, 8),
      running,
      queue: queueLength,
      buffered: run.completions.length,
      ...(stateError ? { error: stateError.slice(0, 200) } : {}),
    });
    if (running || (queueLength !== null && queueLength > 0)) {
      // Ещё есть активный ход или ожидающие сообщения: молчим и ждём
      // следующего turn/end; если очередь стоит без активного хода, перепроверим.
      if (!running && queueLength !== null && queueLength > 0) this.scheduleOperatorQueueCheck(sid, 1200);
      return;
    }
    if (!state && stateError) {
      // Не удалось прочитать состояние — делаем ещё одну отложенную проверку.
      if ((run.stateRetries = (run.stateRetries || 0) + 1) < 3) {
        this.scheduleOperatorQueueCheck(sid, 1200);
        return;
      }
    }
    const current = this.operatorQueueRuns.get(sid);
    if (!current || current.id !== run.id) return;
    this.operatorQueueRuns.delete(sid);
    this.executorTurnAssistantText = '';
    const completions = run.completions.filter((item) => String(item?.text || '').trim());
    if (!completions.length) {
      trace('host', 'operator-queue-drained-empty', { scope: this.scopeLabel(), session: sid.replace(/^session-/, '').slice(0, 8) });
      return;
    }
    const combined = completions
      .map((item, index) => `Завершение ${index + 1}:\n${String(item.text).trim()}`)
      .join('\n\n')
      .slice(0, 12000);
    trace('host', 'operator-queue-drained', {
      scope: this.scopeLabel(),
      session: sid.replace(/^session-/, '').slice(0, 8),
      completions: completions.length,
      chars: combined.length,
    });
    this.queueExecutorResult('queue', { answer: combined, count: completions.length });
  }

  async executorPromptTool(input = {}) {
    const text = String(input.text || input.message || input.prompt || '').trim();
    if (!text) return { ok: false, error: 'Нужно непустое поле text — что передать исполнителю.' };
    const sid = String(input.session_id || this.targetSessionId() || '').trim();
    if (!sid) return { ok: false, error: 'Не указана сессия исполнителя.' };
    const mode = String(input.mode || 'queue').trim().toLowerCase() === 'steer' ? 'steer' : 'queue';
    const agent = await this.resolveExecutorAgent(sid).catch(() => null);
    if (!agent) return { ok: false, error: 'Сессия исполнителя не найдена: ' + sid };
    try {
      await this.ctx.sessionController.prompt({
        requestId: randomUUID(),
        sessionId: sid,
        mode,
        content: [{ type: 'text', text }],
      }, new AbortController().signal);
    } catch (error) {
      return { ok: false, error: 'Не удалось отправить сообщение исполнителю: ' + (error instanceof Error ? error.message : String(error)) };
    }
    this.trackOperatorQueuedWork(sid, { mode });
    this.addOperatorAction('executor', `Сообщение исполнителю${mode === 'steer' ? ' (steer)' : ''}: ${clipText(text, 140)}`);
    this.logEvent('executor_prompt_sent', { session_id: sid, mode, text_len: text.length }, 'operator');
    this.touch(true);
    return { ok: true, session_id: sid, mode, accepted: true, executor: this.liveExecutorInfo(sid) };
  }

  isQueueRemovalConfirmed() {
    const s = String(this.lastOwnerUtterance || '')
      .toLowerCase()
      .replace(/ё/g, 'е')
      .replace(/[.,!?…;:«»"'`—–-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!s || s.length > 80) return false;
    if (/(?:^|\s)не(?:\s|$)/.test(s)) return false;
    const exact = new Set([
      'да', 'ага', 'угу', 'ок', 'окей', 'хорошо', 'подтверждаю', 'подтверждаю удаление',
      'да подтверждаю', 'да удаляй', 'да удали', 'удали', 'удаляй', 'согласен', 'согласна', 'верно',
    ]);
    if (exact.has(s)) return true;
    return /(?:^|\s)(?:подтверждаю|удаляй|удали|удалить)(?:\s|$)/.test(s) && s.length <= 60;
  }

  async executorQueueTool(input = {}) {
    const sid = String(input.session_id || this.targetSessionId() || '').trim();
    if (!sid) return { ok: false, error: 'Не указана сессия исполнителя.' };
    const action = String(input.action || input.kind || 'list').trim().toLowerCase();
    if (typeof this.ctx.sessionController?.state !== 'function' || typeof this.ctx.sessionController?.updateQueue !== 'function') {
      return { ok: false, error: 'Управление очередью исполнителя недоступно в этой версии DSH.' };
    }
    let state;
    try {
      state = await this.ctx.sessionController.state({ sessionId: sid }, AbortSignal.timeout(4000));
    } catch (error) {
      return { ok: false, error: 'Не удалось прочитать очередь исполнителя: ' + (error instanceof Error ? error.message : String(error)) };
    }
    const queue = (Array.isArray(state?.queue) ? state.queue : []).map((item, index) => {
      const text = extractMessageText({ content: item?.content });
      return {
        index: index + 1,
        item_id: String(item?.id || ''),
        placement: String(item?.placement || 'queued'),
        rpc_id: String(item?.rpcId || ''),
        text,
        can_steer: String(item?.placement || '') === 'queued' && !!state?.running,
      };
    }).filter((item) => item.item_id);
    const queueView = () => queue.map((item) => ({
      index: item.index,
      item_id: item.item_id,
      placement: item.placement,
      text: item.text.slice(0, 600),
      can_steer: item.can_steer,
    }));
    if (['list', 'status', ''].includes(action)) {
      return { ok: true, action: 'list', session_id: sid, running: !!state?.running, active: !!state?.active, queue: queueView() };
    }
    const wantedId = String(input.item_id || input.id || '').trim();
    const index = Math.max(0, Math.floor(Number(input.index) || 0));
    let target = wantedId ? queue.find((item) => item.item_id === wantedId) : null;
    if (!target && !wantedId && index > 0) target = queue.find((item) => item.index === index) || null;
    if (!target && !wantedId && !index) {
      const candidates = queue.filter((item) => action === 'steer' ? item.placement === 'queued' : true);
      if (candidates.length === 1) target = candidates[0];
    }
    if (!target) {
      return {
        ok: false,
        error: queue.length
          ? 'Не поняла, к какому ожидающему сообщению относится действие: укажи item_id из списка.'
          : 'В очереди исполнителя нет ожидающих сообщений.',
        session_id: sid,
        queue: queueView(),
      };
    }
    const text = String(input.text || input.content || input.suffix || '').trim();
    let queueAction = null;
    let resultText = target.text;
    if (['append', 'extend', 'add', 'дополнить', 'дописать'].includes(action)) {
      if (!text) return { ok: false, error: 'Нужно непустое поле text — что дописать к ожидающему сообщению.' };
      resultText = target.text ? `${target.text} ${text}` : text;
      queueAction = { kind: 'edit', content: [{ type: 'text', text: resultText }] };
    } else if (['edit', 'replace', 'set', 'изменить'].includes(action)) {
      if (!text) return { ok: false, error: 'Нужно непустое поле text — новый текст ожидающего сообщения.' };
      resultText = text;
      queueAction = { kind: 'edit', content: [{ type: 'text', text: resultText }] };
    } else if (['remove', 'delete', 'cancel', 'удалить'].includes(action)) {
      const confirmed = input.confirm === true || input.confirmed === true || ['true', 'yes', 'да', 'подтверждаю'].includes(String(input.confirm ?? '').trim().toLowerCase());
      const pending = this.pendingQueueRemoval;
      const pendingMatches = !!(pending && pending.sessionId === sid && pending.itemId === target.item_id);
      if (!confirmed || !pendingMatches) {
        this.pendingQueueRemoval = { sessionId: sid, itemId: target.item_id, text: target.text, createdAt: Date.now() };
        trace('host', 'executor-queue-remove-confirmation-required', {
          scope: this.scopeLabel(), session: sid.replace(/^session-/, '').slice(0, 8), item: target.item_id, chars: target.text.length,
        });
        return {
          ok: true,
          confirmation_required: true,
          action: 'remove',
          session_id: sid,
          item_id: target.item_id,
          placement: target.placement,
          text: target.text.slice(0, 600),
          message: 'Удаление не выполнено: сначала переспроси хозяина и покажи текст сообщения. После явного «да/подтверждаю/удаляй» вызови executor_queue action=remove ещё раз с confirm=true.',
        };
      }
      if (!this.isQueueRemovalConfirmed()) {
        return {
          ok: false,
          error: 'Удаление не выполнено: нет явного подтверждения хозяина в последней реплике. Переспроси хозяина и дождись ответа.',
          confirmation_required: true,
          session_id: sid,
          item_id: target.item_id,
        };
      }
      queueAction = { kind: 'remove' };
      this.pendingQueueRemoval = null;
      trace('host', 'executor-queue-remove-confirmed', {
        scope: this.scopeLabel(), session: sid.replace(/^session-/, '').slice(0, 8), item: target.item_id,
      });
    } else if (['steer', 'force', 'push', 'форсить'].includes(action)) {
      queueAction = { kind: 'steer' };
    } else {
      return { ok: false, error: `Неизвестное действие очереди исполнителя: ${action}. Доступно: list, append, edit, remove, steer.` };
    }
    try {
      await this.ctx.sessionController.updateQueue({ sessionId: sid, itemId: target.item_id, action: queueAction });
    } catch (error) {
      return { ok: false, error: 'Не удалось изменить очередь исполнителя: ' + (error instanceof Error ? error.message : String(error)) };
    }
    const normalized = ['append', 'extend', 'add', 'дополнить', 'дописать'].includes(action) ? 'append'
      : ['edit', 'replace', 'set', 'изменить'].includes(action) ? 'edit'
        : ['remove', 'delete', 'cancel', 'удалить'].includes(action) ? 'remove' : 'steer';
    const actionLabel = normalized === 'append' ? 'дополнено'
      : normalized === 'edit' ? 'изменено'
        : normalized === 'remove' ? 'удалено' : 'форсировано в текущий ход';
    this.addOperatorAction('executor', `Очередь исполнителя: ${actionLabel} — ${clipText(resultText || target.text, 140)}`);
    this.logEvent('executor_queue_updated', {
      session_id: sid, item_id: target.item_id, action: normalized, text_len: String(resultText || target.text || '').length,
    }, 'operator');
    this.touch(true);
    if (normalized === 'remove' || normalized === 'steer') this.scheduleOperatorQueueCheck(sid, 500);
    trace('host', 'executor-queue-action', { scope: this.scopeLabel(), session: sid.replace(/^session-/, '').slice(0, 8), item: target.item_id, action: normalized });
    return {
      ok: true,
      session_id: sid,
      action: normalized,
      item_id: target.item_id,
      placement: target.placement,
      forced: normalized === 'steer',
      ...(normalized === 'remove' ? {} : { text: String(resultText || target.text || '').slice(0, 1200) }),
    };
  }

  async cancelExecutorTool(input = {}) {
    const sid = String(input.session_id || this.targetSessionId() || '').trim();
    if (!sid) return { ok: false, error: 'Не указана сессия исполнителя.' };
    let cancelError = '';
    try {
      this.ctx.sessionController.cancel({ sessionId: sid });
    } catch (error) {
      cancelError = error instanceof Error ? error.message : String(error);
    }
    const hadResearch = !!this.state.researchActive || !!(this.researchWaiters && this.researchWaiters.size);
    if (hadResearch) {
      this.resolveResearchWaiters({ cancelled: true, sessionId: sid });
      this.state.lastError = null;
    }
    if (ACTIVE_TASK_STATES.has(this.state.state) || ['confirmed', 'dispatching', 'running', 'waiting', 'awaiting_review'].includes(this.state.state)) {
      this.state.state = 'cancelled';
      this.state.cancelRequested = false;
    }
    this.addOperatorAction('cancel', 'Ход исполнителя прерван оператором');
    this.logEvent('executor_cancelled', { session_id: sid, error: cancelError || null }, 'operator');
    this.touch(true);
    return {
      ok: true,
      session_id: sid,
      cancelled: true,
      ...(cancelError && !hadResearch ? { warning: cancelError } : {}),
      state: this.state.state,
      executor: this.liveExecutorInfo(sid),
    };
  }

  async modelControlTool(input = {}) {
    const action = String(input.action || 'list').trim().toLowerCase();
    const router = await this.routerState();
    if (['list', 'status', ''].includes(action)) {
      return {
        ok: true,
        action: 'list',
        operator_model: this.state.options.operatorModel || this.config.operator?.model || '',
        executor: this.liveExecutorInfo(),
        router,
      };
    }
    const rawModel = String(input.model || '').trim();
    if (['set_executor', 'executor', 'set_executor_model'].includes(action)) {
      let provider = String(input.provider || '').trim();
      let model = rawModel;
      if (!provider && rawModel.includes('/')) {
        const ref = parseModelRef(rawModel);
        if (ref) { provider = ref.provider; model = ref.model; }
      }
      if (!model) return { ok: false, error: 'Нужно поле model.' };
      const executor = await this.resolveExecutorAgent(this.targetSessionId()).catch(() => null);
      if (!executor) return { ok: false, error: 'Исполнитель не найден.' };
      if (!provider) {
        const current = this.executorSelection(executor);
        provider = current.provider || '';
      }
      if (!provider) return { ok: false, error: 'Нужно поле provider (или model в формате provider/model).' };
      const effort = String(input.reasoning_effort || input.effort || '').trim();
      try {
        if (typeof this.ctx.sessionController.selectModel === 'function') {
          await this.ctx.sessionController.selectModel({ sessionId: executor.id, provider, model, ...(effort ? { reasoningEffort: effort } : {}) });
        } else {
          await this.applyModelToExecutor(executor, provider, model, effort);
        }
      } catch (error) {
        return { ok: false, error: 'Не удалось выбрать модель исполнителя: ' + (error instanceof Error ? error.message : String(error)) };
      }
      const ref = `${provider}/${model}`;
      const tier = tierForModel(this.config, provider, model);
      this.state.requestedModel = ref;
      this.state.appliedModel = ref;
      this.state.requestedEffort = effort;
      this.state.accessTier = tier;
      this.addOperatorAction('model', `Модель исполнителя: ${ref}${effort ? ` (${effort})` : ''} · ${tier}`);
      this.logEvent('executor_model_changed', { provider, model, effort }, 'operator');
      this.touch(true);
      return { ok: true, action: 'set_executor', executor: this.liveExecutorInfo(), model: { provider, model, reasoning_effort: effort, ref }, tier };
    }
    if (['set_operator', 'operator', 'set_operator_model'].includes(action)) {
      if (!rawModel) return { ok: false, error: 'Нужно поле model.' };
      if (this.host && typeof this.host.loadModel === 'function') {
        const result = await this.host.loadModel(rawModel);
        if (!result || result.ok === false) {
          return { ok: false, error: (result && result.error) || 'Не удалось загрузить модель оператора.', load: result && result.load };
        }
        return { ok: true, action: 'set_operator', model: rawModel, loaded: !!result.loaded, allLoaded: !!result.allLoaded, load: result.load };
      }
      const previous = this.state.options?.operatorModel || '';
      await this.updateOptions({ operatorModel: rawModel });
      return { ok: true, action: 'set_operator', model: rawModel, previous, operator_model: this.state.options.operatorModel };
    }
    return { ok: false, error: `Неизвестное действие model_control: ${action}. Доступно: list, set_executor, set_operator.` };
  }

  async renameSessionTool(input = {}) {
    const sid = String(input.session_id || this.currentSessionId() || this.targetSessionId() || '').trim();
    const rawTitle = String(input.title || input.name || '').trim();
    if (!sid) return { ok: false, error: 'Не указана сессия.' };
    if (!rawTitle) return { ok: false, error: 'Нужно непустое поле title.' };
    const title = shortSessionTitle(rawTitle);
    try {
      const result = await this.ctx.sessionController.rename({ sessionId: sid, title });
      trace('host', 'session-title-moderated', {
        session: sid.replace(/^session-/, '').slice(0, 8), title, source: 'rename-tool',
      });
      this.addOperatorAction('session', `Сессия переименована: ${title}`);
      this.logEvent('session_renamed', { session_id: sid, title }, 'operator');
      this.touch(true);
      return { ok: true, session_id: sid, title, ...result };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  toolReadFile(input = {}) {
    try {
      const full = this.resolveOperatorPath(input.path);
      const stat = statSync(full);
      if (stat.isDirectory()) return { ok: false, error: 'Это каталог; используй list_files.' };
      const maxChars = Math.max(1000, Math.min(200000, Number(input.max_chars) || 20000));
      const offset = Math.max(0, Math.floor(Number(input.offset) || 0));
      const text = readFileSync(full, 'utf8').replace(/^\uFEFF/, '');
      const content = text.slice(offset, offset + maxChars);
      return { ok: true, path: full, size: stat.size, total_chars: text.length, offset, content, truncated: offset + content.length < text.length };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  toolListFiles(input = {}) {
    try {
      const full = this.resolveOperatorPath(input.path || '.');
      const limit = Math.max(1, Math.min(1000, Number(input.limit) || 200));
      const recursive = !!input.recursive;
      const entries = [];
      const skip = new Set(['.git', 'node_modules', '__pycache__']);
      const statEntry = (p, isDir) => {
        let stat = null;
        try { stat = statSync(p); } catch { /* ignore */ }
        return { path: p, type: isDir ? 'dir' : 'file', size: stat ? stat.size : null, modified: stat ? stat.mtime.toISOString() : null };
      };
      const walk = (dir, depth) => {
        if (entries.length >= limit || depth > 4) return;
        let list;
        try { list = readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const ent of list) {
          if (entries.length >= limit) break;
          if (skip.has(ent.name)) continue;
          const p = join(dir, ent.name);
          entries.push(statEntry(p, ent.isDirectory()));
          if (recursive && ent.isDirectory()) walk(p, depth + 1);
        }
      };
      if (recursive) {
        walk(full, 0);
      } else {
        const list = readdirSync(full, { withFileTypes: true }).slice(0, limit);
        for (const ent of list) entries.push(statEntry(join(full, ent.name), ent.isDirectory()));
      }
      return { ok: true, path: full, count: entries.length, entries };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async toolSearchFiles(input = {}) {
    try {
      const query = String(input.query || '').trim();
      if (!query) return { ok: false, error: 'Нужно непустое поле query.' };
      const root = this.resolveOperatorPath(input.path || '.');
      const limit = Math.max(1, Math.min(500, Number(input.limit) || 100));
      const needle = query.toLowerCase();
      const hits = [];
      const skip = new Set(['.git', 'node_modules', 'dist', 'build', '.next', '.cache', '__pycache__', '.venv', 'venv', 'target', 'coverage']);
      const binaryExt = /\.(?:png|jpe?g|gif|webp|bmp|ico|pdf|zip|7z|rar|gz|tar|exe|dll|so|dylib|bin|mp3|mp4|wav|ogg|webm|woff2?|ttf|otf|sqlite|db|zst|asar)$/i;
      const queue = [{ dir: root, depth: 0 }];
      let visitedDirs = 0;
      let visitedFiles = 0;
      let truncated = false;
      const maxDirs = Math.max(50, Math.min(6000, Number(input.max_dirs) || 2500));
      const maxFiles = Math.max(50, Math.min(20000, Number(input.max_files) || 6000));
      while (queue.length && hits.length < limit) {
        const { dir, depth } = queue.shift();
        if (visitedDirs >= maxDirs || visitedFiles >= maxFiles) { truncated = true; break; }
        visitedDirs += 1;
        let list;
        try { list = await readdirAsync(dir, { withFileTypes: true }); } catch { continue; }
        for (const ent of list) {
          if (hits.length >= limit) break;
          if (ent.isDirectory()) {
            if (depth < 6 && !skip.has(ent.name)) queue.push({ dir: join(dir, ent.name), depth: depth + 1 });
            continue;
          }
          if (!ent.isFile()) continue;
          const full = join(dir, ent.name);
          const relPath = relative(root, full).replace(/\\/g, '/');
          if (relPath.toLowerCase().includes(needle)) {
            hits.push({ path: relPath, line: 0, text: relPath, match: 'path' });
            if (hits.length >= limit) break;
          }
          if (visitedFiles >= maxFiles) { truncated = true; break; }
          if (binaryExt.test(ent.name)) continue;
          visitedFiles += 1;
          let stat;
          try { stat = await statAsync(full); } catch { continue; }
          if (!stat.isFile() || stat.size > 1024 * 1024) continue;
          let text;
          try { text = await readFileAsync(full, 'utf8'); } catch { continue; }
          if (text.includes('\0')) continue;
          const lines = text.split(/\r?\n/);
          for (let i = 0; i < lines.length; i += 1) {
            if (lines[i].toLowerCase().includes(needle)) {
              hits.push({ path: relPath, line: i + 1, text: clipText(lines[i], 500), match: 'content' });
              if (hits.length >= limit) break;
            }
          }
        }
      }
      if (queue.length) truncated = true;
      return { ok: true, path: root, query, count: hits.length, hits, truncated, visited_dirs: visitedDirs, visited_files: visitedFiles };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  toolWriteFile(input = {}) {
    try {
      const full = this.resolveOperatorPath(input.path, { forWrite: true });
      const content = String(input.content ?? '');
      const append = !!input.append;
      mkdirSync(dirname(full), { recursive: true });
      if (append) appendFileSync(full, content, 'utf8');
      else writeFileSync(full, content, 'utf8');
      const stat = statSync(full);
      this.addOperatorAction('write', `Файл записан: ${full}`);
      this.logEvent('file_written', { path: full, append, bytes: stat.size }, 'operator');
      this.touch(true);
      return { ok: true, path: full, bytes: stat.size, appended: append };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async dshPendingRequests() {
    const localApprovals = this.state.pendingApproval ? [this.state.pendingApproval] : [];
    const localQuestions = this.state.pendingQuestion ? [this.state.pendingQuestion] : [];
    if (localApprovals.length || localQuestions.length || this.config.voice?.enabled === false) {
      const result = { approvals: localApprovals, questions: localQuestions };
      this.pendingBridgeCache = result;
      return result;
    }
    const bus = String(process.env.DSH_TELEGRAM_BUS_URL || 'http://127.0.0.1:8082').replace(/\/+$/, '');
    const response = await fetch(`${bus}/pending-requests`, { signal: AbortSignal.timeout(4000) });
    if (!response.ok) throw new Error(`шина DSH вернула HTTP ${response.status}; перезапустите DSH, чтобы включить /pending-requests`);
    const body = await response.json();
    if (!body || body.ok !== true) throw new Error(body?.error || 'шина DSH не вернула список запросов');
    const result = { approvals: Array.isArray(body.approvals) ? body.approvals : [], questions: Array.isArray(body.questions) ? body.questions : [] };
    this.pendingBridgeCache = result;
    return result;
  }

  async executeOperatorTool(name, args = {}) {
    const toolName = String(name || '').trim();
    const input = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
    const asArray = (value) => {
      if (Array.isArray(value)) return value.map((item) => String(item ?? '').trim()).filter(Boolean);
      if (typeof value === 'string' && value.trim()) return [value.trim()];
      return [];
    };
    try {
      if (toolName === 'write_file') {
        return {
          ok: false,
          error: 'Оператор не меняет файлы напрямую. Передай задачу исполнителю: вызови propose_task с целью, результатом, ограничениями и проверкой, а после подтверждения владельца — start_task.',
        };
      }
      const ownerText = String(this.lastOwnerUtterance || '');
      if (toolName === 'create_session' && !/(?:созда(?:й|ть|йте)|нов(?:ая|ую|ый|ое)\s+(?:сесси|чат)|открой\s+нову)/i.test(ownerText)) {
        return { ok: false, error: 'Владелец не просил создавать новую сессию. Не создавай её без прямой просьбы.' };
      }
      if (toolName === 'rename_session' && !/(?:переимен|назови|название|заголовок)/i.test(ownerText)) {
        return { ok: false, error: 'Владелец не просил переименовывать сессию. Оставь её название без изменений.' };
      }
      if ((toolName === 'cancel_task' || toolName === 'cancel_executor') && !/(?:отмен|отстан|останов|прекрат|стоп|хватит|отбой|не нужно)/i.test(ownerText)) {
        return { ok: false, error: 'Владелец не просил отмену или остановку. Не отменяй текущую работу без его прямого указания.' };
      }
      if (toolName === 'resolve_approval' && !/(?:разреш|одобр|подтвержд|соглас|отклон|отказ|запрет|отмен|^\s*да(?:[,.!\s]|$)|давай|можно)/i.test(ownerText)) {
        return { ok: false, error: 'Владелец ещё не дал ясного решения по этому подтверждению. Передай ему суть запроса и дождись ответа.' };
      }
      if (toolName === 'operator_base') {
        return this.readOperatorBaseArtifact(input);
      }
      if (toolName === 'dsh_state') return await this.dshStateTool(input);
      if (toolName === 'dsh_pending_requests') {
        try {
          const pending = await this.dshPendingRequests();
          return { ok: true, ...pending, note: pending.approvals.length + pending.questions.length ? 'Передай хозяину суть запроса и спроси решение; после его слов вызови dsh_resolve_approval или dsh_answer_question.' : 'Сейчас ожидающих подтверждений и вопросов DSH нет.' };
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
      }
      if (toolName === 'dsh_resolve_approval') {
        const id = String(input.request_id || input.id || '').trim();
        const decision = String(input.decision || '').trim();
        if (!id) return { ok: false, error: 'Нужен request_id из dsh_pending_requests.' };
        if (!['allowed-once', 'rejected', 'cancelled'].includes(decision)) return { ok: false, error: 'decision должен быть allowed-once, rejected или cancelled.' };
        if (this.state.pendingApproval && String(this.state.pendingApproval.id) === id) {
          this.resolveApprovalDecision(id, decision, 'решение оператора');
          return { ok: true, id, decision, local: true, message: 'Решение передано локальному исполнителю.' };
        }
        if (this.config.voice?.enabled === false) return { ok: false, error: 'Такого запроса нет в изолированном контуре.' };
        const bus = String(process.env.DSH_TELEGRAM_BUS_URL || 'http://127.0.0.1:8082').replace(/\/+$/, '');
        try {
          const response = await fetch(`${bus}/approval`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(5000), body: JSON.stringify({ id, outcome: decision }) });
          const body = await response.json().catch(() => ({}));
          if (!response.ok || !body.ok) return { ok: false, error: body.error || `HTTP ${response.status}` };
          this.pendingBridgeCache = null;
          this.logEvent('dsh_approval_resolved', { id, decision, via: 'operator' }, 'operator');
          this.addOperatorAction('confirm', decision === 'allowed-once' ? 'Оператор разрешил запрос DSH' : decision === 'rejected' ? 'Оператор отклонил запрос DSH' : 'Оператор отменил запрос DSH');
          this.touch(true);
          return { ok: true, id, decision, message: decision === 'allowed-once' ? 'Разрешение передано в DSH.' : decision === 'rejected' ? 'Отказ передан в DSH.' : 'Отмена передана в DSH.' };
        } catch (error) {
          return { ok: false, error: `Не удалось передать решение в DSH: ${error instanceof Error ? error.message : String(error)}` };
        }
      }
      if (toolName === 'dsh_answer_question') {
        const id = String(input.request_id || input.id || '').trim();
        if (!id) return { ok: false, error: 'Нужен request_id из dsh_pending_requests.' };
        if (this.state.pendingQuestion && String(this.state.pendingQuestion.id) === id) {
          const questions = Array.isArray(this.state.pendingQuestion.questions) ? this.state.pendingQuestion.questions : [];
          const target = questions.find((q) => String(q.id) === String(input.question_id || '')) || questions[0];
          if (!target) return { ok: false, error: 'В запросе нет вопросов.' };
          const rawSelected = Array.isArray(input.selected) ? input.selected : (input.selected ? [input.selected] : []);
          const options = Array.isArray(target.options) ? target.options.map((option) => String(option.label || '')) : [];
          const norm = (value) => String(value || '').trim().toLowerCase().replace(/ё/g, 'е');
          const selected = [];
          for (const raw of rawSelected) {
            const wanted = norm(raw);
            const matched = options.find((label) => norm(label) === wanted) || options.find((label) => wanted && norm(label).includes(wanted));
            if (matched && !selected.includes(matched)) selected.push(matched);
          }
          const custom = String(input.custom || '').trim();
          if (rawSelected.length && !selected.length) return { ok: false, error: `Такого варианта нет. Доступные варианты: ${options.join('; ') || '(нет)'}` };
          if (!selected.length && !custom) return { ok: false, error: `Нужно выбрать вариант (${options.join('; ') || 'нет вариантов'}) или дать свободный ответ custom.` };
          const answers = questions.map((q) => q === target ? { id: String(q.id || 'answer'), selected, ...(custom ? { custom } : {}) } : { id: String(q.id || 'answer'), selected: [] });
          this.resolveQuestionAnswer(id, { answers }, 'решение оператора');
          return { ok: true, id, answers, local: true };
        }
        if (this.config.voice?.enabled === false) return { ok: false, error: 'Такого вопроса нет в изолированном контуре.' };
        const bus = String(process.env.DSH_TELEGRAM_BUS_URL || 'http://127.0.0.1:8082').replace(/\/+$/, '');
        try {
          const pending = await this.dshPendingRequests();
          const request = pending.questions.find((item) => String(item.id) === id);
          if (!request) return { ok: false, error: 'Вопрос уже закрыт или не найден. Вызови dsh_pending_requests ещё раз.' };
          const questions = Array.isArray(request.questions) ? request.questions : [];
          const target = questions.find((q) => String(q.id) === String(input.question_id || '')) || questions[0];
          if (!target) return { ok: false, error: 'В запросе нет вопросов.' };
          const rawSelected = Array.isArray(input.selected) ? input.selected : (input.selected ? [input.selected] : []);
          const options = Array.isArray(target.options) ? target.options.map((option) => String(option.label || '')) : [];
          const norm = (value) => String(value || '').trim().toLowerCase().replace(/ё/g, 'е');
          const selected = [];
          for (const raw of rawSelected) {
            const wanted = norm(raw);
            const matched = options.find((label) => norm(label) === wanted) || options.find((label) => wanted && norm(label).includes(wanted));
            if (matched && !selected.includes(matched)) selected.push(matched);
          }
          const custom = String(input.custom || '').trim();
          if (rawSelected.length && !selected.length) return { ok: false, error: `Такого варианта нет. Доступные варианты: ${options.join('; ') || '(нет)'}.` };
          if (!selected.length && !custom) return { ok: false, error: `Нужно выбрать вариант (${options.join('; ') || 'нет вариантов'}) или дать свободный ответ custom.` };
          const answers = questions.map((q) => q === target ? { id: String(q.id || 'answer'), selected, ...(custom ? { custom } : {}) } : { id: String(q.id || 'answer'), selected: [] });
          const response = await fetch(`${bus}/question-answer`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(8000), body: JSON.stringify({ id, answers }) });
          const body = await response.json().catch(() => ({}));
          if (!response.ok || !body.ok) return { ok: false, error: body.error === 'unknown or expired question id' ? 'Вопрос уже закрыт или истёк.' : (body.error || `HTTP ${response.status}`) };
          this.pendingBridgeCache = null;
          this.logEvent('dsh_question_answered', { id, selected, hasCustom: !!custom, via: 'operator' }, 'operator');
          this.addOperatorAction('confirm', 'Оператор ответил на вопрос DSH');
          this.touch(true);
          return { ok: true, id, answers };
        } catch (error) {
          return { ok: false, error: `Не удалось ответить в DSH: ${error instanceof Error ? error.message : String(error)}` };
        }
      }
      if (toolName === 'executor_feed') return await this.executorFeedTool(input);
      if (toolName === 'executor_prompt') return await this.executorPromptTool(input);
      if (toolName === 'executor_queue') return await this.executorQueueTool(input);
      if (toolName === 'cancel_executor') return await this.cancelExecutorTool(input);
      if (toolName === 'model_control') return await this.modelControlTool(input);
      if (toolName === 'rename_session') return await this.renameSessionTool(input);
      if (toolName === 'read_file') return this.toolReadFile(input);
      if (toolName === 'list_files') return this.toolListFiles(input);
      if (toolName === 'search_files') return this.toolSearchFiles(input);
      if (toolName === 'write_file') return this.toolWriteFile(input);
      if (toolName === 'operator_hud') {
        const action = String(input.action || '').trim().toLowerCase();
        const map = { collapse: 'collapse_operator_hud', expand: 'expand_operator_hud', hide: 'hide_operator_hud', show: 'show_operator_hud' };
        if (!map[action]) return { ok: false, error: 'action должен быть collapse, expand, hide или show' };
        this.voiceUiAction(map[action], JSON.stringify({ source: 'operator' }));
        this.touch(true);
        return { ok: true, action, applied: true };
      }
      if (toolName === 'request_dsh_restart') {
        if (!/(?:перезапус|рестарт|перезагруз|restart)/i.test(String(this.lastOwnerUtterance || ''))) {
          return {
            ok: false,
            error: 'Владелец сейчас не просил перезапускать DSH. Не создавай заявку: ответь на его последнюю просьбу через reply.',
          };
        }
        // Restart requests must stay in the same state directory as this
        // runtime. A hard-coded ~/.dsh path escaped an isolated evaluation
        // sandbox and asked the live supervisor to restart the desktop host.
        const dir = this.stateDir();
        mkdirSync(dir, { recursive: true });
        const file = join(dir, 'restart-request.json');
        let existing = null;
        try { existing = JSON.parse(readFileSync(file, 'utf8')); } catch { existing = null; }
        // Ожидающая заявка не истекает по времени: повторный запрос
        // присоединяется к ней, пока она pending/running.
        if (existing && ['pending', 'running'].includes(existing.status)) {
          const callerSession = String(input.session_id || this.currentSessionId() || '');
          const followers = Array.isArray(existing.additionalSessionIds) ? existing.additionalSessionIds.map(String) : [];
          if (callerSession && callerSession !== String(existing.sessionId || '') && !followers.includes(callerSession)) {
            const next = { ...existing, additionalSessionIds: [...followers, callerSession], lastQueuedAt: new Date().toISOString() };
            const tmp = `${file}.tmp-${process.pid}`;
            writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8');
            renameSync(tmp, file);
            try {
              const followerFile = join(dir, 'restart-followers.json');
              const fTmp = `${followerFile}.tmp-${process.pid}`;
              writeFileSync(fTmp, JSON.stringify({ requestId: String(next.id || ''), sessionIds: next.additionalSessionIds, updatedAt: new Date().toISOString() }, null, 2) + '\n', 'utf8');
              renameSync(fTmp, followerFile);
            } catch { /* request file still carries the list */ }
            trace('host', 'restart-follower-queued', { id: next.id, sessionId: callerSession, position: followers.length + 1 });
            return { ok: true, queued: true, queued_after: next.id || null, id: next.id || null, position: followers.length + 1, note: 'Сессия добавлена в очередь: откроется и получит сообщение после завершения общего перезапуска.' };
          }
          return { ok: true, already_requested: true, id: existing.id || null, status: existing.status };
        }
        const request = {
          id: randomUUID(), status: 'pending', requestedAt: new Date().toISOString(),
          sessionId: String(input.session_id || this.currentSessionId() || ''), reason: String(input.reason || '').slice(0, 300),
          requestedBy: 'operator', idleQuietSec: 300, idleTimeoutSec: 0,
        };
        try { rmSync(join(dir, 'restart-followers.json'), { force: true }); } catch { /* stale follower queue */ }
        const tmp = `${file}.tmp-${process.pid}`;
        writeFileSync(tmp, JSON.stringify(request, null, 2) + '\n', 'utf8');
        renameSync(tmp, file);
        trace('host', 'restart-request-created', { id: request.id, sessionId: request.sessionId });
        return { ok: true, queued: true, id: request.id, note: 'Заявка принята; внешний супервизор выполнит перезапуск после подтверждённого бездействия.' };
      }
      if (toolName === 'edit_brief') {
        const feedback = String(input.feedback || input.text || '').trim();
        if (!feedback) return { ok: false, error: 'Нужно непустое замечание feedback к брифу.' };
        const draft = this.state.draft;
        if (!draft || !['awaiting_owner_confirm', 'confirmed'].includes(this.state.state)) {
          return { ok: false, error: 'Сейчас нет предложенного брифа, который можно отредактировать.' };
        }
        const base = String(draft.ownerRequest || draft.briefText || '').trim();
        const combined = `${base}\n\nУТОЧНЕНИЕ ХОЗЯИНА (${nowIso()}):\n${feedback}`;
        const updated = await this.updateDraft(combined);
        return {
          ok: true, edited: true, state: updated.state, task_id: updated.taskId,
          draft_version: updated.draftVersion, brief_sha256: updated.draft?.hash || '',
          awaiting_owner_confirmation: updated.state === 'awaiting_owner_confirm',
          note: 'Бриф обновлён без отмены; подтверждение прежней версии сброшено.',
        };
      }
      if (toolName === 'research') {
        const question = String(input.question || input.query || input.goal || '').trim();
        if (!question) return { ok: false, error: 'Нужно непустое поле question — что изучить.' };
        return await this.runResearch(question, input.topic || '');
      }
      if (toolName === 'show_brief_details') {
        const draft = this.state.draft;
        if (!draft) return { ok: false, error: 'Бриф ещё не создан.' };
        const brief = draft.brief || {};
        const title = draft.title || shortBriefTitle(draft.ownerRequest || brief.owner_request || '');
        this.voiceUiAction('show_brief_details', JSON.stringify({ taskId: draft.taskId || draft.id || '' }));
        return {
          ok: true,
          task_id: draft.taskId || draft.id || '',
          title,
          owner_request: String(draft.ownerRequest || brief.owner_request || ''),
          mode: brief.selection?.mode || '',
          executor: brief.selection || {},
          acceptance: Array.isArray(brief.acceptance) ? brief.acceptance : [],
          constraints: Array.isArray(brief.constraints) ? brief.constraints : [],
          clarifications: Array.isArray(brief.clarifications) ? brief.clarifications : [],
          brief_text: String(draft.briefText || ''),
        };
      }
      if (toolName === 'show_result') {
        const requested = String(input.path || '').trim();
        const rel = requested || String(this.state.result?.md_path || this.state.paths?.resultMdRel || this.state.result?.json_path || this.state.paths?.resultJsonRel || '').trim();
        if (!rel) return { ok: false, error: 'Результата пока нет.' };
        const root = this.workspaceDir();
        const rootResolved = root ? resolve(root) : '';
        const candidates = [];
        if (isAbsolute(rel)) {
          candidates.push(resolve(rel));
        } else {
          if (root) candidates.push(resolve(root, rel));
          else candidates.push(resolve(rel));
          if (!/[\\/]/.test(rel)) {
            const resultDir = String(this.state.paths?.resultDir || '').trim();
            if (resultDir) candidates.push(resolve(resultDir, basename(rel)));
            if (root) candidates.push(resolve(root, 'hub', '.state', 'voice-operator', basename(rel)));
          }
        }
        let full = '';
        for (const candidate of candidates) {
          try {
            if (existsSync(candidate) && statSync(candidate).isFile()) { full = candidate; break; }
          } catch { /* try next */ }
        }
        if (!full) return { ok: false, error: 'Файл результата не найден: ' + rel };
        if (rootResolved && full !== rootResolved && !full.startsWith(`${rootResolved}${sep}`)) {
          return { ok: false, error: 'Путь вне workspace сессии.' };
        }
        const openPath = rootResolved && full.startsWith(`${rootResolved}${sep}`)
          ? relative(rootResolved, full).replace(/\\/g, '/')
          : full.replace(/\\/g, '/');
        this.voiceUiAction('open_file', JSON.stringify({ path: openPath, sessionId: this.targetSessionId() || '' }));
        return { ok: true, path: openPath, opened: true };
      }
      if (toolName === 'session_trajectory') {
        const sid = String(input.session_id || this.targetSessionId() || '').trim();
        if (!sid) return { ok: false, error: 'Не указана сессия для чтения траектории.' };
        const events = await this.readSessionTrajectory(sid, input.limit);
        return { ok: true, session_id: sid, events };
      }
      if (toolName === 'session_history') {
        const sid = String(input.session_id || this.targetSessionId() || this.currentSessionId() || '').trim();
        if (!sid) return { ok: false, error: 'Не указана сессия для чтения истории.' };
        const messages = await this.readSessionHistory(sid, input.limit);
        return { ok: true, session_id: sid, messages };
      }
      if (toolName === 'list_sessions') {
        const rows = await this.sessionCatalog();
        const limit = Math.max(1, Math.min(50, Number(input.limit) || 20));
        return {
          ok: true,
          current_session_id: this.currentSessionId(),
          target_session_id: this.targetSessionId(),
          sessions: rows.slice(0, limit).map((row) => ({
            session_id: row.sessionId,
            title: row.title,
            workspace: row.workspace,
            cwd: row.cwd,
            status: this.sessionStatusText(row),
          })),
        };
      }
      if (toolName === 'switch_session') {
        const rows = await this.sessionCatalog();
        let target = null;
        const sid = String(input.session_id || '').trim();
        if (sid) target = rows.find((row) => row.sessionId === sid) || null;
        if (!target) target = this.resolveSessionTarget(rows, input.query || input.target || '');
        if (!target) {
          return {
            ok: false,
            error: 'Сессия не найдена. Выбери из списка или уточни у владельца.',
            sessions: rows.slice(0, 10).map((row) => ({ session_id: row.sessionId, title: row.title, workspace: row.workspace, status: this.sessionStatusText(row) })),
          };
        }
        const attention = this.sessionAttentionText(target);
        const already = target.sessionId === this.targetSessionId() && target.sessionId === this.currentSessionId();
        if (!already) {
          this.setTargetSession(target.sessionId, { cwd: target.cwd, source: 'switch-tool' });
          this.voiceUiAction('open_session', JSON.stringify({ sessionId: target.sessionId, openPanel: true }));
          this.logEvent('session_switched', { target_session: target.sessionId }, 'operator');
        }
        return {
          ok: true,
          ...(already ? { already_current: true } : {}),
          session_id: target.sessionId,
          title: target.title,
          workspace: target.workspace,
          cwd: target.cwd,
          status: this.sessionStatusText(target),
          attention,
        };
      }
      if (toolName === 'create_session') {
        const target = await this.resolveNewSessionTarget(input.project || input.cwd || '');
        if (target.error) return { ok: false, error: target.error };
        const created = await this.createSessionInProject(target);
        const sessionId = created.sessionId;
        this.setTargetSession(sessionId, { cwd: target.cwd, source: 'create-tool' });
        const requestedTitle = String(input.title || input.session_title || input.short_title || '').trim();
        const sessionTitle = requestedTitle ? await this.moderateSessionTitle(sessionId, requestedTitle, target.title, 'create') : '';
        this.voiceUiAction('open_session', JSON.stringify({ sessionId, openPanel: true }));
        this.logEvent('session_created', { target_session: sessionId, cwd: target.cwd, workspace_id: created.workspaceId, title: sessionTitle || '' }, 'operator');
        return { ok: true, session_id: sessionId, project: created.workspaceTitle || target.title, workspace_id: created.workspaceId, cwd: target.cwd, ...(sessionTitle ? { title: sessionTitle } : {}) };
      }
      if (toolName === 'propose_task') {
        const goal = String(input.goal || input.task || input.prompt || '').trim();
        if (!goal) return { ok: false, error: 'Нужно непустое поле goal — что именно нужно сделать.' };
        const expected = String(input.expected_result || input.result || '').trim();
        if (!expected) return { ok: false, error: 'Не хватает образа результата: уточни у хозяина, что должно получиться, и заполни expected_result.' };
        const constraints = asArray(input.constraints).slice(0, 10);
        if (!constraints.length) return { ok: false, error: 'Не хватает ограничений: уточни у хозяина ограничения и заполни constraints.' };
        const verification = asArray(input.verification).slice(0, 8);
        if (!verification.length) return { ok: false, error: 'Не хватает проверки: укажи, как проверить или протестировать результат, в verification.' };
        const parts = [goal];
        parts.push(`ОБРАЗ РЕЗУЛЬТАТА:\n${expected.slice(0, 2000)}`);
        const context = String(input.context || '').trim();
        if (context) parts.push(`КОНТЕКСТ:\n${context.slice(0, 2000)}`);
        parts.push(`ОГРАНИЧЕНИЯ:\n${constraints.map((item) => `- ${item.slice(0, 400)}`).join('\n')}`);
        parts.push(`ПРОВЕРКА И ТЕСТИРОВАНИЕ:\n${verification.map((item) => `- ${item.slice(0, 400)}`).join('\n')}`);
        const taskText = parts.join('\n\n').slice(0, 5000);
        const title = String(input.title || input.session_title || input.short_title || '').trim();
        const draft = await this.buildDraft(taskText, { clarifications: null, decomposition: null, announce: false, mode: 'edit_allowed', title });
        if (!draft) return { ok: false, error: this.state.lastError || 'не удалось сформировать бриф.' };
        return {
          ok: true,
          draft_id: draft.id,
          brief_sha256: draft.hash,
          title: draft.title,
          state: this.state.state,
          started: false,
          awaiting_owner_confirmation: true,
          owner_request: taskText,
        };
      }
      if (toolName === 'start_task') {
        const draft = this.state.draft;
        if (!draft) return { ok: false, error: 'Нет предложенного брифа для запуска. Сначала вызови propose_task.' };
        if (!this.state.approvedByOwner && !isExplicitConfirmation(ownerText)) {
          return { ok: false, error: 'Запуск требует явного подтверждения владельца. Не запускай задачу сам: дождись слов вроде «да, запускай» или «подтверждаю».' };
        }
        if (['confirmed', 'dispatching', 'running', 'waiting'].includes(this.state.state)) {
          return { ok: true, already_started: true, state: this.state.state, task_id: this.state.taskId, draft_id: draft.id };
        }
        if (this.state.state !== 'awaiting_owner_confirm') {
          return { ok: false, error: `Задача сейчас не ждёт подтверждения (состояние ${this.state.state}).` };
        }
        await this.confirmBrief(draft.id, draft.hash);
        if (['confirmed', 'dispatching', 'running', 'waiting'].includes(this.state.state)) {
          return { ok: true, state: this.state.state, task_id: this.state.taskId, draft_id: draft.id };
        }
        return { ok: false, error: this.state.lastError || 'Не удалось запустить задачу.' };
      }
      if (toolName === 'cancel_task') {
        if (this.state.researchActive || (this.researchWaiters && this.researchWaiters.size)) {
          const result = await this.cancelExecutorTool({ ...input, session_id: input.session_id || this.targetSessionId() });
          if (this.state.state === 'idle') this.state.state = 'idle';
          return { ok: true, state: this.state.state, task_id: this.state.taskId, cancelled_research: true, ...result };
        }
        const active = this.state.draft || this.state.clarification || ['confirmed', 'dispatching', 'running', 'waiting', 'awaiting_owner_confirm', 'awaiting_review'].includes(this.state.state);
        if (!active) return { ok: false, error: 'Сейчас нечего отменять.' };
        await this.cancelTask(String(input.reason || 'отмена хозяином'));
        return { ok: true, state: this.state.state, task_id: this.state.taskId };
      }
      if (toolName === 'task_status') {
        const progress = this.progressSnapshot(10);
        return {
          ok: true,
          state: this.state.state,
          state_text: this.statusSentence(),
          task_id: this.state.taskId,
          executor_session_id: this.state.executorSessionId,
          research_active: !!this.state.researchActive,
          executor: this.liveExecutorInfo(),
          elapsed_seconds: progress.elapsed_seconds,
          elapsed_text: this.elapsedText(progress.elapsed_seconds),
          task_started_at: progress.task_started_at,
          request: progress.brief,
          summary: this.state.lastSummary || '',
          last_error: this.state.lastError || null,
          result: this.state.result || null,
          validation_ok: this.state.validation ? !!this.state.validation.ok : null,
          last_events: progress.last_events,
          executor_feed: (this.executorFeed || []).slice(-15),
          pending_approval: this.state.pendingApproval ? {
            tool: this.state.pendingApproval.toolName || 'tool',
            reason: String(this.state.pendingApproval.reason || '').slice(0, 300),
          } : null,
          pending_question: this.state.pendingQuestion ? {
            question: String(this.state.pendingQuestion.questions?.[0]?.question || '').slice(0, 300),
          } : null,
          status_sentence: this.statusSentence(),
        };
      }
      if (toolName === 'resolve_approval') {
        const pending = this.state.pendingApproval;
        if (!pending) return { ok: false, error: 'Нет ожидающего подтверждения инструмента.' };
        const decision = String(input.decision || '').trim();
        if (!['allowed-once', 'rejected', 'cancelled'].includes(decision)) {
          return { ok: false, error: 'decision должен быть allowed-once, rejected или cancelled.' };
        }
        this.resolveApprovalDecision(pending.id, decision, 'решение оператора');
        return { ok: true, decision };
      }
      if (toolName === 'answer_question') {
        const pending = this.state.pendingQuestion;
        if (!pending) return { ok: false, error: 'Нет ожидающего вопроса исполнителя.' };
        const question = pending.questions?.[0] || {};
        const selected = Array.isArray(input.selected) ? input.selected.map((item) => String(item ?? '').trim()).filter(Boolean) : (input.selected ? [String(input.selected).trim()].filter(Boolean) : []);
        const custom = String(input.custom || '').trim();
        if (!selected.length && !custom) return { ok: false, error: 'Нужно выбрать вариант (selected) или дать свободный ответ (custom).' };
        const answers = [{ id: String(question.id || 'answer'), selected, ...(custom ? { custom } : {}) }];
        this.resolveQuestionAnswer(pending.id, { answers }, 'решение оператора');
        return { ok: true, answers };
      }
      return { ok: false, error: `Неизвестный инструмент: ${toolName}` };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  buildInternalNote(item) {
    const kind = String(item?.kind || 'research');
    const label = kind === 'research' ? 'изучение' : 'работу';
    const answer = String(item?.answer || '').replace(/\s+/g, ' ').trim().slice(0, 1800);
    return [
      `Служебное событие: исполнитель завершил ${label}.`,
      'Сообщи хозяину главный результат по-русски в своей обычной манере, по сути; длину ответа выбирай сама, без списков, ссылок и разметки.',
      answer ? `Ответ исполнителя: ${answer}` : 'Ответ исполнителя пустой; честно скажи, что результат не получен.',
    ].join(' ');
  }

  async runOperatorTurn(text, context = {}) {
    const msg = String(text ?? '').trim();
    const internal = context.internal || null;
    if (!msg && !internal) return;
    const turnId = context.turnId ?? null;
    const signal = context.signal || null;
    this.conversationLog('user-message', {
      turnId, text: msg,
      internal: internal ? { kind: internal.kind || '', answer: internal.answer || '', question: internal.question || '' } : null,
    });
    const isStale = () => (turnId !== null && this.ownerTurnSeq !== turnId) || !!(signal && signal.aborted);
    const normalizeAnnouncement = (value) => String(value ?? '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').replace(/[.!?…]+$/g, '').trim();
    trace('host', internal ? 'internal-turn-start' : 'turn-start', { scope: this.scopeLabel(), turnId, text: internal ? String(internal.kind || '') : msg, ...(internal ? { answerLen: String(internal.answer || '').length } : {}) });
    if (isStale()) return;
    this.state.clarification = null;
    this.state.streamingInterruption = null;
    const host = this.host;
    if (!host) return;
    if (!internal) {
      this.lastOwnerUtterance = msg;
      await this.compactDialogueIfNeeded();
      host.appendDialogue({ role: 'user', content: msg });
    }
    let interruptionNote = typeof host.takePendingInterruption === 'function' ? host.takePendingInterruption() : '';
    const internalNote = internal ? this.buildInternalNote(internal) : '';
    if (!internal) { try { await this.dshPendingRequests(); } catch { this.pendingBridgeCache = null; } }
    const toolResultMax = Math.max(600, Number(this.config.operator?.toolResultMaxChars) || 16000);
    let toolBudget = Math.max(2000, Math.min(32000, toolResultMax * 2));
    let pendingActionCalls = [];
    let lastAnnouncementText = '';
    let lastAnnouncementNorm = '';
    let lastTool = null;
    let promiseCorrection = '';
    let promiseRetries = 0;
    let transientRetries = 0;
    const maxTransientRetries = Math.max(0, Math.min(3, Number(this.config.operator?.transientRetries ?? 1)));
    const maxOperatorSteps = Math.max(1, Math.min(32, Number(this.config.operator?.maxSteps) || 16));
    const toolGuard = new ToolLoopGuard({
      maxIdenticalResults: Number(this.config.operator?.maxIdenticalToolResults) || 2,
      maxIdenticalResultDifferentArgs: Number(this.config.operator?.maxRepeatedOutputsDifferentArgs) || 3,
      maxCycleRepeats: Number(this.config.operator?.maxRepeatedToolCycles) || 3,
    });
    const researchFallback = () => {
      if (!lastTool || lastTool.name !== 'research' || !lastTool.result?.ok) return '';
      return deterministicSummary(lastTool.result.answer || '');
    };
    const speculativeHint = !internal ? String(this.speculativeHint || '').trim() : '';
    if (!internal) this.speculativeHint = '';
    for (let step = 0; step < maxOperatorSteps; step += 1) {
      if (isStale()) return;
      const systemPrompt = this.buildOperatorSystemPrompt(interruptionNote)
        + (internalNote ? `\n\n${internalNote}` : '')
        + (speculativeHint ? `\n\n${speculativeHint}` : '')
        + (promiseCorrection ? `\n\n${promiseCorrection}` : '');
      interruptionNote = '';
      const history = host.recentDialogue(this.dialogueBudget());
      if (!internal && !history.some((item) => item && item.role === 'user')) {
        // Defence in depth: even a future trimming bug must not erase the
        // owner's current request from the model-facing conversation.
        history.push({ role: 'user', content: msg });
        trace('host', 'turn-user-anchor-restored', { scope: this.scopeLabel(), turnId, step });
      }
      const messages = [{ role: 'system', content: systemPrompt }, ...history];
      const streamed = { itemId: null, originalItemId: null, sentences: [], stopped: false, partialActive: false, displayText: '', dialogueEntry: null, transcriptItem: null, sourceKind: '' };
      const applyStreamingDisplay = (text) => {
        const display = String(text || '').trim();
        if (!display) return;
        if (!streamed.dialogueEntry && host && typeof host.beginStreamingAssistant === 'function') {
          streamed.dialogueEntry = host.beginStreamingAssistant();
        }
        if (streamed.dialogueEntry && streamed.itemId) streamed.dialogueEntry.speechId = streamed.itemId;
        if (!streamed.transcriptItem) {
          streamed.transcriptItem = pushTranscript(this.state, { role: 'operator', text: display, time: nowIso(), kind: 'reply' }, this.config.timings.maxTranscript);
        }
        if (streamed.transcriptItem && streamed.itemId) streamed.transcriptItem.speechId = streamed.itemId;
        streamed.displayText = display;
        if (streamed.dialogueEntry) streamed.dialogueEntry.content = display;
        if (streamed.transcriptItem) streamed.transcriptItem.text = display;
        this.touch();
      };
      const acceptStreamKind = (kind) => {
        const k = String(kind || '').trim();
        if (!k) return true;
        if (!streamed.sourceKind) streamed.sourceKind = k;
        return streamed.sourceKind === k;
      };
      const onReplyPartial = (rawPartial, kind) => {
        if (streamed.stopped || !acceptStreamKind(kind)) return;
        const display = limitReplyText(String(rawPartial || '').trim());
        if (!display || display === streamed.displayText) return;
        const normDisplay = normalizeAnnouncement(display);
        if (lastAnnouncementNorm && normDisplay.length >= 6 && lastAnnouncementNorm.startsWith(normDisplay)) return;
        streamed.partialActive = true;
        applyStreamingDisplay(display);
      };
      const onReplySentence = (sentence, kind) => {
        if (!acceptStreamKind(kind)) return;
        const addition = limitReplyText(String(sentence || '').trim());
        if (!addition || streamed.stopped) return;
        const normSentence = normalizeAnnouncement(addition);
        if (!streamed.sentences.length && lastAnnouncementNorm && normSentence.length >= 6 && lastAnnouncementNorm.includes(normSentence)) return;
        if (!streamed.itemId) {
          streamed.itemId = this.beginStreamingSpeech('operator');
          if (!streamed.itemId) { streamed.stopped = true; return; }
          streamed.originalItemId = streamed.itemId;
        }
        const nextId = this.appendStreamingSpeech(streamed.itemId, addition);
        if (!nextId) { streamed.itemId = null; streamed.stopped = true; return; }
        streamed.itemId = nextId;
        streamed.sentences.push(addition);
        if (!streamed.partialActive) {
          applyStreamingDisplay(streamed.sentences.join(' ').trim());
        }
        if (streamed.dialogueEntry && streamed.itemId) streamed.dialogueEntry.speechId = streamed.itemId;
        if (streamed.transcriptItem && streamed.itemId) streamed.transcriptItem.speechId = streamed.itemId;
      };
      const cleanupStreamed = () => {
        if (streamed.itemId) {
          this.state.speechQueue = (this.state.speechQueue || []).filter((item) => item.id !== streamed.itemId);
          streamed.itemId = null;
        }
        if (streamed.transcriptItem) {
          const idx = (this.state.transcript || []).indexOf(streamed.transcriptItem);
          if (idx >= 0) this.state.transcript.splice(idx, 1);
          streamed.transcriptItem = null;
        }
        if (streamed.dialogueEntry && Array.isArray(host.dialogue)) {
          const idx = host.dialogue.indexOf(streamed.dialogueEntry);
          if (idx >= 0) host.dialogue.splice(idx, 1);
          streamed.dialogueEntry = null;
          try { if (typeof host.persistDialogue === 'function') host.persistDialogue(); } catch { /* ignore */ }
        }
        this.touch();
      };
      const result = await this.callOperatorModel(messages, step === 0 ? 'required' : 'auto', { onReplySentence, onReplyPartial, signal, turnId, step, transientAttempt: transientRetries });
      if (isStale()) {
        trace('host', 'turn-stale-after-model', { scope: this.scopeLabel(), turnId, step, itemId: streamed.itemId, sentences: streamed.sentences.length });
        const spoken = this.state.streamingInterruption;
        const preserveSpoken = !!(spoken && streamed.originalItemId && spoken.itemId === streamed.originalItemId
          && streamed.dialogueEntry && String(streamed.dialogueEntry.content || '').includes('[interrupted]'));
        if (preserveSpoken) {
          // Keep only the actually spoken prefix (already marked by
          // interruptSpeech). Late model tokens must not overwrite it.
          streamed.dialogueEntry = null;
          streamed.transcriptItem = null;
          try { if (typeof host.persistDialogue === 'function') host.persistDialogue(); } catch { /* ignore */ }
        } else {
          cleanupStreamed();
        }
        return;
      }
      if (!result.ok) {
        if (result.timeout) {
          cleanupStreamed();
          if (transientRetries < maxTransientRetries && !signal?.aborted) {
            transientRetries += 1;
            trace('host', 'turn-transient-retry', { scope: this.scopeLabel(), turnId, step, kind: 'timeout', attempt: transientRetries });
            this.conversationLog?.('turn-transient-retry', { turnId, step, kind: 'timeout', attempt: transientRetries });
            this.touch();
            step -= 1;
            continue;
          }
          const seconds = Math.max(1, Math.round(Number(result.timeoutMs || timeoutMs || 60000) / 1000));
          const text = `Модель не ответила за ${seconds} секунд, я остановила генерацию. Попробуйте ещё раз.`;
          trace('host', 'turn-model-timeout', { scope: this.scopeLabel(), turnId, step, timeoutMs: Number(result.timeoutMs) || timeoutMs || 0, seconds });
          host.appendDialogue({ role: 'assistant', content: text, internal: true, internalKind: 'timeout-fallback' });
          this.operatorSay(text, { speak: true });
          this.touch(true);
          return;
        }
        trace('host', 'turn-model-error', { scope: this.scopeLabel(), turnId, step, error: result.error || '' });
        if (streamed.itemId) { this.finishStreamingSpeech(streamed.itemId); streamed.itemId = null; }
        if (streamed.dialogueEntry || streamed.transcriptItem) {
          const partial = streamed.displayText || streamed.sentences.join(' ').trim();
          if (streamed.dialogueEntry) streamed.dialogueEntry.content = partial;
          if (streamed.transcriptItem) streamed.transcriptItem.text = partial;
          try { if (typeof host.persistDialogue === 'function') host.persistDialogue(); } catch { /* ignore */ }
        }
        let fallback = '';
        if (lastTool && lastTool.name === 'research' && lastTool.result?.ok) {
          fallback = await this.summarizeExecutorAnswer(lastTool.result.answer || '', { signal, kind: 'research' });
        }
        if (!fallback) fallback = researchFallback();
        if (fallback) {
          trace('host', 'turn-model-error-fallback', { scope: this.scopeLabel(), turnId, step, error: result.error || '' });
          this.operatorSay(fallback, { speak: true });
          host.appendDialogue({ role: 'assistant', content: fallback, internal: true, internalKind: 'model-error-fallback' });
          try { if (typeof host.persistDialogue === 'function') host.persistDialogue(); } catch { /* ignore */ }
          this.touch(true);
          return;
        }
        this.state.streamingInterruption = null;
        this.operatorSay(`Не удалось связаться с локальной моделью оператора: ${result.error || 'неизвестная ошибка'}.`, { speak: true });
        this.touch(true);
        return;
      }
      if (result.degeneration?.degenerate || result.finishReason === 'length') {
        // A truncated or self-repeating stream is a degraded answer, not a
        // normal final reply. Drop every uncommitted partial and say what
        // happened instead of persisting the garbage as assistant history.
        cleanupStreamed();
        if (transientRetries < maxTransientRetries && !signal?.aborted) {
          transientRetries += 1;
          trace('host', 'turn-transient-retry', { scope: this.scopeLabel(), turnId, step, kind: result.degeneration?.degenerate ? 'degenerate' : 'length', attempt: transientRetries });
          this.conversationLog?.('turn-transient-retry', { turnId, step, kind: result.degeneration?.degenerate ? 'degenerate' : 'length', attempt: transientRetries });
          this.touch();
          step -= 1;
          continue;
        }
        const text = result.degeneration?.degenerate ? DEGENERATE_FALLBACK_TEXT : LENGTH_FALLBACK_TEXT;
        trace('host', 'turn-response-degenerate', {
          scope: this.scopeLabel(), turnId, step,
          reason: result.degeneration?.reason || 'finish_reason_length',
          channel: result.degeneration?.channel || '',
          repeats: result.degeneration?.repeats || 0,
          uniqueRatio: result.degeneration?.uniqueRatio ?? null,
          finishReason: result.finishReason || '',
        });
        host.appendDialogue({ role: 'assistant', content: text, internal: true, internalKind: result.degeneration?.degenerate ? 'degenerate-fallback' : 'length-fallback' });
        this.operatorSay(text, { speak: true });
        this.touch(true);
        return;
      }
      const raw = result.message || {};
      const content = String(raw.content || '').trim();
      const toolCalls = Array.isArray(raw.tool_calls) ? raw.tool_calls : [];
      const callName = (call) => String(call?.function?.name || call?.name || '').trim();
      const replyCall = toolCalls.find((call) => callName(call) === 'reply');
      const actionCalls = toolCalls.filter((call) => callName(call) !== 'reply');
      const streamKind = String(result.streamKind || streamed.sourceKind || '');
      let replyText = '';
      let callList = [];
      if (replyCall) {
        let replyArgs = {};
        try {
          const rawArgs = replyCall?.function?.arguments ?? replyCall?.arguments;
          replyArgs = typeof rawArgs === 'string' ? JSON.parse(rawArgs || '{}') : (rawArgs || {});
        } catch { replyArgs = {}; }
        replyText = limitReplyText(String(replyArgs.text || content || '').trim());
      }
      const contentText = limitReplyText(content);
      const commitReply = (finalRawText, attachActions = null) => {
        let finalText = limitReplyText(String(finalRawText || '').trim());
        const normFinal = normalizeAnnouncement(finalText);
        const hasAttachedActions = !!(attachActions && attachActions.length);
        const actionSucceeded = !!(lastTool && lastTool.result && lastTool.result.ok);
        const echoesAnnouncement = !!(lastAnnouncementText && finalText && isRedundantSpeechEcho(finalText, lastAnnouncementText));
        // До вызова инструмента анонс уже озвучен. После успешного выполнения
        // короткое подтверждение без новых смысловых слов — то же самое дважды:
        // снимаем его из очереди речи и ленты, а не повторяем.
        const duplicateAnnouncement = echoesAnnouncement && (hasAttachedActions || actionSucceeded);
        if (duplicateAnnouncement) {
          trace('host', hasAttachedActions ? 'turn-announcement-duplicate' : 'turn-action-echo-suppressed', {
            scope: this.scopeLabel(), turnId, step, text: finalText, announced: lastAnnouncementText,
            actions: (attachActions || []).map((call) => String(call?.function?.name || call?.name || '')),
            lastTool: lastTool?.name || '',
          });
          cleanupStreamed();
          if (hasAttachedActions) {
            host.appendDialogue({ role: 'assistant', content: '', tool_calls: attachActions });
            try { if (typeof host.persistDialogue === 'function') host.persistDialogue(); } catch { /* ignore */ }
          }
          this.touch(true);
          return { finalText, dialogueEntry: null, duplicate: true };
        }
        let dialogueEntry = null;
        if (streamed.dialogueEntry || streamed.transcriptItem) {
          const event = this.state.streamingInterruption;
          let displayText = finalText;
          let interrupted = false;
          if (streamed.stopped && streamed.originalItemId && event && event.itemId === streamed.originalItemId) {
            displayText = String(event.interruptedText || displayText);
            interrupted = true;
            try {
              if (typeof host.setPendingInterruption === 'function') host.setPendingInterruption(String(event.itemText || '').slice(-240));
            } catch { /* ignore */ }
            this.state.streamingInterruption = null;
          }
          if (streamed.itemId) {
            const streamedText = streamed.sentences.join(' ').trim();
            const tail = (!interrupted && finalText && finalText.startsWith(streamedText)) ? finalText.slice(streamedText.length).trim() : '';
            if (tail) streamed.itemId = this.appendStreamingSpeech(streamed.itemId, tail);
            if (streamed.itemId) this.finishStreamingSpeech(streamed.itemId);
          } else if (!streamed.originalItemId && !interrupted && !streamed.stopped && displayText) {
            this.speakQueued(displayText, 'operator');
          }
          applyStreamingDisplay(displayText);
          dialogueEntry = streamed.dialogueEntry;
          finalText = displayText;
        } else if (finalText) {
          this.operatorSay(finalText, { speak: true });
        }
        if (attachActions && attachActions.length) {
          if (dialogueEntry && Array.isArray(host.dialogue) && host.dialogue.includes(dialogueEntry)) {
            dialogueEntry.tool_calls = attachActions;
            if (!dialogueEntry.content) dialogueEntry.content = finalText;
          } else {
            host.appendDialogue({ role: 'assistant', content: finalText, tool_calls: attachActions });
          }
        } else if (!dialogueEntry && finalText) {
          host.appendDialogue({ role: 'assistant', content: finalText });
        }
        trace('host', 'turn-reply-commit', { scope: this.scopeLabel(), turnId, step, text: finalText, hasActions: !!(attachActions && attachActions.length), actionNames: (attachActions || []).map((call) => String(call?.function?.name || call?.name || '')) });
        this.conversationLog('assistant-final', {
          turnId, step, text: finalText, streamedEntry: !!dialogueEntry,
          actionNames: (attachActions || []).map((call) => String(call?.function?.name || call?.name || '')),
        });
        if (attachActions && attachActions.length && finalText) {
          lastAnnouncementText = finalText;
          lastAnnouncementNorm = normFinal;
        }
        try { if (typeof host.persistDialogue === 'function') host.persistDialogue(); } catch { /* ignore */ }
        this.touch(true);
        return { finalText, dialogueEntry };
      };
      const hasContent = !!contentText;
      const useContentText = streamKind === 'content' && hasContent;
      const selectedReplyText = useContentText ? contentText : ((replyCall && replyText) ? replyText : '');
      const hasReply = !!selectedReplyText;
      const hasActions = actionCalls.length > 0;
      if (hasActions) {
        const announceText = hasReply ? selectedReplyText : (replyCall ? '' : contentText);
        if (!announceText) {
          if (lastAnnouncementText) {
            trace('host', 'turn-action-uses-announcement', { scope: this.scopeLabel(), turnId, step, actions: actionCalls.map((call) => callName(call)) });
            if (streamed.itemId) { this.finishStreamingSpeech(streamed.itemId); streamed.itemId = null; }
            pendingActionCalls = [];
            host.appendDialogue({ role: 'assistant', content: '', tool_calls: actionCalls });
            callList = actionCalls;
          } else {
            const actionNames = actionCalls.map((call) => callName(call));
            const autoAnnouncement = actionNames.length > 1
              ? 'Сейчас выполню несколько действий.'
              : /^(operator_hud)$/.test(actionNames[0]) ? 'Сейчас изменю панель.'
                : /^(propose_task|edit_brief|start_task|cancel_task|request_dsh_restart)$/.test(actionNames[0]) ? 'Сейчас займусь задачей.'
                  : /^(cancel_executor|executor_prompt|executor_queue|executor_feed)$/.test(actionNames[0]) ? 'Сейчас передам исполнителю.'
                    : 'Сейчас проверю.';
            trace('host', 'turn-action-auto-announced', { scope: this.scopeLabel(), turnId, step, actions: actionNames, announcement: autoAnnouncement });
            if (streamed.itemId) { this.finishStreamingSpeech(streamed.itemId); streamed.itemId = null; }
            this.operatorSay(autoAnnouncement, { speak: true });
            host.appendDialogue({ role: 'assistant', content: autoAnnouncement, tool_calls: actionCalls });
            pendingActionCalls = [];
            lastAnnouncementText = autoAnnouncement;
            lastAnnouncementNorm = normalizeAnnouncement(autoAnnouncement);
            callList = actionCalls;
          }
        } else {
          pendingActionCalls = [];
          commitReply(announceText, actionCalls);
          callList = actionCalls;
        }
      } else if (hasReply || hasContent) {
        const finalText = hasReply ? selectedReplyText : contentText;
        if (pendingActionCalls.length) {
          const actionsToRun = pendingActionCalls;
          pendingActionCalls = [];
          commitReply(finalText, actionsToRun);
          callList = actionsToRun;
        } else {
          if (isUnfulfilledActionPromise(finalText) && promiseRetries < 2) {
            promiseRetries += 1;
            trace('host', 'turn-unfulfilled-promise-retry', { scope: this.scopeLabel(), turnId, step, attempt: promiseRetries, text: finalText.slice(0, 180) });
            promiseCorrection = 'Ты уже сказала «' + finalText.slice(0, 180) + '», но не вызвала инструмент и не дала результата. Это обещание нельзя отправлять как финальный ответ. Сейчас в этом же ответе либо вызови нужный инструмент вместе с коротким reply, либо дай окончательный ответ по существу.';
            cleanupStreamed();
            continue;
          }
          commitReply(finalText, null);
          return;
        }
      } else {
        let fallback = '';
        if (lastTool && lastTool.name === 'research' && lastTool.result?.ok) {
          fallback = await this.summarizeExecutorAnswer(lastTool.result.answer || '', { signal, kind: 'research' });
        }
        if (!fallback) fallback = researchFallback();
        if (fallback) {
          trace('host', 'turn-empty-fallback', { scope: this.scopeLabel(), turnId, step });
          commitReply(fallback, null);
          return;
        }
        if (streamed.itemId) { this.finishStreamingSpeech(streamed.itemId); streamed.itemId = null; }
        if (streamed.dialogueEntry || streamed.transcriptItem) {
          const partial = streamed.displayText || streamed.sentences.join(' ').trim();
          if (streamed.dialogueEntry) streamed.dialogueEntry.content = partial;
          if (streamed.transcriptItem) streamed.transcriptItem.text = partial;
          try { if (typeof host.persistDialogue === 'function') host.persistDialogue(); } catch { /* ignore */ }
        }
        trace('host', 'turn-empty-response', { scope: this.scopeLabel(), turnId, step, hasLastTool: !!lastTool });
        this.touch(true);
        return;
      }
      for (const call of callList) {
        const toolName = String(call?.function?.name || call?.name || '').trim();
        let toolArgs = {};
        try {
          const rawArgs = call?.function?.arguments ?? call?.arguments;
          toolArgs = typeof rawArgs === 'string' ? JSON.parse(rawArgs || '{}') : (rawArgs || {});
        } catch { toolArgs = {}; }
        const toolStartedAt = Date.now();
        trace('host', 'turn-tool-call', { scope: this.scopeLabel(), turnId, step, tool: toolName, args: toolArgs });
        this.conversationLog('tool-call', {
          turnId, step, name: toolName, args: toolArgs,
          rawArguments: call?.function?.arguments ?? call?.arguments ?? null,
        });
        const toolResult = await this.executeOperatorTool(toolName, toolArgs);
        this.conversationLog('tool-result', {
          turnId, step, name: toolName, ms: Date.now() - toolStartedAt, result: toolResult,
        });
        trace('host', 'turn-tool-result', { scope: this.scopeLabel(), turnId, step, tool: toolName, ms: Date.now() - toolStartedAt, ok: !!(toolResult && toolResult.ok), result: toolResult });
        if (isStale()) {
          trace('host', 'turn-stale-after-tool', { scope: this.scopeLabel(), turnId, step, tool: toolName, ok: !!(toolResult && toolResult.ok) });
          if (toolName === 'research' && toolResult && toolResult.ok) {
            this.queueExecutorResult('research', {
              answer: String(toolResult.answer || ''),
              question: String(toolArgs.question || ''),
              artifacts: toolResult.artifacts || [],
            });
          }
          return;
        }
        const guardResult = toolGuard.record(toolName, toolArgs, toolResult);
        if (guardResult.stalled) {
          const stopText = toolStallMessage(toolGuard.stall);
          trace('host', 'turn-tool-stall', {
            scope: this.scopeLabel(), turnId, step, tool: toolName,
            repeats: guardResult.repeats, fingerprint: guardResult.fingerprint,
            resultDigest: guardResult.resultDigest,
            sameResultRepeats: guardResult.sameResultRepeats,
            stallReason: toolGuard.stall?.reason || '',
            cycleTools: toolGuard.stall?.cycleTools || [],
          });
          host.appendDialogue({ role: 'assistant', content: stopText, internal: true, internalKind: 'tool-stall-fallback' });
          this.operatorSay(stopText, { speak: true });
          this.touch(true);
          return;
        }
        lastTool = { name: toolName, result: toolResult };
        const serialized = JSON.stringify(toolResult);
        const cap = Math.max(600, Math.min(toolResultMax, toolBudget));
        let content;
        if (serialized.length > cap) {
          content = JSON.stringify({
            ok: !!(toolResult && toolResult.ok),
            truncated: true,
            note: 'Результат сокращён из-за лимита контекста',
            preview: serialized.slice(0, Math.max(0, cap - 160)),
          });
        } else {
          content = serialized;
        }
        toolBudget = Math.max(0, toolBudget - content.length);
        host.appendDialogue({
          role: 'tool',
          tool_call_id: String(call?.id || ''),
          content,
        });
        if (toolName === 'propose_task' && toolResult && toolResult.ok && this.state.state === 'awaiting_owner_confirm') {
          const shortPrompt = 'Бриф готов. Подтверждаете запуск?';
          host.appendDialogue({ role: 'assistant', content: shortPrompt });
          try { if (typeof host.persistDialogue === 'function') host.persistDialogue(); } catch { /* ignore */ }
          this.operatorSay(shortPrompt, { speak: true, kind: 'brief' });
          trace('host', 'turn-brief-short-announce', {
            scope: this.scopeLabel(), turnId, step,
            draftId: this.state.taskId || '', text: shortPrompt,
          });
          this.touch(true);
          return;
        }
      }
    }
    // Exhausting the step budget is a terminal state, not silence. Say what
    // happened and stop instead of letting the user guess or the model invent
    // an explanation about another session.
    const limitText = stepLimitMessage(maxOperatorSteps, lastTool?.name || '');
    trace('host', 'turn-step-limit', {
      scope: this.scopeLabel(), turnId, steps: maxOperatorSteps,
      lastTool: lastTool?.name || '', toolCalls: toolGuard.totalCalls,
    });
    host.appendDialogue({ role: 'assistant', content: limitText, internal: true, internalKind: 'step-limit-fallback' });
    this.operatorSay(limitText, { speak: true });
    this.touch(true);
  }

  startOperatorTurn(text, context = {}) {
    this.activeOperatorTurns = (this.activeOperatorTurns || 0) + 1;
    const turnId = context.turnId ?? null;
    return this.runOperatorTurn(text, context).catch((error) => {
      trace('host', 'turn-error', { scope: this.scopeLabel(), turnId, internal: !!context.internal, error: error instanceof Error ? error.message : String(error) });
      if (context.internal || turnId === null || this.ownerTurnSeq === turnId) {
        this.setError(`Ошибка оператора: ${error instanceof Error ? error.message : String(error)}`);
        this.touch(true);
      }
    }).finally(() => {
      this.activeOperatorTurns = Math.max(0, (this.activeOperatorTurns || 0) - 1);
      this.conversationLog('turn-finished', { turnId, remainingTurns: this.activeOperatorTurns });
      this.flushDeferredExecutorResults();
    });
  }

  queueExecutorResult(kind, data = {}) {
    const answer = String(data.answer || '').trim();
    if (!answer) return;
    const count = Math.max(1, Math.floor(Number(data.count) || 1));
    this.pendingExecutorResults = this.pendingExecutorResults || [];
    this.pendingExecutorResults.push({
      kind,
      answer: answer.slice(0, count > 1 ? 12000 : 2400),
      question: String(data.question || ''),
      taskId: String(data.taskId || this.state.taskId || ''),
      sessionId: String(data.sessionId || this.state.executorSessionId || this.state.scopeSessionId || ''),
      ...(count > 1 ? { count } : {}),
      artifacts: Array.isArray(data.artifacts) ? data.artifacts.slice(0, 10) : [],
    });
    trace('host', 'executor-result-queued', { scope: this.scopeLabel(), kind, len: answer.length, count, pending: this.pendingExecutorResults.length });
    this.flushDeferredExecutorResults();
  }

  async summarizeExecutorAnswer(rawText, options = {}) {
    const raw = String(rawText || '').trim();
    if (!raw) return '';
    const fallback = deterministicSummary(raw);
    if (!fallback) return '';
    const baseUrlRaw = this.config.operator.baseUrl;
    if (!isLoopbackUrl(baseUrlRaw)) return fallback;
    const baseUrl = normalizeBaseUrl(baseUrlRaw);
    const model = this.state.options.operatorModel || this.config.operator.model;
    const scope = this.scopeLabel();
    const timeoutMs = Math.max(15000, Math.min(45000, Number(this.config.operator.timeoutMs) || 30000));
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;
    const count = Math.max(1, Math.floor(Number(options.count) || 1));
    const label = options.kind === 'research' ? 'изучение' : count > 1 ? `несколько сообщений подряд (${count})` : 'работу';
    const startedAt = Date.now();
    try {
      trace('host', 'summary-start', { scope, kind: options.kind || 'research', count, rawLen: raw.length, model });
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer local' },
        signal,
        body: JSON.stringify({
          model,
          messages: [
            {
              role: 'system',
              content: count > 1
                ? 'Ты голосовой оператор Ганида. Исполнитель завершил несколько сообщений подряд из очереди. Коротко суммируй хозяину главные результаты по всем завершениям из его ответов, ничего важного не потеряй; без списков, ссылок и разметки, обращение «хозяин».'
                : 'Ты голосовой оператор Ганида. Доложи хозяину статус и главный результат исполнителя по фактам из его ответа; длину выбери по сути, без списков, ссылок и разметки, обращение «хозяин».',
            },
            {
              role: 'user',
              content: `Статус: исполнитель завершил ${label}.` + (options.question ? ` Вопрос хозяина: ${String(options.question).slice(0, 400)}.` : '') + `\n${count > 1 ? 'Ответы исполнителя' : 'Ответ исполнителя'}: ${raw.slice(0, 12000)}`,
            },
          ],
          temperature: 0.1,
          chat_template_kwargs: { enable_thinking: false },
          stream: false,
        }),
      });
      if (!response.ok) {
        trace('host', 'summary-error', { scope, ms: Date.now() - startedAt, status: response.status });
        return fallback;
      }
      const body = await response.json().catch(() => null);
      const message = body?.choices?.[0]?.message || {};
      const content = String(message.content || '').trim();
      const summary = limitReplyText(content);
      trace('host', 'summary-done', { scope, ms: Date.now() - startedAt, ok: !!summary, contentLen: content.length, finishReason: String(body?.choices?.[0]?.finish_reason || '') });
      return summary || fallback;
    } catch (error) {
      const aborted = !!(options.signal && options.signal.aborted);
      trace('host', 'summary-error', { scope, ms: Date.now() - startedAt, aborted, error: error instanceof Error ? error.message : String(error) });
      return aborted ? '' : fallback;
    }
  }

  async deliverExecutorResult(item, signal) {
    const scope = this.scopeLabel();
    const count = Math.max(1, Math.floor(Number(item.count) || 1));
    const summary = await this.summarizeExecutorAnswer(item.answer, { signal, kind: item.kind, question: item.question, count });
    if (signal && signal.aborted) {
      trace('host', 'executor-result-aborted', { scope, kind: item.kind, count });
      return;
    }
    if (this.pendingExecutorResults && this.pendingExecutorResults[0] === item) this.pendingExecutorResults.shift();
    const fallback = item.kind === 'research' ? 'Хозяин, исполнитель завершил изучение, но итог получить не удалось.' : 'Хозяин, исполнитель завершил работу, но итог получить не удалось.';
    const differentTask = !!(item.taskId && this.state.taskId && item.taskId !== this.state.taskId);
    const text = summary || fallback;
    this.dropPendingDetailSpeech();
    // A completion is an external event, not the operator's answer to the last
    // owner utterance. Keep it out of assistant dialogue turns so it cannot
    // replace the current instruction in the model context.
    const notice = { text, kind: item.kind, taskId: item.taskId || '', sessionId: item.sessionId || '', at: nowIso(), previousTask: differentTask };
    this.state.lastCompletionNotice = notice;
    this.state.completionNotices = [...(Array.isArray(this.state.completionNotices) ? this.state.completionNotices : []), notice].slice(-5);
    this.operatorSay(differentTask ? `По предыдущей задаче. ${text}` : text, { speak: true });
    this.touch(true);
    trace('host', 'executor-result-delivered', { scope, kind: item.kind, count, text });
  }

  flushDeferredExecutorResults() {
    if ((this.activeOperatorTurns || 0) > 0) return;
    const queue = this.pendingExecutorResults || [];
    if (!queue.length) return;
    const item = queue[0];
    const controller = new AbortController();
    this.operatorAbort = controller;
    this.activeOperatorTurns = (this.activeOperatorTurns || 0) + 1;
    trace('host', 'executor-result-turn-start', { scope: this.scopeLabel(), kind: item.kind, len: item.answer.length, remaining: queue.length });
    void this.deliverExecutorResult(item, controller.signal)
      .catch((error) => trace('host', 'executor-result-error', { scope: this.scopeLabel(), error: error instanceof Error ? error.message : String(error) }))
      .finally(() => {
        this.activeOperatorTurns = Math.max(0, (this.activeOperatorTurns || 0) - 1);
        this.flushDeferredExecutorResults();
      });
  }

  async updateOptions(optionsJson) {
    const raw = parseOptionsInput(optionsJson);
    if (!raw) {
      this.setError('updateOptions: нужен JSON-объект настроек');
      return this.snapshot();
    }
    const active = ['confirmed', 'dispatching', 'running', 'waiting', 'awaiting_review'].includes(this.state.state);
    const allowedActive = new Set(['detailSpeech', 'operatorModel', 'contextTokens', 'controlMode']);
    if (active) {
      const bad = Object.keys(raw).filter((key) => !allowedActive.has(key));
      if (bad.length) {
        this.setError(`Нельзя менять настройки во время активной задачи: ${bad.join(', ')}`);
        return this.snapshot();
      }
    }
    const next = normalizeOptions(raw, this.state.options, this.config);
    const changedBriefFields = ['executorProvider', 'executorModel', 'reasoningEffort', 'mode', 'controlMode', 'resultDir', 'taskType', 'maxTurns', 'timeoutSec', 'maxQuestions']
      .some((key) => JSON.stringify(next[key]) !== JSON.stringify(this.state.options[key]));
    this.state.options = next;
    this.state.operatorModel = next.operatorModel;
    if (this.state.draft && this.state.state === 'awaiting_owner_confirm' && changedBriefFields) {
      await this.rebuildDraft();
      this.logEvent('options_changed', { keys: Object.keys(raw) }, 'owner');
    } else {
      this.touch(true);
    }
    return this.snapshot();
  }

  async setExecutorModel(provider, model, reasoningEffort = '') {
    const prov = String(provider || '').trim();
    const mod = String(model || '').trim();
    if (!prov || !mod) return { ok: false, reason: 'нужны provider и model' };
    await this.updateOptions({ executorProvider: prov, executorModel: mod, reasoningEffort: String(reasoningEffort || '') });
    return this.snapshot();
  }

  async selectExecutor(sessionId) {
    const id = String(sessionId || '').trim();
    if (!id) return this.snapshot();
    if (['confirmed', 'dispatching', 'running', 'waiting'].includes(this.state.state)) {
      this.setError('Нельзя менять исполнителя во время выполнения задачи');
      return this.snapshot();
    }
    let candidate = this.resolveExecutorCandidate(id);
    if (!candidate || candidate.id !== id) {
      candidate = await this.resolveExecutorAgent(id).catch(() => null);
    }
    if (!candidate || candidate.id !== id) {
      this.setError(`Сессия-исполнитель ${id} не найдена`);
      return this.snapshot();
    }
    this.setTargetSession(candidate.id, { cwd: this.executorWorkspace(candidate), source: 'select-executor', persist: false });
    const current = candidate?.model?.current?.() || {};
    this.state.appliedModel = current.provider && current.model ? `${current.provider}/${current.model}` : this.state.appliedModel;
    this.state.accessTier = this.tierForAgent(candidate);
    this.state.options.executorProvider = '';
    this.state.options.executorModel = '';
    this.state.options.reasoningEffort = '';
    this.addOperatorAction('model', `Исполнитель выбран: сессия ${candidate.id} (${this.state.accessTier})`);
    if (this.state.draft && this.state.state === 'awaiting_owner_confirm') await this.rebuildDraft({ executorSessionId: candidate.id });
    else this.touch(true);
    return this.snapshot();
  }

  async updateDraft(ownerRequest) {
    const text = String(ownerRequest ?? '').trim();
    if (!text) {
      this.setError('Текст запроса не должен быть пустым');
      return this.snapshot();
    }
    if (!this.state.draft || !['awaiting_owner_confirm', 'confirmed'].includes(this.state.state)) {
      await this.buildDraft(text);
      return this.snapshot();
    }
    const rebuilt = rewriteBriefOwnerRequest(this.state.draft.brief, text, Date.now());
    this.state.draftVersion = (this.state.draftVersion || 0) + 1;
    this.state.draft = {
      ...this.state.draft,
      id: this.state.taskId,
      draftVersion: this.state.draftVersion,
      title: shortBriefTitle(text),
      ownerRequest: text,
      brief: rebuilt.brief,
      briefText: rebuilt.briefText,
      hash: rebuilt.hash,
      createdAt: nowIso(),
    };
    this.state.approvedByOwner = false;
    this.state.approvedHash = null;
    this.state.approvedAt = null;
    this.state.state = 'awaiting_owner_confirm';
    this.state.lastError = null;
    this.writeTaskFiles();
    try { if (existsSync(this.state.paths.decision)) rmSync(this.state.paths.decision, { force: true }); } catch { /* ignore */ }
    this.logEvent('brief_edited', { draft_version: this.state.draftVersion }, 'owner');
    this.addOperatorAction('brief', 'Текст брифа изменён, подтверждение сброшено.');
    this.touch(true);
    return this.snapshot();
  }

  async confirmBrief(draftId, briefHash) {
    const draft = this.state.draft;
    if (!draft || draft.id !== String(draftId || '') || draft.hash !== String(briefHash || '')) {
      this.setError('Подтверждение отклонено: не совпадает id или хэш брифа');
      return this.snapshot();
    }
    if (this.state.state !== 'awaiting_owner_confirm') {
      this.setError(`Подтверждение невозможно в состоянии ${this.state.state}`);
      return this.snapshot();
    }
    if (String(draft.brief.selection.control_mode || '').includes('local')) {
      const local = await this.resolveLocalRouter();
      if (!local.ok) {
        // No cloud fallback: explicitly rebuild the brief with deterministic control
        // and require the owner to confirm the updated brief once more.
        this.state.options = normalizeOptions({ controlMode: 'deterministic' }, this.state.options, this.config);
        await this.rebuildDraft();
        this.addOperatorAction('result', `Локальный контроль недоступен (${local.error}). Бриф переведён на детерминированный контроль — подтвердите заново.`, 'high');
        this.speakQueued('Локальный контроль недоступен. Перевёл задачу на детерминированный контроль. Подтвердите ещё раз.', 'error');
        this.persistNow();
        return this.snapshot();
      }
    }
    const approval = approveDraft(this.state, String(draftId), String(briefHash), Date.now());
    if (!approval.ok) {
      this.setError(`Подтверждение отклонено: ${approval.reason}`);
      return this.snapshot();
    }
    this.state.taskStartedAt = nowIso();
    const decision = {
      task_id: this.state.taskId,
      draft_id: draft.id,
      draft_version: this.state.draftVersion,
      brief_sha256: draft.brief.brief_sha256,
      approved_by_owner: true,
      approved_at: nowIso(),
    };
    writeJson(this.state.paths.decision, decision);
    this.logEvent('brief_confirmed', { draft_version: this.state.draftVersion, brief_sha256: draft.brief.brief_sha256 }, 'owner');
    this.addOperatorAction('confirm', 'Бриф подтверждён хозяином');
    await this.dispatchConfirmedBrief();
    return this.snapshot();
  }

  async applyModelToExecutor(agent, provider, model, reasoningEffort = '') {
    if (!agent?.model?.select) throw new Error('у агента-исполнителя недоступен agent.model.select');
    const selection = { provider: String(provider), model: String(model) };
    if (reasoningEffort) selection.reasoningEffort = String(reasoningEffort);
    agent.model.select(selection);
    const ref = `${selection.provider}/${selection.model}`;
    const tier = tierForModel(this.config, selection.provider, selection.model);
    this.state.requestedModel = ref;
    this.state.appliedModel = ref;
    this.state.requestedEffort = reasoningEffort || '';
    this.state.accessTier = tier;
    this.addOperatorAction('model', `Модель исполнителя: ${ref}${reasoningEffort ? ` (${reasoningEffort})` : ''} · ${tier}`);
    return { provider: selection.provider, model: selection.model, tier };
  }

  async dispatchConfirmedBrief() {
    const draft = this.state.draft;
    if (!draft) return { ok: false, reason: 'нет брифа' };
    const check = canStartExecutorTask(this.state, draft.id, draft.hash);
    if (!check.ok) {
      this.setError(check.reason);
      return { ok: false, reason: check.reason };
    }
    if (this.config.operator?.stubExecutor === true) {
      // Isolated evaluation transport only. It substitutes the executor's
      // file-writing contract, then uses the normal result validation and
      // task-completion path below.
      try {
        writeStubPlantsResult({ brief: draft.brief, paths: this.state.paths });
      } catch (error) {
        this.state.state = 'failed';
        this.setError(`Sandbox stub executor: ${error instanceof Error ? error.message : String(error)}`, { speak: true });
        this.persistNow();
        return { ok: false, reason: this.state.lastError };
      }
      this.state.state = 'running';
      this.progress.reset();
      this.addOperatorAction('dispatch', 'Контрактный stub песочницы записал plants.md и result.json');
      this.speakQueued('Бриф подтверждён. Передаю исполнителю.', 'dispatch');
      this.logEvent('prompt_sent', { executor_session: 'sandbox-contract-stub', brief_sha256: draft.brief.brief_sha256, stub: true }, 'host');
      this.logEvent('state_change', { state: this.state.state, stub: true }, 'host');
      this.touch(true);
      const timer = setTimeout(() => { void this.completeTask(); }, 1200);
      timer.unref?.();
      return { ok: true, executorSessionId: 'sandbox-contract-stub', stub: true };
    }
    const executor = await this.resolveExecutorAgent(draft.brief.selection.executor_session || this.state.executorSessionId || this.targetSessionId() || '');
    if (!executor) {
      this.state.state = 'failed';
      this.setError('Исполнитель не найден: откройте основную сессию DSH', { speak: true });
      this.logEvent('state_change', { state: 'failed', reason: 'executor_not_found' });
      this.persistNow();
      return { ok: false, reason: this.state.lastError };
    }
    const selection = extractSelection(draft.brief);
    this.state.executorSessionId = executor.id;
    this.state.executorWorkspace = this.executorWorkspace(executor);
    this.state.state = 'dispatching';
    this.state.lastError = null;
    this.state.cancelRequested = false;
    this.touch(true);
    this.logEvent('state_change', { state: 'dispatching' }, 'host');
    try {
      // Respect the model/effort selected by the owner in DSH's composer; never override it.
      const current = executor?.model?.current?.() || {};
      const provider = current.provider || executor?.options?.provider || '';
      const model = current.model || executor?.options?.model || '';
      this.state.appliedModel = provider && model ? `${provider}/${model}` : this.state.appliedModel;
      this.state.requestedEffort = current.reasoningEffort || '';
      this.state.accessTier = tierForModel(this.config, provider, model);
      if (this.state.cancelRequested) {
        this.state.state = 'cancelled';
        this.addOperatorAction('cancel', 'Задача отменена до отправки исполнителю');
        this.speakQueued('Задача отменена.', 'cancel');
        this.persistNow();
        return { ok: false, reason: 'cancelled' };
      }
      const moderatedTitle = await this.moderateSessionTitle(executor.id, draft.title, draft.brief.owner_request, 'dispatch');
      const baseEnvelope = buildDispatchEnvelope(draft.brief, moderatedTitle || draft.title);
      const initNeedsUpdate = this.operatorIndexNeedsUpdate();
      const baseDir = this.operatorBaseDir();
      const baseRel = baseDir ? baseDir.slice(this.workspaceDir().length).replace(/^[\\/]+/, '').replace(/\\/g, '/') : 'kit/extensions/voice-operator';
      const envelope = initNeedsUpdate
        ? `${baseEnvelope}\n\nДОПОЛНИТЕЛЬНО (не входит в критерии задачи): создай или обнови базу оператора в папке ${baseRel}/ — обязательный index.md (сжатый индекс в активной памяти: короткие вопросы-факты с раскрытыми ответами и ссылками на артефакты) и при необходимости артефакты по темам; только факты из проекта.`
        : baseEnvelope;
      await this.ctx.sessionController.prompt({
        requestId: randomUUID(),
        sessionId: executor.id,
        mode: 'queue',
        content: [{ type: 'text', text: envelope }],
      }, new AbortController().signal);
      if (!['cancelled', 'failed'].includes(this.state.state)) this.state.state = 'running';
      this.progress.reset();
      this.addOperatorAction('dispatch', 'Бриф отправлен исполнителю');
      this.speakQueued('Бриф подтверждён. Передаю исполнителю.', 'dispatch');
      this.logEvent('prompt_sent', { executor_session: executor.id, brief_sha256: draft.brief.brief_sha256 }, 'host');
      this.logEvent('state_change', { state: this.state.state }, 'host');
      this.touch(true);
      return { ok: true, executorSessionId: executor.id };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.state.state = 'failed';
      this.setError(`Не удалось отправить бриф: ${message}`, { speak: true });
      this.logEvent('state_change', { state: 'failed', reason: message }, 'host');
      this.persistNow();
      return { ok: false, reason: this.state.lastError };
    }
  }

  // ---- Owner voice/text commands ----------------------------------------

  mapApprovalPhrase(text) {
    const s = text.trim().toLowerCase().replace(/ё/g, 'е').replace(/[«»"'`.,!?;:()[\]{}]/g, ' ').replace(/\s+/g, ' ').trim();
    if (['разрешаю', 'да разрешаю', 'да', 'подтверждаю', 'allow', 'разрешить'].includes(s)) return 'allowed-once';
    if (['нет', 'отклоняю', 'запрещаю', 'отмена', 'reject', 'отклонить'].includes(s)) return 'rejected';
    return null;
  }

  mapQuestionPhrase(text) {
    const pending = this.state.pendingQuestion;
    if (!pending || !Array.isArray(pending.questions) || pending.questions.length !== 1) return null;
    const question = pending.questions[0];
    const s = text.trim().toLowerCase().replace(/ё/g, 'е').replace(/[«»"'`.,!?;:()[\]{}]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!s) return null;
    const options = Array.isArray(question.options) ? question.options : [];
    const match = options.find((option) => String(option.label || '').toLowerCase().replace(/ё/g, 'е').trim() === s);
    if (match) return { answers: [{ id: question.id, selected: [match.label] }] };
    if (s === 'да' && question.intent?.kind === 'approval') return { answers: [{ id: question.id, selected: [question.intent.approve] }] };
    if (s === 'нет' && question.intent?.kind === 'approval') return { answers: [{ id: question.id, selected: [question.intent.reject] }] };
    return null;
  }

  async ownerMessage(text) {
    const msg = String(text ?? '').trim();
    if (!msg) throw new Error('voiceOperator.ownerMessage: пустое сообщение');
    trace('host', 'owner-message', { scope: this.scopeLabel(), text: msg, turnInProgress: this.ownerTurnSeq || 0, researchActive: !!this.state.researchActive });
    pushTranscript(this.state, { role: 'owner', text: msg, time: nowIso() }, this.config.timings.maxTranscript);
    this.dropPendingDetailSpeech();
    this.touch();
    this.logEvent('owner_message', { text_hash: sha256(msg) }, 'owner');
    const turnId = (this.ownerTurnSeq = (this.ownerTurnSeq || 0) + 1);
    try { if (this.operatorAbort && typeof this.operatorAbort.abort === 'function') this.operatorAbort.abort(); } catch { /* ignore */ }
    if (this.researchWaiters && this.researchWaiters.size) {
      trace('host', 'owner-keeps-research', { scope: this.scopeLabel(), count: this.researchWaiters.size });
    }
    const controller = new AbortController();
    this.operatorAbort = controller;
    void this.startOperatorTurn(msg, { turnId, signal: controller.signal });
    trace('host', 'owner-message-return', { scope: this.scopeLabel(), turnId });
    return this.snapshot();
  }

  statusSentence() {
    const stateLabels = {
      idle: 'ожидание', awaiting_owner_confirm: 'жду подтверждения', confirmed: 'подтверждено',
      dispatching: 'передаю исполнителю', running: 'исполнитель работает', waiting: 'жду ответа',
      awaiting_review: 'нужна проверка', done: 'готово', failed: 'ошибка', cancelled: 'отменено', interrupted: 'прервано',
    };
    const parts = [`Состояние: ${stateLabels[this.state.state] || this.state.state}.`];
    if (this.state.taskId) parts.push(`Задача ${this.state.taskId}.`);
    const summary = String(this.state.result?.spoken_summary || this.state.lastSummary || '').trim();
    if (summary) parts.push(`Итог: ${summary.slice(0, 300)}.`);
    if (this.state.lastError) parts.push(`Ошибка: ${this.state.lastError}.`);
    return parts.join(' ');
  }

  async cancelTask(reason = '') {
    const text = String(reason || 'отменено хозяином').trim();
    const hadResearch = !!this.state.researchActive || !!(this.researchWaiters && this.researchWaiters.size);
    this.state.cancelRequested = true;
    this.state.clarification = null;
    this.state.clarifications = null;
    this.state.decomposition = null;
    if (this.state.pendingApproval) this.resolveApprovalDecision(this.state.pendingApproval.id, 'cancelled', 'отмена');
    if (this.state.pendingQuestion) this.resolveQuestionAnswer(this.state.pendingQuestion.id, { answers: [] }, 'отмена');
    if (hadResearch) this.resolveResearchWaiters({ cancelled: true, sessionId: this.targetSessionId() });
    if (this.state.executorSessionId) {
      try { this.ctx.sessionController.cancel({ sessionId: this.state.executorSessionId }); } catch { /* no active turn */ }
    }
    this.state.state = 'cancelled';
    this.state.cancelRequested = false;
    this.setError(null);
    this.addOperatorAction('cancel', `Задача отменена: ${text}`);
    pushTranscript(this.state, { role: 'system', text: `Задача отменена: ${text}`, time: nowIso(), kind: 'cancel' }, this.config.timings.maxTranscript);
    this.speakQueued('Задача отменена.', 'cancel');
    this.logEvent('state_change', { state: 'cancelled', reason: text }, 'owner');
    this.persistNow();
    return this.snapshot();
  }

  resetTask() {
    const previousOptions = this.state.options;
    const previousCatalog = this.state.catalog;
    const previousScope = this.state.scopeSessionId;
    const previousTarget = this.state.executorSessionId;
    const previousWorkspace = this.state.executorWorkspace;
    const next = createState(this.config);
    next.options = normalizeOptions(previousOptions, DEFAULT_OPTIONS, this.config);
    next.options.mode = DEFAULT_OPTIONS.mode;
    next.operatorModel = next.options.operatorModel;
    next.catalog = previousCatalog || next.catalog;
    next.scopeSessionId = previousScope || null;
    next.executorSessionId = previousTarget || null;
    next.executorWorkspace = previousWorkspace || '';
    next.revision = this.state.revision + 1;
    this.state = next;
    this.completing = false;
    this.eventSeq = 0;
    this.clearPointer();
    this.addHighlight({ kind: 'info', text: 'Задача оператора сброшена', severity: 'low' });
    this.touch();
    return this.snapshot();
  }

  // ---- Session events and result control --------------------------------

  onSessionEvent(session, event) {
    if (!session || !event) {
      trace('host', 'session-event-invalid', { hasSession: !!session, hasEvent: !!event });
      return;
    }
    const scope = this.scopeLabel();
    const sid = String(session.id || '').slice(0, 8);
    const type = String(event.type || '');
    try {
      const executorId = this.targetSessionId();
      const isBoundWaiter = this.researchWaiters?.has(session.id);
      if (executorId === session.id || isBoundWaiter) this.recordExecutorEvent(session, event);
      const waiter = this.researchWaiters?.get(session.id);
      if (waiter && event.type === 'turn/end') {
        trace('host', 'research-waiter-hit', { scope, sid, type });
        this.researchWaiters.delete(session.id);
        waiter.resolve(event);
        return;
      }
      if (!executorId || session.id !== executorId) {
        trace('host', 'session-event-runtime-skip', { scope, sid, type, runtimeExecutor: String(executorId || '').slice(0, 8), sessionId: String(session.id || '').slice(0, 8) });
        return;
      }
      const activeTask = ['dispatching', 'running', 'waiting', 'awaiting_review'].includes(this.state.state);
      const tracking = activeTask || this.state.researchActive;
      const detail = !!this.state.options?.detailSpeech;
      const queueRun = this.operatorQueueRuns ? (this.operatorQueueRuns.get(session.id) || null) : null;
      if (queueRun && !activeTask) {
        if (event.type === 'turn/start') {
          this.executorTurnAssistantText = '';
        } else if (event.type === 'assistant/message') {
          const text = extractMessageText(event.data?.message || event.data);
          if (text) {
            this.state.lastAssistantMessage = text;
            this.executorTurnAssistantText = text;
          }
        } else if (event.type === 'turn/end') {
          const data = event.data || {};
          const reason = data.reason || {};
          const kind = reason.kind || data.kind || 'completed';
          const finalText = String(this.executorTurnAssistantText || '').trim();
          if (kind === 'completed' && finalText) {
            queueRun.completions.push({ text: finalText.slice(0, 4000), time: nowIso() });
            trace('host', 'operator-queue-completion-buffered', {
              scope, sid, count: queueRun.completions.length, chars: finalText.length,
            });
          } else {
            trace('host', 'operator-queue-turn-end-skipped', { scope, sid, kind, hasText: !!finalText });
          }
          this.executorTurnAssistantText = '';
          // Если в очереди ещё есть запросы, голосом сейчас ничего не говорим:
          // проверим состояние после короткой паузы и суммируем все завершения в конце.
          this.scheduleOperatorQueueCheck(session.id, 800);
        }
      }
      trace('host', 'session-event-runtime', { scope, sid, type, state: this.state.state, activeTask, research: !!this.state.researchActive, detail });
      if (!tracking && !detail) {
        trace('host', 'session-event-runtime-gated', { scope, sid, type, state: this.state.state, research: !!this.state.researchActive, detail });
        return;
      }
      if (event.type === 'turn/start') {
        if (activeTask) {
          this.state.state = 'running';
          this.logEvent('turn_start', {}, 'executor');
          this.touch(true);
        }
        if (detail || activeTask) {
          this.addHighlight({ kind: 'start', text: 'Исполнитель начал работу', severity: 'normal' });
          this.speakQueued('Исполнитель начал работу.', 'start');
        }
      } else if (event.type === 'tool/call') {
        const data = event.data || {};
        const toolName = data.name || data.tool || data.toolName || '';
        const toolArgs = data.arguments !== undefined ? data.arguments : (data.args !== undefined ? data.args : data.input);
        const highlight = this.progress.observe(toolName, toolArgs, Date.now(), detail);
        trace('host', 'session-tool-call', { scope, sid, tool: toolName, argsType: typeof toolArgs, argsKeys: toolArgs && typeof toolArgs === 'object' ? Object.keys(toolArgs).slice(0, 10) : null, argsPreview: typeof toolArgs === 'string' ? toolArgs.slice(0, 200) : toolArgs, highlight });
        if (highlight) {
          this.addHighlight(highlight);
          if (detail) this.queueDetailHighlight(highlight);
          else this.speakQueued(highlight.text, highlight.kind);
        }
      } else if (event.type === 'tool/result') {
        const data = event.data || {};
        if (data.isError || data.error) {
          const stderr = String(data.error?.reason || data.error?.code || 'ошибка инструмента').slice(0, 140);
          // Intermediate executor tool errors are not part of the short voice
          // protocol: stay silent and hidden from the plugin window; only the
          // «Подробно» mode narrates them (still without printing in the panel).
          if (detail) {
            this.addHighlight({ kind: 'tool_error', text: 'Ошибка инструмента: ' + stderr, severity: 'high' });
            this.speakQueued('Ошибка инструмента: ' + stderr, 'tool_error');
          }
          trace('host', 'session-tool-error', { scope, sid, error: stderr, spoken: !!detail, detailed: !!detail });
        }
      } else if (event.type === 'assistant/message') {
        const text = extractMessageText(event.data?.message || event.data);
        trace('host', 'session-assistant-message', { scope, sid, textLen: text.length, text: text.slice(0, 240) });
        if (text) {
          this.state.lastAssistantMessage = text;
          this.touch();
        }
      } else if (event.type === 'turn/end') {
        const data = event.data || {};
        const reason = data.reason || {};
        const kind = reason.kind || data.kind || 'completed';
        trace('host', 'session-turn-end', { scope, sid, activeTask, research: !!this.state.researchActive, detail, state: this.state.state, kind, reason });
        if (!activeTask) return;
        this.logEvent('turn_end', { kind, reason: reason.error?.message || null }, 'executor');
        if (kind === 'completed') {
          void this.completeTask();
        } else if (kind === 'aborted') {
          this.state.state = 'cancelled';
          this.addHighlight({ kind: 'cancel', text: 'Ход исполнителя прерван', severity: 'normal' });
          this.speakQueued('Ход исполнителя прерван.', 'cancel');
          this.logEvent('state_change', { state: 'cancelled' }, 'host');
          this.touch(true);
        } else {
          const detailText = String(reason.error?.message || reason.error?.code || kind).slice(0, 160);
          this.state.state = 'failed';
          this.setError('Ошибка исполнителя: ' + detailText, { speak: true });
          this.logEvent('state_change', { state: 'failed', reason: detailText }, 'host');
          this.touch(true);
        }
      }
    } catch (error) {
      trace('host', 'session-event-runtime-error', { scope, sid, type, error: error instanceof Error ? error.message : String(error) });
    }
  }

  async callLocalControl(brief, result, validation, resultRaw) {
    const baseUrlRaw = this.config.operator.baseUrl;
    if (!isLoopbackUrl(baseUrlRaw)) return { ok: false, error: 'локальный контроль запрещён: non-loopback baseUrl' };
    const baseUrl = normalizeBaseUrl(baseUrlRaw);
    const model = this.state.options.operatorModel || this.config.operator.model;
    const { system, user } = buildControlPrompt({
      brief, result, validation, maxChars: Number(this.config.operator.maxInputChars) || 8000,
    });
    try {
      const timeoutMs = Number(this.config.operator.timeoutMs) || 45000;
      let response = null;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        response = await fetch(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer local' },
          signal: AbortSignal.timeout(timeoutMs),
          body: JSON.stringify({
            model,
            messages: [
              { role: 'system', content: system },
              { role: 'user', content: user },
            ],
            temperature: 0,
            max_tokens: Number(this.config.operator.maxTokens) || 512,
            reasoning_effort: 'off',
            chat_template_kwargs: { enable_thinking: false, reasoning_effort: 'off' },
            stream: false,
          }),
        });
        if (response.status !== 503 || attempt === 1) break;
        await sleep(4000);
      }
      if (!response.ok) return { ok: false, error: `локальная модель: HTTP ${response.status}` };
      const body = await response.json();
      const content = body?.choices?.[0]?.message?.content ?? body?.choices?.[0]?.text ?? '';
      const parsed = extractJsonObject(content);
      if (!parsed.ok) return { ok: false, error: parsed.error };
      const checked = validateControl({ control: parsed.value, brief, result, resultRaw });
      if (!checked.ok) return { ok: false, error: checked.error };
      return { ok: true, control: checked.control, model };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async completeTask() {
    if (this.completing) return;
    this.completing = true;
    if (this.resultRetryTimer) {
      clearTimeout(this.resultRetryTimer);
      this.resultRetryTimer = null;
    }
    trace('host', 'complete-task-start', { scope: this.scopeLabel(), state: this.state.state, paths: this.state.paths });
    try {
      const draft = this.state.draft;
      const paths = this.state.paths;
      if (!draft || !paths) { trace('host', 'complete-task-skip', { scope: this.scopeLabel(), hasDraft: !!draft, hasPaths: !!paths }); return; }
      // Wait briefly for executor flush on Windows.
      for (let attempt = 0; attempt < 3 && !existsSync(paths.resultJson); attempt += 1) await sleep(150);
      let rawJson = '';
      let result = null;
      try {
        if (existsSync(paths.resultJson)) {
          rawJson = readFileSync(paths.resultJson, 'utf8');
          result = JSON.parse(rawJson.replace(/^\uFEFF/, ''));
        }
      } catch { result = null; }
      let rawMd = '';
      try { if (existsSync(paths.resultMd)) rawMd = readFileSync(paths.resultMd, 'utf8'); } catch { /* optional */ }
      const rawResult = `${rawJson}\n${rawMd}`;

      if (!result || typeof result !== 'object' || Array.isArray(result)) {
        // Windows/DSH can fire turn/end before the executor has flushed its
        // result.json. Wait and recheck instead of freezing a healthy task as
        // failed; keep the task active so UI/voice approvals can still answer.
        const waitMs = Math.max(10000, Number(this.config.timings.resultWaitMs) || 180000);
        if (!this.resultWaitStartedAt) this.resultWaitStartedAt = Date.now();
        const waitedMs = Date.now() - this.resultWaitStartedAt;
        if (waitedMs < waitMs) {
          this.resultWaitAttempts = (this.resultWaitAttempts || 0) + 1;
          this.state.state = 'awaiting_review';
          this.state.validation = {
            protocol: VALIDATION_PROTOCOL, ok: false, canClose: false,
            issues: [`result.json ещё не создан; ожидаю завершения записи (попытка ${this.resultWaitAttempts})`],
            criteria: [], checkedAt: nowIso(),
          };
          if (this.resultWaitAttempts === 1) this.addOperatorAction('result', 'Жду файл результата исполнителя…');
          this.logEvent('result_wait', { attempt: this.resultWaitAttempts, waited_ms: waitedMs }, 'host');
          this.touch(true);
          this.resultRetryTimer = setTimeout(() => {
            this.resultRetryTimer = null;
            void this.completeTask();
          }, 1000);
          return;
        }
        this.state.state = 'failed';
        this.state.validation = {
          protocol: VALIDATION_PROTOCOL, ok: false, canClose: false,
          issues: ['result.json отсутствует или не является валидным JSON-объектом'], criteria: [], checkedAt: nowIso(),
        };
        writeJson(paths.validationPath, this.state.validation);
        this.logEvent('validation_done', { ok: false, issues: this.state.validation.issues }, 'host');
        this.addOperatorAction('error', 'Исполнитель не создал валидный result.json', 'high');
        pushTranscript(this.state, { role: 'system', text: 'Исполнитель не создал валидный result.json', time: nowIso(), kind: 'error' }, this.config.timings.maxTranscript);
        this.operatorSay('Исполнитель не создал файл результата. Задача не принята.', { speak: true });
        this.markUnreadResult('Исполнитель не создал файл результата. Задача не принята.', 'failed');
        this.logEvent('state_change', { state: 'failed', reason: 'missing_result' }, 'host');
        this.persistNow();
        return;
      }
      this.resultWaitStartedAt = 0;
      this.resultWaitAttempts = 0;

      const validation = validateResult({
        brief: draft.brief,
        result,
        workspace: paths.workspace,
        resultJsonPath: paths.resultJsonRel,
        resultMdPath: paths.resultMdRel,
      });
      this.state.validation = validation;
      writeJson(paths.validationPath, validation);
      this.logEvent('validation_done', { ok: validation.ok, can_close: validation.canClose, issues: validation.issues }, 'host');
      this.addOperatorAction('result', `Детерминированная проверка результата: ${validation.ok ? 'успешно' : `замечания (${validation.issues.length})`}`, validation.ok ? 'normal' : 'high');

      let control = null;
      let controlError = '';
      const controlMode = draft.brief.selection.control_mode || 'deterministic';
      if (String(controlMode).includes('local')) {
        const local = await this.callLocalControl(draft.brief, result, validation, rawResult);
        if (local.ok) {
          control = local.control;
          this.logEvent('control_done', { verdict: control.verdict, model: local.model, fallback: false }, 'local_critic');
        } else {
          controlError = local.error || 'ошибка локального контроля';
          control = deterministicControl({ brief: draft.brief, result, validation });
          this.logEvent('control_fallback', { error: controlError }, 'host');
          this.addOperatorAction('result', `Семантический контроль не выполнен: ${controlError}. Использован детерминированный итог.`, 'high');
        }
      } else {
        control = deterministicControl({ brief: draft.brief, result, validation });
        this.logEvent('control_done', { verdict: control.verdict, model: null, fallback: true }, 'host');
      }
      this.state.control = control;
      this.state.result = {
        json_path: paths.resultJsonRel,
        md_path: paths.resultMdRel,
        status: String(result.status || ''),
        spoken_summary: String(result.spoken_summary || ''),
        raw_path: paths.resultJson,
      };
      writeJson(paths.controlPath, { protocol: CONTROL_PROTOCOL, ...control, fallback_error: controlError || null });

      const resultSummary = String(result.spoken_summary || '').trim();
      const fallbackSummary = validation.ok ? 'Задача выполнена, результат записан в файл.' : 'Задача завершена, результат требует проверки.';
      const summary = deterministicSummary(resultSummary || fallbackSummary) || fallbackSummary;
      this.state.lastSummary = summary;
      this.state.outcome = control.verdict;
      // Keep the owner-facing result answer in the operator dialogue, not just in the speech queue.
      try { if (this.host && typeof this.host.appendDialogue === 'function') this.host.appendDialogue({ role: 'assistant', content: summary }); } catch { /* ignore */ }
      trace('host', 'complete-task-summary', { scope: this.scopeLabel(), summary, verdict: control && control.verdict, validationOk: validation.ok });
      // speakQueued applies cleanSpeechText for TTS; the transcript/status keep the readable source text.
      this.operatorSay(summary, { speak: true });

      const resultFailed = String(result.status || '') === 'failed';
      const controlOk = control.verdict === 'ok';
      if (resultFailed) {
        this.state.state = 'failed';
        this.setError(control.verdict === 'needs_owner' ? (control.ask_owner || 'Исполнитель сообщил о неудаче') : 'Исполнитель сообщил о неудаче');
      } else if (controlOk && validation.ok) {
        this.state.state = 'done';
        this.state.lastError = '';
      } else {
        this.state.state = 'awaiting_review';
        if (control.verdict === 'needs_owner' && control.ask_owner) {
          pushTranscript(this.state, { role: 'operator', text: control.ask_owner, time: nowIso(), kind: 'question' }, this.config.timings.maxTranscript);
          this.speakQueued(control.ask_owner, 'question');
        } else if (!validation.ok || control.verdict === 'incomplete') {
          const issues = validation.issues.slice(0, 3).join('; ');
          this.addOperatorAction('result', issues || 'Результат требует проверки владельца', 'high');
        }
      }
      this.markUnreadResult(summary, this.state.state);
      this.logEvent('state_change', { state: this.state.state, verdict: control.verdict, validation_ok: validation.ok }, 'host');
      this.touch(true);
    } catch (error) {
      trace('host', 'complete-task-error', { scope: this.scopeLabel(), error: error instanceof Error ? error.message : String(error) });
      this.state.state = 'failed';
      this.setError(`Ошибка контроля результата: ${error instanceof Error ? error.message : String(error)}`, { speak: true });
      this.markUnreadResult(this.state.lastError, 'failed');
      this.logEvent('state_change', { state: 'failed', reason: this.state.lastError }, 'host');
      this.persistNow();
    } finally {
      this.completing = false;
      trace('host', 'complete-task-finish', { scope: this.scopeLabel(), state: this.state.state });
    }
  }

  // ---- Approval / question coordination ----------------------------------

  onApprovalRequest(request, next) {
    try {
      if (!request || !request.agent || !this.isExecutorAgent(request.agent)) return next();
      if (this.state.pendingApproval) return next();
      const id = randomUUID();
      const timeoutMs = Number(this.config.timings.approvalTimeoutMs) || 120000;
      const previousState = this.state.state;
      const agentInfo = this.liveExecutorInfo(request.agent?.id || '');
      const sessionLabel = sessionAnnouncementLabel(request.agent, agentInfo);
      const announcement = approvalAnnouncement(request, sessionLabel);
      this.state.pendingApproval = {
        id,
        requestId: request.requestId || request.callId || id,
        toolName: request.toolName || 'tool',
        callId: request.callId || null,
        reason: request.reason || '',
        displayReason: request.displayReason || null,
        agentSessionId: request.agent?.id || null,
        sessionLabel,
        announcement,
        time: nowIso(),
      };
      this.state.state = 'waiting';
      this.addHighlight({ kind: 'approval', text: announcement, severity: 'high' });
      this.speakQueued(announcement, 'approval');
      pushTranscript(this.state, { role: 'system', text: announcement, time: nowIso(), kind: 'approval' }, this.config.timings.maxTranscript);
      this.logEvent('approval_asked', { request_id: this.state.pendingApproval.requestId, tool: this.state.pendingApproval.toolName }, 'executor');
      this.touch(true);
      return new Promise((resolve) => {
        let settled = false;
        const finish = (outcome) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          this.approvalResolvers.delete(id);
          if (this.state.pendingApproval?.id === id) this.state.pendingApproval = null;
          if (this.state.state === 'waiting' && !this.state.pendingQuestion) {
            this.state.state = ['confirmed', 'dispatching', 'running', 'awaiting_review'].includes(previousState) ? previousState : 'running';
          }
          this.addOperatorAction('approval', `Ответ на подтверждение ${request.toolName || 'tool'}: ${outcome}`);
          this.logEvent('approval_decided', { request_id: request.requestId || request.callId || id, decision: outcome }, 'owner');
          this.touch(true);
          resolve(outcome);
        };
        const timer = setTimeout(() => finish('rejected'), timeoutMs);
        this.approvalResolvers.set(id, finish);
        Promise.resolve().then(() => next()).then((outcome) => {
          if (outcome && outcome !== 'unavailable') finish(outcome);
        }).catch(() => { /* fail-closed timer/owner answer remains */ });
        if (request.signal) {
          if (request.signal.aborted) finish('cancelled');
          else request.signal.addEventListener('abort', () => finish('cancelled'), { once: true });
        }
      });
    } catch {
      return next();
    }
  }

  onQuestionRequest(request, next) {
    try {
      const agent = request?.agent;
      if (!agent || !this.isExecutorAgent(agent)) return next();
      if (this.state.pendingQuestion) return next();
      const id = randomUUID();
      const timeoutMs = Number(this.config.timings.approvalTimeoutMs) || 120000;
      const questions = Array.isArray(request.questions) ? request.questions : [];
      const first = questions[0];
      const previousState = this.state.state;
      const agentInfo = this.liveExecutorInfo(agent.id || '');
      const sessionLabel = sessionAnnouncementLabel(agent, agentInfo);
      const announcement = questionAnnouncement(request, sessionLabel);
      this.state.pendingQuestion = {
        id,
        requestId: request.requestId || request.wait?.callId || request.callId || id,
        questions,
        callId: request.wait?.callId || request.callId || null,
        agentSessionId: agent?.id || null,
        sessionLabel,
        announcement,
        time: nowIso(),
      };
      this.state.state = 'waiting';
      this.addHighlight({ kind: 'question', text: announcement, severity: 'high' });
      this.speakQueued(announcement, 'question');
      pushTranscript(this.state, { role: 'system', text: announcement, time: nowIso(), kind: 'question' }, this.config.timings.maxTranscript);
      this.logEvent('question_asked', { request_id: this.state.pendingQuestion.requestId }, 'executor');
      this.touch(true);
      return new Promise((resolve) => {
        let settled = false;
        const finish = (answer) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          this.questionResolvers.delete(id);
          if (this.state.pendingQuestion?.id === id) this.state.pendingQuestion = null;
          if (this.state.state === 'waiting' && !this.state.pendingApproval) {
            this.state.state = ['confirmed', 'dispatching', 'running', 'awaiting_review'].includes(previousState) ? previousState : 'running';
          }
          this.logEvent('question_answered', { request_id: request.requestId || request.wait?.callId || id }, 'owner');
          this.touch(true);
          resolve(answer);
        };
        const timer = setTimeout(() => finish({ answers: [] }), timeoutMs);
        this.questionResolvers.set(id, finish);
        Promise.resolve().then(() => next()).then((answer) => {
          if (answer && Array.isArray(answer.answers)) finish(answer);
        }).catch(() => { /* fail-closed timer/owner answer remains */ });
        if (request.signal) {
          if (request.signal.aborted) finish({ answers: [] });
          else request.signal.addEventListener('abort', () => finish({ answers: [] }), { once: true });
        }
      });
    } catch {
      return next();
    }
  }

  resolveApprovalDecision(id, decision, source = 'хозяин') {
    const finish = this.approvalResolvers.get(id);
    if (!finish) return false;
    pushTranscript(this.state, { role: 'system', text: `Подтверждение ${decision} (${source})`, time: nowIso(), kind: 'approval' }, this.config.timings.maxTranscript);
    finish(decision);
    return true;
  }

  answerApproval(id, decision) {
    const value = String(decision || '');
    if (!['allowed-once', 'rejected', 'cancelled'].includes(value)) {
      this.setError(`недопустимое решение approval: ${value}`);
      return this.snapshot();
    }
    if (!this.state.pendingApproval || this.state.pendingApproval.id !== String(id || '')) {
      this.setError('нет ожидающего approval с таким id');
      return this.snapshot();
    }
    this.resolveApprovalDecision(String(id), value, 'UI/хозяин');
    return this.snapshot();
  }

  resolveQuestionAnswer(id, answer, source = 'хозяин') {
    const finish = this.questionResolvers.get(id);
    if (!finish) return false;
    pushTranscript(this.state, { role: 'system', text: `Ответ на вопрос исполнителя получен (${source})`, time: nowIso(), kind: 'question' }, this.config.timings.maxTranscript);
    finish(answer);
    return true;
  }

  answerQuestion(id, answersJson) {
    let parsed;
    try {
      parsed = typeof answersJson === 'string' ? JSON.parse(answersJson) : answersJson;
    } catch {
      this.setError('неверный JSON ответа на вопрос');
      return this.snapshot();
    }
    const answer = parsed && Array.isArray(parsed.answers) ? parsed : null;
    if (!answer) {
      this.setError('ответ на вопрос должен иметь вид {answers:[...]}');
      return this.snapshot();
    }
    if (!this.state.pendingQuestion || this.state.pendingQuestion.id !== String(id || '')) {
      this.setError('нет ожидающего вопроса с таким id');
      return this.snapshot();
    }
    this.resolveQuestionAnswer(String(id), answer, 'UI/хозяин');
    return this.snapshot();
  }

  // ---- Speech / UI --------------------------------------------------------

  async transcribe(audioData, mime, language) {
    return transcribeAudio({
      config: this.config,
      audioData,
      mime: mime || 'audio/webm',
      language: language || this.config.voice.language,
    });
  }

  async synthesize(text) {
    return synthesizeSpeech({ config: this.config, text });
  }

  ackSpeech(id) {
    const removed = acknowledgeSpeech(this.state, String(id || ''));
    if (removed) this.touch(true);
    return { ok: true, removed };
  }

  interruptSpeech(id, fraction) {
    const speechId = String(id || '');
    const queue = this.state.speechQueue || [];
    const index = queue.findIndex((item) => item.id === speechId);
    if (index < 0) return { ok: true, removed: false, interrupted: false };
    const item = queue[index];
    if (item.streaming && this.operatorAbort && !this.operatorAbort.signal.aborted) {
      // Barge-in cancels the producer, not only queued audio. Otherwise the
      // local model keeps decoding into the void while the next utterance waits.
      this.operatorAbort.abort();
      trace('host', 'model-abort-barge-in', { scope: this.scopeLabel(), speechId, itemId: item.id });
    }
    queue.splice(index, 1);
    const ratio = Math.max(0, Math.min(1, Number(fraction) || 0));
    const spoken = spokenPrefix(item.text, ratio);
    const interruptedText = spokenHistoryEntry(item.text, ratio, true);
    if (item.streaming) {
      this.state.streamingInterruption = {
        itemId: speechId,
        itemText: item.text,
        spoken,
        interruptedText,
        ratio,
        time: nowIso(),
      };
    }
    let dialogueUpdated = false;
    try {
      if (this.host && typeof this.host.markDialogueInterrupted === 'function') {
        dialogueUpdated = this.host.markDialogueInterrupted(item.text, interruptedText, speechId);
      }
      if (dialogueUpdated && this.host && typeof this.host.setPendingInterruption === 'function') {
        this.host.setPendingInterruption(spoken.slice(-240));
      }
    } catch { /* interruption bookkeeping must not break playback */ }
    try {
      const transcript = this.state.transcript || [];
      for (let i = transcript.length - 1; i >= 0; i -= 1) {
        const entry = transcript[i];
        if (entry.role === 'operator' && (String(entry.speechId || '') === speechId || cleanSpeechText(entry.text) === item.text)) {
          entry.text = interruptedText;
          break;
        }
      }
    } catch { /* ignore */ }
    this.state.lastInterruption = {
      speech_id: speechId,
      fraction: ratio,
      spoken_text: spoken,
      time: nowIso(),
    };
    this.touch(true);
    return { ok: true, removed: true, interrupted: true, speech_id: speechId, fraction: ratio, spoken_text: spoken };
  }

  voiceUiAction(action, params = '') {
    const id = String(action || '').trim();
    if (!UI_ACTIONS.includes(id)) return { ok: false, reason: `действие "${id}" не входит в allowlist UI` };
    const item = { id: randomUUID(), action: id, params: String(params || ''), time: nowIso() };
    this.state.uiActions.push(item);
    if (this.state.uiActions.length > 20) this.state.uiActions.splice(0, this.state.uiActions.length - 20);
    this.touch();
    return { ok: true, id: item.id };
  }

  ackUiAction(id) {
    const before = this.state.uiActions.length;
    this.state.uiActions = this.state.uiActions.filter((item) => item.id !== String(id || ''));
    if (this.state.uiActions.length !== before) this.touch();
    return { ok: true };
  }

  conversationLog(event, data = {}) {
    try {
      if (!this.conversationLogDir) {
        const stateDir = this.config.stateDir || join(homedir(), '.dsh', 'voice-operator');
        this.conversationLogDir = join(stateDir, 'conversation-logs');
      }
      mkdirSync(this.conversationLogDir, { recursive: true });
      const now = new Date();
      this.conversationLogSeq = (Number(this.conversationLogSeq) || 0) + 1;
      const record = {
        seq: this.conversationLogSeq,
        ts: now.toISOString(),
        scope: this.scopeLabel(),
        event,
        ...data,
      };
      appendFileSync(join(this.conversationLogDir, `${now.toISOString().slice(0, 10)}.jsonl`), `${JSON.stringify(record)}\n`, 'utf8');
    } catch { /* debug journal must never break a voice turn */ }
  }

  executorStatus() {
    return {
      ok: true,
      state: this.state.state,
      taskId: this.state.taskId,
      executorSessionId: this.state.executorSessionId,
      requestedModel: this.state.requestedModel,
      appliedModel: this.state.appliedModel,
      accessTier: this.state.accessTier,
      lastError: this.state.lastError,
      lastAssistantMessage: this.state.lastAssistantMessage.slice(0, 2000),
      highlights: this.state.highlights.slice(-10),
    };
  }
}

const ACTIVE_TASK_STATES = new Set(['confirmed', 'dispatching', 'running', 'waiting', 'awaiting_review']);

/**
 * Host-facing service with one global `VoiceConductor` runtime shared by every
 * DSH session and project. Panel session ids only inform which session is
 * currently visible; the operator state, dialogue, speech queue, UI actions and
 * task targeting are global.
 */
export class VoiceOperatorService extends TypertRemoteService {
  constructor(ctx, config) {
    super(ctx, 'voiceOperator');
    this.ctx = ctx;
    this.config = config;
    this.runtimes = new Map();
    this.activeSessionId = '';
    this.sessionActivity = new Map();
    // Активные compaction/start…compaction/end по полному id сессии.
    // Нужны HUD/левой панели и как явный барьер для idle-рестарта.
    this.activeCompactions = new Map();
    this.sessionActivityFile = join(this.stateDir(), 'session-activity.json');
    // Видимые переходы статусов сессий для диагностики HUD. В отличие от
    // heartbeat-файла native-status.json хранит историю между рестартами.
    this.statusHistoryFile = join(this.stateDir(), 'native-status-history.json');
    try {
      this.statusHistory = normalizeStatusHistory(readJson(this.statusHistoryFile, {}), Date.now());
    } catch { this.statusHistory = normalizeStatusHistory({}, Date.now()); }
    try {
      const savedActivity = readJson(this.sessionActivityFile, {});
      for (const [sid, item] of Object.entries(savedActivity || {})) {
        if (!sid || !item || typeof item !== 'object') continue;
        const legacyLabel = (text) => {
          const value = String(text || '');
          // Старые снимки activity успели записать в HUD только обёртку
          // PowerShell here-string. Восстановить команду из неё нельзя —
          // лучше не показывать бессмысленное «Команда: @'».
          if (/^Команда:\s*@['"]?$/.test(value.trim())) return '';
          return /^[a-z0-9_.:-]+$/i.test(value) ? describeToolActivity(value, {}) : value;
        };
        this.sessionActivity.set(sid, {
          // version 2: до неё пути из shell/exec ошибочно считались записью.
          writePaths: new Map(Number(item.version) >= 2 && Array.isArray(item.writePaths) ? item.writePaths : []),
          version: 2,
          lastAction: legacyLabel(item.lastAction),
          lastTool: String(item.lastTool || ''),
          recentActions: Array.isArray(item.recentActions) ? item.recentActions.slice(-5).map((entry) => ({ ...entry, text: legacyLabel(entry.text) })).filter((entry) => entry.text) : [],
          updatedAt: Number(item.updatedAt || 0),
          lastPromptAt: Number(item.lastPromptAt || 0),
          lastTurnEndAt: Number(item.lastTurnEndAt || 0),
        });
      }
    } catch { /* activity is advisory */ }
    this.resultNotices = {};
    this.resultNoticesFile = join(this.stateDir(), 'result-notices.json');
    try {
      const savedNotices = readJson(this.resultNoticesFile, {});
      if (savedNotices && typeof savedNotices === 'object' && !Array.isArray(savedNotices)) this.resultNotices = savedNotices;
    } catch { this.resultNotices = {}; }
    this.dialogue = [];
    this.dialogueSummary = '';
    this.pendingInterruption = '';
    this.loopbackProc = null;
    this.loadState = null;
    this.lastLoadedModel = '';
    this.voiceRecoveryFor = '';
    this.voiceRecoveryTimer = null;
    this.sttWarmAt = 0;
    this.warmSpeechAt = 0;
    this.dialogueFile = join(this.stateDir(), 'dialogue.json');
    this.dialogueSummaryFile = join(this.stateDir(), 'dialogue-summary.txt');
    try {
      const loaded = readJson(this.dialogueFile, []);
      if (Array.isArray(loaded)) this.dialogue = loaded.filter((item) => item && typeof item === 'object' && typeof item.role === 'string').slice(-80);
      // Drop broken tool-call pairs (e.g. assistant tool_calls without tool results)
      // from the persisted stack instead of re-dropping them on every model call.
      if (this.dialogue.length) {
        const cleaned = this.sanitizeDialogueList(this.dialogue);
        if (cleaned.length !== this.dialogue.length || JSON.stringify(cleaned) !== JSON.stringify(this.dialogue)) {
          this.dialogue = cleaned;
          this.persistDialogue();
        }
      }
    } catch { this.dialogue = []; }
    try {
      if (existsSync(this.dialogueSummaryFile)) this.dialogueSummary = readFileSync(this.dialogueSummaryFile, 'utf8').trim();
    } catch { this.dialogueSummary = ''; }
    this.preferences = this.loadPreferences();
    this.recoverSessions();
    this.speculative = new SpeculativeController({
      ...(this.config.speculative || {}),
      enabled: this.config.speculative?.enabled !== false,
      stateDir: this.stateDir(),
      journalFile: join(this.stateDir(), 'speculation', 'journal.jsonl'),
      adapter: this.createSpeculativeAdapter(),
    });
  }

  stateDir() {
    return this.config.stateDir || join(homedir(), '.dsh', 'voice-operator');
  }

  conversationLog(event, data = {}) {
    try {
      if (!this.conversationLogDir) this.conversationLogDir = join(this.stateDir(), 'conversation-logs');
      mkdirSync(this.conversationLogDir, { recursive: true });
      const now = new Date();
      this.conversationLogSeq = (Number(this.conversationLogSeq) || 0) + 1;
      const record = { seq: this.conversationLogSeq, ts: now.toISOString(), scope: this.scopeLabel(), event, ...data };
      appendFileSync(join(this.conversationLogDir, `${now.toISOString().slice(0, 10)}.jsonl`), `${JSON.stringify(record)}\n`, 'utf8');
    } catch { /* debug journal must never break a voice turn */ }
  }

  dialogueEntrySize(entry) {
    const content = String(entry?.content ?? '').length;
    const calls = Array.isArray(entry?.tool_calls) ? JSON.stringify(entry.tool_calls).length : 0;
    return content + calls + 32;
  }

  sanitizeDialogueList(list) {
    const { messages, dropped } = sanitizeToolPairs(list);
    if (dropped) trace('host', 'dialogue-dangling-tool-calls-dropped', { dropped });
    return messages;
  }

  recentDialogue(maxChars = 0) {
    const budget = Number(maxChars) || Number(this.config.operator?.dialogueMaxChars) || 18000;
    // Never return an empty/current-turn-less window just because the soft
    // character budget was crossed. The whole tail from the latest user is
    // mandatory; only complete older user-anchored turns may be omitted.
    const window = selectDialogueWindow(this.dialogue, { maxChars: budget, maxItems: 60 });
    const signature = `${window.stats.droppedEntries}/${window.stats.sentChars}/${window.stats.currentTurnOverBudget}`;
    if (this.lastDialogueWindowSignature !== signature) {
      this.lastDialogueWindowSignature = signature;
      trace('host', 'dialogue-window-selected', {
        anchored: window.stats.anchored,
        droppedEntries: window.stats.droppedEntries,
        keptOlderGroups: window.stats.keptOlderGroups,
        currentTurnChars: window.stats.currentTurnChars,
        sentChars: window.stats.sentChars,
        overBudget: window.stats.currentTurnOverBudget,
      });
    }
    return window.messages;
  }

  applyDialogueCompaction(removeCount, summary) {
    const count = Math.max(0, Math.min(this.dialogue.length, Math.floor(Number(removeCount) || 0)));
    if (count > 0) this.dialogue = this.dialogue.slice(count);
    if (summary !== undefined) {
      const max = Number(this.config.operator?.dialogueSummaryMaxChars) || 2400;
      this.dialogueSummary = String(summary || '').trim().slice(0, max);
      try { writeFileSync(this.dialogueSummaryFile, this.dialogueSummary ? `${this.dialogueSummary}\n` : '', 'utf8'); } catch { /* ignore */ }
    }
    this.persistDialogue();
  }

  appendDialogue(entry) {
    if (!entry || !entry.role) return;
    const clean = { role: String(entry.role) };
    if (entry.content !== undefined) clean.content = String(entry.content ?? '');
    if (Array.isArray(entry.tool_calls) && entry.tool_calls.length) clean.tool_calls = entry.tool_calls;
    if (entry.tool_call_id !== undefined) clean.tool_call_id = String(entry.tool_call_id);
    if (entry.internal === true) {
      clean.internal = true;
      if (entry.internalKind) clean.internalKind = String(entry.internalKind);
    }
    this.conversationLog('dialogue-append', { entry: clean });
    this.dialogue.push(clean);
    if (this.dialogue.length > 80) {
      let drop = this.dialogue.length - 80;
      while (drop < this.dialogue.length && this.dialogue[drop].role !== 'user') drop += 1;
      if (drop > 0 && drop < this.dialogue.length) this.dialogue = this.dialogue.slice(drop);
      else this.dialogue = this.dialogue.slice(-80);
    }
    this.persistDialogue();
  }

  beginStreamingAssistant() {
    const entry = { role: 'assistant', content: '' };
    this.dialogue.push(entry);
    if (this.dialogue.length > 80) {
      let drop = this.dialogue.length - 80;
      while (drop < this.dialogue.length && this.dialogue[drop].role !== 'user') drop += 1;
      if (drop > 0 && drop < this.dialogue.length) this.dialogue = this.dialogue.slice(drop);
      else this.dialogue = this.dialogue.slice(-80);
    }
    return entry;
  }

  persistDialogue() {
    try { writeJson(this.dialogueFile, this.dialogue.slice(-80)); } catch { /* ignore */ }
  }

  markDialogueInterrupted(itemText, interruptedText, speechId = '') {
    const target = String(itemText ?? '');
    if (!target) return false;
    // Streaming display may be ahead of TTS by an unspoken tail; the speechId
    // identifies the exact entry, then content is replaced by the spoken prefix.
    const index = findInterruptedDialogueEntryIndex(this.dialogue, target, speechId, cleanSpeechText);
    if (index < 0) return false;
    this.dialogue[index].content = String(interruptedText || '[interrupted]');
    this.persistDialogue();
    return true;
  }

  setPendingInterruption(text) {
    this.pendingInterruption = String(text ?? '').trim();
  }

  takePendingInterruption() {
    const note = this.pendingInterruption;
    this.pendingInterruption = '';
    return note || '';
  }

  preferencesFile() {
    return join(this.stateDir(), 'preferences.json');
  }

  normalizePreferences(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const operatorModel = String(raw.operatorModel ?? raw.operator_model ?? '').trim();
    const contextTokens = Number(raw.contextTokens ?? raw.context_tokens ?? 0);
    const out = {};
    if (operatorModel) out.operatorModel = operatorModel;
    if (CONTEXT_TOKEN_OPTIONS.includes(contextTokens)) out.contextTokens = contextTokens;
    if (!Object.keys(out).length) return null;
    out.updatedAt = raw.updatedAt ? String(raw.updatedAt) : nowIso();
    return out;
  }

  loadPreferences() {
    try {
      const fromFile = this.normalizePreferences(readJson(this.preferencesFile(), null));
      if (fromFile) return fromFile;
    } catch { /* ignore corrupt preferences */ }
    // Migrate from an existing runtime state. The shared/default state is
    // updated by loadModel across runtimes, so prefer it, then the newest state.
    try {
      const dir = join(this.stateDir(), 'sessions');
      if (!existsSync(dir)) return null;
      const records = [];
      for (const name of readdirSync(dir)) {
        if (!name.endsWith('.json')) continue;
        const saved = readJson(join(dir, name), null);
        if (!saved || typeof saved !== 'object' || !saved.options) continue;
        records.push({ name, saved });
      }
      const chosen = records.find((entry) => entry.name === 'default.json')
        || records.sort((a, b) => String(b.saved.updatedAt || '').localeCompare(String(a.saved.updatedAt || '')))[0];
      if (!chosen) return null;
      const migrated = this.normalizePreferences({
        operatorModel: chosen.saved.options.operatorModel || chosen.saved.operatorModel || '',
        contextTokens: chosen.saved.options.contextTokens,
        updatedAt: chosen.saved.updatedAt || nowIso(),
      });
      if (migrated) {
        try { writeJson(this.preferencesFile(), migrated); } catch { /* ignore */ }
        return migrated;
      }
    } catch { /* ignore migration errors */ }
    return null;
  }

  applyPreferencesToRuntime(runtime, persist = true) {
    const prefs = this.preferences;
    if (!runtime || !runtime.state || !runtime.state.options || !prefs) return false;
    let changed = false;
    if (prefs.operatorModel && runtime.state.options.operatorModel !== prefs.operatorModel) {
      runtime.state.options.operatorModel = prefs.operatorModel;
      runtime.state.operatorModel = prefs.operatorModel;
      changed = true;
    }
    if (prefs.contextTokens && runtime.state.options.contextTokens !== prefs.contextTokens) {
      runtime.state.options.contextTokens = prefs.contextTokens;
      changed = true;
    }
    if (changed) runtime.touch(persist);
    return changed;
  }

  rememberPreferences(sourceRuntime) {
    if (!sourceRuntime || !sourceRuntime.state || !sourceRuntime.state.options) return;
    const opts = sourceRuntime.state.options;
    const next = this.normalizePreferences({
      operatorModel: opts.operatorModel,
      contextTokens: opts.contextTokens,
      updatedAt: nowIso(),
    });
    if (!next) return;
    this.preferences = next;
    try { writeJson(this.preferencesFile(), next); } catch { /* ignore */ }
    for (const runtime of this.runtimes.values()) {
      if (runtime === sourceRuntime) continue;
      let changed = false;
      if (next.operatorModel && runtime.state.options.operatorModel !== next.operatorModel) {
        runtime.state.options.operatorModel = next.operatorModel;
        runtime.state.operatorModel = next.operatorModel;
        changed = true;
      }
      if (next.contextTokens && runtime.state.options.contextTokens !== next.contextTokens) {
        runtime.state.options.contextTokens = next.contextTokens;
        changed = true;
      }
      if (changed) runtime.touch(true);
    }
    trace('host', 'preferences-saved', { operatorModel: next.operatorModel || '', contextTokens: next.contextTokens || 0 });
  }

  recoverSessions() {
    // Legacy per-session state files remain on disk untouched; the single
    // global operator state lives in sessions/default.json.
    this.runtime('');
  }

  runtime(scopeId) {
    // The voice operator is global: every panel and remote call shares one
    // conductor, history, task state, speech queue and UI-action queue.
    let runtime = this.runtimes.get('');
    if (!runtime) {
      runtime = new VoiceConductor(this.ctx, this.config, this, '');
      this.runtimes.set('', runtime);
      this.applyPreferencesToRuntime(runtime, true);
      void Promise.resolve().then(() => runtime.refreshCatalog()).catch(() => {});
    }
    return runtime;
  }

  focusRuntimeSession(scopeId, source = 'client') {
    const id = String(scopeId || '').trim();
    if (!id) return false;
    this.activeSessionId = id;
    const runtime = this.runtime('');
    return runtime.focusOwnerSession(id, source);
  }

  repairMachineSessionTitles() {
    return this.runtime('').repairMachineSessionTitles();
  }

  findPendingRuntime(field, id) {
    const wanted = String(id || '');
    for (const runtime of this.runtimes.values()) {
      if (runtime.state[field] && runtime.state[field].id === wanted) return runtime;
    }
    return null;
  }

  // ---- Remote surface -----------------------------------------------------

  withLoadState(snap) {
    if (!snap || typeof snap !== 'object') return snap;
    return { ...snap, modelLoad: this.publicLoadState() };
  }

  snapshot(scopeId) {
    const runtime = this.runtime(scopeId);
    const snap = this.withLoadState(runtime.snapshot());
    const sid = String(scopeId || runtime.currentSessionId() || '').trim();
    const notice = sid ? this.resultNotices[sid] : null;
    return notice ? { ...snap, unreadResult: notice } : snap;
  }

  persistResultNotices() {
    try { writeFileSync(this.resultNoticesFile, JSON.stringify(this.resultNotices, null, 2) + '\n', 'utf8'); } catch { /* best-effort like other operator state */ }
  }

  markSessionResult(sessionId, summary, stateName = 'done') {
    const sid = String(sessionId || '').trim();
    const text = String(summary || '').trim();
    if (!sid || !text) return;
    this.resultNotices[sid] = { summary: text.slice(0, 500), state: String(stateName || 'done'), at: new Date().toISOString(), read: false };
    this.persistResultNotices();
  }

  getUnreadResult(sessionId) {
    const notice = this.resultNotices[String(sessionId || '').trim()];
    return notice && !notice.read ? notice : null;
  }

  consumeSessionResult(sessionId) {
    const sid = String(sessionId || '').trim();
    const notice = this.resultNotices[sid];
    if (!notice) return null;
    delete this.resultNotices[sid];
    this.persistResultNotices();
    return notice;
  }

  observeSessionActivity(session, event) {
    const sid = String(session?.id || '');
    if (!sid || !event) return;
    const type = String(event.type || '');
    if (!['turn/start', 'tool/call', 'turn/end', 'user/message'].includes(type)) return;
    const prev = this.sessionActivity.get(sid) || { writePaths: new Map(), lastAction: '', lastTool: '', recentActions: [], updatedAt: 0, lastPromptAt: 0, lastTurnEndAt: 0 };
    const now = Date.now();
    const rawTime = Number(event.time);
    const messageAt = Number.isFinite(rawTime) && rawTime > 0 ? rawTime : (Date.parse(String(event.time || '')) || now);
    prev.lastPromptAt = Number(prev.lastPromptAt || 0);
    prev.lastTurnEndAt = Number(prev.lastTurnEndAt || 0);
    // Порядок HUD двигают только промпт владельца и завершение хода.
    if (type === 'user/message') prev.lastPromptAt = messageAt;
    if (type === 'turn/end') prev.lastTurnEndAt = messageAt;
    prev.updatedAt = now;
    if (type === 'turn/start') { prev.lastAction = 'работает'; prev.recentActions = [...(prev.recentActions || []), { text: 'начат ход', at: now }].slice(-5); }
    if (type === 'turn/end') { prev.lastAction = 'ход завершён'; prev.recentActions = [...(prev.recentActions || []), { text: 'ход завершён', at: now }].slice(-5); }
    if (type === 'tool/call') {
      const data = event.data || {};
      const name = String(data.name || data.tool || data.toolName || 'tool');
      const raw = data.arguments !== undefined ? data.arguments : (data.args !== undefined ? data.args : data.input);
      const description = describeToolActivity(name, raw);
      prev.lastAction = description;
      prev.lastTool = name;
      prev.recentActions = [...(prev.recentActions || []), { text: description, at: now }].slice(-5);
      {
        const paths = writtenPathsForCall(name, raw);
        for (const path of paths) prev.writePaths.set(path, now);
        for (const [path, at] of prev.writePaths) if (now - at > 20 * 60 * 1000) prev.writePaths.delete(path);
      }
    }
    this.sessionActivity.set(sid, prev);
    try {
      const serialized = {};
      for (const [key, item] of this.sessionActivity) {
        serialized[key] = { version: 3, writePaths: [...item.writePaths.entries()], lastAction: item.lastAction || '', lastTool: item.lastTool || '', recentActions: Array.isArray(item.recentActions) ? item.recentActions.slice(-5) : [], updatedAt: Number(item.updatedAt || 0), lastPromptAt: Number(item.lastPromptAt || 0), lastTurnEndAt: Number(item.lastTurnEndAt || 0) };
      }
      writeFileSync(this.sessionActivityFile, JSON.stringify(serialized, null, 2) + '\n', 'utf8');
    } catch { /* advisory, must not affect work */ }
  }

  async overview(activeSessionId) {
    const runtime = this.runtime('');
    const activeId = String(activeSessionId || this.activeSessionId || runtime.currentSessionId() || '').trim();
    const rows = await runtime.sessionCatalog();
    const recentNow = Date.now();
    const activeStates = new Set(['confirmed', 'dispatching', 'running', 'waiting', 'awaiting_review']);
    const isActive = (row) => !!row.running || activeStates.has(row.state?.state);
    const compactingIds = new Set(compactionPresence(this.activeCompactions)?.sessionIds || []);
    const mappedSessions = rows
      .filter((row) => isActive(row) || row.sessionId === activeId || compactingIds.has(row.sessionId) || isWithinRecentHours(row.updatedAt, recentNow, 12))
      .map((row) => {
        const activity = this.sessionActivity.get(row.sessionId);
        const last = this.sessionActivity.get(row.sessionId)?.lastAction || '';
        const recentHighlight = Array.isArray(row.state?.highlights) && row.state.highlights.length
          ? row.state.highlights[row.state.highlights.length - 1]?.text : '';
        return {
          sessionId: row.sessionId,
          shortId: row.sessionId.replace(/^session-/, '').slice(0, 8),
          title: row.title,
          workspace: row.workspace,
          running: !!row.running,
          active: isActive(row),
          current: row.sessionId === activeId,
          updatedAt: Number(row.updatedAt || activity?.updatedAt || 0),
          lastPromptAt: Number(activity?.lastPromptAt || 0),
          lastTurnEndAt: Number(activity?.lastTurnEndAt || 0),
          freshnessAt: sessionFreshnessAt(activity, row),
          unread: !!this.getUnreadResult(row.sessionId),
          unreadSummary: this.getUnreadResult(row.sessionId)?.summary || '',
          status: this.getUnreadResult(row.sessionId) ? 'новый результат не просмотрен' : runtime.sessionStatusText(row),
          action: String(activity?.lastAction || recentHighlight || '').slice(0, 120),
          recentActions: Array.isArray(activity?.recentActions) && activity.recentActions.length
            ? activity.recentActions.slice(-5).map((entry) => ({ text: String(entry.text || '').slice(0, 100), at: Number(entry.at || 0) }))
            : (Array.isArray(row.state?.highlights) ? row.state.highlights.slice(-5).map((entry) => ({ text: String(entry.text || '').slice(0, 100), at: Date.parse(entry.time || '') || 0 })) : []),
        };
      });
    const sessions = sortSessionsByFreshness(mappedSessions);
    const conflicts = findSessionOverlaps(rows);
    for (const conflict of conflicts) {
      const a = this.sessionActivity.get(conflict.a);
      const b = this.sessionActivity.get(conflict.b);
      const sharedPaths = a && b ? sharedWritePaths(a.writePaths, b.writePaths) : [];
      if (sharedPaths.length) { conflict.kind = 'file'; conflict.reason = sharedPaths.join(', '); conflict.severity = 'high'; }
    }
    const activeIds = sessions.filter((item) => item.active).map((item) => item.sessionId);
    for (let i = 0; i < activeIds.length; i += 1) {
      for (let j = i + 1; j < activeIds.length; j += 1) {
        const a = activeIds[i]; const b = activeIds[j];
        if (conflicts.some((item) => (item.a === a && item.b === b) || (item.a === b && item.b === a))) continue;
        const pa = this.sessionActivity.get(a); const pb = this.sessionActivity.get(b);
        if (!pa || !pb) continue;
        const shared = sharedWritePaths(pa.writePaths, pb.writePaths);
        if (!shared.length) continue;
        const at = sessions.find((item) => item.sessionId === a); const bt = sessions.find((item) => item.sessionId === b);
        conflicts.push({ a, b, aTitle: at?.title || a, bTitle: bt?.title || b, kind: 'file', reason: shared.join(', '), similarity: 100, severity: 'high' });
      }
    }
    let quotaSnapshot = null;
    try {
      const file = join(runtime.workspaceDir(), 'hub', '.state', 'metrics', 'quota-state.json');
      if (existsSync(file)) quotaSnapshot = JSON.parse(readFileSync(file, 'utf8'));
    } catch { /* optional quota snapshot */ }
    let info = { model: { provider: '', model: '' } };
    try { const agent = await runtime.resolveExecutorAgent(activeId).catch(() => null); if (agent) info = runtime.liveExecutorInfo(agent.id); } catch { /* optional */ }
    const operatorModel = String(runtime.state.options?.operatorModel || this.config.operator?.model || '');
    let voiceReady = false;
    let operatorModelLoaded = false;
    try {
      const modelState = await this.modelStatus(operatorModel);
      voiceReady = !!modelState.allLoaded;
      operatorModelLoaded = modelState.modelLoaded === true;
    } catch { voiceReady = false; operatorModelLoaded = false; }
    // Глобальные операторские присутствия (ниже приоритетом, чем нативные
    // статусы сессий и «Печать…»). Это не состояния агентов.
    let restartInfo = null;
    try {
      const request = JSON.parse(readFileSync(join(this.stateDir(), 'restart-request.json'), 'utf8'));
      if (request && (request.status === 'pending' || request.status === 'running')) {
        const requestedSession = String(request.sessionId || '');
        let progress = null;
        try { progress = JSON.parse(readFileSync(join(this.stateDir(), 'restart-progress.json'), 'utf8')); } catch { /* старый скрипт ещё не пишет прогресс */ }
        const view = restartPresence(request, progress, Date.now()) || { phase: request.status, label: request.status === 'pending' ? 'Ждёт рестарта' : 'Перезапуск…' };
        restartInfo = {
          phase: view.phase,
          label: view.label,
          ...(view.remainingSec === undefined ? {} : { remainingSec: view.remainingSec }),
          sessionId: requestedSession === '__current_view__' ? activeId : requestedSession,
        };
      }
    } catch { /* no active restart request */ }
    let openSessionRequest = null;
    try {
      const focus = JSON.parse(readFileSync(join(this.stateDir(), 'open-session-request.json'), 'utf8'));
      if (focus && focus.id && focus.sessionId) openSessionRequest = { id: String(focus.id), sessionId: String(focus.sessionId), at: Number(focus.at || 0) };
    } catch { /* no pending focus */ }
    let inboxInfo = null;
    try {
      const watcherFile = join(runtime.workspaceDir(), 'kit', 'operator', 'tools', 'inbox-watcher', 'service-state.json');
      const watcher = JSON.parse(readFileSync(watcherFile, 'utf8'));
      const active = Object.entries(watcher || {}).filter(([, item]) => item && ['running', 'retry_wait'].includes(item.status));
      if (active.length) {
        const phases = new Set(active.map(([, item]) => item.status));
        const sessions = [];
        for (const [id] of active) {
          try {
            const claim = JSON.parse(readFileSync(join(runtime.workspaceDir(), 'hub', '.state', 'inbox-claims', `${id}.json`), 'utf8'));
            if (claim?.sessionId) sessions.push(String(claim.sessionId));
          } catch { /* claim may not exist */ }
        }
        inboxInfo = {
          phase: phases.has('running') ? 'running' : 'retry_wait',
          label: phases.has('running') ? 'Отработка инбокса' : 'Ожидание отработки инбокса',
          ids: active.map(([id]) => id),
          sessionIds: sessions.length ? [...new Set(sessions)] : [activeId],
        };
      }
    } catch { /* no watcher state */ }
    return {
      at: new Date().toISOString(),
      activeSessionId: activeId,
      sessions,
      conflicts,
      quota: shortQuota(quotaSnapshot, info?.model?.provider, info?.model?.model),
      quotaWindows: Array.isArray(quotaSnapshot?.opencode?.windows)
      ? quotaSnapshot.opencode.windows.map((item) => ({ key: item.key, label: item.label || item.key, remainingPercent: item.remainingPercent, resetsAt: item.resetsAt || null, resetLabel: formatQuotaReset(item.resetsAt, recentNow) }))
        : [],
      quotaDeepseek: quotaSnapshot?.deepseek && typeof quotaSnapshot.deepseek === 'object'
        ? { ok: !!quotaSnapshot.deepseek.ok, available: !!quotaSnapshot.deepseek.available, wallets: Array.isArray(quotaSnapshot.deepseek.wallets) ? quotaSnapshot.deepseek.wallets.slice(0, 3) : [] }
        : null,
      quotaOtherProviders: Array.isArray(quotaSnapshot?.otherProviders) ? quotaSnapshot.otherProviders.slice(0, 12) : [],
      executorModel: info?.model?.ref || info?.model?.model || '',
      operatorModel,
      modelLoaded: operatorModelLoaded,
      voiceReady,
      operatorPresence: { restart: restartInfo, inbox: inboxInfo, compaction: compactionPresence(this.activeCompactions) },
      statusLogs: statusLogsForOverview(this.statusHistory, recentNow),
      openSessionRequest,
      contextUsage: operatorModelLoaded
        ? runtime.snapshot().contextUsage
        : buildContextUsage(runtime.state.options?.contextTokens, 0),
    };
  }

  poll(activeSessionId) {
    const activeKey = String(activeSessionId || '').trim();
    if (activeKey) this.activeSessionId = activeKey;
    const runtime = this.runtime('');
    if (activeKey && runtime.state.scopeSessionId !== activeKey) {
      runtime.state.scopeSessionId = activeKey;
      runtime.touch();
    }
    const speechQueue = [];
    const uiActions = [];
    let fallbackSeq = 0;
    for (const item of runtime.state.speechQueue || []) {
      const priority = Number.isFinite(Number(item.priority)) ? Number(item.priority) : speechPriority(item.kind);
      const seq = Number.isFinite(Number(item.seq)) ? Number(item.seq) : (fallbackSeq += 1);
      speechQueue.push({ ...item, priority, seq, scopeSessionId: item.scopeSessionId || runtime.currentSessionId() || null });
    }
    for (const item of runtime.state.uiActions || []) uiActions.push({ ...item, scopeSessionId: item.scopeSessionId || runtime.targetSessionId() || null });
    speechQueue.sort((a, b) => (Number(a.priority) - Number(b.priority)) || (Number(a.seq) - Number(b.seq)) || String(a.time || '').localeCompare(String(b.time || '')));
    return { ok: true, speechQueue, uiActions, activeSessionId: activeKey || this.activeSessionId || null };
  }

  createSpeculativeAdapter() {
    return {
      prefetchL0: async ({ prefix, intent, speechId }) => {
        const runtime = this.runtime('');
        const rows = await runtime.sessionCatalog();
        const queryTokens = normalizeSpeculativeText(intent?.query || '').split(' ').filter(Boolean);
        const currentId = runtime.targetSessionId() || runtime.currentSessionId() || '';
        const currentWorkspace = String(runtime.state?.executorWorkspace || this.config.workspace || '');
        const scoreRow = (row) => {
          if (!queryTokens.length) return -1;
          const hay = normalizeSpeculativeText([row.title, row.workspace, row.cwd, row.sessionId].filter(Boolean).join(' ')).split(' ');
          let score = 0;
          for (const token of queryTokens) {
            const matched = hay.some((word) => word === token || (token.length >= 3 && word.startsWith(token)));
            if (!matched) return -1;
            score += token.length >= 2 ? 1 : 0.25;
          }
          if (row.sessionId === currentId) score += 0.1;
          return score;
        };
        let matchedRow = null;
        let score = -1;
        for (const row of rows) {
          const value = scoreRow(row);
          if (value > score) {
            score = value;
            matchedRow = row;
          }
        }
        // A mutation without an explicit target applies to the current
        // session; a read without a query is catalog prefetch only.
        if (score < 0 && !intent?.explicitTarget && (intent?.type === 'mutate' || intent?.namesCurrent)) {
          matchedRow = rows.find((row) => row.sessionId === currentId) || null;
        }
        const workspacePath = matchedRow
          ? String(matchedRow.cwd || (isAbsolute(String(matchedRow.workspace || '')) ? matchedRow.workspace : '') || '')
          : '';
        const matched = matchedRow ? {
          sessionId: String(matchedRow.sessionId || ''),
          title: String(matchedRow.title || ''),
          workspace: String(matchedRow.workspace || ''),
          cwd: String(matchedRow.cwd || ''),
          workspacePath,
          status: String(runtime.sessionStatusText?.(matchedRow) || ''),
        } : null;
        let history = [];
        let trajectory = [];
        if (matched?.sessionId) {
          try { history = await runtime.readSessionHistory(matched.sessionId, 6) || []; } catch { history = []; }
          try { trajectory = await runtime.readSessionTrajectory(matched.sessionId, 8) || []; } catch { trajectory = []; }
        }
        const preview = history.slice(-2).map((item) => {
          const value = typeof item === 'string' ? item : (item?.text ?? item?.content ?? '');
          const text = String(value || '').replace(/\s+/g, ' ').trim().slice(0, 140);
          return text ? `[${String(item?.role || 'history')}] ${text}` : '';
        }).filter(Boolean).join(' | ');
        return {
          ok: true,
          candidates: rows.length,
          matched,
          workspacePath,
          currentWorkspace,
          historyMessages: Array.isArray(history) ? history.length : 0,
          trajectoryEvents: Array.isArray(trajectory) ? trajectory.length : 0,
          historyPreview: preview,
          draft: {
            draftOnly: true,
            title: matched?.title || (intent?.query ? `Подготовка: ${intent.query}` : 'Черновик по устной речи'),
            goal: String(prefix || '').slice(0, 240),
            targetSessionId: matched?.sessionId || '',
          },
          speechId,
        };
      },
      prepareL1: async ({ speechId, workspace }) => {
        if (this.config.speculative?.worktree === false) return { ok: false, skipped: 'worktree_disabled' };
        return prepareShadowWorktree({
          workspace,
          stateDir: this.stateDir(),
          speechId,
          requireClean: this.config.speculative?.worktreeRequireClean !== false,
          timeoutMs: Number(this.config.speculative?.worktreeTimeoutMs) || 8000,
        });
      },
      disposeL1: ({ result }) => disposeShadowWorktree({
        stateDir: this.stateDir(),
        result,
        timeoutMs: Number(this.config.speculative?.worktreeTimeoutMs) || 8000,
      }),
    };
  }

  async voiceSpeculativeEvent(event = {}) {
    try {
      const safe = {
        type: String(event?.type || '').slice(0, 40),
        text: String(event?.text ?? '').slice(0, 4000),
        at: Number(event?.at) || Date.now(),
        utteranceId: String(event?.utteranceId || '').slice(0, 80),
      };
      const result = await this.speculative.handleEvent(safe);
      if (safe.type === 'transcript' || safe.type === 'transcript-error' || safe.type === 'speech-cancelled') {
        trace('host', 'speculative-event', {
          type: safe.type, active: result?.active?.id || null, last: result?.last?.id || null,
          outcome: result?.last?.outcome || '', branches: result?.last?.branches?.map((branch) => `${branch.tier}:${branch.status}`) || [],
        });
      }
      return result;
    } catch (error) {
      trace('host', 'speculative-error', { error: error instanceof Error ? error.message : String(error) });
      return { ok: false, error: error instanceof Error ? error.message : String(error), active: null, last: null };
    }
  }

  voiceSpeculativeStatus() {
    return this.speculative.snapshot();
  }

  async voiceSpeculativeCancel(reason = 'owner-cancelled') {
    return this.speculative.cancelActive(String(reason || 'owner-cancelled').slice(0, 80));
  }

  async ownerMessage(text, scopeId) {
    const id = String(scopeId || '').trim();
    if (id) this.focusRuntimeSession(id, 'owner-message');
    const runtime = this.runtime('');
    try {
      // The client normally posts the final transcript before ownerMessage.
      // Calling finalize again is idempotent and covers older clients.
      await this.speculative.handleEvent({ type: 'transcript', text: String(text ?? ''), at: Date.now() });
      runtime.speculativeHint = this.speculative.consumeFinalHint();
    } catch (error) {
      runtime.speculativeHint = '';
      trace('host', 'speculative-finalize-error', { error: error instanceof Error ? error.message : String(error) });
    }
    return this.withLoadState(await runtime.ownerMessage(text));
  }

  async transcribe(audioData, mime, language) {
    const started = Date.now();
    trace('host', 'transcribe-start', { mime: mime || 'audio/webm', language: language || this.config.voice.language, audioChars: String(audioData || '').length });
    try {
      const result = await transcribeAudio({
        config: this.config,
        audioData,
        mime: mime || 'audio/webm',
        language: language || this.config.voice.language,
      });
      if (result && result.ok) this.sttWarmAt = Date.now();
      trace('host', 'transcribe-done', { ms: Date.now() - started, ok: !!(result && result.ok), text: String(result?.text || ''), error: result?.error || '' });
      return result;
    } catch (error) {
      trace('host', 'transcribe-error', { ms: Date.now() - started, error: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  }

  async synthesize(text) {
    const started = Date.now();
    trace('host', 'synthesize-start', { text: String(text || ''), len: String(text || '').length });
    try {
      const result = await synthesizeSpeech({ config: this.config, text });
      trace('host', 'synthesize-done', { ms: Date.now() - started, ok: !!(result && result.ok), mime: result?.mime || '', b64: String(result?.audioBase64 || '').length, error: result?.error || '' });
      return result;
    } catch (error) {
      trace('host', 'synthesize-error', { ms: Date.now() - started, error: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  }

  ackSpeech(id) {
    const speechId = String(id || '');
    let removed = false;
    for (const runtime of this.runtimes.values()) {
      const result = runtime.ackSpeech(speechId);
      if (result.removed) { removed = true; break; }
    }
    trace('host', 'speech-ack', { id: speechId, removed });
    return { ok: true, removed };
  }

  interruptSpeech(id, fraction) {
    const speechId = String(id || '');
    for (const runtime of this.runtimes.values()) {
      const result = runtime.interruptSpeech(speechId, fraction);
      if (result.removed) {
        trace('host', 'speech-interrupt', { id: speechId, fraction, result });
        return result;
      }
    }
    trace('host', 'speech-interrupt-miss', { id: speechId, fraction });
    return { ok: true, removed: false, interrupted: false };
  }

  stopSpeech() {
    for (const runtime of this.runtimes.values()) {
      try {
        if (runtime.detailFlushTimer) { clearTimeout(runtime.detailFlushTimer); runtime.detailFlushTimer = null; }
        runtime.pendingDetailHighlights = [];
      } catch { /* ignore */ }
      try {
        if (runtime.operatorAbort && !runtime.operatorAbort.signal.aborted) {
          runtime.operatorAbort.abort();
          trace('host', 'model-abort-speech-stop', { scope: runtime.scopeLabel() });
        }
      } catch { /* ignore */ }
      const before = runtime.state.speechQueue ? runtime.state.speechQueue.length : 0;
      if (before) {
        trace('host', 'speech-stop', { scope: runtime.scopeLabel(), cleared: before, items: runtime.state.speechQueue.map((item) => ({ id: item.id, kind: item.kind, text: String(item.text || '').slice(0, 100) })) });
        runtime.state.speechQueue = [];
        runtime.touch(true);
      }
    }
    return { ok: true };
  }

  clientTrace(entryJson, scopeId) {
    let entry = {};
    try { entry = JSON.parse(String(entryJson || '{}')); } catch { entry = { raw: String(entryJson || '').slice(0, 300) }; }
    const sid = String(scopeId || entry.scopeId || '');
    const event = String(entry.event || 'log');
    const data = { ...entry };
    delete data.event;
    delete data.scopeId;
    if (sid) data.scope = sid.slice(0, 8);
    trace('client', event, data);
    return { ok: true };
  }

  /**
   * Клиент присылает сюда ровно тот снимок uiSession.sessionStatus, по которому
   * рисует левая панель DSH. Храним только идентификаторы и булевы состояния:
   * dsh-restart считает сессию занятой при running или pendingInteraction.
   */
  reportNativeStatus(statusJson) {
    try {
      const raw = typeof statusJson === 'string' ? JSON.parse(statusJson || '{}') : (statusJson || {});
      const wrapped = !!(raw && raw.statuses && typeof raw.statuses === 'object');
      const source = wrapped ? raw.statuses : raw;
      const typingRaw = wrapped && raw.typing && typeof raw.typing === 'object' ? raw.typing : null;
      const typingDebug = wrapped && raw.typingDebug && typeof raw.typingDebug === 'object' ? raw.typingDebug : null;
      const autofocusView = wrapped && raw.autofocusView && typeof raw.autofocusView === 'object' ? raw.autofocusView : null;
      const viewSessionId = wrapped ? String(raw.viewSessionId || '') : '';
      const statuses = {};
      for (const [sid, item] of Object.entries(source || {})) {
        if (!sid || !item || typeof item !== 'object') continue;
        statuses[String(sid)] = {
          running: item.running === true,
          pendingInteraction: item.pendingInteraction ? (typeof item.pendingInteraction === 'string' ? item.pendingInteraction : String(item.pendingInteraction.kind || 'pending')) : null,
          completionUnread: item.completionUnread === true,
          completionFailed: item.completionFailed === true,
        };
      }
      const file = join(this.stateDir(), 'native-status.json');
      const tmp = `${file}.tmp-${process.pid}`;
      const typing = typingRaw && Number.isFinite(Number(typingRaw.at)) && Number(typingRaw.at) > 0
        ? { sessionId: String(typingRaw.sessionId || ''), at: Number(typingRaw.at) }
        : null;
      const now = Date.now();
      // Компактирование не отражается в running (ручной /compact — maintenance),
      // поэтому передаём его вместе с heartbeat для явной блокировки рестарта.
      const compactions = serializeCompactions(this.activeCompactions);
      writeFileSync(tmp, JSON.stringify({ at: now, statuses, typing, compactions, typingDebug, autofocusView, viewSessionId }) + '\n', 'utf8');
      renameSync(tmp, file);
      // История пишется из того же снимка, что реально отрисовывает HUD:
      // включая «Печать…», компактирование, инбокс и рестарт. Обычный
      // heartbeat без смены подписи/тона ничего не добавляет.
      if (wrapped && raw.displayStatuses && typeof raw.displayStatuses === 'object') {
        if (!this.statusHistory) this.statusHistory = normalizeStatusHistory({}, now);
        if (recordDisplayStatuses(this.statusHistory, raw.displayStatuses, now)) {
          try {
            const historyTmp = `${this.statusHistoryFile}.tmp-${process.pid}`;
            writeFileSync(historyTmp, JSON.stringify(this.statusHistory) + '\n', 'utf8');
            renameSync(historyTmp, this.statusHistoryFile);
          } catch { /* diagnostics must not affect status bridge */ }
        }
      }
      if (autofocusView) {
        try {
          const serializedFocus = JSON.stringify(autofocusView);
          if (serializedFocus !== this.lastAutofocusDebugSerialized) {
            this.lastAutofocusDebugSerialized = serializedFocus;
            const focusLog = join(this.stateDir(), 'autofocus-debug.log');
            if (existsSync(focusLog) && statSync(focusLog).size > 4 * 1024 * 1024) renameSync(focusLog, `${focusLog}.1`);
            appendFileSync(focusLog, JSON.stringify({ hostAt: now, ...autofocusView }) + '\n', 'utf8');
          }
        } catch { /* diagnostics must not affect bridge */ }
      }
      if (typingDebug) {
        try {
          const serializedDebug = JSON.stringify(typingDebug);
          if (serializedDebug !== this.lastTypingDebugSerialized) {
            this.lastTypingDebugSerialized = serializedDebug;
            const debugFile = join(this.stateDir(), 'typing-debug.log');
            if (existsSync(debugFile) && statSync(debugFile).size > 4 * 1024 * 1024) renameSync(debugFile, `${debugFile}.1`);
            appendFileSync(debugFile, JSON.stringify({ at: now, ...typingDebug }) + '\n', 'utf8');
          }
        } catch { /* diagnostics must not break status bridge */ }
      }
      return { ok: true, count: Object.keys(statuses).length };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /** Подтверждение автооткрытия сессии после рестарта: снимает одноразовый marker. */
  ackOpenSession(id) {
    try {
      const file = join(this.stateDir(), 'open-session-request.json');
      const focus = JSON.parse(readFileSync(file, 'utf8'));
      if (!id || String(focus.id) !== String(id)) return { ok: true, stale: true };
      try { writeFileSync(join(this.stateDir(), 'open-session-ack.json'), JSON.stringify({ id: String(id), sessionId: String(focus.sessionId || ''), at: Date.now() }) + '\n', 'utf8'); } catch { /* acknowledge via marker removal below */ }
      rmSync(file, { force: true });
      trace('host', 'post-restart-session-opened', { sessionId: String(focus.sessionId || ''), requestId: String(id) });
      return { ok: true };
    } catch { return { ok: true, missing: true }; }
  }

  warmSpeech() {
    if (this.config.voice?.enabled === false) return;
    if (this.warmSpeechAt && Date.now() - this.warmSpeechAt < 10 * 60 * 1000) return;
    this.warmSpeechAt = Date.now();
    trace('host', 'tts-warmup-start', {});
    void synthesizeSpeech({ config: this.config, text: 'Готова.' })
      .then((result) => trace('host', 'tts-warmup-done', { ok: !!(result && result.ok), error: result?.error || '' }))
      .catch((error) => trace('host', 'tts-warmup-error', { error: error instanceof Error ? error.message : String(error) }));
  }

  ensureLoopback() {
    if (this.config.voice?.enabled === false) return { ok: false, error: 'голосовой контур отключён в конфигурации' };
    this.warmSpeech();
    const loop = this.config.voice?.loopback || {};
    if (loop.enabled === false) return { ok: false, error: 'loopback отключён в конфигурации' };
    const port = Number(loop.port) || 18083;
    const gigaam = this.config.voice?.stt?.gigaam || {};
    const gigaamUrl = loop.gigaamUrl || `http://${gigaam.host || '127.0.0.1'}:${Number(gigaam.port) || 18084}/transcribe`;
    void ensureGigaamServer(this.config)
      .then(() => trace('host', 'gigaam-warmup-done', { url: gigaamUrl }))
      .catch((error) => trace('host', 'gigaam-warmup-error', { error: error instanceof Error ? error.message : String(error) }));
    if (this.loopbackProc && !this.loopbackProc.killed) return { ok: true, port, running: true };
    const script = String(loop.script || '');
    if (!script || !existsSync(script)) return { ok: false, error: 'loopback helper не найден: ' + script };
    try {
      const child = spawn(String(loop.python || 'C:\\Python314\\python.exe'), [
        script,
        '--port', String(port),
        '--parent-pid', String(process.pid),
        '--gigaam-url', String(gigaamUrl),
        '--router-url', String(this.config.operator?.baseUrl || 'http://127.0.0.1:18080/v1'),
        '--language', String(this.config.voice?.language || loop.language || 'ru'),
      ], { stdio: 'ignore', windowsHide: true });
      child.on('error', () => { if (this.loopbackProc === child) this.loopbackProc = null; });
      child.on('exit', () => { if (this.loopbackProc === child) this.loopbackProc = null; });
      try { child.unref(); } catch { /* ignore */ }
      this.loopbackProc = child;
      return { ok: true, port, running: true, starting: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  updateDraft(briefText, scopeId) {
    return this.runtime(scopeId).updateDraft(briefText);
  }

  confirmBrief(draftId, briefHash, scopeId) {
    return this.runtime(scopeId).confirmBrief(draftId, briefHash);
  }

  cancelTask(reason, scopeId) {
    return this.runtime(scopeId).cancelTask(reason);
  }

  resetTask(scopeId) {
    return this.runtime(scopeId).resetTask();
  }

  ackResultNotice(scopeId) {
    const runtime = this.runtime(scopeId);
    const sid = String(scopeId || runtime.executorSessionId || runtime.currentSessionId() || '').trim();
    const notice = sid ? this.consumeSessionResult(sid) : null;
    if (notice) {
      runtime.state.unreadResult = null;
      runtime.touch(true);
      return runtime.snapshot();
    }
    return runtime.ackResultNotice();
  }

  async unloadAllModels(reason = 'shutdown') {
    if (this.shuttingDown) return { ok: true, skipped: true };
    this.shuttingDown = true;
    const baseUrlRaw = this.config.operator?.baseUrl;
    let result = { ok: false, unloaded: [], running: [], error: '' };
    if (isLoopbackUrl(baseUrlRaw)) {
      const baseUrl = new URL(normalizeBaseUrl(baseUrlRaw)).origin;
      try {
        trace('host', 'shutdown-unload-start', { reason, url: `${baseUrl}/unload` });
        const response = await fetch(`${baseUrl}/unload`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer local' },
          signal: AbortSignal.timeout(4000),
          body: JSON.stringify({ alias: '*' }),
        });
        const body = await response.json().catch(() => ({}));
        result = {
          ok: response.ok,
          unloaded: Array.isArray(body?.unloaded) ? body.unloaded.map((item) => String(item)) : [],
          running: Array.isArray(body?.running) ? body.running.map((item) => String(item)) : [],
          error: response.ok ? '' : `HTTP ${response.status}`,
        };
        trace('host', 'shutdown-unload-done', { reason, ...result });
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        result = { ok: false, unloaded: [], running: [], error: detail };
        trace('host', 'shutdown-unload-error', { reason, error: detail });
      }
    } else {
      result.error = 'router baseUrl is not loopback';
      trace('host', 'shutdown-unload-error', { reason, error: result.error });
    }
    try { this.stopLoopbackHelper(); } catch { /* ignore */ }
    try { stopGigaamServer(); } catch { /* ignore */ }
    try { void this.stopSileroDaemon(); } catch { /* ignore */ }
    return result;
  }

  async shutdownVoice(_scopeId) {
    for (const runtime of this.runtimes.values()) {
      if (runtime.state.speechQueue && runtime.state.speechQueue.length) {
        runtime.state.speechQueue = [];
        runtime.touch(true);
      }
    }
    this.stopLoopbackHelper();
    await this.stopSileroDaemon();
    try { stopGigaamServer(); } catch { /* ignore */ }
    this.warmSpeechAt = 0;
    this.sttWarmAt = 0;
    return {
      ok: true,
      speechQueue: [],
      uiActions: [],
    };
  }

  answerApproval(id, decision, scopeId) {
    const scoped = String(scopeId ?? '').trim();
    const runtime = scoped ? this.runtime(scoped) : (this.findPendingRuntime('pendingApproval', id) || this.runtime(''));
    return runtime.answerApproval(id, decision);
  }

  answerQuestion(id, answersJson, scopeId) {
    const scoped = String(scopeId ?? '').trim();
    const runtime = scoped ? this.runtime(scoped) : (this.findPendingRuntime('pendingQuestion', id) || this.runtime(''));
    return runtime.answerQuestion(id, answersJson);
  }

  setExecutorModel(provider, model, reasoningEffort, scopeId) {
    return this.runtime(scopeId).setExecutorModel(provider, model, reasoningEffort);
  }

  selectExecutor(sessionId, scopeId) {
    return this.runtime(scopeId).selectExecutor(sessionId);
  }

  async updateOptions(optionsJson, scopeId) {
    const runtime = this.runtime(scopeId);
    const result = await runtime.updateOptions(optionsJson);
    this.rememberPreferences(runtime);
    return result;
  }

  cancelLoadStateClear() {
    if (this.loadStateClearTimer) {
      clearTimeout(this.loadStateClearTimer);
      this.loadStateClearTimer = null;
    }
  }

  scheduleLoadStateClear() {
    this.cancelLoadStateClear();
    const current = this.loadState;
    // Success/cancel notices are transient. An error stays visible until the
    // next load attempt explicitly replaces the state; five seconds was too
    // short to read a backend failure and hid it before the owner could act.
    if (!current || current.active || current.ok === false) return;
    this.loadStateClearTimer = setTimeout(() => {
      this.loadStateClearTimer = null;
      if (this.loadState === current && !this.loadState.active) {
        this.loadState = null;
        trace('host', 'load-state-cleared', {});
      }
    }, 5000);
    if (this.loadStateClearTimer && typeof this.loadStateClearTimer.unref === 'function') this.loadStateClearTimer.unref();
  }

  publicLoadState() {
    const state = this.loadState;
    if (!state) return null;
    return {
      active: !!state.active,
      cancelling: !!state.cancelling,
      cancelled: !!state.cancelled,
      ok: state.ok,
      model: state.model || '',
      startedAt: state.startedAt || null,
      finishedAt: state.finishedAt || null,
      percent: Math.max(0, Math.min(100, Number(state.percent) || 0)),
      indeterminate: state.indeterminate !== false,
      message: state.message || '',
      stage: state.stage || '',
      steps: Array.isArray(state.steps) ? state.steps.map((step) => ({ ...step })) : [],
    };
  }

  updateLoadState(patch = {}, stepPatch = null) {
    if (!this.loadState) return;
    Object.assign(this.loadState, patch);
    if (stepPatch && Array.isArray(this.loadState.steps)) {
      const step = this.loadState.steps.find((item) => item.id === stepPatch.id);
      if (step) Object.assign(step, stepPatch);
    }
  }

  async checkSileroHealth() {
    try {
      const response = await fetch('http://127.0.0.1:18082/health', { signal: AbortSignal.timeout(1200) });
      if (!response.ok) return false;
      const body = await response.json().catch(() => ({}));
      return !!body && body.status === 'ok';
    } catch {
      return false;
    }
  }

  async stopSileroDaemon() {
    try {
      await fetch('http://127.0.0.1:18082/shutdown', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
        signal: AbortSignal.timeout(1500),
      });
    } catch { /* daemon already stopped */ }
  }

  stopLoopbackHelper() {
    try { if (this.loopbackProc && !this.loopbackProc.killed) this.loopbackProc.kill(); } catch { /* ignore */ }
    this.loopbackProc = null;
  }

  routerStartConfig() {
    if (process.env.DSH_ROUTER_START_CMD) {
      return { command: process.env.DSH_ROUTER_START_CMD, args: [], cwd: process.env.DSH_ROUTER_START_CWD || String(this.config.workspace || process.cwd()), readyTimeoutMs: 90000 };
    }
    for (const file of [join(homedir(), '.dsh', 'voice-operator', 'router-autostart.json'), join(String(this.config.workspace || process.cwd()), 'kit', 'operator', 'router-autostart.json')]) {
      try {
        if (!existsSync(file)) continue;
        const raw = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
        const spec = raw && raw.router ? raw.router : raw;
        if (spec && typeof spec.command === 'string' && spec.command.trim()) {
          return { command: spec.command.trim(), args: Array.isArray(spec.args) ? spec.args.map(String) : [], cwd: spec.cwd || undefined, env: spec.env && typeof spec.env === 'object' ? spec.env : undefined, readyTimeoutMs: Math.max(5000, Math.min(300000, Number(spec.readyTimeoutMs) || 90000)) };
        }
      } catch (error) {
        trace('host', 'router-autostart-config-error', { file, error: error instanceof Error ? error.message : String(error) });
      }
    }
    return null;
  }

  async ensureRouterRunning(onStatus = null, signal = null) {
    const baseUrl = new URL(normalizeBaseUrl(this.config.operator?.baseUrl || 'http://127.0.0.1:18080/v1'));
    const healthUrl = `${baseUrl.origin}/health`;
    const isUp = async () => {
      try {
        const response = await fetch(healthUrl, { signal: AbortSignal.timeout(1200) });
        return response.ok;
      } catch { return false; }
    };
    if (signal && signal.aborted) return { ok: false, cancelled: true, error: 'Загрузка остановлена хозяином' };
    if (await isUp()) return { ok: true, started: false };
    if (this.routerStarting) return this.routerStarting;
    this.routerStarting = (async () => {
      const spec = this.routerStartConfig();
      if (!spec) return { ok: false, error: `Локальный роутер ${healthUrl} не запущен. Укажите command/args в ~/.dsh/voice-operator/router-autostart.json (пример: kit/operator/router-autostart.example.json) или переменную DSH_ROUTER_START_CMD.` };
      if (await isUp()) return { ok: true, started: false };
      trace('host', 'router-autostart-start', { command: spec.command, args: spec.args, cwd: spec.cwd || '' });
      if (typeof onStatus === 'function') onStatus({ phase: 'router-starting' });
      try {
        const child = spawn(spec.command, spec.args, { cwd: spec.cwd || undefined, env: { ...process.env, ...(spec.env || {}) }, detached: true, stdio: 'ignore', windowsHide: true });
        child.unref();
        this.routerProc = child;
        child.on('error', (error) => trace('host', 'router-autostart-process-error', { error: String(error) }));
      } catch (error) {
        trace('host', 'router-autostart-spawn-error', { error: String(error) });
        return { ok: false, error: `Не удалось запустить локальный роутер: ${error instanceof Error ? error.message : String(error)}` };
      }
      const deadline = Date.now() + (spec.readyTimeoutMs || 90000);
      while (Date.now() < deadline) {
        await new Promise((resolveWait) => setTimeout(resolveWait, 500));
        if (signal && signal.aborted) return { ok: false, cancelled: true, error: 'Загрузка остановлена хозяином' };
        if (typeof onStatus === 'function') onStatus({ phase: 'router-waiting', elapsedMs: Date.now() - (deadline - (spec.readyTimeoutMs || 90000)) });
        if (await isUp()) {
          trace('host', 'router-autostart-ready', { ms: spec.readyTimeoutMs - (deadline - Date.now()) });
          return { ok: true, started: true };
        }
      }
      trace('host', 'router-autostart-timeout', { healthUrl });
      return { ok: false, error: `Локальный роутер не ответил на ${healthUrl} за ${Math.round((spec.readyTimeoutMs || 90000) / 1000)} с.` };
    })().finally(() => { this.routerStarting = null; });
    return this.routerStarting;
  }

  async startModelBackend(model, onRouterStatus = null, signal = null) {
    const name = String(model || this.config.operator.model || '').trim();
    const baseUrlRaw = this.config.operator.baseUrl;
    if (!name || !isLoopbackUrl(baseUrlRaw)) return { ok: false, error: 'недопустимая модель или адрес роутера' };
    const baseUrl = normalizeBaseUrl(baseUrlRaw);
    // Router profiles may legitimately spend up to 600 s loading large model
    // weights. Aborting earlier left the backend loading invisibly while the
    // HUD reported a false timeout failure.
    const loadTimeoutMs = Math.max(660000, Number(this.config.operator?.loadTimeoutMs) || 0);
    try {
      trace('host', 'model-load-start', { model: name });
      const router = await this.ensureRouterRunning(onRouterStatus, signal);
      if (!router.ok) {
        trace('host', 'model-load-error', { model: name, error: router.error.slice(0, 300) });
        return { ok: false, error: router.error.slice(0, 500) };
      }
      if (signal && signal.aborted) return { ok: false, cancelled: true, error: 'Загрузка остановлена хозяином' };
      if (typeof onRouterStatus === 'function') onRouterStatus({ phase: 'router-ready', existing: !router.started });
      const origin = new URL(baseUrl).origin;
      let pollTimer = null;
      if (typeof onRouterStatus === 'function') {
        pollTimer = setInterval(async () => {
          try {
            const res = await fetch(`${origin}/status`, { signal: AbortSignal.timeout(900) });
            if (!res.ok) return;
            const info = (await res.json())?.models?.[name];
            if (info) onRouterStatus({ phase: 'model-' + String(info.phase || ''), detail: String(info.detail || ''), elapsedSec: info.elapsedSec, pid: info.pid, port: info.port });
          } catch { /* router without extended status or busy */ }
        }, 450);
      }
      const response = await (async () => {
        try {
          const timeoutSignal = AbortSignal.timeout(loadTimeoutMs);
          return await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer local' },
        signal: signal ? AbortSignal.any([timeoutSignal, signal]) : timeoutSignal,
        body: JSON.stringify({
          model: name,
          messages: [{ role: 'user', content: 'ping' }],
          max_tokens: 1,
          temperature: 0,
          reasoning_effort: 'off',
          chat_template_kwargs: { enable_thinking: false, reasoning_effort: 'off' },
          stream: false,
        }),
          });
        } finally { if (pollTimer) clearInterval(pollTimer); }
      })();
      if (!response.ok) {
        let detail = `HTTP ${response.status}`;
        try {
          const body = await response.json();
          detail = body?.error?.message || body?.error || detail;
        } catch { /* ignore */ }
        trace('host', 'model-load-error', { model: name, error: String(detail).slice(0, 300) });
        return { ok: false, error: String(detail).slice(0, 900) };
      }
      await response.json().catch(() => null);
      trace('host', 'model-load-done', { model: name });
      return { ok: true, model: name, loaded: true };
    } catch (error) {
      if (signal && signal.aborted) return { ok: false, cancelled: true, error: 'Загрузка остановлена хозяином' };
      let detail = error instanceof Error ? error.message : String(error);
      const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError' || /aborted due to timeout/i.test(detail);
      if (timedOut) {
        let routerState = '';
        try {
          const origin = new URL(baseUrl).origin;
          const statusResponse = await fetch(`${origin}/status`, { signal: AbortSignal.timeout(1500) });
          if (statusResponse.ok) {
            const info = (await statusResponse.json())?.models?.[name];
            if (info?.phase) routerState = ` Роутер: ${info.phase} — ${String(info.detail || '').slice(0, 500)}.`;
          }
        } catch { /* router may itself be unavailable */ }
        detail = `Не дождались загрузки модели ${name} за ${Math.round(loadTimeoutMs / 1000)} с.${routerState}`;
      }
      trace('host', 'model-load-error', { model: name, error: detail.slice(0, 900) });
      return { ok: false, error: detail.slice(0, 900) };
    }
  }

  async warmOperatorModel(model, signal = null) {
    const runtime = this.runtime(this.activeSessionId || '');
    if (runtime && typeof runtime.warmOperatorModel === 'function') {
      return await runtime.warmOperatorModel(model, signal);
    }
    const name = String(model || this.config.operator?.model || '').trim();
    if (!name) return { ok: false, error: 'не задана модель оператора' };
    const baseUrlRaw = this.config.operator?.baseUrl;
    if (!isLoopbackUrl(baseUrlRaw)) return { ok: false, error: 'локальный оператор должен указывать только на loopback-адрес' };
    const baseUrl = normalizeBaseUrl(baseUrlRaw);
    const startedAt = Date.now();
    const warmupMaxTokens = Math.max(64, Math.min(4096, Number(this.config.operator?.warmupMaxTokens) || 512));
    let systemPrompt = '';
    try { systemPrompt = loadOperatorPrompt(); } catch { systemPrompt = ''; }
    const messages = [
      {
        role: 'system',
        content: `${systemPrompt ? `${systemPrompt}\n\n` : ''}Сейчас техническая проверка после загрузки: инструменты недоступны, ответь обычным текстом одним коротким предложением, что ты готова к работе.`,
      },
      { role: 'user', content: 'Ты готова?' },
    ];
    try {
      trace('host', 'model-warmup-start', { model: name, maxTokens: warmupMaxTokens });
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer local' },
        signal: AbortSignal.timeout(Math.max(30000, Number(this.config.operator?.loadTimeoutMs) || 180000)),
        body: JSON.stringify({
          model: name,
          messages,
          temperature: 0,
          max_tokens: warmupMaxTokens,
          reasoning_effort: 'off',
          chat_template_kwargs: { enable_thinking: false, reasoning_effort: 'off' },
          stream: false,
        }),
      });
      if (!response.ok) {
        let detail = `HTTP ${response.status}`;
        try {
          const body = await response.json();
          detail = body?.error?.message || body?.error || detail;
        } catch { /* ignore */ }
        trace('host', 'model-warmup-error', { model: name, ms: Date.now() - startedAt, error: String(detail).slice(0, 300) });
        return { ok: false, error: String(detail).slice(0, 300) };
      }
      const body = await response.json().catch(() => null);
      const content = String(body?.choices?.[0]?.message?.content ?? body?.choices?.[0]?.text ?? '').trim();
      if (!content) {
        trace('host', 'model-warmup-error', { model: name, ms: Date.now() - startedAt, error: 'пустой ответ на вводный промпт' });
        return { ok: false, error: 'модель не дала ответ на вводный промпт' };
      }
      trace('host', 'model-warmup-done', { model: name, ms: Date.now() - startedAt, text: content.slice(0, 200) });
      return { ok: true, text: content.slice(0, 240), ms: Date.now() - startedAt };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      trace('host', 'model-warmup-error', { model: name, ms: Date.now() - startedAt, error: detail.slice(0, 300) });
      return { ok: false, error: detail.slice(0, 300) };
    }
  }

  async loadModel(model, options = {}) {
    const name = String(model || this.config.operator.model || '').trim();
    if (!name) return { ok: false, error: 'не выбрана модель оператора' };
    const activeRuntime = this.runtime(this.activeSessionId || '');
    const previousModel = String(this.lastLoadedModel || activeRuntime?.state?.options?.operatorModel || this.config.operator?.model || '').trim();
    if (this.loadState && this.loadState.active) {
      return { ok: false, error: 'Загрузка уже идёт', model: name, load: this.publicLoadState() };
    }
    const loadAbort = new AbortController();
    this.loadAbort = loadAbort;
    const loadSignal = loadAbort.signal;
    const stopError = () => {
      const error = new Error('Загрузка остановлена хозяином');
      error.code = 'MODEL_LOAD_CANCELLED';
      return error;
    };
    const assertNotCancelled = () => { if (loadSignal.aborted) throw stopError(); };
    // Publish the choice for this attempt; commit it permanently only after a
    // successful load. Failures restore previousModel below.
    try {
      for (const runtime of this.runtimes.values()) {
        runtime.state.options.operatorModel = name;
        runtime.state.operatorModel = name;
        runtime.touch(true);
      }
      this.rememberPreferences(this.runtime(this.activeSessionId || ''));
    } catch { /* ignore */ }
    this.cancelLoadStateClear();
    const startedAt = nowIso();
    const sttEngine = String(this.config.voice?.stt?.engine || 'whisper').toLowerCase();
    const sttLabel = sttEngine === 'gigaam' ? 'GigaAM' : 'Whisper';
    this.loadState = {
      active: true,
      cancelling: false,
      ok: null,
      model: name,
      startedAt,
      finishedAt: null,
      percent: 0,
      indeterminate: true,
      stage: 'router',
      message: `Подготовка: роутер, модель ${name}, голос, ${sttLabel}…`,
      steps: [
        { id: 'router', label: 'Роутер', detail: '127.0.0.1:18080', status: 'pending' },
        { id: 'model', label: 'Модель', detail: name, status: 'pending' },
        { id: 'voice', label: 'Голос', detail: 'Silero TTS', status: 'pending' },
        { id: 'whisper', label: sttLabel, detail: 'распознавание речи', status: 'pending' },
      ],
    };
    trace('host', 'load-all-start', { model: name, sttEngine });
    let currentStep = 'router';
    let backendLoaded = false;
    const phaseText = {
      checking_memory: 'проверяю свободную видеопамять и RAM',
      unloading: 'освобождаю видеокарты под модель',
      launching: 'запускаю llama-server',
      waiting_ready: 'llama-server загружает веса модели',
      ready: 'модель загружена и готова',
      error: 'ошибка запуска модели',
    };
    const onRouterStatus = (info = {}) => {
      if (!this.loadState || !this.loadState.active) return;
      const phase = String(info.phase || '');
      if (phase === 'router-starting') {
        this.updateLoadState({ stage: 'router', message: 'Запускаю локальный роутер…' }, { id: 'router', status: 'loading', detail: 'старт процесса' });
      } else if (phase === 'router-waiting') {
        this.updateLoadState({ stage: 'router', message: `Запускаю локальный роутер… ${Math.ceil((Number(info.elapsedMs) || 0) / 1000)} с` }, { id: 'router', status: 'loading', detail: 'ожидание /health' });
      } else if (phase === 'router-ready') {
        currentStep = 'model';
        this.updateLoadState({ stage: 'model', message: `Роутер готов. Загружаю модель ${name}…` }, { id: 'router', status: 'done', detail: '127.0.0.1:18080 отвечает' });
      } else if (phase.startsWith('model-')) {
        currentStep = 'model';
        const modelPhase = phase.slice(6);
        const detail = String(info.detail || phaseText[modelPhase] || modelPhase);
        const measured = Number(info.percent);
        const hasMeasured = modelPhase === 'waiting_ready' && Number.isFinite(measured) && measured > 0;
        this.updateLoadState({
          stage: 'model',
          percent: hasMeasured ? Math.max(0, Math.min(99, measured)) : 0,
          indeterminate: !hasMeasured,
          message: `Модель ${name}: ${detail}${info.elapsedSec !== undefined ? ` (${info.elapsedSec} с)` : ''}`,
        }, { id: 'model', status: modelPhase === 'error' ? 'error' : (modelPhase === 'ready' ? 'done' : 'loading'), detail });
      }
    };
    try {
      this.updateLoadState({ stage: 'router', indeterminate: true, message: 'Проверяю локальный роутер…' }, { id: 'router', status: 'loading' });
      const modelRes = await this.startModelBackend(name, onRouterStatus, loadSignal);
      if (!modelRes.ok) throw new Error(modelRes.error || 'модель не загрузилась');
      backendLoaded = true;
      assertNotCancelled();
      this.updateLoadState({ stage: 'model', indeterminate: true, message: `Модель ${name} ответила на тестовый запрос. Проверяю готовность…` }, { id: 'router', status: 'done', detail: '127.0.0.1:18080 отвечает' });
      this.updateLoadState({}, { id: 'model', status: 'loading', detail: 'модель загружена, проверяю ответ' });
      const warmRes = await this.warmOperatorModel(name, loadSignal);
      assertNotCancelled();
      if (!warmRes || !warmRes.ok) throw new Error((warmRes && warmRes.error) || 'модель не ответила на вводный промпт');
      this.updateLoadState({ stage: 'voice', message: `Модель ответила: ${String(warmRes.text || '').slice(0, 80)}. Запускаю голос…` }, { id: 'model', status: 'done', detail: `реальный ответ за ${Math.round((Number(warmRes.ms) || 0) / 1000)} с: ${String(warmRes.text || '').slice(0, 45)}` });

      currentStep = 'voice';
      this.updateLoadState({}, { id: 'voice', status: 'loading', detail: 'запускаю Silero TTS и синтезирую пробную фразу' });
      this.warmSpeechAt = Date.now();
      try { this.ensureLoopback(); } catch { /* loopback is best-effort; TTS still loads */ }
      const voiceRes = await synthesizeSpeech({ config: this.config, text: 'Готова.' });
      assertNotCancelled();
      if (!voiceRes || !voiceRes.ok || !voiceRes.audioBase64) {
        throw new Error((voiceRes && voiceRes.error) || 'голос не загрузился');
      }
      this.updateLoadState({ stage: 'whisper', message: `Голос готов. Запускаю ${sttLabel}…` }, { id: 'voice', status: 'done', detail: 'Silero TTS синтезировал пробную фразу' });

      currentStep = 'whisper';
      this.updateLoadState({}, { id: 'whisper', status: 'loading', detail: `распознаю пробную фразу через ${sttLabel}` });
      const sttRes = await transcribeAudio({
        config: this.config,
        audioData: voiceRes.audioBase64,
        mime: 'audio/wav',
        language: this.config.voice?.language || 'ru',
      });
      assertNotCancelled();
      if (!sttRes || !sttRes.ok) throw new Error((sttRes && sttRes.error) || `${sttLabel} не загрузился`);
      this.sttWarmAt = Date.now();
      const heard = String(sttRes.text || '').trim();
      this.updateLoadState({ stage: 'done', message: `Всё загружено: модель, голос и ${sttLabel}.` }, { id: 'whisper', status: 'done', detail: heard ? `распознал пробную фразу: ${heard.slice(0, 60)}` : `${sttLabel} ответил` });
      this.updateLoadState({ active: false, ok: true, finishedAt: nowIso(), percent: 100, indeterminate: false, stage: 'done', message: `Всё загружено: модель, голос и ${sttLabel}.` });
      this.scheduleLoadStateClear();
      trace('host', 'load-all-done', { model: name, sttEngine, heard: heard.slice(0, 80), statusBarHideMs: 5000 });
      const greetingText = limitReplyText(String((warmRes && warmRes.text) || 'Готова к работе, хозяин.').trim()) || 'Готова к работе, хозяин.';
      if (!options?.quiet) {
        try {
          const target = this.runtime(this.activeSessionId || '');
          for (const rt of this.runtimes.values()) {
            if (rt.state.speechQueue && rt.state.speechQueue.length) {
              rt.state.speechQueue = [];
              rt.touch(true);
            }
          }
          target.operatorSay(greetingText, { speak: true });
          if (target.host && typeof target.host.appendDialogue === 'function') {
            target.host.appendDialogue({ role: 'assistant', content: greetingText, internal: true, internalKind: 'load-greeting' });
            if (typeof target.host.persistDialogue === 'function') target.host.persistDialogue();
          }
          target.touch(true);
          trace('host', 'load-greeting-queued', { model: name, text: greetingText.slice(0, 160) });
        } catch (error) {
          trace('host', 'load-greeting-error', { model: name, error: error instanceof Error ? error.message : String(error) });
        }
      } else {
        trace('host', 'model-voice-recovered-silently', { model: name });
      }
      this.lastLoadedModel = name;
      try { if (this.config.operator) this.config.operator.model = name; } catch { /* ignore */ }
      if (this.loadAbort === loadAbort) this.loadAbort = null;
      return { ok: true, model: name, loaded: true, allLoaded: true, load: this.publicLoadState(), greeting: options?.quiet ? '' : greetingText };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      const cancelled = loadSignal.aborted || error?.code === 'MODEL_LOAD_CANCELLED';
      if (this.loadAbort === loadAbort) this.loadAbort = null;
      if (cancelled) {
        this.updateLoadState({ active: false, ok: null, cancelled: true, cancelling: false, finishedAt: nowIso(), indeterminate: false, message: 'Загрузка остановлена хозяином.' });
        this.scheduleLoadStateClear();
        trace('host', 'load-all-cancelled', { model: name, stage: currentStep });
        return { ok: false, cancelled: true, error: 'Загрузка остановлена хозяином', model: name, loaded: false, allLoaded: false, load: this.publicLoadState() };
      }
      let rollbackNote = '';
      if (!backendLoaded && previousModel && previousModel !== name) {
        try {
          if (this.config.operator) this.config.operator.model = previousModel;
          for (const runtime of this.runtimes.values()) {
            runtime.state.options.operatorModel = previousModel;
            runtime.state.operatorModel = previousModel;
            runtime.touch(true);
          }
          this.rememberPreferences(this.runtime(this.activeSessionId || ''));
          rollbackNote = ` Выбор оператора возвращён на ${previousModel}.`;
          trace('host', 'load-choice-rolled-back', { failed: name, restored: previousModel });
        } catch { /* rollback is best-effort; keep original error */ }
      }
      this.updateLoadState({ active: false, ok: false, finishedAt: nowIso(), indeterminate: false, message: `Ошибка загрузки: ${detail.slice(0, 800)}${rollbackNote}`, stage: currentStep }, { id: currentStep, status: 'error', detail: detail.slice(0, 500) });
      if (currentStep === 'voice') this.warmSpeechAt = 0;
      trace('host', 'load-all-error', { model: name, stage: currentStep, error: detail });
      return { ok: false, error: detail, model: name, loaded: false, ...(rollbackNote ? { rolledBackTo: previousModel } : {}), load: this.publicLoadState() };
    }
  }

  async cancelLoadModel() {
    const state = this.loadState;
    if (!state || !state.active) return { ok: false, error: 'Загрузка модели сейчас не выполняется', load: this.publicLoadState() };
    state.cancelling = true;
    state.indeterminate = true;
    state.message = 'Останавливаю загрузку модели…';
    try {
      const baseUrl = new URL(normalizeBaseUrl(this.config.operator?.baseUrl || 'http://127.0.0.1:18080/v1'));
      await fetch(`${baseUrl.origin}/cancel`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(2500), body: JSON.stringify({ alias: state.model || '' }) }).catch(() => null);
    } catch { /* abort below is authoritative */ }
    trace('host', 'load-cancel-requested', { model: state.model || '' });
    try { this.loadAbort?.abort(); } catch { /* ignore */ }
    return { ok: true, cancelling: true, message: 'Останавливаю загрузку модели…', load: this.publicLoadState() };
  }

  async modelStatus(model) {
    const name = String(model || this.config.operator.model || '').trim();
    const baseUrlRaw = this.config.operator.baseUrl;
    const base = {
      model: name,
      loaded: false,
      allLoaded: false,
      modelLoaded: false,
      voiceLoaded: false,
      whisperLoaded: !!this.sttWarmAt,
      loopbackLoaded: !!(this.loopbackProc && !this.loopbackProc.killed),
      running: [],
      load: this.publicLoadState(),
    };
    if (!name || !isLoopbackUrl(baseUrlRaw)) return { ok: false, error: 'недопустимая модель или адрес роутера', ...base };
    const baseUrl = new URL(normalizeBaseUrl(baseUrlRaw)).origin;
    try {
      const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(4000) });
      if (!response.ok) return { ok: false, error: `HTTP ${response.status}`, ...base };
      const body = await response.json().catch(() => ({}));
      const running = Array.isArray(body?.running) ? body.running.map((item) => String(item)) : [];
      const modelLoaded = running.includes(name);
      const voiceLoaded = await this.checkSileroHealth();
      const sttEngine = String(this.config.voice?.stt?.engine || 'whisper').toLowerCase();
      const loadingNow = !!(this.loadState && this.loadState.active);
      // Readiness is final only after loadModel has actually completed the STT
      // warm-up. A merely listening GigaAM/Whisper service or a poll made during
      // active loading must never enable the microphone early.
      let whisperLoaded = !loadingNow && !!this.sttWarmAt && (sttEngine === 'gigaam' ? await checkGigaamHealth(this.config) : true);
      // После перезапуска DSH роутер и GigaAM могут остаться загруженными, а
      // память host обнуляется. Принимаем уже реально загруженный GigaAM
      // (health.loaded=true), но никогда — во время активной загрузки.
      if (!loadingNow && !whisperLoaded && modelLoaded && voiceLoaded && sttEngine === 'gigaam') {
        try {
          await ensureGigaamServer(this.config);
          if (await checkGigaamHealth(this.config)) {
            this.sttWarmAt = Date.now();
            whisperLoaded = true;
            trace('host', 'gigaam-existing-adopted', { model: name });
          }
        } catch (error) {
          trace('host', 'gigaam-existing-probe-failed', { error: error instanceof Error ? error.message : String(error) });
        }
      }
      const allLoaded = !loadingNow && modelLoaded && voiceLoaded && whisperLoaded;
      const anyLoaded = modelLoaded || voiceLoaded || whisperLoaded;
      this.lastOperatorModelLoaded = modelLoaded;
      const statusKey = `${name}|${modelLoaded}|${voiceLoaded}|${whisperLoaded}|${running.join(',')}`;
      if (this.lastModelStatusKey !== statusKey) {
        this.lastModelStatusKey = statusKey;
        trace('host', 'model-status', { model: name, modelLoaded, voiceLoaded, whisperLoaded, anyLoaded, allLoaded, running });
      }
      if (!loadingNow && modelLoaded && !allLoaded && this.voiceRecoveryFor !== name) {
        // DSH перезапустился, а роутер сохранил модель: один раз мягко
        // поднимаем только голосовой контур, без выгрузки и повторной загрузки весов.
        this.voiceRecoveryFor = name;
        trace('host', 'model-voice-recovery-scheduled', { model: name, voiceLoaded, whisperLoaded });
        this.voiceRecoveryTimer = setTimeout(() => {
          this.voiceRecoveryTimer = null;
          void this.loadModel(name, { quiet: true }).catch((error) => trace('host', 'model-voice-recovery-error', { model: name, error: error instanceof Error ? error.message : String(error) }));
        }, 150);
        if (typeof this.voiceRecoveryTimer?.unref === 'function') this.voiceRecoveryTimer.unref();
      }
      return {
        ok: true,
        ...base,
        running,
        modelLoaded,
        voiceLoaded,
        whisperLoaded,
        loopbackLoaded: !!(this.loopbackProc && !this.loopbackProc.killed),
        loaded: anyLoaded,
        anyLoaded,
        allLoaded,
        load: this.publicLoadState(),
      };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error), ...base };
    }
  }

  async unloadModel(model) {
    const name = String(model || this.config.operator.model || '').trim();
    const baseUrlRaw = this.config.operator.baseUrl;
    const sttLabel = String(this.config.voice?.stt?.engine || 'whisper').toLowerCase() === 'gigaam' ? 'GigaAM' : 'Whisper';
    if (this.voiceRecoveryTimer) { clearTimeout(this.voiceRecoveryTimer); this.voiceRecoveryTimer = null; }
    this.voiceRecoveryFor = '';
    const stoppedSteps = this.loadState && Array.isArray(this.loadState.steps)
      ? this.loadState.steps.map((step) => ({ ...step, status: 'pending' }))
      : [
        { id: 'model', label: 'Модель', detail: name, status: 'pending' },
        { id: 'voice', label: 'Голос', detail: 'Silero TTS', status: 'pending' },
        { id: 'whisper', label: sttLabel, detail: 'распознавание речи', status: 'pending' },
      ];
    this.cancelLoadStateClear();
    this.loadState = null;
    let unloaded = [];
    let running = [];
    let modelError = '';
    if (name && isLoopbackUrl(baseUrlRaw)) {
      const baseUrl = new URL(normalizeBaseUrl(baseUrlRaw)).origin;
      try {
        trace('host', 'model-unload-start', { model: name });
        const response = await fetch(`${baseUrl}/unload`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer local' },
          signal: AbortSignal.timeout(15000),
          body: JSON.stringify({ alias: name }),
        });
        if (response.ok) {
          const body = await response.json().catch(() => ({}));
          unloaded = Array.isArray(body?.unloaded) ? body.unloaded.map((item) => String(item)) : [];
          running = Array.isArray(body?.running) ? body.running.map((item) => String(item)) : [];
          trace('host', 'model-unload-done', { model: name, unloaded, running });
        } else {
          modelError = `HTTP ${response.status}`;
        }
      } catch (error) {
        modelError = error instanceof Error ? error.message : String(error);
      }
    }
    try { this.stopLoopbackHelper(); } catch { /* ignore */ }
    await this.stopSileroDaemon();
    try { stopGigaamServer(); } catch { /* ignore */ }
    this.warmSpeechAt = 0;
    this.sttWarmAt = 0;
    const modelStillLoaded = running.includes(name);
    for (const runtime of this.runtimes.values()) {
      if (runtime.state.speechQueue && runtime.state.speechQueue.length) {
        runtime.state.speechQueue = [];
        runtime.touch(true);
      }
    }
    if (modelError) {
      this.loadState = {
        active: false,
        ok: false,
        model: name,
        startedAt: null,
        finishedAt: nowIso(),
        percent: 0,
        stage: 'stopped',
        message: `Модель остановлена не полностью: ${modelError}`,
        steps: stoppedSteps.map((step) => ({ ...step, status: step.id === 'model' ? 'error' : 'pending', detail: step.id === 'model' ? modelError.slice(0, 200) : step.detail })),
      };
    }
    trace('host', 'unload-all-done', { model: name, modelError, running });
    const loaded = modelStillLoaded;
    return { ok: !modelError, error: modelError || undefined, model: name, unloaded, running, loaded, allLoaded: false, modelLoaded: loaded, voiceLoaded: false, whisperLoaded: false, load: this.publicLoadState() };
  }

  ackUiAction(id) {
    for (const runtime of this.runtimes.values()) {
      const before = runtime.state.uiActions.length;
      runtime.state.uiActions = runtime.state.uiActions.filter((item) => item.id !== String(id || ''));
      if (runtime.state.uiActions.length !== before) {
        runtime.touch(true);
        return { ok: true };
      }
    }
    return { ok: true };
  }

  // ---- Host hooks routed through the global runtime -------------------------

  readOnlyDenial(execution) {
    const agent = execution?.agent;
    if (!agent) return null;
    const runtime = this.runtime('');
    if (runtime.state.executorSessionId !== agent.id) return null;
    return runtime.readOnlyDenial(execution) || null;
  }

  guardTool(execution) {
    const agent = execution?.agent;
    if (!agent) return undefined;
    const readOnly = this.readOnlyDenial(execution);
    if (readOnly) return readOnly;
    const runtime = this.runtime('');
    if (runtime.state.executorSessionId === agent.id) return runtime.guardTool(execution);
    const current = agent?.model?.current?.() || {};
    const provider = current.provider || agent?.options?.provider;
    const model = current.model || agent?.options?.model;
    return guardDenialForTier(tierForModel(this.config, provider, model), execution.name) || undefined;
  }

  onSessionEvent(session, event) {
    if (!session || !event) {
      trace('host', 'service-session-event-invalid', { hasSession: !!session, hasEvent: !!event });
      return;
    }
    // До маршрутизации в runtime: компактирование относится ко всей сессии,
    // а не только к активной задаче оператора.
    applyCompactionEvent(this.activeCompactions, session.id, event);
    this.observeSessionActivity(session, event);
    const sid = String(session.id || '').slice(0, 8);
    const type = String(event.type || '');
    const scopes = [...this.runtimes.keys()].map((key) => String(key || '').slice(0, 8));
    trace('host', 'service-session-event', { sid, type, scopes });
    let routed = 0;
    for (const runtime of this.runtimes.values()) {
      const bound = runtime.state.executorSessionId === session.id || runtime.researchWaiters?.has(session.id);
      if (!bound) continue;
      routed += 1;
      const active = ACTIVE_TASK_STATES.has(runtime.state.state) || runtime.state.researchActive;
      const detailed = !!runtime.state.options?.detailSpeech;
      trace('host', 'service-session-event-route', { sid, type, scope: runtime.scopeLabel(), state: runtime.state.state, active, detailed });
      runtime.onSessionEvent(session, event);
    }
    if (!routed) trace('host', 'service-session-event-unrouted', { sid, type, scopes });
  }

  onApprovalRequest(request, next) {
    const agentId = request?.agent?.id;
    if (!agentId) return next();
    for (const runtime of this.runtimes.values()) {
      if (runtime.state.executorSessionId !== agentId) continue;
      if (!ACTIVE_TASK_STATES.has(runtime.state.state)) continue;
      return runtime.onApprovalRequest(request, next);
    }
    return next();
  }

  onQuestionRequest(request, next) {
    const agentId = request?.agent?.id;
    if (!agentId) return next();
    for (const runtime of this.runtimes.values()) {
      if (runtime.state.executorSessionId !== agentId) continue;
      if (!ACTIVE_TASK_STATES.has(runtime.state.state)) continue;
      return runtime.onQuestionRequest(request, next);
    }
    return next();
  }

  // ---- Legacy/local helpers ------------------------------------------------

  refreshCatalog(scopeId) {
    if (scopeId !== undefined && String(scopeId) !== '') return this.runtime(scopeId).refreshCatalog();
    const all = new Set([this.runtime(''), ...this.runtimes.values()]);
    return Promise.allSettled([...all].map((runtime) => runtime.refreshCatalog()))
      .then((results) => results.find((item) => item.status === 'fulfilled' && item.value)?.value || { ok: true });
  }

  executorStatus(scopeId) {
    return this.runtime(scopeId).executorStatus();
  }
}

function extractSelection(brief) {
  const s = brief?.selection || {};
  return {
    provider: s.executor_provider || '',
    model: s.executor_model || '',
    reasoningEffort: s.reasoning_effort || '',
  };
}

/**
 * Register the operator's approval/question listeners on the contexts that
 * actually dispatch these scoped waterfalls. A plain ctx.on() on the plugin
 * context is not reached by the question dispatcher: dsh-user-questions
 * dispatches from its own service context, and an earlier answerer (the
 * browser forwarder / Telegram bridge) can claim the request. WeakSet dedupe
 * keeps one request from being handled twice when it reaches several of the
 * registered contexts.
 */
function installRequestHooks(ctx, service) {
  const seenApproval = new WeakSet();
  const seenQuestion = new WeakSet();
  const approvalHandler = (request, next) => {
    try {
      if (request && typeof request === 'object') {
        if (seenApproval.has(request)) return next();
        seenApproval.add(request);
      }
    } catch { /* WeakSet-compatible requests */ }
    return service.onApprovalRequest(request, next);
  };
  const questionHandler = (request, next) => {
    try {
      if (request && typeof request === 'object') {
        if (seenQuestion.has(request)) return next();
        seenQuestion.add(request);
      }
    } catch { /* WeakSet-compatible requests */ }
    return service.onQuestionRequest(request, next);
  };
  const disposers = [];
  const installed = [];
  const targetList = [];
  const addTarget = (label, target) => {
    if (!target || typeof target.on !== 'function') return false;
    if (targetList.some((item) => item.target === target)) return false;
    targetList.push({ label, target });
    for (const [eventName, handler] of [
      ['approval/request', approvalHandler],
      ['user-questions/request', questionHandler],
    ]) {
      try {
        const dispose = target.on(eventName, handler, { global: true, prepend: true });
        if (typeof dispose === 'function') disposers.push(dispose);
        installed.push(`${label}:${eventName}`);
      } catch (error) {
        trace('host', 'request-hook-register-error', { target: label, event: eventName, error: error instanceof Error ? error.message : String(error) });
      }
    }
    return true;
  };
  const discover = () => {
    addTarget('plugin', ctx);
    addTarget('service', service.ctx);
    for (const serviceName of ['approval', 'userQuestions', 'agents', 'sessions', 'remote']) {
      try {
        const found = typeof ctx.get === 'function' ? ctx.get(serviceName) : undefined;
        if (found && found.ctx) addTarget(`${serviceName}.ctx`, found.ctx);
        try { if (found?.ctx?.root) addTarget(`${serviceName}.root`, found.ctx.root); } catch { /* scoped context has no root access */ }
      } catch { /* optional service */ }
    }
    // Agent-scoped approval/question listeners may live on agent contexts.
    try {
      const agents = typeof ctx.get === 'function' ? ctx.get('agents') : undefined;
      const list = agents && typeof agents.list === 'function' ? agents.list() : [];
      for (const agent of list || []) {
        if (agent?.ctx) addTarget(`agent:${String(agent.id || '').replace(/^session-/, '').slice(0, 8)}`, agent.ctx);
      }
    } catch { /* optional */ }
  };
  discover();
  trace('host', 'request-hooks-installed', { installed });
  // dsh-user-questions may be mounted after this plugin. Retry discovery
  // without waiting for a session restart (same pattern as dsh-telegram).
  const retry = setInterval(discover, 2000);
  retry.unref?.();
  disposers.push(() => clearInterval(retry));
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    for (const dispose of disposers) {
      try { dispose(); } catch { /* already gone */ }
    }
  };
}

export async function apply(ctx, rawConfig) {
  const config = resolveConfig(rawConfig || {});
  await ctx.plugin(function mountVoiceOperatorService(scopedCtx) {
    new VoiceOperatorService(scopedCtx, config);
  });
  const service = ctx.get('voiceOperator');
  if (!service) throw new Error('voice-operator: сервис voiceOperator не зарегистрировался');
  if (ctx.tools?.guard) {
    ctx.effect(() => ctx.tools.guard((execution) => service.guardTool(execution)), 'voice-operator: tier and read-only guard');
  }
  // Pre-execute deny prevents the read-only mutating call from even reaching approval prompts.
  if (typeof ctx.on === 'function') {
    ctx.on('tools/pre-execute', (execution, next) => {
      const denial = service.readOnlyDenial(execution);
      if (denial) return Promise.resolve({ kind: 'deny', reason: denial });
      return next();
    });
  }
  ctx.on('session/event', (...args) => {
    const first = args[0];
    const second = args[1];
    trace('host', 'session-event-hook-args', {
      count: args.length,
      a0Type: typeof first,
      a0Keys: first && typeof first === 'object' ? Object.keys(first).slice(0, 12) : null,
      a0Id: first && typeof first === 'object' && first.id ? String(first.id).slice(0, 8) : null,
      a0TypeField: first && typeof first === 'object' && first.type ? String(first.type) : null,
      a1Type: typeof second,
      a1Keys: second && typeof second === 'object' ? Object.keys(second).slice(0, 12) : null,
      a1TypeField: second && typeof second === 'object' && second.type ? String(second.type) : null,
    });
    service.onSessionEvent(first, second);
  });
  ctx.effect(() => installRequestHooks(ctx, service), 'voice-operator: approval/question hooks');
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => {
      let disposed = false;
      const shutdown = (reason) => {
        if (disposed) return;
        disposed = true;
        try { trace('host', 'shutdown-hook', { reason }); } catch { /* ignore */ }
        void Promise.resolve(service.unloadAllModels(reason)).catch((error) => {
          trace('host', 'shutdown-unload-error', { reason, error: error instanceof Error ? error.message : String(error) });
        });
      };
      const handlers = [];
      for (const eventName of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
        const handler = () => shutdown(`signal-${eventName}`);
        try { process.on(eventName, handler); handlers.push([eventName, handler]); } catch { /* ignore */ }
      }
      const onBeforeExit = () => shutdown('before-exit');
      try { process.on('beforeExit', onBeforeExit); handlers.push(['beforeExit', onBeforeExit]); } catch { /* ignore */ }
      return () => {
        shutdown('plugin-dispose');
        for (const [eventName, handler] of handlers) {
          try { process.removeListener(eventName, handler); } catch { /* ignore */ }
        }
      };
    }, 'voice-operator: unload model on shutdown');
  }
  void service.refreshCatalog().catch(() => {});
  void service.repairMachineSessionTitles().catch(() => {});
}
