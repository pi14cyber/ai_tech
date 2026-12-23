'use strict';

/**
 * Уведомления владельцам инбокса о готовых, но не отработанных ответах.
 *
 * Событийный путь: отработать-инбокс.js сразу после записи ответа/манифеста
 * вызывает уведомитьОГотовности(). Периодический путь (tools/inbox-notify.js)
 * напоминает о забытых ответах по возрасту и, если сессия-владелец недоступна
 * или не реагирует, создаёт сессию-преемника и переназначает ей claim.
 *
 * Файлы ответа/запроса НЕ изменяются никакими флагами. Состояние доставки —
 * только workspace/n0001_ai_tech/n0001_workspace/artifacts/inbox-notifier/state.json (вне git), журнал — journal.jsonl.
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const ПО_УМОЛЧАНИЮ = {
  busUrl: process.env.DSH_BUS_URL || process.env.DSH_TELEGRAM_BUS_URL || process.env.TG_BUS_URL || 'http://127.0.0.1:8082',
  timeoutMs: 5000,
  remindMin: Number(process.env.INBOX_NOTIFY_REMIND_MIN || 10),
  // Возрастное напоминание — не чаще одного раза. Повторный (дублирующий)
  // промпт допустим только через 5 часов после завершения последнего этапа
  // поиска либо после последней правки/работы владельца. 0 — отключить.
  duplicateMin: Number(process.env.INBOX_NOTIFY_DUPLICATE_MIN || 300),
  retryMs: Number(process.env.INBOX_NOTIFY_RETRY_SEC || 30) * 1000,
};

function читатьJson(файл, по_умолчанию = null) {
  try { return JSON.parse(fs.readFileSync(файл, 'utf8')); } catch { return по_умолчанию; }
}
function читатьТекст(файл) {
  try { return fs.readFileSync(файл, 'utf8'); } catch { return ''; }
}
function писатьАтомарно(файл, текст) {
  fs.mkdirSync(path.dirname(файл), { recursive: true });
  const временный = `${файл}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  fs.writeFileSync(временный, текст, 'utf8');
  try {
    fs.renameSync(временный, файл);
  } catch (ошибка) {
    try { fs.unlinkSync(файл); } catch { /* нет файла */ }
    try { fs.renameSync(временный, файл); } catch { try { fs.unlinkSync(временный); } catch { /* */ } throw ошибка; }
  }
}
function сейчасIso(now) { return new Date(now).toISOString(); }
function хэш(s) { return crypto.createHash('sha256').update(String(s)).digest('hex'); }
function нормализованныйОтвет(s) { return String(s || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'); }
function хэшОтвета(s) { return хэш(нормализованныйОтвет(s)); }
function минуты(мс) { return Math.max(0, Math.round(мс / 60000)); }

function пути(root) {
  const корень = path.resolve(root);
  return {
    корень,
    инбокс: path.join(корень, 'inbox'),
    запросы: path.join(корень, 'inbox', 'requests'),
    ответы: path.join(корень, 'inbox', 'answers'),
    claims: path.join(корень, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'inbox-claims'),
    research: path.join(корень, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'research'),
    notifier: path.join(корень, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'inbox-notifier'),
    state: path.join(корень, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'inbox-notifier', 'state.json'),
    journal: path.join(корень, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'inbox-notifier', 'journal.jsonl'),
  };
}

function состояние(root) {
  const p = пути(root);
  const d = читатьJson(p.state, null);
  return d && typeof d === 'object' && d.records && typeof d.records === 'object'
    ? { version: 1, ...d, records: d.records }
    : { version: 1, records: {} };
}
function сохранитьСостояние(root, st) {
  const p = пути(root);
  fs.mkdirSync(p.notifier, { recursive: true });
  писатьАтомарно(p.state, `${JSON.stringify(st, null, 2)}\n`);
}
function записатьЖурнал(root, событие) {
  const p = пути(root);
  try {
    fs.mkdirSync(p.notifier, { recursive: true });
    fs.appendFileSync(p.journal, `${JSON.stringify({ ts: new Date().toISOString(), ...событие })}\n`, 'utf8');
  } catch { /* журнал не должен ломать обработку */ }
}

function статусОтвета(текст) {
  const m = /^\*\*Статус обработки:\*\*\s*(.+)$/m.exec(String(текст || ''));
  return m ? m[1].trim().toLowerCase() : '';
}
function ответГотов(ответ, манифест) {
  if (!ответ || !ответ.trim()) return false;
  if (манифест && String(манифест.статус || '') === 'ответ записан') return true;
  const s = статусОтвета(ответ);
  return Boolean(s) && !/^(в очереди|в работе|ждёт|ждет|ожидает)/i.test(s);
}

function времяЭтапа(этап) {
  const сырое = этап && (этап.completedAt ?? этап.завершён ?? этап.время ?? этап.finishedAt);
  const t = typeof сырое === 'number' ? сырое : Date.parse(String(сырое || ''));
  return Number.isFinite(t) ? t : 0;
}
function этапыИзМанифеста(манифест) {
  const источник = манифест && манифест.поиск && Array.isArray(манифест.поиск.этапы)
    ? манифест.поиск.этапы
    : (манифест && Array.isArray(манифест.этапы) ? манифест.этапы : []);
  return источник.filter((x) => x && typeof x === 'object').map((этап) => ({
    id: String(этап.id ?? этап.номер ?? этап.проход ?? ''),
    название: String(этап.название ?? этап.роль ?? этап.name ?? ''),
    модель: String(этап.модель ?? этап.model ?? ''),
    завершён: new Date(времяЭтапа(этап) || Date.now()).toISOString(),
    завершёнMs: времяЭтапа(этап),
    sha256: String(этап.sha256 ?? ''),
  }));
}

/** Сведения по одному запросу без изменения файлов. */
function прочитатьЗапрос(root, id, now = Date.now()) {
  const p = пути(root);
  const файлЗапроса = path.join(p.запросы, `${id}.md`);
  const файлОтвета = path.join(p.ответы, `${id}.answer.md`);
  if (!fs.existsSync(файлЗапроса) || !fs.existsSync(файлОтвета)) return null;
  const ответ = читатьТекст(файлОтвета);
  const папка = path.join(p.research, id);
  const manifestPath = path.join(папка, 'манифест.json');
  const манифест = читатьJson(manifestPath, null);
  if (!ответГотов(ответ, манифест)) return null;
  const claimPath = path.join(p.claims, `${id}.json`);
  const claim = читатьJson(claimPath, null);
  let stat;
  try { stat = fs.statSync(файлОтвета); } catch { return null; }
  let manifestMtimeMs = 0;
  try { manifestMtimeMs = fs.statSync(manifestPath).mtimeMs; } catch { /* нет */ }
  const reviewPath = path.join(папка, 'разбор-ответа.json');
  let reviewMtimeMs = 0;
  try { reviewMtimeMs = fs.statSync(reviewPath).mtimeMs; } catch { /* нет */ }
  const ответМета = манифест && манифест.ответ && typeof манифест.ответ === 'object' ? манифест.ответ : {};
  const baselineSha = typeof ответМета.sha256 === 'string' ? ответМета.sha256 : '';
  const baselineRaw = ответМета.записан || (манифест && манифест.завершено) || '';
  let baselineAtMs = Date.parse(String(baselineRaw || ''));
  if (!Number.isFinite(baselineAtMs)) baselineAtMs = manifestMtimeMs || stat.mtimeMs;
  const answerSha256 = хэшОтвета(ответ);
  const этапы = этапыИзМанифеста(манифест);
  const временаЭтапов = этапы.map((e) => e.завершёнMs).filter((t) => t > 0);
  const lastStageAtMs = временаЭтапов.length ? Math.max(...временаЭтапов) : baselineAtMs;
  // Кто менял ответ: watcher оставил baseline (sha256 + время записи);
  // всё, что появилось в файле позже и/или с другим хэшем, — работа владельца.
  // Для старых манифестов без baseline используем mtime манифеста как границу.
  let ownerEdited = false;
  if (baselineSha) ownerEdited = answerSha256 !== baselineSha;
  const граница = (baselineSha ? baselineAtMs : (manifestMtimeMs || baselineAtMs)) + 2000;
  if (!ownerEdited && stat.mtimeMs > граница) ownerEdited = true;
  if (!ownerEdited && reviewMtimeMs > граница) ownerEdited = true;
  const ownerWorkAtMs = Math.max(stat.mtimeMs, reviewMtimeMs || 0);
  const очередь = path.join(папка, 'очередь-первоисточников.jsonl');
  const queueLines = читатьТекст(очередь).split(/\r?\n/).filter((s) => s.trim()).length;
  return {
    id, root: p.корень, файлЗапроса, файлОтвета, папка, манифест, claim, claimPath,
    sessionId: claim && typeof claim.sessionId === 'string' ? claim.sessionId.trim() : '',
    claimClosed: Boolean(claim && (claim.status === 'closed' || claim.state === 'closed')),
    answerMtimeMs: stat.mtimeMs,
    answerAgeMin: (now - stat.mtimeMs) / 60000,
    answerSha256,
    baselineSha,
    baselineAtMs,
    lastStageAtMs,
    ownerEdited,
    ownerWorkAtMs,
    этапы,
    progressAtMs: ownerWorkAtMs,
    queueLines,
    fingerprint: `${хэш(ответ)}:${хэш(JSON.stringify(манифест || {}))}`,
  };
}

function списокЗапросов(root) {
  const p = пути(root);
  try {
    return fs.readdirSync(p.запросы)
      .filter((f) => f.endsWith('.md') && f !== 'README.md' && !f.startsWith('_'))
      .map((f) => f.slice(0, -3))
      .sort();
  } catch { return []; }
}

function текстПромпта({ requestId, kind = 'ready', ageMin = 0 }) {
  const метка = kind === 'reminder'
    ? `[inbox-reminder] Ответ по ${requestId} до сих пор не отработан: с последней модификации ответа прошло ${Math.round(ageMin)} мин., запрос остаётся в inbox и не закрыт.`
    : kind === 'overdue'
      ? `[inbox-overdue] Ответ по ${requestId} давно готов (${Math.round(ageMin)} мин. с последней модификации), но запрос всё ещё в inbox и не закрыт.`
      : kind === 'duplicate_edited'
        ? `[inbox-duplicate] Ответ по ${requestId} уже обрабатывался после автогенерации, но с последней правки/работы прошло ${Math.round(ageMin)} мин., запрос всё ещё в inbox и не закрыт.`
        : kind === 'duplicate'
          ? `[inbox-duplicate] После завершения последнего этапа поиска прошло ${Math.round(ageMin)} мин.; ответ по ${requestId} остаётся необработанным в inbox.`
      : `[inbox] Ответ по ${requestId} готов и записан.`;
  return [
    метка,
    'Это не закрытие запроса. Проверь ответ и первоисточники, проведи разбор утверждений, заполни импакт/депозит, распредели файлы по постоянным зонам и закрой пару от своего имени.',
    'Пока запрос не закрыт, файлы остаются в inbox. Правила — kit/INBOX-PIPELINE.md.',
  ].join('\n');
}

function текстВосстановления(root, сведения, причина) {
  const p = пути(root);
  const id = сведения.id;
  const rel = (f) => path.relative(p.корень, f).replace(/\\/g, '/');
  const заголовок = String((сведения.claim && сведения.claim.title) || '').slice(0, 240);
  const м = сведения.манифест || {};
  const первички = м.первоисточники || {};
  let сырьё = 0;
  try { сырьё = fs.readdirSync(сведения.папка).filter((f) => !f.startsWith('.')).length; } catch { /* */ }
  let корневые = [];
  try { корневые = fs.readdirSync(p.инбокс, { withFileTypes: true }).filter((x) => x.isFile() && x.name !== 'README.md').map((x) => x.name); } catch { /* */ }
  const review = path.join(сведения.папка, 'разбор-ответа.json');
  const answerStatus = статусОтвета(читатьТекст(сведения.файлОтвета)) || '(нет строки статуса)';
  return [
    `[inbox-recovery] Ты — новая сессия-владелец запроса ${id}. Исходная сессия ${сведения.sessionId || '(неизвестна)'} недоступна или не отработала запрос. Владение запросом переназначено тебе; работать нужно в ${p.корень}.`,
    заголовок ? `Название запроса: ${заголовок}` : '',
    `Причина: ${причина}.`,
    '',
    'ВОССТАНОВИ КОНТЕКСТ, а не просто закрой формально:',
    `- запрос: ${rel(сведения.файлЗапроса)}; ответ: ${rel(сведения.файлОтвета)} (статус: ${answerStatus});`,
    `- сырьё и манифест: ${rel(сведения.папка)} (файлов: ${сырьё}; манифест: ${м.статус || 'нет'}; завершено: ${м.завершено || '—'}; ошибка/причина: ${м.ошибка || м.reason || '—'});`,
    `- первоисточники: в очереди ${первички.ссылок ?? сведения.queueLines ?? 0}, сохранено ${первички.сохранено ?? 0}, нужен OCR ${первички.нуженOcr ?? 0}, ошибок ${первички.ошибок ?? 0};`,
    `- разбор утверждений: ${fs.existsSync(review) ? `${rel(review)} (проверь: python kit/checks/tests/review_claims.py check ${id})` : 'разбор ещё не создан (python kit/checks/tests/review_claims.py init '+id+')'};`,
    `- в корне inbox сейчас файлов: ${корневые.length}${корневые.length ? ' (' + корневые.slice(0, 8).join(', ') + ')' : ''}.`,
    '',
    'ЧТО ПРОЧИТАТЬ И ИССЛЕДОВАТЬ:',
    '- kit/START.md, kit/AGENTS.md, kit/INBOX-PIPELINE.md, kit/skills/m4-external-check/SKILL.md, inbox/README.md;',
    '- запрос, ответ, манифест, claim, имеющиеся отчёты/разбор по этому requestId;',
    `- найди по workspace и, если доступно, истории DSH, в каком контексте и зачем возник ${id}: связанные STATE/планы/цели/проекты/соседние запросы. Не копируй секреты и не выходи за рамки задачи.`,
    '',
    'ЧТО СДЕЛАТЬ (полный путь импактизации):',
    '1. Проверь ответ и первоисточники: ответ ИИ — наводка, не факт; подтверждай сохранёнными PDF/TXT/цитатами. Не выдумывай отсутствующие доказательства.',
    '2. Проверь/дозаполни разбор утверждений, реши, что депонировать в F/S, заполни Импакт и журнал по правилам инбокса; отметь непроверенное белым пятном.',
    '3. Разбери и распредели все относящиеся к запросу файлы из inbox и сырьё по постоянным зонам (hub/library, архив, workspace, confidential — по правилам), затем вывези пару из inbox и закрой её: python kit/checks/tests/inbox_owner.py закрыть '+id+'. Владение уже переназначено на тебя.',
    '4. Если чего-то не хватает — зафиксируй, что именно, и не закрывай запрос формально.',
    'Ограничения: трогай только этот запрос и его файлы; не закрывай чужие запросы; не откатывай чужие правки; не выноси содержимое confidential; сохраняй журнал и доказательства.',
  ].filter(Boolean).join('\n');
}

function нормализоватьАдрес(url) {
  const u = new URL(String(url || ''));
  if (u.protocol !== 'http:' || !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(u.hostname)) {
    throw new Error(`шина DSH должна быть loopback: ${u.origin}`);
  }
  return u.origin;
}
function токенШины() {
  if (process.env.DSH_BUS_TOKEN) return process.env.DSH_BUS_TOKEN.trim();
  const файлы = [process.env.DSH_BUS_TOKEN_FILE, path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'bus-token.txt')].filter(Boolean);
  for (const f of файлы) {
    try { const t = fs.readFileSync(f, 'utf8').trim(); if (t) return t; } catch { /* нет */ }
  }
  return '';
}
async function запросJson(url, { метод = 'GET', тело = null, токен = '', timeoutMs = 5000, fetchImpl = fetch } = {}) {
  const aborter = new AbortController();
  const таймер = setTimeout(() => aborter.abort(), timeoutMs);
  if (typeof таймер.unref === 'function') таймер.unref();
  try {
    const заголовки = { accept: 'application/json' };
    if (тело) заголовки['content-type'] = 'application/json; charset=utf-8';
    if (токен) заголовки['x-bus-token'] = токен;
    const ответ = await fetchImpl(url, { method: метод, headers: заголовки, body: тело ? JSON.stringify(тело) : undefined, signal: aborter.signal });
    const текст = await ответ.text().catch(() => '');
    let данные = null;
    try { данные = текст ? JSON.parse(текст) : null; } catch { данные = null; }
    return { ok: ответ.ok, status: ответ.status, данные, текст, ошибка: ответ.ok ? '' : (данные && данные.error) || текст.slice(0, 500) || `HTTP ${ответ.status}` };
  } catch (ошибка) {
    return { ok: false, status: 0, данные: null, текст: '', ошибка: String(ошибка && ошибка.message || ошибка) };
  } finally {
    clearTimeout(таймер);
  }
}
async function сессииШины(busUrl, { тел = '' } = {}, token = '', fetchImpl = fetch) {
  const r = await запросJson(`${busUrl}/sessions`, { токен: token, fetchImpl });
  return r.ok && r.данные && Array.isArray(r.данные.sessions) ? r.данные.sessions : null;
}
async function отправитьВШину(busUrl, sessionId, text, { token = '', timeoutMs = ПО_УМОЛЧАНИЮ.timeoutMs, fetchImpl = fetch } = {}) {
  const r = await запросJson(`${busUrl}/inject`, { метод: 'POST', тело: { sessionId, text }, токен: token, timeoutMs, fetchImpl });
  const ok = r.ok && r.данные && r.данные.ok;
  return { ok: Boolean(ok), status: r.status, messageId: ok ? (r.данные.messageId || null) : null, error: ok ? null : (r.ошибка || 'inject не подтверждён') };
}
function сессияПропала(результат) {
  if (!результат || результат.ok || !результат.status || результат.status < 400) return false;
  return /no live agent|not found|не найден|не удалось.*(сесс|восстанов|resume)|resume|отсутств|unknown session/i.test(String(результат.error || ''));
}
async function создатьСессию(busUrl, root, { token = '', timeoutMs = ПО_УМОЛЧАНИЮ.timeoutMs, fetchImpl = fetch, agentPreset = '' } = {}) {
  const тело = { cwd: path.resolve(root) };
  if (agentPreset) тело.agentPreset = agentPreset;
  const r = await запросJson(`${busUrl}/sessions/create`, { метод: 'POST', тело, токен: token, timeoutMs, fetchImpl });
  if (!r.ok || !r.данные || !r.данные.sessionId) return { ok: false, error: r.ошибка || 'sessions/create не вернул sessionId' };
  return { ok: true, sessionId: String(r.данные.sessionId) };
}
function переназначитьClaim(root, requestId, новыйSessionId, причина, now = Date.now()) {
  const p = пути(root);
  const файл = path.join(p.claims, `${requestId}.json`);
  const claim = читатьJson(файл, null);
  if (!claim) return { ok: false, error: 'нет claim' };
  if (claim.status === 'closed' || claim.state === 'closed') return { ok: false, error: 'claim закрыт' };
  const старый = String(claim.sessionId || '');
  claim.originalSessionId = claim.originalSessionId || старый;
  claim.sessionId = новыйSessionId;
  claim.recoveredAt = сейчасIso(now);
  claim.recoveryReason = причина;
  claim.recoveredBy = 'inbox-notify';
  писатьАтомарно(файл, `${JSON.stringify(claim, null, 2)}\n`);
  return { ok: true, previousSessionId: старый };
}

function обновитьСостояние(root, st) {
  try { сохранитьСостояние(root, st); } catch (e) { записатьЖурнал(root, { event: 'state_write_error', error: String(e && e.message || e) }); }
}

/**
 * Проверить готовые ответы и доставить/напомнить/восстановить владельца.
 * options.now, options.dryRun, options.onlyId, options.busUrl, options.token,
 * options.fetchImpl, options.remindMin, options.duplicateMin, options.retryMs.
 */
async function обработатьГотовые(root, options = {}) {
  const now = Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now();
  const p = пути(root);
  const st = состояние(root);
  const cfg = {
    ...ПО_УМОЛЧАНИЮ,
    busUrl: нормализоватьАдрес(options.busUrl || ПО_УМОЛЧАНИЮ.busUrl),
    token: options.token !== undefined ? options.token : токенШины(),
    remindMin: options.remindMin !== undefined ? Number(options.remindMin) : ПО_УМОЛЧАНИЮ.remindMin,
    duplicateMin: options.duplicateMin !== undefined ? Number(options.duplicateMin) : ПО_УМОЛЧАНИЮ.duplicateMin,
    retryMs: options.retryMs !== undefined ? Number(options.retryMs) : ПО_УМОЛЧАНИЮ.retryMs,
    timeoutMs: options.timeoutMs !== undefined ? Number(options.timeoutMs) : ПО_УМОЛЧАНИЮ.timeoutMs,
    fetchImpl: options.fetchImpl || fetch,
  };
  const dryRun = Boolean(options.dryRun);
  const ids = options.onlyId ? [options.onlyId] : списокЗапросов(root);
  const sessions = options.sessions !== undefined ? options.sessions : await сессииШины(cfg.busUrl, {}, cfg.token, cfg.fetchImpl);
  const поSession = new Map((sessions || []).map((s) => [String(s.id || ''), s]));
  const summary = [];

  for (const id of ids) {
    const сведения = прочитатьЗапрос(root, id, now);
    let record = st.records[id];
    if (!сведения) {
      if (record && record.status !== 'resolved') {
        record.status = 'resolved';
        record.resolvedAt = сейчасIso(now);
        if (!dryRun) { обновитьСостояние(root, st); записатьЖурнал(root, { event: 'closed_or_missing', requestId: id }); }
      }
      continue;
    }
    if (!сведения.sessionId || !сведения.claim) {
      if (dryRun) summary.push({ id, action: 'unrouted', reason: 'нет claim/sessionId' });
      else if (!record || record.status !== 'unrouted') {
        st.records[id] = { ...(record || {}), sessionId: '', fingerprint: сведения.fingerprint, status: 'unrouted', firstSeenAt: сейчасIso(now), error: 'нет claim/sessionId' };
        обновитьСостояние(root, st); записатьЖурнал(root, { event: 'unrouted', requestId: id });
      }
      if (!dryRun) summary.push({ id, action: 'unrouted' });
      continue;
    }
    if (сведения.claimClosed) {
      if (!record || record.status !== 'resolved') {
        st.records[id] = { ...(record || {}), requestId: id, sessionId: сведения.sessionId, fingerprint: сведения.fingerprint, status: 'resolved', resolvedAt: сейчасIso(now) };
        if (!dryRun) { обновитьСостояние(root, st); записатьЖурнал(root, { event: 'claim_closed', requestId: id, sessionId: сведения.sessionId }); }
        summary.push({ id, action: 'resolved' });
      }
      continue;
    }
    // Новый владелец (например, после восстановления) или ранее закрытый/
    // неадресованный запрос получает новый цикл. Но изменение самого ответа
    // тем же владельцем — это нормальная работа над запросом, а не повод
    // присылать ещё один «готовый ответ»: fingerprint только обновляем.
    const сменилсяВладелец = Boolean(record && record.sessionId && record.sessionId !== сведения.sessionId);
    if (!record || record.status === 'resolved' || record.status === 'unrouted' || сменилсяВладелец) {
      if (record && record.status === 'delivered') {
        записатьЖурнал(root, { event: сменилсяВладелец ? 'owner_changed' : 'new_cycle', requestId: id, oldSessionId: record.sessionId || '', sessionId: сведения.sessionId });
      }
      record = {
        requestId: id, sessionId: сведения.sessionId, fingerprint: сведения.fingerprint,
        status: 'new', firstSeenAt: сейчасIso(now), attempts: 0, firstDeliveredAt: null,
        lastDeliveredAt: null, lastReminderAt: null, lastAttemptAt: null, lastError: null,
        escalatedAt: null, recoveryCount: 0,
      };
      st.records[id] = record;
    } else if (record.fingerprint !== сведения.fingerprint) {
      const былFingerprint = record.fingerprint;
      record.fingerprint = сведения.fingerprint;
      record.contentUpdatedAt = сейчасIso(now);
      if (!dryRun) {
        записатьЖурнал(root, { event: 'content_changed_no_notify', requestId: id, oldFingerprint: былFingerprint, sessionId: сведения.sessionId, status: record.status });
        // Сохраняем новый fingerprint сразу: иначе при работающей сессии
        // (ранний continue ниже) каждый тик считал бы его новым и писал журнал заново.
        обновитьСостояние(root, st);
      }
    }
    const возраст = сведения.answerAgeMin;
    const вРаботе = поSession.get(сведения.sessionId)?.running === true;
    const ownerExists = поSession.has(сведения.sessionId);
    const ownerEdited = Boolean(сведения.ownerEdited);
    const ownerWorkAt = Number(сведения.ownerWorkAtMs) || 0;
    const lastStageAt = Number(сведения.lastStageAtMs) || 0;
    const перваяОтправка = record.firstDeliveredAt ? Date.parse(record.firstDeliveredAt) : 0;
    const последняяНапоминание = record.lastReminderAt ? Date.parse(record.lastReminderAt) : 0;
    const последняяПопытка = record.lastAttemptAt ? Date.parse(record.lastAttemptAt) : 0;

    // Владелец уже сам менял ответ/разбор до первого уведомления: это признак
    // работы, а не «забытый готовый ответ». Не шлём стартовый промпт; ждём
    // тишины и при необходимости один раз продублируем позже.
    if ((record.status === 'new' || record.status === 'pending') && ownerEdited && !сменилсяВладелец) {
      record.status = 'owner_editing';
      record.ownerEditedAt = new Date(ownerWorkAt || now).toISOString();
      record.ownerEditObservedAt = record.ownerEditObservedAt || сейчасIso(now);
      if (!dryRun) { обновитьСостояние(root, st); записатьЖурнал(root, { event: 'owner_editing_seen', requestId: id, sessionId: сведения.sessionId, answerSha256: сведения.answerSha256 }); }
      summary.push({ id, action: 'owner_editing_seen', sessionId: сведения.sessionId });
      continue;
    }

    // 1) первичная доставка или повтор после сетевой ошибки
    if (record.status === 'new' || record.status === 'pending') {
      if (последняяПопытка && now - последняяПопытка < cfg.retryMs && options.force !== true) {
        summary.push({ id, action: 'retry_wait', sessionId: сведения.sessionId });
        continue;
      }
      const вид = возраст >= cfg.remindMin ? 'overdue' : 'ready';
      const текст = текстПромпта({ requestId: id, kind: вид, ageMin: возраст });
      if (dryRun) { summary.push({ id, action: 'would_send', kind: вид, sessionId: сведения.sessionId, ageMin: Math.round(возраст), ownerExists }); continue; }
      let ответ = await отправитьВШину(cfg.busUrl, сведения.sessionId, текст, cfg);
      record.attempts = Number(record.attempts || 0) + 1;
      record.lastAttemptAt = сейчасIso(now);
      if (!ответ.ok && сессияПропала(ответ) && Number(record.recoveryCount || 0) < 1) {
        const восстановление = await восстановитьСессию(root, сведения, st, cfg, now, `исходная сессия недоступна: ${ответ.error || 'не найдена'}`, dryRun);
        summary.push({ id, action: восстановление.ok ? 'recovered' : 'recovery_failed', ...восстановление });
        if (!восстановление.ok) { record.status = 'pending'; record.lastError = ответ.error; обновитьСостояние(root, st); }
        continue;
      }
      if (ответ.ok) {
        record.status = 'delivered';
        record.firstDeliveredAt = record.firstDeliveredAt || сейчасIso(now);
        record.lastDeliveredAt = сейчасIso(now);
        record.messageId = ответ.messageId;
        record.lastError = null;
        record.lastKind = вид;
        if (вид === 'overdue') record.lastReminderAt = сейчасIso(now);
        записатьЖурнал(root, { event: 'delivered', requestId: id, sessionId: сведения.sessionId, kind: вид, messageId: ответ.messageId, ageMin: Math.round(возраст) });
      } else {
        record.status = 'pending'; record.lastError = ответ.error || 'inject failed';
        записатьЖурнал(root, { event: 'delivery_failed', requestId: id, sessionId: сведения.sessionId, error: record.lastError, status: ответ.status || 0 });
      }
      обновитьСостояние(root, st);
      summary.push({ id, action: ответ.ok ? 'delivered' : 'pending', kind: вид, sessionId: сведения.sessionId, error: record.lastError || undefined });
      continue;
    }

    // 2) Уже доставлено или владелец уже работает с ответом. Работающая
    // сессия не получает напоминаний. Если ответ/разбор менял владелец
    // (ownerEdited), возрастная проверка 10 минут не применяется вообще:
    // ждём, считая тишину только от его последней правки. Через duplicateMin
    // (5 часов) без правок и прогресса — один дублирующий промпт.
    if (record.status === 'delivered' || record.status === 'owner_editing') {
      if (вРаботе) { summary.push({ id, action: 'owner_running', sessionId: сведения.sessionId }); continue; }
      const ownerIsEditing = ownerEdited || record.status === 'owner_editing';
      let ownerMetaChanged = false;
      if (ownerEdited) {
        const editIso = new Date(ownerWorkAt || now).toISOString();
        if (record.ownerEditedAt !== editIso) {
          record.ownerEditedAt = editIso;
          record.ownerEditObservedAt = record.ownerEditObservedAt || сейчасIso(now);
          ownerMetaChanged = true;
          if (!dryRun) записатьЖурнал(root, { event: 'owner_edit_observed', requestId: id, sessionId: сведения.sessionId, answerSha256: сведения.answerSha256 });
        }
      }
      // База дубля: для ответа с правками владельца — последняя правка/работа;
      // для нетронутого watcher-ответа — завершение последнего этапа поиска.
      const базаДубля = ownerIsEditing ? ownerWorkAt : Math.max(lastStageAt, сведения.baselineAtMs || 0);
      const прошлоДубля = now - (базаДубля || перваяОтправка || now);
      const пораДубль = !record.escalatedAt && cfg.duplicateMin > 0 && прошлоДубля >= cfg.duplicateMin * 60000;
      if (пораДубль) {
        if (последняяПопытка && now - последняяПопытка < cfg.retryMs && options.force !== true) {
          summary.push({ id, action: 'duplicate_retry_wait', sessionId: сведения.sessionId });
          continue;
        }
        const вид = ownerIsEditing ? 'duplicate_edited' : 'duplicate';
        const возрастДубля = прошлоДубля / 60000;
        if (dryRun) { summary.push({ id, action: 'would_duplicate', kind: вид, sessionId: сведения.sessionId, ageMin: Math.round(возрастДубля), ownerEdited: ownerIsEditing }); continue; }
        const текст = текстПромпта({ requestId: id, kind: вид, ageMin: возрастДубля });
        record.lastAttemptAt = сейчасIso(now);
        const ответ = await отправитьВШину(cfg.busUrl, сведения.sessionId, текст, cfg);
        record.attempts = Number(record.attempts || 0) + 1;
        if (!ответ.ok && сессияПропала(ответ) && Number(record.recoveryCount || 0) < 1) {
          const восстановление = await восстановитьСессию(root, сведения, st, cfg, now, `сессия недоступна при повторном промпте: ${ответ.error || 'не найдена'}`, dryRun);
          summary.push({ id, action: восстановление.ok ? 'recovered_from_duplicate' : 'recovery_failed', ...восстановление });
          if (!восстановление.ok) { record.lastError = ответ.error || 'inject failed'; обновитьСостояние(root, st); }
          continue;
        }
        if (ответ.ok) {
          record.status = 'delivered';
          record.firstDeliveredAt = record.firstDeliveredAt || сейчасIso(now);
          record.lastDeliveredAt = сейчасIso(now);
          record.lastReminderAt = record.lastReminderAt || сейчасIso(now);
          record.escalatedAt = сейчасIso(now);
          record.messageId = ответ.messageId;
          record.lastError = null;
          record.lastKind = вид;
          записатьЖурнал(root, { event: 'duplicate_delivered', requestId: id, sessionId: сведения.sessionId, kind: вид, ageMin: Math.round(возрастДубля), messageId: ответ.messageId, ownerEdited: ownerIsEditing });
        } else {
          record.lastError = ответ.error || 'inject failed';
          записатьЖурнал(root, { event: 'duplicate_failed', requestId: id, sessionId: сведения.sessionId, error: record.lastError });
        }
        обновитьСостояние(root, st);
        summary.push({ id, action: ответ.ok ? 'duplicated' : 'duplicate_pending', kind: вид, sessionId: сведения.sessionId, error: record.lastError || undefined });
        continue;
      }
      if (ownerIsEditing) {
        if (ownerMetaChanged && !dryRun) обновитьСостояние(root, st);
        summary.push({ id, action: 'owner_editing_waiting', sessionId: сведения.sessionId, ownerEditedAt: record.ownerEditedAt, ageMin: Math.round((now - ownerWorkAt) / 60000) });
        continue;
      }
      // Нетронутый watcher-ответ: одно напоминание после 10 минут тишины.
      const тишинаС = Math.max(перваяОтправка || 0, lastStageAt || 0, сведения.baselineAtMs || 0);
      const нужноНапоминание = !record.lastReminderAt && cfg.remindMin > 0 && возраст >= cfg.remindMin && now - тишинаС >= cfg.remindMin * 60000;
      if (нужноНапоминание) {
        if (последняяПопытка && now - последняяПопытка < cfg.retryMs && options.force !== true) { summary.push({ id, action: 'reminder_retry_wait', sessionId: сведения.sessionId }); continue; }
        const текст = текстПромпта({ requestId: id, kind: 'reminder', ageMin: возраст });
        if (dryRun) { summary.push({ id, action: 'would_remind', sessionId: сведения.sessionId, ageMin: Math.round(возраст) }); continue; }
        record.lastAttemptAt = сейчасIso(now);
        const ответ = await отправитьВШину(cfg.busUrl, сведения.sessionId, текст, cfg);
        record.attempts = Number(record.attempts || 0) + 1;
        if (ответ.ok) {
          record.lastReminderAt = сейчасIso(now); record.lastError = null; record.lastKind = 'reminder';
          записатьЖурнал(root, { event: 'reminder_delivered', requestId: id, sessionId: сведения.sessionId, ageMin: Math.round(возраст), messageId: ответ.messageId });
        } else if (сессияПропала(ответ) && Number(record.recoveryCount || 0) < 1) {
          const восстановление = await восстановитьСессию(root, сведения, st, cfg, now, `сессия недоступна при напоминании: ${ответ.error || 'не найдена'}`, dryRun);
          summary.push({ id, action: восстановление.ok ? 'recovered_from_reminder' : 'recovery_failed', ...восстановление });
          if (!восстановление.ok) record.lastError = ответ.error || 'inject failed';
          обновитьСостояние(root, st);
          continue;
        } else {
          record.lastError = ответ.error || 'inject failed';
          записатьЖурнал(root, { event: 'reminder_failed', requestId: id, sessionId: сведения.sessionId, error: record.lastError });
        }
        обновитьСостояние(root, st);
        summary.push({ id, action: ответ.ok ? 'reminded' : 'reminder_pending', sessionId: сведения.sessionId });
        continue;
      }
      if (ownerMetaChanged && !dryRun) обновитьСостояние(root, st);
      summary.push({ id, action: 'delivered_waiting', sessionId: сведения.sessionId, ageMin: Math.round(возраст) });
      continue;
    }
    summary.push({ id, action: record.status || 'unknown' });
  }
  return summary;
}

async function восстановитьСессию(root, сведения, st, cfg, now, причина, dryRun = false, detail = 'недоступна') {
  const id = сведения.id;
  const record = st.records[id] || (st.records[id] = { requestId: id, sessionId: сведения.sessionId, fingerprint: сведения.fingerprint, recoveryCount: 0 });
  if (dryRun) return { ok: true, dryRun: true, sessionId: '(dry-run)', requestId: id };
  const создание = await создатьСессию(cfg.busUrl, root, { token: cfg.token, timeoutMs: cfg.timeoutMs, fetchImpl: cfg.fetchImpl });
  if (!создание.ok) { записатьЖурнал(root, { event: 'recovery_create_failed', requestId: id, error: создание.error }); return { ok: false, requestId: id, error: создание.error }; }
  const новый = создание.sessionId;
  const перенос = переназначитьClaim(root, id, новый, `${причина}; ${detail}`, now);
  if (!перенос.ok) { записатьЖурнал(root, { event: 'recovery_claim_failed', requestId: id, newSessionId: новый, error: перенос.error }); return { ok: false, requestId: id, error: перенос.error }; }
  record.recoveryCount = Number(record.recoveryCount || 0) + 1;
  record.originalSessionId = record.originalSessionId || сведения.sessionId;
  record.sessionId = новый;
  record.escalatedAt = сейчасIso(now);
  record.lastAttemptAt = сейчасIso(now);
  const текст = текстВосстановления(root, { ...сведения, sessionId: перенос.previousSessionId || сведения.sessionId }, причина);
  const ответ = await отправитьВШину(cfg.busUrl, новый, текст, cfg);
  record.attempts = Number(record.attempts || 0) + 1;
  if (ответ.ok) {
    record.status = 'delivered'; record.firstDeliveredAt = сейчасIso(now); record.lastDeliveredAt = сейчасIso(now);
    record.messageId = ответ.messageId; record.lastError = null; record.lastKind = 'recovery';
    записатьЖурнал(root, { event: 'recovered', requestId: id, originalSessionId: record.originalSessionId, sessionId: новый, messageId: ответ.messageId, reason: причина });
  } else {
    record.status = 'pending'; record.lastError = ответ.error || 'inject to new session failed'; record.lastKind = 'recovery';
    записатьЖурнал(root, { event: 'recovery_inject_failed', requestId: id, sessionId: новый, error: record.lastError });
  }
  обновитьСостояние(root, st);
  return { ok: ответ.ok, requestId: id, sessionId: новый, originalSessionId: record.originalSessionId, messageId: ответ.messageId || null, error: ответ.ok ? undefined : record.lastError };
}

async function уведомитьОГотовности({ root, requestId, ...options } = {}) {
  if (!root || !requestId) return { ok: false, error: 'нужны root и requestId' };
  const итог = await обработатьГотовые(root, { ...options, onlyId: requestId });
  return { ok: true, итог };
}

module.exports = {
  ПО_УМОЛЧАНИЮ, пути, состояние, сохранитьСостояние, записатьЖурнал,
  прочитатьЗапрос, списокЗапросов, ответГотов, статусОтвета,
  нормализованныйОтвет, хэшОтвета, этапыИзМанифеста, времяЭтапа,
  текстПромпта, текстВосстановления, нормализоватьАдрес, токенШины,
  запросJson, отправитьВШину, создатьСессию, переназначитьClaim, сессияПропала,
  обработатьГотовые, уведомитьОГотовности,
};
