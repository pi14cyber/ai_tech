import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BRIEF_PROTOCOL,
  CONTROL_PROTOCOL,
  OPERATOR_PRESET_ID,
  OPERATOR_TOOL_NAMES,
  TIERS,
  VALIDATION_PROTOCOL,
  approveDraft,
  buildBrief,
  buildDispatchEnvelope,
  canStartExecutorTask,
  cleanSpeechText,
  createProgressFilter,
  createState,
  describeToolCall,
  deterministicControl,
  enqueueSpeech,
  extractJsonObject,
  guardDenialForTier,
  isCancelPhrase,
  isDetailedSpeechKind,
  isExplicitConfirmation,
  isRedundantSpeechEcho,
  isOperatorAgent,
  isRepeatPhrase,
  isStatusPhrase,
  normalizeOptions,
  normalizeRelPath,
  numberToRussianWords,
  operatorGuardDenial,
  parseSessionCommand,
  pruneSpeechQueue,
  resolveConfig,
  rewriteBriefOwnerRequest,
  speechPriority,
  spokenHistoryEntry,
  spokenPrefix,
  speechEchoStems,
  tierForModel,
  validateControl,
  validateResult,
} from '../lib/core.js';

test('parseSessionCommand recognizes list/switch/new and rejects ordinary requests', () => {
  assert.deepEqual(parseSessionCommand('какие сессии'), { type: 'list' });
  assert.deepEqual(parseSessionCommand('Покажи список сессий'), { type: 'list' });
  assert.deepEqual(parseSessionCommand('переключись на вторую'), { type: 'switch', target: 'вторую' });
  assert.deepEqual(parseSessionCommand('переключись на сессию Проект А'), { type: 'switch', target: 'проект а' });
  assert.deepEqual(parseSessionCommand('открой сеанс с результатами'), { type: 'switch', target: 'с результатами' });
  assert.deepEqual(parseSessionCommand('создай новую сессию в ai_tech'), { type: 'new', target: 'ai_tech' });
  assert.deepEqual(parseSessionCommand('создай новую сессию'), { type: 'new', target: '' });
  assert.deepEqual(parseSessionCommand('новая сессия в проекте watcher'), { type: 'new', target: 'watcher' });
  assert.equal(parseSessionCommand('Прочитай README.md и запиши result.json'), null);
  assert.equal(parseSessionCommand('подтверждаю'), null);
});

test('brief carries clarifications and decomposition plan in hash, markdown and dispatch envelope', () => {
  const built = buildBrief({
    taskId: 'vo-clarify',
    ownerRequest: 'Сделай отчёт по проекту',
    options: normalizeOptions({ mode: 'read_only' }),
    executor: { sessionId: 's1', provider: 'p', model: 'm' },
    workspace: 'C:/work',
    clarifications: [{ question: 'По какому проекту?', answer: 'ai_tech' }],
    decomposition: { prompts: ['Прочитай README.md', 'Запиши итог в result.json'] },
  });
  assert.equal(built.brief.owner_request, 'Сделай отчёт по проекту');
  assert.equal(built.brief.clarifications.length, 1);
  assert.equal(built.brief.decomposition.prompts.length, 2);
  assert.match(built.briefText, /УТОЧНЕНИЯ ВЛАДЕЛЬЦА/);
  assert.match(built.briefText, /ДЕКОМПОЗИЦИЯ НА ПРОМТЫ/);
  const envelope = buildDispatchEnvelope(built.brief);
  assert.match(envelope, /CLARIFICATIONS/);
  assert.match(envelope, /DECOMPOSITION_PROMPTS/);
  assert.match(envelope, /Прочитай README\.md/);
});

test('config merge applies overrides without dropping defaults', () => {
  const cfg = resolveConfig({ operator: { provider: 'router-local', model: 'qwen3.8-9b' }, timings: { approvalTimeoutMs: 1000 } });
  assert.equal(cfg.operator.provider, 'router-local');
  assert.equal(cfg.operator.model, 'qwen3.8-9b');
  assert.equal(cfg.operator.baseUrl, 'http://127.0.0.1:18080/v1');
  assert.equal(cfg.timings.approvalTimeoutMs, 1000);
  assert.equal(cfg.timings.progressThrottleMs, 15000);
  assert.equal(cfg.voice.language, 'ru');
});

test('brief@1: owner request is verbatim, hash is canonical and approval is deterministic', () => {
  const state = createState();
  const built = buildBrief({
    taskId: 'vo-test-1',
    ownerRequest: 'Проверь репозиторий и запиши итог',
    options: normalizeOptions({ mode: 'read_only', resultDir: 'hub/knowledge/organization/reports' }),
    executor: { sessionId: 's1', provider: 'opencode-go', model: 'deepseek-v4.1-flash', reasoningEffort: 'high' },
    workspace: 'C:/work/proj',
    now: 1000,
  });
  const { brief, briefText, hash } = built;
  assert.equal(brief.protocol, BRIEF_PROTOCOL);
  assert.equal(brief.owner_request, 'Проверь репозиторий и запиши итог');
  assert.equal(brief.brief_sha256, hash);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(brief.selection.mode, 'read_only');
  assert.equal(brief.selection.executor_model, 'deepseek-v4.1-flash');
  assert.equal(brief.deliverable.result_json_path, 'hub/knowledge/organization/reports/vo-test-1.result.json');
  assert.equal(brief.acceptance.length, 3);
  assert.deepEqual(brief.acceptance.map((x) => x.id), ['A1', 'A2', 'A3']);
  assert.match(briefText, /Проверь репозиторий и запиши итог/);
  assert.match(briefText, /result@1/);
  state.draft = { id: 'vo-test-1', taskId: 'vo-test-1', draftVersion: 1, ownerRequest: brief.owner_request, brief, briefText, hash };
  state.taskId = 'vo-test-1';
  state.state = 'awaiting_owner_confirm';
  assert.equal(canStartExecutorTask(state, 'vo-test-1', hash).ok, false);
  const bad = approveDraft(state, 'vo-test-1', 'wrong-hash', 2000);
  assert.equal(bad.ok, false);
  const ok = approveDraft(state, 'vo-test-1', hash, 3000);
  assert.equal(ok.ok, true);
  assert.equal(state.approvedByOwner, true);
  assert.equal(canStartExecutorTask(state, 'vo-test-1', hash).ok, true);
  assert.equal(canStartExecutorTask(state, 'vo-test-1', 'other').ok, false);
});

test('editing owner_request changes brief hash and revokes approval', () => {
  const state = createState();
  const built = buildBrief({ taskId: 'vo-edit', ownerRequest: 'Старая цель', workspace: 'C:/work/proj' });
  state.draft = { id: 'vo-edit', taskId: 'vo-edit', draftVersion: 1, ownerRequest: 'Старая цель', brief: built.brief, briefText: built.briefText, hash: built.hash };
  state.taskId = 'vo-edit';
  state.state = 'awaiting_owner_confirm';
  approveDraft(state, 'vo-edit', built.hash, 2000);
  assert.equal(state.approvedByOwner, true);
  const rewritten = rewriteBriefOwnerRequest(built.brief, 'Новая цель', 3000);
  assert.notEqual(rewritten.hash, built.hash);
  assert.equal(rewritten.brief.owner_request, 'Новая цель');
  assert.equal(state.draft.brief.brief_sha256, built.hash);
  state.draft = { ...state.draft, brief: rewritten.brief, briefText: rewritten.briefText, hash: rewritten.hash };
  state.approvedByOwner = false;
  state.state = 'awaiting_owner_confirm';
  assert.equal(canStartExecutorTask(state, 'vo-edit', rewritten.hash).ok, false);
});

test('dispatch envelope carries inline brief sections and result contract', () => {
  const built = buildBrief({
    taskId: 'vo-env',
    ownerRequest: 'Сделай отчёт',
    workspace: 'C:/work/proj',
    executor: { sessionId: 's1', provider: 'p', model: 'm' },
  });
  const env = buildDispatchEnvelope(built.brief);
  assert.match(env, /\[VOICE-OPERATOR TASK vo-env\]/);
  assert.match(env, /OWNER_REQUEST:\nСделай отчёт/);
  assert.match(env, /vo-env\.result\.json/);
  assert.match(env, /brief_sha256[:=]/);
  assert.match(env, /result@1/);
});

test('normalizeRelPath rejects absolute, drive and traversal paths', () => {
  // A generic relative-path normalizer only converts separators/trailing
  // slash; it must never silently relocate a caller's directory.
  assert.equal(normalizeRelPath('workspace\\reports/'), 'workspace/reports');
  assert.throws(() => normalizeRelPath('/etc/passwd'));
  assert.throws(() => normalizeRelPath('C:/Windows/system32'));
  assert.throws(() => normalizeRelPath('../outside'));
});

test('explicit confirmation / cancel / status / repeat phrases', () => {
  for (const phrase of ['да, подтверждаю', 'Подтверждаю запуск!', 'запускай', 'да запускай задачу', 'старт', 'давай', 'давай запускай', 'Да, всё верно, запускай.', 'Хорошо, можно запускать.']) {
    assert.equal(isExplicitConfirmation(phrase), true, phrase);
  }
  for (const phrase of ['угу', 'да', 'наверное', 'подтверждаю, но сначала подожди', 'что-то пошло не так']) {
    assert.equal(isExplicitConfirmation(phrase), false, phrase);
  }
  assert.equal(isCancelPhrase('отмена'), true);
  assert.equal(isCancelPhrase('не запускай'), true);
  assert.equal(isCancelPhrase('ладно'), false);
  assert.equal(isStatusPhrase('статус'), true);
  assert.equal(isRepeatPhrase('повтори'), true);
});

test('operator detection by preset or session id', () => {
  assert.equal(isOperatorAgent({ id: 's1', session: { header: { agentPreset: OPERATOR_PRESET_ID } } }), true);
  assert.equal(isOperatorAgent({ id: 's2', session: { header: { agentPreset: 'standard' } } }, 's2'), true);
  assert.equal(isOperatorAgent({ id: 's3', session: { header: { agentPreset: 'standard' } } }, 'other'), false);
  assert.equal(isOperatorAgent(null), false);
});

test('model tier policy: online L3, configured local tiers, unknown L0', () => {
  const cfg = resolveConfig();
  assert.equal(tierForModel(cfg, 'opencode-go', 'deepseek-v4.1-flash'), 'L3');
  assert.equal(tierForModel(cfg, 'opencode-go', 'any-online-model'), 'L3');
  assert.equal(tierForModel(cfg, 'router-local', 'qwen3-vl-8b'), 'L0');
  assert.equal(tierForModel(cfg, 'router-local', 'qwen3.8-9b'), 'L0');
  assert.equal(tierForModel(cfg, 'router-local', 'qwen4-35b'), 'L2');
  assert.equal(tierForModel(cfg, 'unknown', 'model'), 'L0');
  assert.deepEqual(TIERS, ['L0', 'L1', 'L2', 'L3']);
});

test('tool guards are fail-closed by tier and legacy operator allowlist', () => {
  assert.equal(operatorGuardDenial('propose_brief'), null);
  assert.match(operatorGuardDenial('bash'), /запрещён/);
  assert.equal(guardDenialForTier('L3', 'bash'), null);
  assert.equal(guardDenialForTier('L0', 'read_file'), null);
  assert.match(guardDenialForTier('L0', 'bash'), /L0/);
  assert.match(guardDenialForTier('L0', 'write_file'), /L0/);
  assert.equal(guardDenialForTier('L1', 'write_file'), null);
  assert.match(guardDenialForTier('L1', 'bash'), /L1/);
  assert.match(guardDenialForTier('L2', 'plugin_manager'), /L2/);
  assert.match(guardDenialForTier('L2', 'web_search'), /L2/);
  assert.equal(guardDenialForTier('L2', 'bash'), null);
  assert.equal(OPERATOR_TOOL_NAMES.includes('propose_brief'), true);
});

test('tool activity classification and progress throttling/coalescing', () => {
  assert.equal(describeToolCall('read_file', '{"path":"README.md"}').important, false);
  assert.match(describeToolCall('bash', '{"command":"npm test"}').text, /npm test/);
  assert.equal(describeToolCall('write_file', '{"path":"a.txt"}').kind, 'write');
  assert.equal(describeToolCall('web_search', '{"query":"dsh"}').kind, 'web');
  const filter = createProgressFilter(15000);
  const actions = [];
  for (let i = 0; i < 6; i += 1) actions.push(filter.observe('read_file', '{"path":"a"}', 1000 + i * 10));
  assert.equal(actions.filter(Boolean).length, 1);
  const firstBash = filter.observe('bash', '{"command":"ls"}', 2000);
  assert.equal(firstBash.kind, 'shell');
  const throttled = filter.observe('bash', '{"command":"pwd"}', 5000);
  assert.equal(throttled, null);
  const later = filter.observe('bash', '{"command":"pwd"}', 20000);
  assert.equal(later.kind, 'shell');
});

test('speech cleanup reuses number verbalization and strips markdown', () => {
  assert.equal(numberToRussianWords(21), 'двадцать один');
  assert.equal(numberToRussianWords(1001), 'одна тысяча один');
  const text = cleanSpeechText('**Готово** [1](https://example.org) на 25% — файлов: 3.');
  assert.equal(text.includes('*'), false);
  assert.equal(text.includes('https://'), false);
  assert.match(text, /двадцать пять процентов/);
  assert.match(text, /три/);
});

test('spoken cleanup turns inline numbered markdown lists into natural prose', () => {
  const muse = 'После зимы в северном полушарии идут три времени года: 1. **весна** 2. **лето** 3. **осень** Это порядок сезонов, возвращённый инструментом для hemisphere = north.';
  const cleaned = cleanSpeechText(muse);
  assert.equal(cleaned, 'После зимы в северном полушарии идут три времени года: весна, лето, осень Это порядок сезонов, возвращённый инструментом для hemisphere = north.');
  assert.doesNotMatch(cleaned, /\bодин\b|\bдва\b|\bтри\s*\./);
  assert.doesNotMatch(cleaned, /\s[.,;:!?]/);

  const ornith = 'После зимы в северном полушарии идут следующие три времени года: 1. **Весна**\n2. **Лето**\n3. **Осень**.';
  assert.equal(cleanSpeechText(ornith), 'После зимы в северном полушарии идут следующие три времени года: Весна, Лето, Осень.');

  // A single dotted number is not an enumeration and must retain its value.
  assert.equal(cleanSpeechText('Встреча 2. мая.'), 'Встреча два. мая.');
  assert.match(cleanSpeechText('Готово на 25%. Файлов: 3.'), /двадцать пять процентов\. Файлов: три\./);
});

test('detailed speech classification keeps critical kinds always spoken', () => {
  for (const kind of ['operator', 'question', 'approval', 'error', 'done']) assert.equal(isDetailedSpeechKind(kind), false, kind);
  for (const kind of ['shell', 'write', 'web', 'start', 'dispatch', 'brief', 'cancel']) assert.equal(isDetailedSpeechKind(kind), true, kind);
});

test('validateResult@1 verifies structure, brief hash and evidence; downgrades bad evidence', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-vo-test-'));
  try {
    mkdirSync(join(dir, 'workspace','n0001_ai_tech','n0001_workspace','artifacts'), { recursive: true });
    writeFileSync(join(dir, 'README.md'), 'hello\nline two\nline three\n', 'utf8');
    const built = buildBrief({
      taskId: 'vo-val',
      ownerRequest: 'Проверь README',
      options: normalizeOptions({ mode: 'read_only' }),
      executor: { sessionId: 's1', provider: 'p', model: 'm' },
      workspace: dir,
    });
    const goodResult = {
      protocol: 'result@1',
      task_id: 'vo-val',
      brief_sha256: built.brief.brief_sha256,
      status: 'completed',
      spoken_summary: 'README проверен, всё в порядке.',
      criteria: [
        { id: 'A1', status: 'met', evidence_type: 'schema', ref: 'result.json', quote: 'result@1' },
        { id: 'A2', status: 'met', evidence_type: 'file_line', ref: 'README.md:2-2', quote: 'line two' },
        { id: 'A3', status: 'met', evidence_type: 'file_line', ref: 'README.md:1-3', quote: 'line three' },
      ],
      artifacts: [{ path: 'README.md' }],
      unverified: [],
    };
    const good = validateResult({ brief: built.brief, result: goodResult, workspace: dir });
    assert.equal(good.ok, true);
    assert.equal(good.canClose, true);

    const hallucinated = JSON.parse(JSON.stringify(goodResult));
    hallucinated.criteria[1].quote = 'этой строки нет';
    const bad = validateResult({ brief: built.brief, result: hallucinated, workspace: dir });
    assert.equal(bad.ok, false);
    assert.equal(bad.criteria.find((c) => c.id === 'A2').status, 'unverified');
    assert.ok(bad.issues.length > 0);

    const wrongHash = JSON.parse(JSON.stringify(goodResult));
    wrongHash.brief_sha256 = '0'.repeat(64);
    const mismatch = validateResult({ brief: built.brief, result: wrongHash, workspace: dir });
    assert.equal(mismatch.ok, false);
    assert.ok(mismatch.issues.some((x) => /brief_sha256/.test(x)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('control@1 rejects hallucinated quotes and missing criteria; deterministic fallback works', () => {
  const built = buildBrief({
    taskId: 'vo-ctrl',
    ownerRequest: 'Проверь',
    workspace: 'C:/work',
    executor: { sessionId: 's1', provider: 'p', model: 'm' },
  });
  const result = {
    protocol: 'result@1', task_id: 'vo-ctrl', brief_sha256: built.brief.brief_sha256, status: 'completed',
    spoken_summary: 'Проверено, всё хорошо.',
    criteria: built.brief.acceptance.map((item) => ({ id: item.id, status: 'met', evidence_type: 'url', ref: 'https://example.org', quote: 'проверено' })),
    artifacts: [], unverified: [],
  };
  const validation = { ok: true, canClose: true, criteria: result.criteria.map((x) => ({ ...x, status: 'met' })), issues: [] };
  const raw = JSON.stringify(result);
  const goodControl = {
    protocol: CONTROL_PROTOCOL,
    verdict: 'ok',
    spoken_summary: 'Задача выполнена, проверено.',
    criteria: built.brief.acceptance.map((item) => ({ id: item.id, met: true, result_quote: 'Проверено, всё хорошо.' })),
    risks: [], ask_owner: null,
  };
  const ok = validateControl({ control: goodControl, brief: built.brief, result, resultRaw: raw });
  assert.equal(ok.ok, true);

  const hallucinated = JSON.parse(JSON.stringify(goodControl));
  hallucinated.criteria[0].result_quote = 'выдуманная цитата';
  const bad = validateControl({ control: hallucinated, brief: built.brief, result, resultRaw: raw });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /галлюцинация/);

  const missing = JSON.parse(JSON.stringify(goodControl));
  missing.criteria.pop();
  assert.equal(validateControl({ control: missing, brief: built.brief, result, resultRaw: raw }).ok, false);

  const parsed = extractJsonObject('```json\n{"protocol":"control@1","verdict":"ok"}\n```');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.value.verdict, 'ok');

  const det = deterministicControl({ brief: built.brief, result, validation });
  assert.equal(det.protocol, CONTROL_PROTOCOL);
  assert.equal(det.fallback, true);
  assert.equal(det.verdict, 'ok');
  assert.equal(det.spoken_summary, 'Проверено, всё хорошо.');
});

test('hot-test interrupted speech helpers keep only the spoken prefix', () => {
  const answer = 'Задача выполнена полностью. Результат лежит в файле. Проверка прошла.';
  assert.equal(spokenPrefix(answer, 1), answer);
  assert.equal(spokenPrefix(answer, 0), '');
  const half = spokenPrefix(answer, 0.45);
  assert.ok(answer.startsWith(half));
  assert.equal(half.endsWith('полностью.') || half.endsWith('выполнена'), true);
  assert.equal(spokenHistoryEntry(answer, 0.45, true), `${half} [interrupted]`);
  assert.equal(spokenHistoryEntry(answer, 0, true), '[interrupted]');
  assert.equal(spokenHistoryEntry(answer, 1, false), answer);
});

test('hot-test config defaults: Silero VAD 0.5 / 150 ms and loopback helper', () => {
  const cfg = resolveConfig();
  assert.equal(cfg.voice.stt.vadThreshold, 0.5);
  assert.equal(cfg.voice.stt.vadMinSpeechDurationMs, 150);
  assert.equal(cfg.voice.stt.vadMinSilenceDurationMs, 300);
  assert.equal(cfg.voice.loopback.enabled, true);
  assert.equal(cfg.voice.loopback.port, 18083);
});

test('speech queue assigns priorities/order and drops detailed lines before operator replies', () => {
  assert.equal(speechPriority('operator'), 0);
  assert.equal(speechPriority('question'), 0);
  assert.equal(speechPriority('cancel'), 1);
  assert.equal(speechPriority('read'), 2);
  const state = createState(resolveConfig());
  const detail = enqueueSpeech(state, 'Читает: package.json', 'read', 2);
  const operator = enqueueSpeech(state, 'Хозяин, всё готово.', 'operator', 2);
  const detail2 = enqueueSpeech(state, 'Правит: index.md', 'write', 2);
  assert.equal(detail.priority, 2);
  assert.equal(operator.priority, 0);
  assert.equal(operator.seq > detail.seq, true);
  assert.equal(detail2.priority, 2);
  // Over capacity: detailed items are pruned first; operator reply survives.
  assert.deepEqual(state.speechQueue.map((item) => item.text), ['Хозяин, всё готово.', 'Правит: index.md']);
  const extra = enqueueSpeech(state, 'Ещё ответ.', 'operator', 2);
  assert.equal(state.speechQueue.some((item) => item.id === extra.id), true);
  enqueueSpeech(state, 'Читает: README.md', 'read', 5);
  pruneSpeechQueue(state, 1);
  assert.equal(state.speechQueue.every((item) => item.kind === 'operator'), true);
});

test('short action acknowledgement echo is suppressed by semantic stems, not phrase patterns', () => {
  // Same action verb in future/past tense plus acknowledgement fillers.
  assert.equal(isRedundantSpeechEcho('Хорошо, я передал.', 'Хорошо, я передам.'), true);
  assert.equal(isRedundantSpeechEcho('Готово, передал это поручение.', 'Сейчас передам это поручение.'), true);
  assert.equal(isRedundantSpeechEcho('Отправил.', 'Сейчас отправлю.'), true);
  // Any new content word means the reply carries information and must be spoken.
  assert.equal(isRedundantSpeechEcho('Передал, но произошла ошибка.', 'Хорошо, я передам.'), false);
  assert.equal(isRedundantSpeechEcho('Передал в сессию Квота интерфейс.', 'Сейчас передам.'), false);
  assert.equal(isRedundantSpeechEcho('Проверил файл, там три ошибки.', 'Сейчас проверю файл.'), false);
  assert.deepEqual(speechEchoStems('Хорошо, я передам.'), ['перед']);
  assert.deepEqual(speechEchoStems('Готово, передал.'), ['перед']);
});
