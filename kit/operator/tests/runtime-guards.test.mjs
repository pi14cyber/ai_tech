import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ToolLoopGuard,
  StreamDegenerationGuard,
  canonicalJson,
  cleanModelFacingText,
  DEGENERATE_FALLBACK_TEXT,
  LENGTH_FALLBACK_TEXT,
  findInterruptedDialogueEntryIndex,
  isUnfulfilledActionPromise,
  findTextDegeneration,
  sanitizeToolPairs,
  selectDialogueWindow,
  serviceFallbackKind,
  stepLimitMessage,
  toolFingerprint,
  toolStallMessage,
} from '../lib/runtime-guards.js';

test('tool fingerprints are stable across object key order but distinguish arguments', () => {
  assert.equal(canonicalJson({ b: 1, a: [2, { y: 1, x: 0 }] }), '{"a":[2,{"x":0,"y":1}],"b":1}');
  assert.equal(toolFingerprint('list_sessions', { limit: 20, session_id: 'a' }), toolFingerprint('list_sessions', { session_id: 'a', limit: 20 }));
  assert.notEqual(toolFingerprint('list_sessions', { limit: 20 }), toolFingerprint('list_sessions', { limit: 19 }));
  assert.notEqual(toolFingerprint('list_sessions', { limit: 20 }), toolFingerprint('session_history', { limit: 20 }));
});

test('tool loop guard stops identical call with unchanged result, resets on progress or another call', () => {
  const guard = new ToolLoopGuard({ maxIdenticalResults: 2 });
  assert.equal(guard.record('list_sessions', { limit: 20 }, { ok: true, rows: ['a'] }).stalled, false);
  assert.equal(guard.record('list_sessions', { limit: 20 }, { rows: ['a'], ok: true }).stalled, true, 'key order does not hide identical result');
  assert.equal(guard.stall.repeats, 2);
  const progressing = new ToolLoopGuard({ maxIdenticalResults: 2 });
  progressing.record('task_status', { id: 'x' }, { state: 'running', progress: 10 });
  assert.equal(progressing.record('task_status', { id: 'x' }, { state: 'running', progress: 20 }).stalled, false);
  assert.equal(progressing.record('task_status', { id: 'x' }, { state: 'done', progress: 100 }).stalled, false);
  assert.equal(progressing.stall, null);
});

test('tool loop guard catches changed arguments returning the same non-progress result', () => {
  const guard = new ToolLoopGuard();
  const sameError = { ok: false, error: 'permission denied' };
  assert.equal(guard.record('read_file', { path: 'a' }, sameError).stalled, false);
  const second = guard.record('read_file', { path: 'b' }, { error: 'permission denied', ok: false });
  assert.equal(second.stalled, false);
  assert.equal(second.sameResultRepeats, 2);
  assert.equal(second.repeats, 1, 'exact-call counter resets when arguments change');
  const third = guard.record('read_file', { path: 'c' }, sameError);
  assert.equal(third.stalled, true);
  assert.equal(third.reason, 'different_args_same_result');
  assert.equal(third.sameResultRepeats, 3);
  assert.equal(guard.stall.reason, 'different_args_same_result');
  const message = toolStallMessage(guard.stall);
  assert.match(message, /3 раза/);
  assert.match(message, /аргументы менялись/);
  const differentResult = guard.record('read_file', { path: 'd' }, { ok: true, content: 'new information' });
  assert.equal(differentResult.sameResultRepeats, 1);
  const otherTool = new ToolLoopGuard();
  otherTool.record('read_file', { path: 'a' }, sameError);
  otherTool.record('list_sessions', { query: 'a' }, sameError);
  const afterBoundary = otherTool.record('list_sessions', { query: 'b' }, { ok: false, error: 'permission denied' });
  assert.equal(afterBoundary.stalled, false, 'tool boundary resets same-result streak');
  assert.equal(afterBoundary.sameResultRepeats, 2, 'count starts from the new tool, not from read_file');
  assert.equal(afterBoundary.repeats, 1);
});

test('tool loop guard detects ping-pong and three-tool cycles without flagging changed progress', () => {
  const ping = new ToolLoopGuard();
  for (let i = 0; i < 3; i += 1) {
    const a = ping.record('list_sessions', {}, { ok: true, rows: ['same'] });
    assert.equal(a.stalled, false);
    const b = ping.record('task_status', { id: 'x' }, { ok: true, progress: 10 });
    if (i < 2) assert.equal(b.stalled, false);
  }
  assert.equal(ping.stall.reason, 'ping_pong_cycle');
  assert.equal(ping.stall.repeats, 3);
  assert.deepEqual(ping.stall.cycleTools, ['list_sessions', 'task_status']);
  assert.match(toolStallMessage(ping.stall), /list_sessions/);
  assert.match(toolStallMessage(ping.stall), /task_status/);
  assert.match(toolStallMessage(ping.stall), /3 раза/);

  const progressing = new ToolLoopGuard();
  progressing.record('a', {}, { v: 1 });
  progressing.record('b', {}, { v: 2 });
  progressing.record('a', {}, { v: 1 });
  assert.equal(progressing.record('b', {}, { v: 3 }).stalled, false, 'changed result breaks the ABAB cycle');

  const triple = new ToolLoopGuard({ maxCycleRepeats: 2 });
  for (let i = 0; i < 2; i += 1) {
    assert.equal(triple.record('a', {}, { v: 1 }).stalled, false);
    assert.equal(triple.record('b', {}, { v: 2 }).stalled, false);
    const end = triple.record('c', {}, { v: 3 });
    if (i === 0) assert.equal(end.stalled, false);
  }
  assert.equal(triple.stall.reason, 'three_tool_cycle');
  assert.deepEqual(triple.stall.cycleTools, ['a', 'b', 'c']);
  assert.match(toolStallMessage(triple.stall), /a.*b.*c/);
});

test('message sanitizer removes internal interruption marker but preserves valid tool pairs', () => {
  assert.equal(cleanModelFacingText('Ответ [interrupted] продолжение'), 'Ответ продолжение');
  const valid = [
    { role: 'user', content: 'покажи' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'list_sessions', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: '{"ok":true}' },
    { role: 'assistant', content: 'готово [interrupted]' },
  ];
  const { messages, dropped } = sanitizeToolPairs(valid);
  assert.equal(dropped, 0);
  assert.equal(messages.length, 4);
  assert.equal(messages[3].content, 'готово');
  const dangling = [
    { role: 'user', content: 'старое' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'missing', type: 'function', function: { name: 'x', arguments: '{}' } }] },
    { role: 'user', content: 'новое' },
  ];
  const cleaned = sanitizeToolPairs(dangling);
  assert.deepEqual(cleaned.messages.map((m) => [m.role, m.content]), [['user', 'старое'], ['user', 'новое']]);
  assert.equal(cleaned.dropped, 1);
});

test('context window never erases the latest user turn when budget is exceeded', () => {
  // Regression model of the operator incident: long tool chatter before the
  // latest user crosses the soft budget. The old trimmer returned only system.
  const old = [];
  for (let i = 0; i < 8; i += 1) {
    old.push(
      { role: 'user', content: `старый вопрос ${i} ${'x'.repeat(180)}` },
      { role: 'assistant', content: '', tool_calls: [{ id: `old-${i}`, type: 'function', function: { name: 'list_sessions', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: `old-${i}`, content: `{"ok":true,"rows":"${'y'.repeat(600)}"}` },
      { role: 'assistant', content: `старый ответ ${i}` },
    );
  }
  const currentUser = { role: 'user', content: 'Расскажи, что за сессии активны за последние 12 часов?' };
  const chain = [
    currentUser,
    { role: 'assistant', content: '', tool_calls: [{ id: 'cur-1', type: 'function', function: { name: 'list_sessions', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'cur-1', content: '{"ok":true,"rows":["current"]}' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'cur-2', type: 'function', function: { name: 'session_history', arguments: '{"limit":5}' } }] },
    { role: 'tool', tool_call_id: 'cur-2', content: '{"ok":true,"messages":["latest"]}' },
  ];
  const result = selectDialogueWindow([...old, ...chain], { maxChars: 2200, maxItems: 60 });
  assert.equal(result.stats.anchored, true);
  assert.equal(result.stats.currentTurnOverBudget, false);
  assert.equal(result.messages[result.stats.latestUserAt].content, currentUser.content, 'newest user is preserved at the turn anchor');
  assert.equal(result.messages[0].role, 'user', 'older history starts at a user boundary');
  assert.equal(result.messages.filter((m) => m.role === 'user').at(-1).content, currentUser.content);
  assert.ok(result.messages.some((m) => m.role === 'tool' && m.content.includes('latest')));
  assert.ok(result.stats.keptOlderGroups >= 1);
  assert.ok(result.stats.droppedEntries > 0);

  const tiny = selectDialogueWindow(chain, { maxChars: 10 });
  assert.deepEqual(tiny.messages, chain);
  assert.equal(tiny.stats.currentTurnOverBudget, true, 'mandatory turn is retained even above soft budget');
  const orphan = selectDialogueWindow(chain.slice(1), { maxChars: 10000 });
  assert.equal(orphan.stats.anchored, false);
  assert.deepEqual(orphan.messages, []);
});

test('service load greeting stays out of model-facing history even when it follows a user turn', () => {
  const raw = [
    { role: 'user', content: 'старый вопрос' },
    { role: 'assistant', content: 'старый ответ' },
    { role: 'assistant', content: 'Здравствуйте! Готова к работе.', internal: true, internalKind: 'load-greeting' },
    { role: 'user', content: 'новый вопрос' },
    { role: 'assistant', content: 'новый ответ' },
  ];
  const result = selectDialogueWindow(raw, { maxChars: 10000 });
  assert.deepEqual(result.messages.map((m) => m.content), ['старый вопрос', 'старый ответ', 'новый вопрос', 'новый ответ']);
  assert.equal(result.messages.some((m) => m.internal), false);
  const keptForPersistence = sanitizeToolPairs(raw);
  assert.equal(keptForPersistence.messages.length, raw.length, 'UI history retains the tagged service greeting');
  assert.equal(keptForPersistence.messages[2].internal, true);
});

test('service fallbacks and already-degenerate replies never become model-authored history', () => {
  assert.equal(serviceFallbackKind(` ${DEGENERATE_FALLBACK_TEXT}\n`), 'degenerate-fallback');
  assert.equal(serviceFallbackKind(LENGTH_FALLBACK_TEXT), 'length-fallback');
  const stall = toolStallMessage({ repeats: 3, tool: 'list_sessions', reason: 'identical_result' });
  const limit = stepLimitMessage(16, 'list_sessions');
  assert.equal(serviceFallbackKind(stall), 'tool-stall-fallback');
  assert.equal(serviceFallbackKind(limit), 'step-limit-fallback');
  assert.equal(serviceFallbackKind('Модель не ответила за 17 секунд, я остановила генерацию. Попробуйте ещё раз.'), 'timeout-fallback');
  assert.equal(serviceFallbackKind('Останавливаюсь, чтобы проверить факты, и вернусь с ответом.'), '');

  const runaway = Array.from({ length: 9 }, () => 'Приветствую вас, хозяин! Готова к работе. Что будем делать сегодня?').join(' ');
  const raw = [
    { role: 'user', content: 'старый вопрос' },
    { role: 'assistant', content: 'Короткий нормальный ответ.' },
    { role: 'assistant', content: DEGENERATE_FALLBACK_TEXT },
    { role: 'assistant', content: LENGTH_FALLBACK_TEXT },
    { role: 'assistant', content: stall },
    { role: 'assistant', content: limit },
    { role: 'assistant', content: runaway },
    { role: 'user', content: 'новый вопрос' },
    { role: 'assistant', content: 'Новый нормальный ответ.' },
  ];
  const sanitized = sanitizeToolPairs(raw);
  assert.equal(sanitized.messages.length, raw.length, 'UI history keeps every notice');
  assert.deepEqual(
    sanitized.messages.map((item) => item.internalKind || ''),
    ['', '', 'degenerate-fallback', 'length-fallback', 'tool-stall-fallback', 'step-limit-fallback', 'degenerate-history', '', ''],
  );
  assert.equal(sanitized.messages.every((item) => item.internal === true || item.internal === undefined), true);
  const model = selectDialogueWindow(raw, { maxChars: 100000 });
  assert.deepEqual(model.messages.map((item) => item.content), [
    'старый вопрос', 'Короткий нормальный ответ.', 'новый вопрос', 'Новый нормальный ответ.',
  ]);
  assert.equal(model.messages.some((item) => item.internal), false);
  assert.equal(JSON.stringify(model.messages).includes('Мой ответ пошёл в повтор'), false);
  assert.equal(JSON.stringify(model.messages).includes('Готова к работе'), false);

  const retry = [
    { role: 'user', content: 'Приём, ты тут?' },
    { role: 'assistant', content: DEGENERATE_FALLBACK_TEXT },
    { role: 'user', content: 'Приём, ты тут?' },
    { role: 'assistant', content: runaway },
    { role: 'user', content: 'Приём, ты тут?' },
    { role: 'assistant', content: 'Да, я тут.' },
  ];
  assert.deepEqual(
    selectDialogueWindow(retry, { maxChars: 100000 }).messages.map((item) => item.content),
    ['Приём, ты тут?', 'Да, я тут.'],
    'unanswered failed attempts must not remain as repetitive user-only few-shot turns',
  );
});

test('short action promises without a tool call are not committed as final answers', () => {
  assert.equal(isUnfulfilledActionPromise('Сейчас проверю.'), true);
  assert.equal(isUnfulfilledActionPromise('Я сейчас посмотрю доступные модели, хозяин.'), true);
  assert.equal(isUnfulfilledActionPromise('Хозяин, сейчас я проверю статус текущей сессии и сообщу вам подробности.'), true);
  assert.equal(isUnfulfilledActionPromise('Хорошо, сейчас проверю и скажу.'), true);
  assert.equal(isUnfulfilledActionPromise('Сейчас проверила: всё хорошо.'), false);
  assert.equal(isUnfulfilledActionPromise('Да, хозяин, я вас слышу.'), false);
  assert.equal(isUnfulfilledActionPromise('Бриф готов. Подтверждаете запуск?'), false);
});

test('interrupted spoken prefix is reconciled by speech id even when display is ahead of TTS', () => {
  const dialogue = [
    { role: 'user', content: 'расскажи' },
    { role: 'assistant', content: 'Полный показанный текст, но пользователь ещё не услышал хвост', speechId: 'speech-1' },
    { role: 'assistant', content: 'Полный показанный' },
  ];
  const normalized = (value) => String(value || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const index = findInterruptedDialogueEntryIndex(dialogue, 'Полный показанный', 'speech-1', normalized);
  assert.equal(index, 1, 'speech id takes priority over a later accidental text match');
  assert.equal(findInterruptedDialogueEntryIndex(dialogue, 'Полный показанный', '', normalized), 2, 'legacy source without id falls back to text');
  dialogue[index].content = 'Полный показанный [interrupted]';
  assert.match(dialogue[index].content, /\[interrupted\]$/);
  assert.match(dialogue[index].content, /Полный показанный/);
  assert.equal(findInterruptedDialogueEntryIndex([{ role: 'assistant', content: 'x', tool_calls: [{}], speechId: 's' }], 'x', 's'), -1, 'tool-call turns are not speech text targets');
});

test('honest terminal messages describe stall and exhausted step budget', () => {
  const guard = new ToolLoopGuard({ maxIdenticalResults: 2 });
  guard.record('list_sessions', {}, { ok: true });
  guard.record('list_sessions', {}, { ok: true });
  const stalled = toolStallMessage(guard.stall);
  assert.match(stalled, /list_sessions/);
  assert.match(stalled, /2 раза/);
  assert.doesNotMatch(stalled, /раз раз/);
  assert.match(stepLimitMessage(16, 'list_sessions'), /16 шагов/);
  assert.match(stepLimitMessage(16, 'list_sessions'), /list_sessions/);
});

test('stream guard catches the observed repeated-greeting degeneration but not diverse text', () => {
  const runaway = Array.from({ length: 9 }, (_, i) => (
    `Приветствую вас, хозяин! Готова к работе. Что нужно сделать в первую очередь? Вариант ${i}.`
  )).join(' ');
  const got = findTextDegeneration(runaway);
  assert.equal(got.degenerate, true);
  assert.equal(got.reason, 'repeated_ngram_vocabulary_collapse');
  assert.ok(got.repeats >= 6);
  assert.ok(got.uniqueRatio < 0.45);
  const diverse = 'Сегодня мы проверили роутер моделей, затем исправили прогрев и обработку ошибок. '
    + 'Следующий шаг — оценить надёжность на повторных сценариях и отдельно проверить голосовой тракт. '
    + 'Каждая модель отличается скоростью, памятью и качеством следования инструкциям.';
  assert.equal(findTextDegeneration(diverse).degenerate, false);
  const legitimateList = Array.from({ length: 40 }, (_, i) => (
    `Пункт ${i + 1}: проверьте журнал состояния, компонент ${i + 1} подтвердил уникальные показатели ${i + 1}, отчёт ${String.fromCharCode(1040 + (i % 32))}${i} принят.`
  )).join('\n');
  const listCheck = findTextDegeneration(legitimateList);
  assert.equal(listCheck.degenerate, false, 'long structured list with repeated template and distinct rows is allowed');
  assert.equal(listCheck.structured, true);
  assert.ok(listCheck.uniqueLineRatio >= 0.6);
  const pathologicalList = Array.from({ length: 12 }, (_, i) => (
    `${i + 1}. Приветствую вас, хозяин! Готова к работе. Что будем делать сегодня?`
  )).join('\n');
  assert.equal(findTextDegeneration(pathologicalList).degenerate, true, 'identical repeated list bodies are still degeneration');
  assert.equal(findTextDegeneration('а'.repeat(200)).reason, 'same_char_run');
  assert.equal(findTextDegeneration('короткий ответ').degenerate, false);
});

test('stream guard separates hidden reasoning from visible reply channels and trips incrementally', () => {
  const line = 'Приветствую вас, хозяин! Готова к работе. Что будем делать сегодня? ';
  const fakeReasoning = line.repeat(9);
  const guard = new StreamDegenerationGuard({ checkEveryChars: 20 });
  let last = null;
  for (let i = 20; i <= fakeReasoning.length; i += 20) last = guard.push('reasoning', fakeReasoning.slice(0, i));
  assert.equal(guard.result?.degenerate, true);
  assert.equal(guard.result.channel, 'reasoning');
  assert.equal(last.channel, 'reasoning');
  assert.match(DEGENERATE_FALLBACK_TEXT, /повтор/);
  const visible = new StreamDegenerationGuard({ checkEveryChars: 20 });
  assert.equal(visible.push('content', 'Привет, хозяин! Чем могу помочь?'), null);
  assert.equal(visible.result, null);
});

test('stream guard stops a rotating sentence cycle early but accepts repetitive high-vocabulary prose', () => {
  // Exact healthy sentences from the live 30.12 Ornith runaway. Each phrase is
  // distinct, so the old six-repeat rule fired only at character 1632/1647.
  const phrase = [
    'Да, хозяин, я тут.', 'Чем могу помочь?', 'Готовы к работе — что прикажете сделать?',
    'Да, на связи и слушаю внимательно.', 'Какой задачи ждёте от меня в первую очередь?',
    'Да, здесь для вас.', 'Что хотите поручить мне сегодня?', 'Готова слушать и помогать.',
    'Что нужно сделать прямо сейчас?', 'Да, я тут и жду ваших указаний.', 'С чего начнём работу?',
    'Готова к любому заданию.', 'Что будем делать прямо сейчас?',
  ].join(' ');
  const moderate = `${phrase} ${phrase}`.slice(0, 700);
  // At the early sentence-cycle point vocabulary is still fairly diverse.
  const early = findTextDegeneration(moderate.slice(0, 540));
  assert.equal(early.degenerate, true);
  assert.equal(early.reason, 'repeated_ngram_vocabulary_collapse');
  assert.ok(early.repeatedSentenceOccurrences >= 4);
  assert.ok(early.distinctRepeatedSentences >= 2);
  assert.ok(early.uniqueRatio > 0.5, 'word diversity alone would not justify the early verdict');
  assert.ok(early.repeats >= 2 && early.repeats < 6, 'early cycle evidence is weaker than late six-repeat evidence');

  // A verbose but healthy explanation of one topic: recurring common words,
  // no repeated sentences. This is the kind of correct answer the broad
  // vocabulary-only threshold wrongly suppressed for qwen3.8-9b.
  const verbose = [
    'После зимы наступает весна, когда природа пробуждается после долгой стужи.',
    'Затем приходит лето с тёплой погодой и продолжительным световым днём.',
    'Осень завершает тёплый сезон, раскрашивая листья и постепенно снижая температуру.',
    'В каждом сезоне длина светового дня меняется из-за наклона земной оси.',
    'Растения используют весеннее тепло, чтобы выпустить почки и начать цветение.',
    'Летом многие животные выращивают потомство, используя обильную пищу.',
    'Осенью перелётные птицы собираются в стаи и направляются к южным регионам.',
    'Зимой снежный покров отражает солнечный свет и сохраняет холодные температуры.',
    'Весной садоводы высаживают рассаду и наблюдают за первыми всходами.',
    'В жаркие июльские дни полезно пить воду и избегать долгого пребывания на солнце.',
    'Сентябрьские утренние туманы напоминают о скором приближении заморозков.',
  ].join(' ');
  const normal = findTextDegeneration(verbose);
  assert.ok(normal.tokens >= 90);
  assert.equal(normal.repeatedSentenceOccurrences, 0);
  assert.equal(normal.degenerate, false, 'verbose topical explanation without repeated sentences is not a loop');

  const oneEcho = `В четверг инженеры проверили локальный роутер моделей и исправили обработку ошибок загрузки. ${verbose} В четверг инженеры проверили локальный роутер моделей и исправили обработку ошибок загрузки.`;
  const echo = findTextDegeneration(oneEcho);
  assert.equal(echo.repeatedSentenceOccurrences, 2);
  assert.equal(echo.distinctRepeatedSentences, 1);
  assert.equal(echo.degenerate, false, 'one incidental repeated sentence below threshold is tolerated');

  const guard = new StreamDegenerationGuard({ checkEveryChars: 20 });
  for (let end = 20; end <= moderate.length && !guard.result; end += 20) {
    guard.push('content', moderate.slice(0, end));
  }
  assert.equal(guard.result?.degenerate, true);
  assert.equal(guard.result?.channel, 'content');
});
