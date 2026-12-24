import test from 'node:test';
import assert from 'node:assert/strict';
import { contextUsage, describeToolActivity, findSessionOverlaps, formatQuotaReset, isWithinRecentHours, overlapTokens, sessionFreshnessAt, sharedWritePaths, shortQuota, sortSessionsByFreshness, writtenPathsForCall } from '../lib/insights.js';
import { cleanSpeechText, voiceStyleIssues } from '../lib/core.js';

test('shortQuota selects the shortest OpenCode window and falls back honestly', () => {
  const snapshot = {
    opencode: { ok: true, windows: [
      { key: 'monthly', remainingPercent: 26, resetsAt: '2027-01-10T12:39:07Z' },
      { key: 'weekly', remainingPercent: 46, resetsAt: '2026-12-21T00:00:00Z' },
      { key: 'rolling', label: '5 часов', remainingPercent: 80, resetsAt: '2026-12-20T18:25:42Z' },
    ] },
    deepseek: { ok: true, available: false, wallets: [{ currency: 'USD', total: '0.00' }] },
  };
  const code = shortQuota(snapshot, 'opencode-go', 'deepseek-v4.1-flash');
  assert.equal(code.window, 'rolling');
  assert.equal(code.remainingPercent, 80);
  assert.match(code.text, /5ч/);
  assert.match(code.text, /80%/);
  assert.match(shortQuota(snapshot, 'deepseek', 'deepseek-chat').text, /0\.00 USD/);
  assert.equal(shortQuota(snapshot, 'router-local', 'qwen').kind, 'none');
});

test('overlap detector flags shared task vocabulary and ignores weak overlaps', () => {
  const rows = [
    { sessionId: 'a', title: 'Квота интерфейс', running: true },
    { sessionId: 'b', title: 'Квота интерфейс и бюджет методолога', running: true },
    { sessionId: 'c', title: 'Поиск сайта группы', running: true },
  ];
  const overlaps = findSessionOverlaps(rows);
  assert.equal(overlaps.length, 1);
  assert.equal(overlaps[0].a, 'a');
  assert.equal(overlaps[0].b, 'b');
  assert.ok(overlaps[0].similarity >= 25);
  assert.equal(overlaps[0].kind, 'topic');
  assert.deepEqual(overlaps[0].sharedWords, ['квота', 'интерфейс']);
  assert.match(overlaps[0].reason, /совпали слова/);
  assert.deepEqual(overlapTokens('Квота, интерфейс и квота'), ['квота', 'интерфейс']);
});

test('writtenPathsForCall counts only file-changing tools, never shell reads', () => {
  assert.deepEqual(writtenPathsForCall('read', '{"path":"D:/repo/kit/operator/lib/client.js"}'), []);
  assert.deepEqual(writtenPathsForCall('exec_command', '{"cmd":"Get-Content D:/repo/kit/operator/lib/client.js"}'), []);
  assert.deepEqual(writtenPathsForCall('functions.apply_patch', '{"patch":"*** Update File: D:/repo/kit/operator/lib/client.js"}'), ['D:/repo/kit/operator/lib/client.js']);
  assert.deepEqual(writtenPathsForCall('apply_patch', {
    patch: '*** Begin Patch\n*** Update File: D:/repo/kit/operator/lib/client.js\n@@\n- old /tmp/one\n+ new /tmp/two\n*** End Patch',
  }), ['D:/repo/kit/operator/lib/client.js']);
  assert.deepEqual(writtenPathsForCall('write_file', '{"path":"D:/repo/workspace/n0001_ai_tech/n0001_workspace/artifacts/report.md"}'), ['D:/repo/workspace/n0001_ai_tech/n0001_workspace/artifacts/report.md']);
});

test('sharedWritePaths finds real shared writes on Windows paths case-insensitively', () => {
  const a = new Map([['D:/repo/kit/operator/lib/client.js', 1], ['D:/repo/other.md', 1]]);
  const b = new Map([['d:/repo/kit/operator/lib/client.js', 2], ['D:/repo/new.md', 2]]);
  assert.deepEqual(sharedWritePaths(a, b), ['D:/repo/kit/operator/lib/client.js']);
  assert.deepEqual(sharedWritePaths(a, new Map([['D:/repo/other.md', 2]])), ['D:/repo/other.md']);
});

test('current operation text names the action and file/command instead of raw tool name', () => {
  assert.equal(describeToolActivity('apply_patch', { patch: '*** Begin Patch\n*** Update File: D:/repo/kit/operator/lib/client.js\n@@\n*** End Patch' }), 'Правка: repo/kit/operator/lib/client.js');
  // Long paths are deliberately compacted to the last three segments; file
  // contents must never leak into the HUD description.
  assert.equal(describeToolActivity('write', { file_path: 'D:/repo/workspace/n0001_ai_tech/n0001_workspace/artifacts/report.md', content: 'private body' }), 'Запись: …/n0001_workspace/artifacts/report.md');
  assert.equal(describeToolActivity('read', { path: 'D:/repo/kit/operator/lib/insights.js' }), 'Чтение: repo/kit/operator/lib/insights.js');
  assert.equal(describeToolActivity('pwsh', { command: 'node kit/operator/tests/static.test.js' }), 'Команда: node kit/operator/tests/static.test.js');
  assert.equal(describeToolActivity('grep', { pattern: 'findSessionOverlaps', path: 'kit/operator' }), 'Поиск: findSessionOverlaps');
  assert.equal(describeToolActivity('cua_run_code', { title: 'Проверить HUD' }), 'Управление компьютером: Проверить HUD');
  assert.equal(describeToolActivity('mystery_tool', { title: 'Проверка' }), 'mystery tool: Проверка');
});

test('описание команды пропускает обёртку PowerShell here-string и служебные строки', () => {
  assert.equal(
    describeToolActivity('pwsh', { command: "@'\nGet-Process -Name node\n'@" }),
    'Команда: Get-Process -Name node',
  );
  assert.equal(
    describeToolActivity('pwsh', { command: '@"\n#注释\nnode kit/operator/tests/static.test.js\n"@' }),
    'Команда: node kit/operator/tests/static.test.js',
  );
  assert.equal(describeToolActivity('pwsh', { command: "\r\n  @'\r\n\r\n# комментарий\r\nGet-Date\r\n'@\r\n" }), 'Команда: Get-Date');
  assert.equal(describeToolActivity('pwsh', { command: "@'\n'@" }), 'Команда');
});

test('порядок HUD: только свежий промпт или завершение хода, не операции', () => {
  // open/current старая сессия, running-сессия и просто недавний служебный updatedAt
  const rows = [
    { sessionId: 'open-old', current: true, active: true, freshnessAt: 100, updatedAt: 900 },
    { sessionId: 'running-old', active: true, freshnessAt: 200, updatedAt: 950 },
    { sessionId: 'prompt-new', freshnessAt: 800, updatedAt: 800 },
    { sessionId: 'reply-newest', freshnessAt: 1000, updatedAt: 1000 },
  ];
  assert.deepEqual(sortSessionsByFreshness(rows).map((x) => x.sessionId), ['reply-newest', 'prompt-new', 'running-old', 'open-old']);
  // Служебный updatedAt не побеждает отметку сообщения.
  assert.equal(sessionFreshnessAt({ lastPromptAt: 500, lastTurnEndAt: 700, updatedAt: 9999 }, { updatedAt: 9999 }), 700);
  // Только что написанный промпт поднимает сессию наверх.
  assert.equal(sessionFreshnessAt({ lastPromptAt: 1200, lastTurnEndAt: 700, updatedAt: 1300 }, { updatedAt: 1300 }), 1200);
  // Только что полученный ответ тоже поднимает наверх.
  assert.equal(sessionFreshnessAt({ lastPromptAt: 500, lastTurnEndAt: 1500, updatedAt: 1600 }, { updatedAt: 1600 }), 1500);
  // Старое lastReplyAt (промежуточный assistant/message) игнорируется.
  assert.equal(sessionFreshnessAt({ lastPromptAt: 500, lastReplyAt: 9999, updatedAt: 1600 }, { updatedAt: 1600 }), 500);
  // Старые записи без отметок сообщений используют updatedAt как фолбэк.
  assert.equal(sessionFreshnessAt({ updatedAt: 400 }, { updatedAt: 500 }), 500);
});

test('скользящее окно HUD: последние 12 часов, а не календарные сутки', () => {
  const now = Date.UTC(2026, 11, 22, 21, 0, 0);
  const h = 60 * 60 * 1000;
  assert.equal(isWithinRecentHours(now - 12 * h + 1, now, 12), true);
  assert.equal(isWithinRecentHours(now - 12 * h, now, 12), true);
  assert.equal(isWithinRecentHours(now - 12 * h - 1, now, 12), false);
  // 23:50 вчера видна в 10:00, хотя это уже не «сегодня» календарно.
  const morning = Date.UTC(2026, 11, 22, 7, 0, 0);
  const lateYesterday = Date.UTC(2026, 11, 21, 20, 50, 0);
  assert.equal(isWithinRecentHours(lateYesterday, morning, 12), true);
  assert.equal(isWithinRecentHours(0, now, 12), false);
});

test('срок сброса квоты считается остатком: дни+часы или часы+минуты', () => {
  const now = new Date(2026, 11, 22, 2, 15, 0).getTime();
  assert.equal(formatQuotaReset(now + (2 * 1440 + 5 * 60) * 60000, now), 'через 2 д 5 ч');
  assert.equal(formatQuotaReset(now + (3 * 60 + 15) * 60000, now), 'через 3 ч 15 м');
  assert.equal(formatQuotaReset(now + 45 * 1000, now), 'через 0 ч 1 м');
  assert.equal(formatQuotaReset(now - 1000, now), 'вот-вот');
  assert.equal(formatQuotaReset(''), '');
  assert.equal(formatQuotaReset('not-a-date'), '');
  const snapshot = { opencode: { ok: true, windows: [{ key: 'rolling', label: '5 часов', remainingPercent: 97, usedPercent: 3, resetsAt: new Date(now).toISOString() }] } };
  const short = shortQuota(snapshot, 'opencode-go', 'deepseek-v4.1-flash');
  assert.equal(short.resetsAt, snapshot.opencode.windows[0].resetsAt);
  assert.match(short.text, /^квота 5ч: 97%$/);
});

test('contextUsage reports a bounded percentage', () => {
  const usage = contextUsage(100000, { promptTokens: 25000, at: '2026-12-20T16:00:00Z' });
  assert.equal(usage.percent, 25);
  assert.equal(usage.usedTokens, 25000);
  assert.equal(contextUsage(0, null).percent, 0);
});

test('spoken output removes unsafe punctuation and splits overlong sentences locally', () => {
  const input = Array.from({ length: 30 }, (_, i) => 'слово' + i).join(' ');
  const cleaned = cleanSpeechText(input);
  assert.equal(voiceStyleIssues(cleaned).length, 0);
  assert.equal(voiceStyleIssues(cleanSpeechText('Готово; проверь (результат).')).length, 0);
});
