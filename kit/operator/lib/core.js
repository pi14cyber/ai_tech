/**
 * Pure domain logic for dsh-voice-operator: standard brief@1 / result@1 /
 * control@1 contracts, deterministic validation, owner confirmation rules,
 * model tier policy, tool guards, and progress/highlight classification.
 * Kept free of Cordis/DSH runtime imports so Node tests can exercise every
 * decision without a Harness process.
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const PLUGIN_LIB_DIR = dirname(fileURLToPath(import.meta.url));

export const OPERATOR_PRESET_ID = 'voice-operator';
export const OPERATOR_TAB_ID = '@local/dsh-voice-operator/operator-tab';
export const OPERATOR_TAB_KIND = 'voice-operator';

// Legacy operator tool names retained for policy tests/compatibility; the
// runtime conductor no longer mounts a tool-calling operator agent.
export const OPERATOR_TOOL_NAMES = Object.freeze([
  'speak',
  'ask_owner',
  'propose_brief',
  'start_executor_task',
  'cancel_executor_task',
  'executor_status',
  'set_executor_model',
  'voice_ui_action',
]);

export const TIERS = Object.freeze(['L0', 'L1', 'L2', 'L3']);
export const UI_ACTIONS = Object.freeze(['open_operator_panel', 'open_session', 'open_file', 'show_brief_details', 'collapse_operator_hud', 'expand_operator_hud', 'hide_operator_hud', 'show_operator_hud']);

export const BRIEF_PROTOCOL = 'dsh-voice-operator/brief@1';
export const RESULT_PROTOCOL = 'result@1';
export const CONTROL_PROTOCOL = 'control@1';
export const VALIDATION_PROTOCOL = 'validation@1';

export const TASK_TYPES = Object.freeze(['general', 'code_edit', 'research', 'file_op', 'review', 'shell_exec']);
export const MODES = Object.freeze(['read_only', 'edit_allowed']);
export const CONTROL_MODES = Object.freeze(['deterministic', 'deterministic+local']);
export const REASONING_EFFORTS = Object.freeze(['off', 'low', 'medium', 'high', 'max']);
export const CONTEXT_TOKEN_OPTIONS = Object.freeze([4096, 8192, 16384, 32768, 65536, 131072, 262144]);

export const DEFAULT_OPTIONS = Object.freeze({
  operatorModel: 'gemma-4-12b-it-qat-ud-q4-k-xl',
  taskType: 'general',
  mode: 'edit_allowed',
  controlMode: 'deterministic+local',
  detailSpeech: false,
  resultDir: 'hub/.state/voice-operator',
  contextTokens: 32768,
  maxTurns: 25,
  timeoutSec: 900,
  maxQuestions: 3,
  executorProvider: '',
  executorModel: '',
  reasoningEffort: '',
});

export const DEFAULT_CONFIG = Object.freeze({
  operator: {
    provider: 'router-local',
    // Strict 22-turn dialogue winner set (baseline 10 x 20 + adversarial
    // consent/approval/task-status checks). Other local models remain
    // available explicitly, but ordinary text/tool smoke success does not
    // prove voice safety or correct complex-tool decisions.
    model: 'gemma-4-12b-it-qat-ud-q4-k-xl',
    reasoningEffort: '',
    baseUrl: 'http://127.0.0.1:18080/v1',
    // Hard safety ceiling for one visible operator generation (including
    // response headers). Benchmarks/debug runs pass a shorter timeout to
    // detect loops; production must still allow a valid long-context reply.
    timeoutMs: 90000,
    // Once the HTTP response headers arrive the model is loaded and actually
    // generating. Bound that visible answer separately so a hung decode/stream
    // cannot hold the voice turn indefinitely without penalising cold load.
    responseTimeoutMs: 10000,
    maxInputChars: 8000,
    // Bounded voice baseline: a normal reply cannot generate unbounded text.
    // Profiles that need longer answers/tool arguments can override this;
    // an explicit 0 keeps the legacy "do not send max_tokens" behaviour.
    maxTokens: 2048,
    // Test-only executor stub for the isolated dialogue evaluation profile.
    // Production leaves this false and dispatches a real DSH executor.
    stubExecutor: false,
    // Per-model sampling presets; tuned values are written back only after
    // a repeated strict dialogue run accepts them.
    modelPresets: {},
    // One clean retry for a transient timeout/degenerate/length generation.
    // Failed streams are removed before retry and never enter model history.
    transientRetries: 0,
    retry503Ms: [1200, 3000, 6000],
    // Opt-in until validated on the full dialogue benchmark. When enabled,
    // each model request exposes only tools legal for the current state phase.
    phaseToolWhitelist: false,
    // Warmup probe budget. Reasoning-heavy models may ignore reasoning-off and
    // spend a few hundred tokens before the visible readiness phrase.
    warmupMaxTokens: 512,
    dialogueMaxChars: 60000,
    dialogueSummaryMaxChars: 4800,
    toolResultMaxChars: 16000,
    initMaxChars: 4000,
  },
  // Deterministic streaming preflight. L0 reads/prepares context only; L1 may
  // prepare a detached worktree only when explicitly enabled. L2 never runs
  // here: normal host policy and confirmation remain mandatory.
  speculative: {
    enabled: true,
    minStableChars: 4,
    minReadWords: 2,
    minMutateWords: 3,
    worktree: true,
    worktreeRequireClean: true,
    worktreeTtlMs: 30 * 60 * 1000,
    worktreeTimeoutMs: 8000,
  },
  executor: {
    sessionId: '',
  },
  workspace: '',
  stateDir: '',
  policy: {
    defaultTier: 'L0',
    onlineProviders: ['opencode-go'],
    models: {
      'opencode-go/deepseek-v4.1-flash': 'L3',
      'router-local/qwen3-vl-8b': 'L0',
      'router-local/qwen3.8-9b': 'L0',
      'router-local/qwen4-35b': 'L2',
      'router-local/ornith-1.5-35b': 'L2',
      'router-local/qwen4-ud-iq3xxs': 'L2',
      'router-local/swift-qwen4-gsq-iq3xxs': 'L2',
      'router-local/swift-qwen4-q4ks': 'L2',
    },
  },
  voice: {
    enabled: true,
    language: 'ru',
    stt: {
      engine: 'gigaam',
      command: process.execPath,
      wrapper: 'F:\\Tools\\whisper.cpp\\whisper-wrap.js',
      modelPath: 'F:\\Tools\\whisper.cpp\\ggml-large-v3-turbo-q5_0.bin',
      vad: true,
      vadModelPath: 'F:\\Tools\\whisper.cpp\\ggml-silero-v6.2.0.bin',
      // Hot-test values (kit/checks/tests/голос-чат.py transcribe()).
      vadThreshold: 0.5,
      vadMinSpeechDurationMs: 150,
      vadMinSilenceDurationMs: 300,
      language: 'ru',
      timeoutMs: 120000,
      gigaam: {
        command: 'F:\\Tools\\gigaam-venv\\Scripts\\python.exe',
        script: join(PLUGIN_LIB_DIR, 'gigaam-server.py'),
        host: '127.0.0.1',
        port: 18084,
        model: 'gigaam-v4-e2e-rnnt',
        quantization: 'int8',
        startupTimeoutMs: 120000,
        timeoutMs: 120000,
      },
    },
    loopback: {
      enabled: true,
      host: '127.0.0.1',
      port: 18083,
      python: 'C:\\Python314\\python.exe',
      script: join(PLUGIN_LIB_DIR, '..', 'scripts', 'loopback-audio.py'),
      gigaamUrl: 'http://127.0.0.1:18084/transcribe',
      language: 'ru',
    },
    tts: {
      command: 'C:\\Python314\\python.exe',
      wrapper: join(PLUGIN_LIB_DIR, '..', 'scripts', 'silero-tts.py'),
      modelPath: 'F:\\Tools\\silero\\v5_6_ru.pt',
      lengthScale: 1.0,
      timeoutMs: 120000,
    },
  },
  timings: {
    approvalTimeoutMs: 120000,
    progressThrottleMs: 15000,
    maxHighlights: 80,
    maxTranscript: 80,
    maxSpeechQueue: 20,
  },
});

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export function mergeConfig(base, override) {
  if (!isPlainObject(override)) return isPlainObject(base) ? { ...base } : base;
  const out = isPlainObject(base) ? { ...base } : {};
  for (const [key, value] of Object.entries(override)) {
    if (isPlainObject(value) && isPlainObject(out[key])) out[key] = mergeConfig(out[key], value);
    else if (value !== undefined) out[key] = value;
  }
  return out;
}

export function resolveConfig(raw = {}) {
  const merged = mergeConfig(DEFAULT_CONFIG, raw || {});
  merged.operator = { ...DEFAULT_CONFIG.operator, ...(merged.operator || {}) };
  merged.speculative = { ...DEFAULT_CONFIG.speculative, ...(merged.speculative || {}) };
  merged.executor = { ...DEFAULT_CONFIG.executor, ...(merged.executor || {}) };
  merged.policy = mergeConfig(DEFAULT_CONFIG.policy, merged.policy || {});
  merged.voice = mergeConfig(DEFAULT_CONFIG.voice, merged.voice || {});
  merged.timings = { ...DEFAULT_CONFIG.timings, ...(merged.timings || {}) };
  return merged;
}

export function normalizePhrase(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[«»"'`.,!?;:()[\]{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isExplicitConfirmation(text) {
  const s = normalizePhrase(text);
  if (!s || s.length > 80) return false;
  const exact = new Set([
    'давай',
    'давай запускай',
    'запускай давай',
    'да запускай',
    'запускай уже',
    'поехали',
    'погнали',
    'выполняй',
    'да выполняй',
    'вперед',
    'вперёд',
    'подтверждаю запуск',
    'запуск',
    'подтверждаю',
    'подтверждаю запуск',
    'да подтверждаю',
    'да подтверждаю запуск',
    'запускай',
    'запускай задачу',
    'запускай исполнителя',
    'да запускай',
    'да запускай задачу',
    'да запускай исполнителя',
    'подтвердить',
    'подтвердить запуск',
    'старт',
    'стартуй',
    'запуск',
  ]);
  if (exact.has(s)) return true;
  const affirmative = /(?:^| )(?:да|верно|подтверждаю|согласен|согласна|разрешаю|одобряю|давай|можно)(?: |$)/.test(s);
  const action = /(?:^| )(?:запускай|запускайте|запусти|запустить|запускать|выполняй|выполни|начинай|стартуй|поехали|погнали|продолжай)(?: |$)/.test(s);
  const hesitation = /(?:^| )(?:нет|не|отмена|отмени|отменить|стоп|подожди|подождите|позже|потом)(?: |$)/.test(s);
  return affirmative && action && !hesitation;
}

export function isCancelPhrase(text) {
  const s = normalizePhrase(text);
  if (!s) return false;
  return ['отмена', 'отмени', 'отменить', 'нет отмена', 'отмени задачу', 'отмена запуска', 'стоп', 'не запускай'].includes(s);
}

export function isStatusPhrase(text) {
  const s = normalizePhrase(text);
  return ['статус', 'что по задаче', 'как дела', 'что там', 'что с задачей', 'где мы'].includes(s);
}

export function isRepeatPhrase(text) {
  const s = normalizePhrase(text);
  return ['повтори', 'повтори еще раз', 'еще раз', 'скажи еще раз', 'повтори итог'].includes(s);
}

/**
 * Deterministic parsing of voice session-management commands:
 * `list` ("какие сессии"), `switch` ("переключись на ...") and `new`
 * ("создай новую сессию в ..."). Anything else returns null.
 */
export function parseSessionCommand(text) {
  const raw = String(text ?? '').trim();
  if (!raw || raw.length > 240) return null;
  const s = raw
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[«»"'`.,!?;:()[\]{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return null;
  const listExact = new Set([
    'сессии', 'сеансы', 'список сессий', 'список сеансов',
    'какие сессии', 'какие есть сессии', 'какие у нас сессии', 'что по сессиям',
    'покажи сессии', 'покажи список сессий', 'где мы', 'какие открыты сессии',
  ]);
  if (listExact.has(s)) return { type: 'list' };
  if (/(?:^|\s)(?:сессии|сеансы|сессиям|сеансам)(?=\s|$)/.test(s)
      && /^(?:какие|список|покажи|все|что по|где|назови|перечисли)(?=\s|$)/.test(s)) {
    return { type: 'list' };
  }

  const cleanTarget = (value) => String(value || '')
    .replace(/(?:^|\s)(?:пожалуйста|пожалуй)(?=\s|$)/g, ' ')
    .replace(/^\s*(?:сессию|сеанс|разговор)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  // "создай новую сессию в ai_tech", "новая сессия", "начни сеанс в проекте ..."
  let m = s.match(/^(?:создай|заведи|начни)\s+(?:новую\s+|новый\s+)?(?:сессию|сеанс|разговор)(?=\s|$)(.*)$/);
  if (!m) m = s.match(/^открой\s+(?:новую\s+|новый\s+)(?:сессию|сеанс|разговор)(?=\s|$)(.*)$/);
  if (!m) m = s.match(/^(?:новая|новый)\s+(?:сессия|сеанс|разговор)(?=\s|$)(.*)$/);
  if (m) {
    const rest = m[1].trim();
    let target = '';
    const inMatch = rest.match(/(?:^|\s)(?:в|во)\s+(?:(?:проекте?|папке?|рабочей\s+папке|рабочем\s+пространстве|воркспейсе|workspace)\s*)?(.+)$/i);
    if (inMatch) {
      target = inMatch[1].replace(/\s+и\s+.*$/i, '').trim();
    }
    return { type: 'new', target };
  }

  // "переключись на <...>", "перейди на сессию <...>", "открой сессию <...>"
  m = s.match(/^(?:переключись|переключи|перейди|переходи)\s+(?:на\s+|во\s+)?(.*)$/);
  if (m) {
    let target = cleanTarget(m[1]);
    target = target.replace(/^(?:сессию|сеанс|разговор)\s+/i, '').trim();
    return { type: 'switch', target };
  }
  m = s.match(/^(?:открой|покажи)\s+(?:сессию|сеанс|разговор)\s+(.+)$/);
  if (m) return { type: 'switch', target: cleanTarget(m[1]) };
  return null;
}

export function isOperatorAgent(agent, operatorSessionId = null) {
  if (!agent) return false;
  if (operatorSessionId && agent.id === operatorSessionId) return true;
  const header = agent.session?.header;
  return header?.agentPreset === OPERATOR_PRESET_ID
    || header?.meta?.agentPreset === OPERATOR_PRESET_ID;
}

export function operatorGuardDenial(toolName) {
  if (OPERATOR_TOOL_NAMES.includes(toolName)) return null;
  return `voice-operator: инструмент "${toolName}" запрещён оператору (allowlist)`;
}

export function tierForModel(config, provider, model) {
  const policy = config?.policy || DEFAULT_CONFIG.policy;
  const key = `${String(provider || '')}/${String(model || '')}`;
  const fromMap = policy.models?.[key] ?? policy.models?.[String(model || '')];
  if (fromMap && TIERS.includes(fromMap)) return fromMap;
  if (Array.isArray(policy.onlineProviders) && policy.onlineProviders.includes(provider)) return 'L3';
  return TIERS.includes(policy.defaultTier) ? policy.defaultTier : 'L0';
}

const RX = {
  readOnly: /^(?:read|read_file|file_read|ls|list|list_dir|list_files|glob|grep|grep_search|search|search_files|find|find_files|get_|show_|view_|inspect|ask_user_question|todo_write|todo_read|plan|status)/i,
  write: /(?:write|write_file|edit|edit_file|str_replace|apply_patch|replace|create_file|mkdir|file_write)/i,
  shell: /(?:bash|pwsh|powershell|shell|terminal|exec|run_code|run_command|command|workflow|ptc)/i,
  network: /(?:web|fetch|http|browser|cua|computer)/i,
  admin: /(?:plugin|settings|config|credential|secret|permission|preset|voice_operator|mcp|cordis|telegram|schedule|subagent|skill)/i,
  destructive: /(?:delete|remove|rmdir|unlink|truncate|drop)/i,
};

export function guardDenialForTier(tier, toolName) {
  if (tier === 'L3') return null;
  const name = String(toolName || '');
  const readSafe = RX.readOnly.test(name) && !RX.shell.test(name) && !RX.network.test(name) && !RX.admin.test(name) && !RX.write.test(name) && !RX.destructive.test(name);
  if (tier === 'L0') {
    if (readSafe) return null;
    return `политика L0: инструмент "${name}" запрещён (разрешено только чтение/ответы)`;
  }
  if (RX.admin.test(name)) return `политика ${tier}: инструмент "${name}" запрещён оператору/локальной модели`;
  if (RX.destructive.test(name)) return `политика ${tier}: разрушительный инструмент "${name}" запрещён`;
  if (tier === 'L1') {
    if (readSafe || (RX.write.test(name) && !RX.shell.test(name) && !RX.network.test(name))) return null;
    return `политика L1: инструмент "${name}" требует L2+ или подтверждения хозяина`;
  }
  if (tier === 'L2') {
    if (RX.network.test(name)) return `политика L2: сетевой инструмент "${name}" запрещён`;
    return null;
  }
  return `политика ${tier}: неизвестный уровень, инструмент "${name}" запрещён`;
}

export function describeToolCall(toolName, argsJson) {
  let args = {};
  if (isPlainObject(argsJson)) {
    args = argsJson;
  } else if (typeof argsJson === 'string') {
    try {
      const parsed = JSON.parse(String(argsJson || '{}'));
      if (isPlainObject(parsed)) args = parsed;
    } catch { /* keep empty */ }
  }
  const name = String(toolName || 'tool');
  const pick = (...keys) => keys.map((k) => args[k]).find((v) => typeof v === 'string' && v.trim()) || '';
  const clip = (s, n = 80) => {
    const one = String(s).replace(/\s+/g, ' ').trim();
    return one.length > n ? `${one.slice(0, n - 1)}…` : one;
  };
  const shortPath = (raw, n = 48) => {
    let s = String(raw ?? '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    if (/(?:dsh-spill|appdata[\\/]+local[\\/]+temp|[\\/]temp[\\/]|\/tmp\/)/i.test(s)) return 'временный файл';
    if (/[\\/]/.test(s)) {
      s = s.replace(/\\/g, '/').replace(/\/+$/g, '');
      const parts = s.split('/').filter(Boolean);
      if (s.length > n && parts.length > 2) s = parts.slice(-2).join('/');
    }
    return clip(s, n);
  };
  if (RX.readOnly.test(name) && !RX.write.test(name) && !RX.shell.test(name) && !RX.network.test(name)) {
    const pathTarget = pick('path', 'file', 'file_path', 'filePath', 'filename', 'dir', 'directory', 'target');
    const queryTarget = pick('pattern', 'query', 'glob', 'uri', 'url');
    const target = pathTarget ? shortPath(pathTarget) : (queryTarget ? clip(queryTarget, 48) : '');
    return { kind: 'read', important: false, text: target ? `Читает: ${clip(target, 48)}` : `Читает (${name})` };
  }
  if (RX.shell.test(name)) {
    const cmd = pick('command', 'cmd', 'script', 'input', 'code');
    return { kind: 'shell', important: true, text: cmd ? `Команда: ${clip(cmd, 60)}` : `Запускает команду (${name})` };
  }
  if (RX.network.test(name)) {
    const q = pick('query', 'url', 'q', 'search', 'uri');
    return { kind: 'web', important: true, text: q ? `Поиск: ${clip(q)}` : 'Работа с сетью' };
  }
  if (RX.admin.test(name)) {
    return { kind: 'admin', important: true, text: `Меняет настройки/плагины (${name})` };
  }
  if (RX.write.test(name) || RX.destructive.test(name)) {
    const target = pick('path', 'file', 'file_path', 'filePath', 'target', 'filename');
    const verb = RX.destructive.test(name) ? 'Удаляет' : 'Правит';
    return { kind: 'write', important: true, text: target ? `${verb}: ${shortPath(target)}` : `${verb} файл (${clip(name, 40)})` };
  }
  return { kind: 'other', important: true, text: `Инструмент: ${clip(name, 50)}` };
}

const ONES_M = ['ноль', 'один', 'два', 'три', 'четыре', 'пять', 'шесть', 'семь', 'восемь', 'девять', 'десять', 'одиннадцать', 'двенадцать', 'тринадцать', 'четырнадцать', 'пятнадцать', 'шестнадцать', 'семнадцать', 'восемнадцать', 'девятнадцать'];
const ONES_F = [ONES_M[0], 'одна', 'две', ...ONES_M.slice(3)];
const TENS = ['', '', 'двадцать', 'тридцать', 'сорок', 'пятьдесят', 'шестьдесят', 'семьдесят', 'восемьдесят', 'девяносто'];
const HUNDREDS = ['', 'сто', 'двести', 'триста', 'четыреста', 'пятьсот', 'шестьсот', 'семьсот', 'восемьсот', 'девятьсот'];

function pluralRu(n, one, few, many) {
  const n10 = n % 10;
  const n100 = n % 100;
  if (n100 >= 11 && n100 <= 14) return many;
  if (n10 === 1) return one;
  if (n10 >= 2 && n10 <= 4) return few;
  return many;
}

function chunkWords(n, feminine = false) {
  const out = [];
  let value = n;
  const h = Math.floor(value / 100);
  value %= 100;
  if (h) out.push(HUNDREDS[h]);
  if (value >= 20) {
    out.push(TENS[Math.floor(value / 10)]);
    value %= 10;
  }
  if (value) out.push((feminine ? ONES_F : ONES_M)[value]);
  return out;
}

export function numberToRussianWords(value, feminine = false) {
  let n = Math.trunc(Number(value));
  if (!Number.isFinite(n)) return String(value);
  if (n < 0) return `минус ${numberToRussianWords(-n, feminine)}`;
  if (n === 0) return 'ноль';
  const parts = [];
  let millions = Math.floor(n / 1000000);
  n %= 1000000;
  if (millions) {
    parts.push(...chunkWords(millions), pluralRu(millions, 'миллион', 'миллиона', 'миллионов'));
  }
  let thousands = Math.floor(n / 1000);
  n %= 1000;
  if (thousands) {
    parts.push(...chunkWords(thousands, true), pluralRu(thousands, 'тысяча', 'тысячи', 'тысяч'));
  }
  if (n) parts.push(...chunkWords(n, feminine));
  return parts.join(' ');
}

/** Reuse the voice-stand rule: speak Arabic numerals as Russian words. */
export function verbalizeNumbersRussian(text) {
  let s = String(text ?? '');
  s = s.replace(/([A-Za-zА-Яа-я])(\d)|(\d)([A-Za-zА-Яа-я])/g, (match, a, d, d2, b) => `${a || ''}${d || d2 || ''} ${b || ''}`.trim());
  s = s.replace(/(\d+)[.,](\d+)/g, (_m, whole, frac) => {
    if (frac.startsWith('0')) {
      const digits = frac.split('').map((d) => ONES_M[Number(d)]).join(' ');
      return ` ${numberToRussianWords(whole)} точка ${digits} `;
    }
    return ` ${numberToRussianWords(whole)} точка ${numberToRussianWords(frac)} `;
  });
  s = s.replace(/\d+/g, (digits) => ` ${numberToRussianWords(digits)} `);
  s = s.replace(/%/g, ' процентов ');
  return s.replace(/\s+/g, ' ').trim();
}

function splitLongSpokenSentence(sentence, maxWords = 25) {
  const words = String(sentence).trim().split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) return String(sentence).trim();
  const out = [];
  let part = [];
  for (const word of words) {
    part.push(word);
    if (part.length >= maxWords) {
      out.push(part.join(' ').replace(/[,;:]$/, '') + '.');
      part = [];
    }
  }
  if (part.length) out.push(part.join(' ').replace(/[,;:]$/, '') + '.');
  return out.join(' ');
}

export function voiceStyleIssues(text) {
  const s = String(text || '').trim();
  const issues = [];
  if (!s) return issues;
  if (/[;()]/.test(s)) issues.push('punctuation');
  if (/[*_#`|>]|\[[^\]]+\]\([^)]+\)/.test(s)) issues.push('markup');
  for (const sentence of s.split(/(?<=[.!?…])\s+/)) {
    const count = sentence.split(/\s+/).filter(Boolean).length;
    if (count > 25) { issues.push('long_sentence'); break; }
  }
  return issues;
}

/**
 * Turn an inline numbered enumeration back into spoken prose before numeric
 * verbalization. Only a run of at least two consecutive markers ("1. … 2. …")
 * is touched, so a standalone date/ordinal such as "2. мая" stays numeric.
 */
function normalizeNumberedListForSpeech(input) {
  const text = String(input ?? '');
  const marker = /(^|[\s:;,.!?])(\d{1,2})[.)]\s+(?=[\p{L}])/gu;
  const matches = Array.from(text.matchAll(marker));
  if (matches.length < 2) return text;
  const edits = [];
  for (let i = 0; i < matches.length;) {
    const first = matches[i];
    let last = i;
    while (last + 1 < matches.length
      && Number(matches[last + 1][2]) === Number(matches[last][2]) + 1
      && matches[last + 1].index - matches[last].index < 400) last += 1;
    if (last === i) { i += 1; continue; }
    for (let k = i; k <= last; k += 1) {
      const match = matches[k];
      if (k === i) edits.push({ start: match.index + match[1].length, end: match.index + match[0].length, text: '' });
      else edits.push({ start: match.index, end: match.index + match[0].length, text: ', ' });
    }
    i = last + 1;
  }
  let out = text;
  for (let i = edits.length - 1; i >= 0; i -= 1) {
    const edit = edits[i];
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  }
  return out;
}

export function cleanSpeechText(text, maxChars = 4000) {
  let s = String(text ?? '');
  s = s.replace(/```[\s\S]*?```/g, ' ');
  s = s.replace(/`([^`]+)`/g, '$1');
  s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
  s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  s = s.replace(/https?:\/\/\S+/g, ' ');
  s = s.replace(/[*_#~|>]+/g, ' ');
  s = s.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, ' ');
  s = s.replace(/^\s*[-•]\s+/gm, ' ');
  s = normalizeNumberedListForSpeech(s);
  s = verbalizeNumbersRussian(s);
  s = s.replace(/;/g, '. ').replace(/[()]/g, ' ');
  s = s.split(/(?<=[.!?…])\s+/).map((sentence) => splitLongSpokenSentence(sentence)).join(' ');
  s = s.replace(/\s+/g, ' ').replace(/\s+([.,!?…:;])/g, '$1').trim();
  if (s.length > maxChars) s = `${s.slice(0, maxChars - 1).trimEnd()}…`;
  return s;
}

// Служебные слова подтверждения не считаются новым содержанием ответа.
// Это общий словарь для сравнения озвученных реплик, а не шаблоны фраз.
const SPEECH_ECHO_FILLERS = new Set([
  'хорошо', 'ладно', 'ок', 'окей', 'отлично', 'готово', 'сейчас', 'уже', 'уже',
  'я', 'мы', 'ты', 'тебе', 'вам', 'мне', 'это', 'это', 'всё', 'все', 'вот', 'просто',
  'понял', 'поняла', 'поняли', 'ага', 'угу', 'да', 'так', 'ну', 'быстро',
  'ok', 'okay', 'well', 'alright', 'done', 'ready', 'now', 'already', 'just', 'it', 'i', 'have', 'will',
]);

/** Основы значимых слов реплики: первые пять букв, без пунктуации и служебных слов. */
export function speechEchoStems(text) {
  const words = String(text || '').toLowerCase().replace(/ё/g, 'е').match(/[\p{L}\p{N}]+/gu) || [];
  return words
    .filter((word) => word.length > 2 && !SPEECH_ECHO_FILLERS.has(word))
    .map((word) => Array.from(word).slice(0, 5).join(''));
}

/**
 * Финальное эхо уже озвученного анонса: в новой реплике нет ни одной
 * смысловой основы, которой не было в анонсе (например, «передам» → «передал»).
 * Любое новое слово — причина, ошибка, деталь — делает реплику значимой.
 */
export function isRedundantSpeechEcho(candidate, earlier) {
  const next = String(candidate || '').trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ');
  const prev = String(earlier || '').trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ');
  if (!next || !prev) return false;
  if (next.replace(/[\s.,!?…;:—–-]+/g, '') === prev.replace(/[\s.,!?…;:—–-]+/g, '')) return true;
  const nextStems = [...new Set(speechEchoStems(candidate))];
  const prevStems = new Set(speechEchoStems(earlier));
  if (!nextStems.length || !prevStems.size) return false;
  return nextStems.every((stem) => prevStems.has(stem));
}

/**
 * Hot-test helper (стенд-голос.py spoken_prefix / spoken_history_entry):
 * what was actually heard before the owner barged in, cut to a sentence or
 * word boundary, plus `[interrupted]` for the model history.
 */
export function spokenPrefix(text, fraction) {
  const source = String(text ?? '');
  const f = Math.max(0, Math.min(1, Number(fraction) || 0));
  if (f >= 0.98) return source;
  if (f <= 0.01) return '';
  const target = Math.max(1, Math.floor(source.length * f));
  const ends = [];
  const re = /[.!?…](?:\s+|$)/g;
  let match;
  while ((match = re.exec(source)) !== null) ends.push(match.index + match[0].length);
  const below = ends.filter((end) => end <= target + 4);
  if (below.length && below[below.length - 1] >= target * 0.6) {
    return source.slice(0, below[below.length - 1]).trim();
  }
  let cut = source.slice(0, target);
  if (cut.includes(' ')) cut = cut.slice(0, cut.lastIndexOf(' '));
  return cut.trim();
}

export function spokenHistoryEntry(answer, fraction, interrupted = true) {
  if (!interrupted) return String(answer ?? '');
  const prefix = spokenPrefix(answer, fraction);
  return prefix ? `${prefix} [interrupted]` : '[interrupted]';
}

// ---- Standard brief@1 / result@1 / control@1 protocol ----------------------

export function sha256(text) {
  return createHash('sha256').update(String(text ?? '')).digest('hex');
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (isPlainObject(value)) {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = stableValue(value[key]);
    return out;
  }
  return value;
}

export function canonicalJson(value) {
  return JSON.stringify(stableValue(value));
}

export function normalizeRelPath(value, fallback = '') {
  let raw = String(value ?? '').trim().replace(/\\/g, '/');
  if (!raw) raw = fallback;
  raw = raw.replace(/^\.\//, '').replace(/\/+$/g, '');
  if (!raw) throw new Error('пустой относительный путь');
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw) || raw.includes('\0')) throw new Error(`путь должен быть относительным POSIX-путём: ${raw}`);
  const parts = raw.split('/');
  if (parts.some((part) => part === '..' || part === '.' || part === '')) throw new Error(`недопустимый путь: ${raw}`);
  return parts.join('/');
}

export function safeWorkspacePath(workspace, relPath) {
  const root = resolve(String(workspace || ''));
  const rel = normalizeRelPath(relPath);
  const full = resolve(root, rel);
  const prefix = root.endsWith(sep) ? root : root + sep;
  if (full !== root && !full.startsWith(prefix)) throw new Error(`путь выходит за пределы workspace: ${relPath}`);
  return full;
}

export function makeTaskId(now = Date.now()) {
  const date = new Date(now);
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  return `vo-${stamp}-${randomUUID().slice(0, 8)}`;
}

export function normalizeOptions(raw = {}, base = DEFAULT_OPTIONS, config = {}) {
  const src = isPlainObject(raw) ? raw : {};
  const out = { ...DEFAULT_OPTIONS, ...base };
  if (typeof src.operatorModel === 'string' && src.operatorModel.trim()) out.operatorModel = src.operatorModel.trim();
  if (typeof src.taskType === 'string' && TASK_TYPES.includes(src.taskType)) out.taskType = src.taskType;
  if (typeof src.mode === 'string' && MODES.includes(src.mode)) out.mode = src.mode;
  if (typeof src.controlMode === 'string' && CONTROL_MODES.includes(src.controlMode)) out.controlMode = src.controlMode;
  if (typeof src.detailSpeech === 'boolean') out.detailSpeech = src.detailSpeech;
  if (src.contextTokens !== undefined && CONTEXT_TOKEN_OPTIONS.includes(Number(src.contextTokens))) out.contextTokens = Number(src.contextTokens);
  if (typeof src.resultDir === 'string' && src.resultDir.trim()) {
    try { out.resultDir = normalizeRelPath(src.resultDir); } catch { /* keep previous */ }
  }
  for (const [key, min, max] of [['maxTurns', 1, 100], ['timeoutSec', 10, 7200], ['maxQuestions', 0, 20]]) {
    if (src[key] !== undefined) {
      const n = Number(src[key]);
      if (Number.isFinite(n) && n >= min && n <= max) out[key] = Math.trunc(n);
    }
  }
  if (typeof src.executorProvider === 'string') out.executorProvider = src.executorProvider.trim();
  if (typeof src.executorModel === 'string') out.executorModel = src.executorModel.trim();
  if (typeof src.reasoningEffort === 'string' && (src.reasoningEffort === '' || REASONING_EFFORTS.includes(src.reasoningEffort))) out.reasoningEffort = src.reasoningEffort;
  if (config?.operator?.model && !src.operatorModel && !base?.operatorModel) out.operatorModel = config.operator.model;
  return out;
}

export function resolveModelSampling(config, model) {
  const presets = config?.operator?.modelPresets;
  const preset = presets && typeof presets === 'object' && presets[model] && typeof presets[model] === 'object'
    ? presets[model] : {};
  const clamp = (value, min, max, fallback) => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  return {
    temperature: clamp(preset.temperature, 0, 2, 0.1),
    frequencyPenalty: clamp(preset.frequencyPenalty, -2, 2, 0.6),
    presencePenalty: clamp(preset.presencePenalty, -2, 2, 0.4),
    repeatPenalty: clamp(preset.repeatPenalty, 0, 3, 0),
    topP: clamp(preset.topP, 0, 1, 0),
    topK: clamp(preset.topK, 0, 200, 0),
    minP: preset.minP === undefined || preset.minP === null ? -1 : clamp(preset.minP, 0, 1, 0),
    maxTokens: preset.maxTokens === undefined || preset.maxTokens === null ? 0 : clamp(preset.maxTokens, 64, 8192, 0),
    seed: preset.seed === undefined || preset.seed === null ? -1 : Math.trunc(clamp(preset.seed, -1, 2147483647, -1)),
  };
}

function defaultAcceptance() {
  return [
    { id: 'A1', text: 'result.json создан по формату result@1 и не нарушает контракт', required: true, expected_evidence: 'schema' },
    { id: 'A2', text: 'Результат соответствует запросу владельца из owner_request', required: true, expected_evidence: 'file_line' },
    { id: 'A3', text: 'Для каждого обязательного вывода приведено проверяемое доказательство', required: true, expected_evidence: 'file_line' },
  ];
}

export function buildBrief({
  taskId = makeTaskId(),
  ownerRequest,
  options = DEFAULT_OPTIONS,
  executor = {},
  workspace,
  clarifications = null,
  decomposition = null,
  now = Date.now(),
} = {}) {
  const request = String(ownerRequest ?? '').trim();
  if (!request) throw new Error('owner_request не должен быть пустым');
  const opts = normalizeOptions(options);
  const taskDirRel = `.dsh/voice-operator/tasks/${taskId}`;
  const resultDirRel = normalizeRelPath(opts.resultDir, 'hub/.state/voice-operator');
  const resultJsonPath = `${resultDirRel}/${taskId}.result.json`;
  const resultMdPath = `${resultDirRel}/${taskId}.result.md`;
  const evidencePolicy = {
    schema: 'result.json и строка result@1 (проверяет хост)',
    file_line: 'относительный POSIX-путь:startLine-endLine и дословная цитата из указанного файла',
    command_exit: 'exit:0 (или ненулевой код) и фрагмент stdout',
    url: 'полный https:// URL',
    file_hash: 'относительный путь и sha256 файла',
    any: 'ref и quote, подтверждающие вывод',
  };
  const constraints = [
    'Изменения и артефакты — только внутри workspace сессии; пути в отчёте — относительные POSIX-пути.',
    opts.mode === 'read_only'
      ? 'Режим read_only: запрещены изменения файлов проекта; разрешено только создать result.json и result.md в result_dir.'
      : 'Режим edit_allowed: изменения в workspace разрешены только в пределах задачи.',
    'Не изменяй brief.json и не добавляй новые требования.',
    'Не раскрывай секреты, токены и персональные данные.',
  ];
  const brief = {
    protocol: BRIEF_PROTOCOL,
    task_id: taskId,
    created_at: new Date(now).toISOString(),
    owner_request: request,
    task_type: TASK_TYPES.includes(opts.taskType) ? opts.taskType : 'general',
    selection: {
      operator_model: opts.operatorModel || '',
      executor_session: String(executor.sessionId || ''),
      executor_provider: String(opts.executorProvider || executor.provider || ''),
      executor_model: String(opts.executorModel || executor.model || ''),
      reasoning_effort: String(opts.reasoningEffort || executor.reasoningEffort || ''),
      mode: opts.mode,
      control_mode: opts.controlMode,
      detail_speech: !!opts.detailSpeech,
      result_dir: resultDirRel,
    },
    workspace: String(workspace || ''),
    budgets: {
      max_turns: opts.maxTurns,
      timeout_sec: opts.timeoutSec,
      max_questions_per_task: opts.maxQuestions,
    },
    forbidden_actions: opts.mode === 'read_only'
      ? ['write', 'edit', 'apply_patch', 'bash', 'pwsh', 'run_code', 'shell', 'delete', 'settings_change']
      : ['settings_change', 'delete_outside_workspace'],
    evidence_policy: evidencePolicy,
    deliverable: {
      brief_path: `${taskDirRel}/brief.json`,
      brief_md_path: `${taskDirRel}/brief.md`,
      decision_path: `${taskDirRel}/decision.json`,
      state_path: `${taskDirRel}/state.json`,
      events_path: `${taskDirRel}/events.jsonl`,
      result_json_path: resultJsonPath,
      result_md_path: resultMdPath,
      result_format: RESULT_PROTOCOL,
    },
    acceptance: defaultAcceptance(),
    constraints,
  };
  if (Array.isArray(clarifications) && clarifications.length) {
    brief.clarifications = clarifications
      .map((item) => ({
        question: String(item?.question ?? '').trim().slice(0, 400),
        answer: String(item?.answer ?? '').trim().slice(0, 1200),
      }))
      .filter((item) => item.question || item.answer);
  }
  if (decomposition && Array.isArray(decomposition.prompts) && decomposition.prompts.length) {
    const prompts = decomposition.prompts
      .map((item) => String(item ?? '').trim().slice(0, 800))
      .filter(Boolean)
      .slice(0, 8);
    if (prompts.length) brief.decomposition = { prompts };
  }
  const hash = sha256(canonicalJson(brief));
  brief.brief_sha256 = hash;
  return { brief, briefText: renderBriefMarkdown(brief), hash };
}

export function renderBriefMarkdown(brief) {
  const lines = [
    `# Бриф ${brief.task_id} (${brief.protocol})`,
    `brief_sha256: ${brief.brief_sha256 || '—'}`,
    '',
    'ЗАПРОС ВЛАДЕЛЬЦА (дословно):',
    brief.owner_request,
    '',
    ...(brief.clarifications?.length ? [
      'УТОЧНЕНИЯ ВЛАДЕЛЬЦА:',
      ...brief.clarifications.map((item) => `- Вопрос: ${item.question}\n  Ответ: ${item.answer}`),
      '',
    ] : []),
    ...(brief.decomposition?.prompts?.length ? [
      'ДЕКОМПОЗИЦИЯ НА ПРОМТЫ (план исполнителя):',
      ...brief.decomposition.prompts.map((item, index) => `${index + 1}. ${item}`),
      '',
    ] : []),
    `ТИП ЗАДАЧИ: ${brief.task_type}`,
    `РЕЖИМ: ${brief.selection.mode}`,
    `КОНТРОЛЬ: ${brief.selection.control_mode}`,
    `ИСПОЛНИТЕЛЬ: ${brief.selection.executor_session || 'текущая сессия'} · ${brief.selection.executor_provider || '?'}/${brief.selection.executor_model || '?'}${brief.selection.reasoning_effort ? ` (${brief.selection.reasoning_effort})` : ''}`,
    `ОПЕРАТОР: ${brief.selection.operator_model || '—'}`,
    '',
    'РЕЗУЛЬТАТ:',
    `- result.json: ${brief.deliverable.result_json_path} (формат result@1)`,
    `- result.md: ${brief.deliverable.result_md_path}`,
    '',
    'КРИТЕРИИ ПРИЁМКИ:',
    ...brief.acceptance.map((item) => `- [${item.id}] ${item.text}${item.required ? ' (обязательно)' : ''} — доказательство: ${item.expected_evidence}`),
    '',
    'ОГРАНИЧЕНИЯ:',
    ...brief.constraints.map((item) => `- ${item}`),
    '',
    'ЗАПРЕЩЁННЫЕ ДЕЙСТВИЯ:',
    ...brief.forbidden_actions.map((item) => `- ${item}`),
  ];
  return lines.join('\n');
}

export function rewriteBriefOwnerRequest(brief, ownerRequest, now = Date.now()) {
  const text = String(ownerRequest ?? '').trim();
  if (!text) throw new Error('owner_request не должен быть пустым');
  const next = JSON.parse(JSON.stringify(brief));
  delete next.brief_sha256;
  next.owner_request = text;
  next.created_at = new Date(now).toISOString();
  next.brief_sha256 = sha256(canonicalJson(next));
  return { brief: next, briefText: renderBriefMarkdown(next), hash: next.brief_sha256 };
}

const TITLE_STOP_WORDS = new Set([
  'а', 'без', 'бы', 'в', 'во', 'вот', 'все', 'всё', 'вы', 'где', 'да', 'давай', 'давайте', 'для', 'до', 'его', 'ее', 'её', 'если', 'есть', 'ещё', 'еще',
  'же', 'за', 'здесь', 'и', 'из', 'или', 'им', 'их', 'к', 'как', 'какая', 'какие', 'какой', 'когда', 'кто', 'ли', 'мне', 'меня', 'мы', 'на', 'над', 'надо',
  'нам', 'нас', 'не', 'нет', 'ни', 'но', 'ну', 'о', 'об', 'он', 'она', 'они', 'оно', 'от', 'по', 'под', 'пожалуйста', 'при', 'про', 'с', 'со', 'слушай',
  'смотри', 'так', 'там', 'тебе', 'тебя', 'то', 'тогда', 'того', 'тоже', 'только', 'тут', 'ты', 'у', 'уже', 'хорошо', 'хочу', 'через', 'что', 'чтобы',
  'эта', 'эти', 'это', 'этот', 'я', 'можешь', 'помоги',
]);

function truncateUtf8Bytes(text, maxBytes) {
  const input = String(text ?? '');
  const limit = Math.max(1, Number(maxBytes) || 40);
  if (Buffer.byteLength(input, 'utf8') <= limit) return input;
  let used = 0;
  let out = '';
  for (const ch of input) {
    const bytes = Buffer.byteLength(ch, 'utf8');
    if (used + bytes > limit) break;
    out += ch;
    used += bytes;
  }
  return out.trim();
}

/**
 * Moderated short session/task title: one line, 2-3 meaningful words, within
 * the DSH title byte budget so automatic fallback titles never show raw task
 * machine codes like `[VOICE-OPERATOR TASK vo-...]`.
 */
export function shortSessionTitle(input, { fallbackText = '', maxWords = 3, maxBytes = 40 } = {}) {
  const clean = (value) => String(value ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/\[VOICE-OPERATOR[^\]]*\]/gi, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, ' ')
    .replace(/[*_#~|>«»"'“”„`]/g, ' ')
    .replace(/[\[\]{}()<>]/g, ' ')
    .replace(/[—–]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const derive = (value) => {
    const text = clean(value);
    if (!text) return '';
    const rawWords = text.split(' ').filter(Boolean);
    const meaningful = rawWords.filter((word) => {
      const stem = word.toLowerCase().replace(/^[.,:;!?]+|[.,:;!?]+$/g, '');
      if (!stem) return false;
      if (/^\d+$/.test(stem)) return true;
      return !TITLE_STOP_WORDS.has(stem);
    });
    const words = (meaningful.length ? meaningful : rawWords).slice(0, Math.max(2, Math.min(3, Number(maxWords) || 3)));
    if (!words.length) return '';
    let title = words.join(' ');
    while (words.length > 1 && Buffer.byteLength(title, 'utf8') > maxBytes) {
      words.pop();
      title = words.join(' ');
    }
    title = truncateUtf8Bytes(title, maxBytes).replace(/\s+/g, ' ').trim();
    if (!title) return '';
    return title.charAt(0).toUpperCase() + title.slice(1);
  };
  return derive(input) || derive(fallbackText) || 'Задача';
}

export function buildDispatchEnvelope(brief, title = '') {
  const heading = shortSessionTitle(title || brief.owner_request);
  return [
    heading,
    `[VOICE-OPERATOR TASK ${brief.task_id}]`,
    `brief_path: ${brief.deliverable.brief_path}`,
    `brief_sha256: ${brief.brief_sha256}`,
    'Прочитай brief.json и выполни задачу строго по нему. Ниже ключевые секции брифа:',
    '',
    `OWNER_REQUEST:\n${brief.owner_request}`,
    '',
    ...(brief.clarifications?.length ? [
      'CLARIFICATIONS:',
      ...brief.clarifications.map((item) => `- Q: ${item.question}\n  A: ${item.answer}`),
      '',
    ] : []),
    ...(brief.decomposition?.prompts?.length ? [
      'DECOMPOSITION_PROMPTS:',
      ...brief.decomposition.prompts.map((item, index) => `${index + 1}. ${item}`),
      '',
    ] : []),
    `TASK_TYPE: ${brief.task_type}`,
    `MODE: ${brief.selection.mode}`,
    `RESULT_JSON_PATH: ${brief.deliverable.result_json_path}`,
    `RESULT_MD_PATH: ${brief.deliverable.result_md_path}`,
    `RESULT_FORMAT: ${brief.deliverable.result_format}`,
    `BUDGETS: max_turns=${brief.budgets.max_turns}, timeout_sec=${brief.budgets.timeout_sec}, max_questions_per_task=${brief.budgets.max_questions_per_task}`,
    '',
    'ACCEPTANCE:',
    ...brief.acceptance.map((item) => `- ${item.id}: ${item.text} (evidence: ${item.expected_evidence})`),
    '',
    'CONSTRAINTS:',
    ...brief.constraints.map((item) => `- ${item}`),
    '',
    'FORBIDDEN_ACTIONS:',
    ...brief.forbidden_actions.map((item) => `- ${item}`),
    '',
    `Запиши машинный результат в ${brief.deliverable.result_json_path} по формату result@1 (JSON) и создай читаемое представление ${brief.deliverable.result_md_path}. brief.json не изменяй.`,
    '',
    'Обязательная структура result.json (пример; заполни реальными значениями):',
    JSON.stringify({
      protocol: 'result@1',
      task_id: brief.task_id,
      brief_sha256: brief.brief_sha256,
      status: 'completed',
      spoken_summary: '2–4 коротких предложения простым текстом без Markdown, до 350 символов.',
      criteria: brief.acceptance.map((item) => ({
        id: item.id,
        status: 'met',
        evidence_type: item.expected_evidence === 'schema' ? 'schema' : item.expected_evidence === 'file_line' ? 'file_line' : item.expected_evidence || 'any',
        ref: item.expected_evidence === 'schema' ? 'result.json' : 'README.md:1-5',
        quote: item.expected_evidence === 'schema' ? 'result@1' : 'точная цитата из указанных строк файла',
      })),
      artifacts: [],
      unverified: [],
    }, null, 2),
    '',
    'Для evidence_type=file_line ref обязан иметь вид relative/path:startLine-endLine, а quote — дословно встречаться в этом файле. Для evidence_type=schema достаточно ref="result.json", quote="result@1".',
  ].join('\n');
}

export function extractJsonObject(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return { ok: false, error: 'пустой ответ модели' };
  let s = raw;
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(s);
  if (fence) s = fence[1].trim();
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return { ok: false, error: 'в ответе модели нет JSON-объекта' };
  try {
    const value = JSON.parse(s.slice(start, end + 1));
    if (!isPlainObject(value)) return { ok: false, error: 'JSON-ответ не является объектом' };
    return { ok: true, value };
  } catch (error) {
    return { ok: false, error: `невалидный JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function checkEvidence({ brief, workspace, criterion }) {
  const status = String(criterion.status || '');
  const type = String(criterion.evidence_type || '');
  const ref = String(criterion.ref || '').trim();
  const quote = String(criterion.quote || '').trim();
  if (status === 'na' || status === 'unmet') return { ok: true, verified: status === 'unmet' ? false : true };
  if (type === 'schema') {
    if (!ref && !quote) return { ok: false, reason: `${criterion.id}: для schema нужен ref или quote` };
    return { ok: true, verified: true };
  }
  if (type === 'any') {
    if (!quote) return { ok: false, reason: `${criterion.id}: для any нужна quote` };
    return { ok: true, verified: true };
  }
  if (!ref || !quote) return { ok: false, reason: `${criterion.id}: нужны ref и quote` };
  if (type === 'file_line' || type === 'file_hash') {
    let rel;
    let lineRange = null;
    if (type === 'file_line') {
      const m = /^(.+?):(\d+)(?:-(\d+))?$/.exec(ref);
      if (!m) return { ok: false, reason: `${criterion.id}: ref должен быть path:startLine-endLine` };
      rel = m[1];
      lineRange = [Number(m[2]), Number(m[3] || m[2])];
    } else {
      rel = ref.replace(/^sha256:/, '');
    }
    let full;
    try { full = safeWorkspacePath(workspace, rel); } catch (error) { return { ok: false, reason: `${criterion.id}: ${error.message}` }; }
    if (!existsSync(full)) return { ok: false, reason: `${criterion.id}: файл не найден: ${rel}` };
    let content;
    try { content = readFileSync(full, 'utf8'); } catch (error) { return { ok: false, reason: `${criterion.id}: не читается ${rel}` }; }
    if (type === 'file_hash') {
      if (!/^[0-9a-f]{64}$/i.test(quote)) return { ok: false, reason: `${criterion.id}: quote должен быть sha256` };
      const actual = createHash('sha256').update(readFileSync(full)).digest('hex');
      if (actual !== quote.toLowerCase()) return { ok: false, reason: `${criterion.id}: sha256 не совпадает` };
      return { ok: true, verified: true };
    }
    const lines = content.split(/\r?\n/);
    const slice = lines.slice(Math.max(0, lineRange[0] - 1), lineRange[1]).join('\n');
    if (!slice.includes(quote) && !content.includes(quote)) return { ok: false, reason: `${criterion.id}: цитата не найдена в ${rel}` };
    if (lineRange[0] < 1 || lineRange[1] > lines.length || lineRange[0] > lineRange[1]) return { ok: false, reason: `${criterion.id}: неверный диапазон строк` };
    return { ok: true, verified: true };
  }
  if (type === 'command_exit') {
    if (!/exit\s*[:=]?\s*-?\d+/i.test(ref) && !/exit\s*[:=]?\s*-?\d+/i.test(quote)) return { ok: false, reason: `${criterion.id}: укажи код возврата exit:N` };
    return { ok: true, verified: true };
  }
  if (type === 'url') {
    if (!/^https:\/\/[^\s]+$/i.test(ref)) return { ok: false, reason: `${criterion.id}: ref должен быть https:// URL` };
    return { ok: true, verified: true };
  }
  return { ok: false, reason: `${criterion.id}: неизвестный evidence_type "${type}"` };
}

export function validateResult({ brief, result, workspace, resultJsonPath = '', resultMdPath = '' } = {}) {
  const issues = [];
  const criteria = [];
  if (!isPlainObject(result)) {
    return {
      protocol: VALIDATION_PROTOCOL, ok: false, canClose: false, issues: ['result.json отсутствует или не является JSON-объектом'], criteria: [], checkedAt: new Date().toISOString(),
    };
  }
  if (result.protocol !== RESULT_PROTOCOL) issues.push(`protocol должен быть ${RESULT_PROTOCOL}`);
  if (String(result.task_id || '') !== String(brief?.task_id || '')) issues.push('task_id не совпадает с брифом');
  if (String(result.brief_sha256 || '') !== String(brief?.brief_sha256 || '')) issues.push('brief_sha256 не совпадает с брифом');
  if (!['completed', 'partial', 'failed'].includes(String(result.status || ''))) issues.push('status должен быть completed|partial|failed');
  const spoken = String(result.spoken_summary || '').trim();
  if (!spoken) issues.push('spoken_summary пуст');
  if (spoken.length > 350) issues.push('spoken_summary длиннее 350 символов');
  if (/(?:```|`|\*\*|^\s*#|\[[^\]]+\]\([^)]+\))/m.test(spoken)) issues.push('spoken_summary содержит Markdown-разметку');

  const rawCriteria = Array.isArray(result.criteria) ? result.criteria : [];
  if (!rawCriteria.length) issues.push('criteria пуст');
  const byId = new Map(rawCriteria.map((item) => [String(item?.id || ''), item]));
  for (const expected of brief?.acceptance || []) {
    const item = byId.get(expected.id);
    if (!item) {
      issues.push(`нет критерия ${expected.id}`);
      continue;
    }
    if (!['met', 'unmet', 'na', 'unverified'].includes(String(item.status || ''))) {
      issues.push(`${expected.id}: недопустимый status`);
      continue;
    }
    if (!['schema', 'file_line', 'command_exit', 'url', 'file_hash', 'any'].includes(String(item.evidence_type || ''))) {
      issues.push(`${expected.id}: недопустимый evidence_type`);
      continue;
    }
    const check = checkEvidence({ brief, workspace, criterion: item });
    let status = String(item.status || 'unverified');
    let note = '';
    if (!check.ok) {
      if (status === 'met') status = 'unverified';
      note = check.reason || 'доказательство не подтверждено';
      issues.push(note);
    }
    if (expected.required && status !== 'met' && status !== 'unmet' && status !== 'na') {
      if (!issues.includes(note)) issues.push(`${expected.id}: обязательный критерий не подтверждён (${note || 'unverified'})`);
    }
    criteria.push({
      id: expected.id,
      status,
      required: expected.required !== false,
      evidence_type: String(item.evidence_type || ''),
      ref: String(item.ref || ''),
      quote: String(item.quote || ''),
      ...(note ? { note } : {}),
    });
  }
  for (const item of rawCriteria) {
    if (!criteria.some((c) => c.id === String(item?.id || ''))) {
      const check = checkEvidence({ brief, workspace, criterion: item });
      let status = String(item?.status || 'unverified');
      if (!check.ok && status === 'met') status = 'unverified';
      criteria.push({
        id: String(item?.id || ''), status, required: false,
        evidence_type: String(item?.evidence_type || ''), ref: String(item?.ref || ''), quote: String(item?.quote || ''),
        ...(check.ok ? {} : { note: check.reason || 'доказательство не подтверждено' }),
      });
    }
  }
  const artifacts = [];
  if (Array.isArray(result.artifacts)) {
    for (const artifact of result.artifacts) {
      const rel = String(artifact?.path || '').trim();
      if (!rel) { issues.push('artifact без path'); continue; }
      let full;
      try { full = safeWorkspacePath(workspace, rel); } catch (error) { issues.push(`artifact: ${error.message}`); continue; }
      if (!existsSync(full)) { issues.push(`artifact не найден: ${rel}`); continue; }
      const actual = createHash('sha256').update(readFileSync(full)).digest('hex');
      if (artifact.sha256 && String(artifact.sha256).toLowerCase() !== actual) issues.push(`artifact sha256 не совпадает: ${rel}`);
      artifacts.push({ path: rel, sha256: artifact.sha256 || actual });
    }
  } else if (result.artifacts !== undefined) {
    issues.push('artifacts должен быть массивом');
  }
  if (result.unverified !== undefined && !Array.isArray(result.unverified)) issues.push('unverified должен быть массивом');

  const requiredCriteria = criteria.filter((item) => item.required);
  const allRequiredMet = requiredCriteria.every((item) => item.status === 'met' || item.status === 'na');
  const noUnverified = !criteria.some((item) => item.status === 'unverified');
  const schemaOk = issues.length === 0;
  return {
    protocol: VALIDATION_PROTOCOL,
    ok: schemaOk && allRequiredMet,
    canClose: schemaOk && allRequiredMet && noUnverified && String(result.status) === 'completed',
    issues,
    criteria,
    artifacts,
    result_status: String(result.status || ''),
    result_json_path: resultJsonPath,
    result_md_path: resultMdPath,
    checkedAt: new Date().toISOString(),
  };
}

export function buildControlPrompt({ brief, result, validation, maxChars = 8000 }) {
  const system = [
    'Ты — локальный контролёр результата голосового оператора DSH. У тебя нет инструментов.',
    'Сверь result с brief и validation. Не выдумывай факты, файлы, числа или ссылки.',
    'Верни ТОЛЬКО один JSON-объект без Markdown и пояснений:',
    '{"protocol":"control@1","verdict":"ok|incomplete|needs_owner","spoken_summary":"2–4 коротких предложения по-русски только по фактам результата","criteria":[{"id":"A1","met":true|false|"unknown","result_quote":"дословная подстрока из result.json или result.md"}],"risks":["..."],"ask_owner":null}',
    'Для каждого id из acceptance обязателен элемент criteria. result_quote должен быть точной подстрокой переданного результата; если доказательства нет — met="unknown".',
  ].join('\n');
  const payload = {
    brief: {
      task_id: brief.task_id,
      owner_request: brief.owner_request,
      mode: brief.selection.mode,
      acceptance: brief.acceptance,
      constraints: brief.constraints,
    },
    validation,
    result: {
      protocol: result.protocol,
      task_id: result.task_id,
      status: result.status,
      spoken_summary: result.spoken_summary,
      criteria: result.criteria,
      artifacts: result.artifacts,
      unverified: result.unverified,
    },
  };
  let user = `Данные для контроля (JSON):\n${JSON.stringify(payload)}`;
  if (user.length > maxChars) user = `${user.slice(0, maxChars - 80)}\n…[данные усечены до лимита ${maxChars} символов]`;
  return { system, user };
}

export function validateControl({ control, brief, result, resultRaw = '' } = {}) {
  if (!isPlainObject(control)) return { ok: false, error: 'control не является объектом' };
  if (control.protocol !== CONTROL_PROTOCOL) return { ok: false, error: `protocol должен быть ${CONTROL_PROTOCOL}` };
  if (!['ok', 'incomplete', 'needs_owner'].includes(String(control.verdict || ''))) return { ok: false, error: 'недопустимый verdict' };
  const spoken = String(control.spoken_summary || '').trim();
  if (!spoken) return { ok: false, error: 'spoken_summary пуст' };
  if (spoken.length > 600) return { ok: false, error: 'spoken_summary слишком длинный' };
  const criteriaInput = Array.isArray(control.criteria) ? control.criteria : [];
  const ids = (brief.acceptance || []).map((item) => item.id);
  const byId = new Map(criteriaInput.map((item) => [String(item?.id || ''), item]));
  const resultHaystack = `${String(resultRaw || '')}\n${JSON.stringify(result || {})}`;
  const criteria = [];
  for (const id of ids) {
    const item = byId.get(id);
    if (!item) return { ok: false, error: `control: нет критерия ${id}` };
    const met = item.met;
    if (!(met === true || met === false || met === 'unknown')) return { ok: false, error: `control ${id}: met должен быть true|false|unknown` };
    const quote = String(item.result_quote || '');
    if (!quote.trim()) return { ok: false, error: `control ${id}: result_quote пуст` };
    if (!resultHaystack.includes(quote)) return { ok: false, error: `control ${id}: result_quote не найден в результате (галлюцинация)` };
    criteria.push({ id, met, result_quote: quote });
  }
  const risks = Array.isArray(control.risks) ? control.risks.map((x) => String(x)).filter(Boolean).slice(0, 10) : [];
  const askOwner = control.ask_owner === null || control.ask_owner === undefined ? null : String(control.ask_owner).trim();
  if (askOwner !== null && !askOwner) return { ok: false, error: 'control: ask_owner должен быть строкой или null' };
  return {
    ok: true,
    control: {
      protocol: CONTROL_PROTOCOL,
      verdict: control.verdict,
      spoken_summary: spoken,
      criteria,
      risks,
      ask_owner: askOwner,
    },
  };
}

export function deterministicControl({ brief, result, validation } = {}) {
  const validStatus = ['completed', 'partial', 'failed'].includes(String(result?.status || ''));
  const summary = String(result?.spoken_summary || '').trim() || (validation?.ok ? 'Задача выполнена, результат записан в файл.' : 'Задача завершена, но результат требует проверки владельца.');
  const criteria = (brief?.acceptance || []).map((item) => ({
    id: item.id,
    met: (validation?.criteria || []).find((c) => c.id === item.id)?.status === 'met',
    result_quote: String(result?.spoken_summary || '').trim(),
  }));
  return {
    protocol: CONTROL_PROTOCOL,
    verdict: validation?.ok && String(result?.status) === 'completed' ? 'ok' : (String(result?.status) === 'failed' ? 'needs_owner' : 'incomplete'),
    spoken_summary: summary.slice(0, 600),
    criteria,
    risks: validation?.issues || [],
    ask_owner: validation?.ok ? null : 'Проверьте результат: детерминированный валидатор нашёл замечания.',
    fallback: true,
    validStatus,
  };
}

// ---- State and logs --------------------------------------------------------

export function createState(config = {}) {
  const options = normalizeOptions(config.options || {}, DEFAULT_OPTIONS, config);
  if (config.operator?.model) options.operatorModel = options.operatorModel || config.operator.model;
  return {
    revision: 0,
    state: 'idle',
    taskId: null,
    draft: null,
    draftVersion: 0,
    approvedByOwner: false,
    approvedHash: null,
    approvedAt: null,
    executorSessionId: null,
    requestedModel: null,
    appliedModel: null,
    requestedEffort: '',
    accessTier: 'L0',
    operatorSessionId: null,
    operatorModel: options.operatorModel,
    options,
    transcript: [],
    highlights: [],
    pendingApproval: null,
    pendingQuestion: null,
    speechQueue: [],
    speechSeq: 0,
    uiActions: [],
    lastError: null,
    lastAssistantMessage: '',
    lastSpokenText: '',
    lastSummary: '',
    result: null,
    validation: null,
    control: null,
    paths: null,
    cancelRequested: false,
    outcome: null,
    taskStartedAt: null,
    unreadResult: null,
    scopeSessionId: null,
    clarification: null,
    clarifications: null,
    decomposition: null,
    catalog: { operatorModels: [options.operatorModel], executorModels: [] },
    updatedAt: new Date().toISOString(),
  };
}

export function approveDraft(state, draftId, briefHash, now = Date.now()) {
  if (!state.draft) return { ok: false, reason: 'нет черновика брифа' };
  if (state.draft.id !== draftId) return { ok: false, reason: 'draft_id не совпадает с текущим брифом' };
  if (state.draft.hash !== briefHash) return { ok: false, reason: 'хэш брифа не совпадает — бриф изменён, подтвердите заново' };
  if (state.draft.brief?.brief_sha256 && state.draft.brief.brief_sha256 !== briefHash) return { ok: false, reason: 'brief_sha256 не совпадает' };
  state.approvedByOwner = true;
  state.approvedHash = briefHash;
  state.approvedAt = new Date(now).toISOString();
  state.state = 'confirmed';
  state.lastError = null;
  state.updatedAt = new Date().toISOString();
  return { ok: true, draft: state.draft };
}

export function canStartExecutorTask(state, briefId, briefHash) {
  if (!state.draft) return { ok: false, reason: 'нет брифа' };
  if (state.draft.id !== briefId) return { ok: false, reason: 'brief_id не совпадает с текущим брифом' };
  if (state.draft.hash !== briefHash) return { ok: false, reason: 'хэш брифа не совпадает' };
  if (state.approvedByOwner !== true) return { ok: false, reason: 'бриф не подтверждён хозяином' };
  if (state.approvedHash !== briefHash) return { ok: false, reason: 'подтверждён другой хэш брифа' };
  if (state.state === 'cancelled') return { ok: false, reason: 'задача отменена' };
  if (state.state === 'failed') return { ok: false, reason: 'предыдущий запуск завершился ошибкой' };
  return { ok: true };
}

export function pushTranscript(state, entry, max = DEFAULT_CONFIG.timings.maxTranscript) {
  const item = {
    id: entry.id || randomUUID(),
    role: entry.role || 'system',
    text: String(entry.text ?? '').trim(),
    time: entry.time || new Date().toISOString(),
    ...(entry.kind ? { kind: entry.kind } : {}),
  };
  if (!item.text) return null;
  state.transcript.push(item);
  if (state.transcript.length > max) state.transcript.splice(0, state.transcript.length - max);
  return item;
}

export function pushHighlight(state, highlight, max = DEFAULT_CONFIG.timings.maxHighlights) {
  const item = {
    id: highlight.id || randomUUID(),
    kind: highlight.kind || 'info',
    text: String(highlight.text ?? '').trim(),
    time: highlight.time || new Date().toISOString(),
    severity: highlight.severity || 'normal',
  };
  if (!item.text) return null;
  state.highlights.push(item);
  if (state.highlights.length > max) state.highlights.splice(0, state.highlights.length - max);
  return item;
}

export function speechPriority(kind) {
  const k = String(kind || 'info');
  // 0 — direct operator dialogue / questions; 1 — important notices; 2 — detailed progress.
  if (['operator', 'question', 'approval'].includes(k)) return 0;
  if (['error', 'cancel', 'brief', 'dispatch', 'done', 'final'].includes(k)) return 1;
  return 2;
}

export function pruneSpeechQueue(state, max = DEFAULT_CONFIG.timings.maxSpeechQueue) {
  const queue = Array.isArray(state.speechQueue) ? state.speechQueue : [];
  while (queue.length > max) {
    let dropIdx = -1;
    let dropPriority = 0;
    for (let i = 0; i < queue.length; i += 1) {
      const item = queue[i] || {};
      const priority = Number.isFinite(Number(item.priority)) ? Number(item.priority) : speechPriority(item.kind);
      if (priority <= 0) continue;
      if (priority > dropPriority) {
        dropPriority = priority;
        dropIdx = i;
      }
    }
    if (dropIdx < 0) break;
    queue.splice(dropIdx, 1);
  }
  state.speechQueue = queue;
  return queue;
}

export function enqueueSpeech(state, text, kind = 'info', max = DEFAULT_CONFIG.timings.maxSpeechQueue) {
  const spoken = cleanSpeechText(text);
  if (!spoken) return null;
  state.speechSeq = (Number(state.speechSeq) || 0) + 1;
  const item = {
    id: randomUUID(),
    kind,
    text: spoken,
    time: new Date().toISOString(),
    priority: speechPriority(kind),
    seq: state.speechSeq,
  };
  if (!Array.isArray(state.speechQueue)) state.speechQueue = [];
  state.speechQueue.push(item);
  pruneSpeechQueue(state, max);
  return item;
}

export function acknowledgeSpeech(state, id) {
  const before = state.speechQueue.length;
  state.speechQueue = state.speechQueue.filter((item) => item.id !== id);
  return state.speechQueue.length !== before;
}

export function createProgressFilter(throttleMs = DEFAULT_CONFIG.timings.progressThrottleMs) {
  let lastImportantAt = -Infinity;
  let lastReadAt = -Infinity;
  let readBatch = null;
  return {
    observe(toolName, argsJson, now = Date.now(), immediate = false) {
      const desc = describeToolCall(toolName, argsJson);
      if (immediate) {
        readBatch = null;
        lastImportantAt = now;
        return { kind: desc.kind, text: desc.text, severity: desc.kind === 'admin' ? 'high' : 'normal' };
      }
      if (!desc.important) {
        if (!readBatch) readBatch = { count: 0, firstAt: now };
        readBatch.count += 1;
        if (readBatch.count >= 5 && now - lastReadAt >= 5000) {
          const count = readBatch.count;
          readBatch = { count: 0, firstAt: now };
          lastReadAt = now;
          return { kind: 'read', text: `Просмотрено файлов/запросов: ${count}`, severity: 'low' };
        }
        return null;
      }
      readBatch = null;
      if (now - lastImportantAt < throttleMs && desc.kind !== 'admin') return null;
      lastImportantAt = now;
      return { kind: desc.kind, text: desc.text, severity: desc.kind === 'admin' ? 'high' : 'normal' };
    },
    reset() { lastImportantAt = -Infinity; lastReadAt = -Infinity; readBatch = null; },
  };
}

export function isDetailedSpeechKind(kind) {
  const k = String(kind || 'info');
  // Operator conversation, questions, approvals, errors and final result are always voiced.
  // Command/service notices (brief ready, cancelled, dispatch, tool actions) require «Подробно».
  return !['operator', 'question', 'approval', 'error', 'done', 'final'].includes(k);
}
