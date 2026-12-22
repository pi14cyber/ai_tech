/**
 * Pure helpers for the always-on operator overview.
 * No I/O, timers or service state: safe to exercise from static/unit tests.
 */

const STOP_WORDS = new Set([
  'этот', 'эта', 'это', 'эти', 'этого', 'этой', 'этих', 'который', 'которая', 'которое',
  'которые', 'сейчас', 'нужно', 'надо', 'будем', 'будет', 'будут', 'чтобы', 'когда',
  'после', 'перед', 'через', 'также', 'только', 'можно', 'нельзя', 'задача', 'сессия',
  'сессии', 'сессию', 'проект', 'проекте', 'что-то', 'что', 'для', 'или', 'если', 'как',
  'при', 'над', 'под', 'без', 'есть', 'было', 'были', 'еще', 'уже', 'все', 'весь', 'вся',
  'мне', 'нам', 'тебе', 'вам', 'его', 'она', 'они', 'оно', 'там', 'тут', 'здесь',
]);

export function overlapTokens(text) {
  const words = String(text || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^a-zа-я0-9_./-]+/gi, ' ')
    .split(/\s+/)
    .map((word) => word.replace(/^[./-]+|[./-]+$/g, ''))
    .filter((word) => word.length >= 4 && !STOP_WORDS.has(word));
  return [...new Set(words)];
}

export function sessionTopicText(row) {
  const state = row?.state;
  const draft = state?.draft || {};
  return [
    row?.title || '',
    draft.title || '',
    String(draft.ownerRequest || state?.lastSummary || '').slice(0, 500),
  ].filter(Boolean).join(' ');
}

// Только инструменты, которые по контракту меняют файлы. Команды оболочки
// намеренно не считаются записью: по их тексту нельзя отличить чтение от изменения.
const WRITE_TOOL_NAME = /(?:^|[._:/-])(?:write|edit|apply_patch|replace|create_file|delete|remove|move|rename)(?:$|[._:/-])/i;

export function writtenPathsForCall(name, rawArguments) {
  if (!WRITE_TOOL_NAME.test(String(name || ''))) return [];
  let value = rawArguments;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) { try { value = JSON.parse(trimmed); } catch { /* plain patch text */ } }
  }
  const found = [];
  const add = (path) => {
    const clean = String(path || '').trim().replace(/\\/g, '/').replace(/\/+$/, '').replace(/^b\//, '');
    if (clean && !clean.includes('\n')) found.push(clean);
  };
  const patchHeaders = (text) => {
    for (const match of String(text || '').matchAll(/^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s*(.+)$/gm)) add(match[1]);
    for (const match of String(text || '').matchAll(/^\+\+\+\s+(?:b\/)?([^\t\n]+)$/gm)) add(match[1]);
  };
  const PATH_KEYS = new Set(['path', 'file', 'filename', 'filepath', 'file_path', 'target', 'targetpath', 'target_path', 'dest', 'destination', 'paths', 'files']);
  const visit = (node, depth = 0) => {
    if (node === null || node === undefined || depth > 4) return;
    if (typeof node === 'string') return;
    if (Array.isArray(node)) { for (const item of node) visit(item, depth + 1); return; }
    if (typeof node !== 'object') return;
    for (const [key, item] of Object.entries(node)) {
      const k = key.toLowerCase();
      if (PATH_KEYS.has(k)) {
        if (typeof item === 'string') add(item);
        else if (Array.isArray(item)) for (const entry of item) if (typeof entry === 'string') add(entry);
      } else if (typeof item === 'string' && ['patch', 'diff', 'input', 'content'].includes(k)) {
        patchHeaders(item);
      } else if (typeof item === 'object') visit(item, depth + 1);
    }
  };
  if (value && typeof value === 'object') visit(value);
  else patchHeaders(String(value || ''));
  return [...new Set(found)].slice(0, 20);
}

function compactActivityPath(path) {
  const clean = String(path || '').replace(/\\/g, '/').replace(/^[A-Za-z]:\//, '').replace(/\/+$/, '');
  if (clean.length <= 44) return clean;
  const parts = clean.split('/').filter(Boolean);
  return '…/' + parts.slice(-3).join('/');
}

function activityArgumentText(args, keys) {
  if (!args || typeof args !== 'object') return '';
  for (const key of keys) {
    const value = args[key];
    if (typeof value === 'string' && value.trim()) return value;
  }
  return '';
}

/**
 * Первая содержательная строка shell-команды для HUD.
 * PowerShell here-string начинается с отдельной строки `@'` или `@"`, а
 * заканчивается `'@` / `"@`. Это обёртка транспорта, а не описание действия:
 * показывать её как «Команда: @'» бессмысленно. Комментарии и пустые строки
 * тоже пропускаем.
 */
function commandActivityLine(value) {
  const lines = String(value || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const meaningful = lines.find((line) => !/^(?:@['"]|['"]@)$/.test(line) && !/^#/.test(line));
  return meaningful ? meaningful.replace(/\s+/g, ' ').slice(0, 76) : '';
}

/**
 * Человекочитаемая строка текущей операции для строки сессии в HUD.
 * Использует только заголовок/путь/команду/шаблон, не содержимое файлов.
 */
export function describeToolActivity(name, rawArguments) {
  const rawName = String(name || 'tool').trim() || 'tool';
  let args = rawArguments;
  if (typeof args === 'string') {
    const trimmed = args.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) { try { args = JSON.parse(trimmed); } catch { /* plain text */ } }
  }
  const lower = rawName.toLowerCase();
  const leaf = lower.split(/[.:/]/).pop() || lower;
  // Для read/поиска берём только явные ключи путей; произвольный текст аргумента не разбираем.
  const paths = writtenPathsForCall(rawName, args);
  const filePaths = paths.length ? paths : writtenPathsForCall('write_file', args);
  const files = filePaths.map(compactActivityPath).filter(Boolean);
  const fileSummary = files.length ? files[0] + (files.length > 1 ? ` +${files.length - 1}` : '') : '';
  const withDetail = (verb, detail, fallback = '') => detail ? `${verb}: ${detail}` : `${verb}${fallback ? ': ' + fallback : ''}`;

  if (/apply_patch|(?:^|[._-])(?:edit|write|replace|create_file|delete|remove|move|rename|patch)(?:$|[._-])/.test(leaf)) {
    const verb = /delete|remove/.test(leaf) ? 'Удаление' : /move|rename/.test(leaf) ? 'Переименование' : /write|create_file/.test(leaf) ? 'Запись' : 'Правка';
    const detail = files.length ? fileSummary : activityArgumentText(args, ['title', 'description']);
    return withDetail(verb, detail, 'файл');
  }
  if (/^(read|read_file|read_image|view_file|fetch_file|cat)/.test(leaf)) {
    return withDetail('Чтение', fileSummary || activityArgumentText(args, ['title']), 'файла');
  }
  if (/^(grep|search|find_in_files|web_search|research)/.test(leaf)) {
    const query = activityArgumentText(args, ['pattern', 'query', 'regex', 'q']);
    return withDetail(leaf.includes('web') || leaf === 'research' ? 'Поиск в сети' : 'Поиск', String(query).replace(/\s+/g, ' ').trim().slice(0, 72), fileSummary);
  }
  if (/^(glob|list_dir|list_files|find_files)/.test(leaf)) {
    const pattern = activityArgumentText(args, ['pattern', 'glob', 'query']);
    return withDetail('Поиск файлов', String(pattern).replace(/\s+/g, ' ').trim().slice(0, 72), fileSummary);
  }
  if (/pwsh|powershell|bash|(?:^|[._-])(?:shell|exec|exec_command|terminal|command)(?:$|[._-])/.test(leaf)) {
    const command = commandActivityLine(activityArgumentText(args, ['command', 'cmd', 'script', 'input']));
    return withDetail('Команда', command);
  }
  if (/cua|computer|computer_use|screenshot|click|keyboard|mouse/.test(leaf)) {
    const title = activityArgumentText(args, ['title', 'description']);
    return withDetail('Управление компьютером', title.replace(/\s+/g, ' ').slice(0, 64));
  }
  if (/speak|voice|tts|say/.test(leaf)) {
    const text = activityArgumentText(args, ['text', 'message']);
    return withDetail('Озвучивание', text.replace(/\s+/g, ' ').slice(0, 56));
  }
  if (/subagent|delegate|task|agent/.test(leaf)) {
    const title = activityArgumentText(args, ['title', 'description', 'prompt']);
    return withDetail('Задача', title.replace(/\s+/g, ' ').slice(0, 64));
  }
  if (/todo|plan/.test(leaf)) return 'План работы';
  const generic = rawName.replace(/[_-]+/g, ' ');
  const detail = activityArgumentText(args, ['title', 'description', 'query', 'pattern']);
  return withDetail(generic, detail.replace(/\s+/g, ' ').slice(0, 64));
}

export function sharedWritePaths(a, b) {
  if (!a || !b || typeof a.keys !== 'function' || typeof b.keys !== 'function') return [];
  const left = new Map([...a.keys()].map((path) => [String(path).toLowerCase(), String(path)]));
  return [...b.keys()]
    .map((path) => String(path).toLowerCase())
    .filter((key) => left.has(key))
    .map((key) => left.get(key))
    .slice(0, 4);
}

export function findSessionOverlaps(rows) {
  const list = (Array.isArray(rows) ? rows : []).filter((row) => row && row.sessionId);
  const tokens = list.map((row) => new Set(overlapTokens(sessionTopicText(row))));
  const conflicts = [];
  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) {
      const a = list[i];
      const b = list[j];
      const activeA = !!a.running || ['confirmed', 'dispatching', 'running', 'waiting', 'awaiting_review'].includes(a.state?.state);
      const activeB = !!b.running || ['confirmed', 'dispatching', 'running', 'waiting', 'awaiting_review'].includes(b.state?.state);
      if (!activeA && !activeB) continue;
      const shared = [...tokens[i]].filter((word) => tokens[j].has(word));
      if (shared.length < 2) continue;
      const union = new Set([...tokens[i], ...tokens[j]]).size || 1;
      const similarity = Math.round((shared.length / union) * 100);
      if (similarity < 25) continue;
      conflicts.push({
        a: a.sessionId,
        b: b.sessionId,
        aTitle: a.title,
        bTitle: b.title,
        kind: 'topic',
        sharedWords: shared.slice(0, 6),
        reason: 'совпали слова в темах: ' + shared.slice(0, 6).join(', '),
        similarity,
        severity: similarity >= 50 ? 'high' : 'medium',
      });
    }
  }
  return conflicts.sort((a, b) => b.similarity - a.similarity).slice(0, 12);
}

/**
 * Свежесть сессии для порядка HUD: только последний промпт владельца или
 * последнее завершение хода (turn/end). Промежуточные assistant/message,
 * вызовы инструментов и служебные события её не двигают.
 * Для старых записей без отметок сообщений — разумный фолбэк на updatedAt.
 */
export function sessionFreshnessAt(activity, row) {
  const messageAt = Math.max(Number(activity?.lastPromptAt) || 0, Number(activity?.lastTurnEndAt) || 0);
  return messageAt > 0 ? messageAt : (Number(row?.updatedAt) || Number(activity?.updatedAt) || 0);
}

/** Попадает ли активность сессии в скользящее окно последних N часов. */
export function isWithinRecentHours(updatedAt, now = Date.now(), hours = 12) {
  const ts = Number(updatedAt) || 0;
  const cutoff = Number(now) - Math.max(0, Number(hours) || 0) * 60 * 60 * 1000;
  return ts > 0 && ts >= cutoff;
}

/** Наверху только самые свежие промпт/ответ; открытость и running не приоритет. */
export function sortSessionsByFreshness(rows) {
  return [...(Array.isArray(rows) ? rows : [])].sort((a, b) =>
    (Number(b.freshnessAt) || 0) - (Number(a.freshnessAt) || 0)
    || (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0)
    || String(a.title || '').localeCompare(String(b.title || ''), 'ru'));
}

export function shortQuota(snapshot, provider, model = '') {
  const p = String(provider || '').toLowerCase();
  const m = String(model || '').toLowerCase();
  const isOpenCode = p.includes('opencode') || m.includes('deepseek-v4') && p === '';
  if (isOpenCode) {
    const windows = snapshot?.opencode?.ok && Array.isArray(snapshot.opencode.windows) ? snapshot.opencode.windows : [];
    const order = ['rolling', 'weekly', 'monthly'];
    const win = windows.slice().sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key))[0];
    if (!win) return { kind: 'quota', text: 'квота: нет данных', title: 'OpenCode Go', remainingPercent: null };
    return {
      kind: 'quota', provider: 'opencode-go', window: win.key, label: win.label || win.key,
      remainingPercent: win.remainingPercent, usedPercent: win.usedPercent, resetsAt: win.resetsAt,
      text: `квота ${win.key === 'rolling' ? '5ч' : win.label || win.key}: ${Math.round(Number(win.remainingPercent) || 0)}%`,
      title: 'OpenCode Go · ' + (win.label || win.key),
    };
  }
  const isDeepSeek = p.includes('deepseek') || m.startsWith('deepseek');
  if (isDeepSeek) {
    const d = snapshot?.deepseek;
    if (d?.ok) {
      const wallet = Array.isArray(d.wallets) ? d.wallets[0] : null;
      return { kind: 'balance', provider: 'deepseek', available: !!d.available, text: wallet ? `DeepSeek: ${wallet.total} ${wallet.currency}` : `DeepSeek: ${d.available ? 'доступно' : 'нет данных'}`, title: 'DeepSeek API' };
    }
    return { kind: 'balance', provider: 'deepseek', text: 'DeepSeek: нет данных', title: 'DeepSeek API' };
  }
  return { kind: 'none', text: 'квота: нет данных', title: model || provider || 'модель не выбрана' };
}

/** Остаток до сброса квоты для подсказки: дни+часы, а при нуле дней — часы+минуты. */
export function formatQuotaReset(resetAt, now = Date.now()) {
  if (!resetAt) return '';
  const date = new Date(resetAt);
  if (!Number.isFinite(date.getTime())) return '';
  const remainingMs = date.getTime() - Number(now || Date.now());
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return 'вот-вот';
  const totalMinutes = Math.ceil(remainingMs / 60000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  if (days > 0) return `через ${days} д ${hours} ч`;
  const minutes = totalMinutes % 60;
  return `через ${hours} ч ${minutes} м`;
}

export function contextUsage(limitTokens, lastUsage = null, fallback = null) {
  const limit = Math.max(1, Number(limitTokens) || 0);
  if (!limit) return { usedTokens: 0, limitTokens: 0, percent: 0, source: 'none' };
  const used = Math.max(0, Math.min(limit, Math.round(Number(lastUsage?.promptTokens || fallback?.promptTokens || 0) || 0)));
  return {
    usedTokens: used,
    limitTokens: limit,
    percent: Math.round((used / limit) * 100),
    source: lastUsage ? 'actual_or_estimated' : (fallback ? 'estimated' : 'none'),
    at: lastUsage?.at || null,
  };
}
