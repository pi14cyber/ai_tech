#!/usr/bin/env node
// Независимая приёмка готового результата: отдельная сессия-судья сверяет
// результат с дословными сообщениями пользователя, а не с self-check автора.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const N = require('../../inbox/src/research/inbox-notify.js');
const now = () => new Date().toISOString();

export function verdictPath(root, sessionId, gate = null) {
  const dir = path.join(root, 'hub', '.state', 'result-gate', 'acceptance');
  if (!gate) return path.join(dir, `${String(sessionId)}.verdict.json`);
  // Путь уникален для конкретных ворот и раунда: старый вердикт прошлой
  // задачи или прошлого раунда не может закрыть новые ворота.
  const stamp = String(gate.gateId || gate.createdAt || 'unknown').replace(/[^0-9A-Za-z]/g, '');
  const round = Number(gate.acceptance?.round) || 1;
  return path.join(dir, `${String(sessionId)}.${stamp}.r${round}.verdict.json`);
}

export function validateVerdict(value) {
  const errors = [];
  if (!value || typeof value !== 'object' || Array.isArray(value)) return ['вердикт должен быть JSON-объектом'];
  if (!['accept', 'return', 'needs_owner'].includes(value.verdict)) errors.push('verdict должен быть accept, return или needs_owner');
  if (!String(value.summary || '').trim()) errors.push('нужен непустой summary');
  if (!Array.isArray(value.requirements) || value.requirements.length === 0) {
    errors.push('нужен непустой массив requirements (по пунктам исходного запроса)');
  } else {
    value.requirements.forEach((r, i) => {
      if (!r || typeof r !== 'object') { errors.push(`requirements[${i}] должен быть объектом`); return; }
      if (!String(r.requirement || '').trim()) errors.push(`requirements[${i}].requirement пуст`);
      if (!['met', 'missing', 'unclear'].includes(r.status)) errors.push(`requirements[${i}].status должен быть met, missing или unclear`);
      if (!String(r.evidence || '').trim()) errors.push(`requirements[${i}].evidence пуст — нужна опора на артефакт/файл/вывод`);
    });
  }
  return errors;
}

export function readVerdict(root, sessionId, gate = null) {
  const file = verdictPath(root, sessionId, gate);
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    const errors = validateVerdict(value);
    return { ok: errors.length === 0, file, value, errors };
  } catch (error) {
    return { ok: false, file, value: null, errors: [String(error?.message || error)] };
  }
}

export function buildJudgePrompt(root, gate, ownerSessionId, judgeSessionId = ownerSessionId, context = {}) {
  const result = gate.pendingResult || {};
  const check = gate.lastCheck || {};
  const messages = Array.isArray(gate.originalUserMessages) ? gate.originalUserMessages : [];
  const serviceNotice = /^(?:Независимый судья (?:принял|вернул)|\[inbox\]|Работа не завершена: result gate|Автоматическая проверка прошла|Ремонт по заявке|Судья вернул needs_owner|# Типовой промт независимого судьи приёмки)/;
  const humanMessages = messages.filter((m) => !serviceNotice.test(String(m?.text || '').trim()));
  const userWords = humanMessages.length
    ? humanMessages.map((m, i) => `[сообщение человека ${i + 1}]\n${String(m.text || '')}`).join('\n\n---\n\n')
    : '(дословные сообщения человека не были сохранены; прочитай их из журнала сессии-заказчика)';
  const session = context.session || {};
  const sessionContext = [
    `ID сессии-заказчика: ${ownerSessionId}`,
    `Каталог только для чтения артефактов: ${session.cwd || gate.cwd || '(не указан)'}`,
    `Время приёмки: ${now()}`,
  ].join('\n');
  const gateClaims = [`Цель ворот (позиция автора, не критерий): ${gate.goal || '—'}`, `Ожидаемый результат (позиция автора, не критерий): ${gate.expectedResult || '—'}`, `Команда самопроверки (заявлено автором): ${gate.checkCommand || '—'}`].join('\n');
  const executorAnswer = String(result.summary || result.text || '(заявленный итог не указан)');
  const cap = (x, n) => String(x || '').slice(-n);
  const selfCheck = [`Код: ${check.exitCode ?? '—'}`, `stdout:\n${cap(check.stdout, 1600)}`, `stderr:\n${cap(check.stderr, 1600)}`].join('\n');
  const artifacts = (Array.isArray(result.artifacts) ? result.artifacts : []).map((a) => `${a.path} sha256=${a.sha256} bytes=${a.bytes}`).join('\n') || '(исполнитель не заявил артефактов)'; 
  const acc = gate.acceptance || {};
  const submissionHashes = [`gateId: ${gate.gateId || '—'}`, `round: ${acc.round || 1}`, `rubricHash: ${acc.rubricHash || '—'}`, `submissionHash: ${acc.submissionHash || '—'}`].join('\n');
  const outFile = verdictPath(root, ownerSessionId, gate);
  const slash = (p) => path.resolve(p).replace(/\\/g, '/');
  const readRegistries = [
    ['Законы (MD)', 'kit/rules/policies/agent-laws.md'],
    ['Законы (машиночитаемо, со статусами и gap)', 'kit/rules/policies/laws.json'],
    ['Стандарты', 'kit/rules/policies/standards.json'],
    ['Принципы', 'kit/rules/policies/principles.md'],
    ['Практики', 'hub/knowledge/organization/practices/registry.json'],
    ['Правила ворот', 'kit/rules/RESULT-GATE.md'],
    ['Навык судьи', 'kit/skills/m3-judge/SKILL.md'],
  ].map(([what, rel]) => "- " + what + ": " + slash(path.join(root, rel))).join('\n');
  const outFileCmd = slash(outFile);
  const operational = [
    'Ты — только оценивающий субагент; отдельная top-level сессия и отдельные ворота не создаются.',
    `Файл вердикта, который должен создать ты: ${outFileCmd}`,
    'Работай самостоятельно: не спрашивай у автора разрешения и не проси его переформулировать критерии.',
    'Ты в workspace-write песочнице, но guardrail судьи разрешает read/grep/glob и judge_run_script (короткий скрипт только в твоём scratch); cua_run_code, субагенты, сеть, правка репо/сервисов/секретов запрещены.',
    'Вердикт записывай ТОЛЬКО специальным инструментом judge_verdict(verdict, summary, requirements): он проверит структуру и атомарно сохранит JSON в канонический файл. write/edit/apply_patch и approval для вердикта не нужны и запрещены.',
    'requirements покрывает все существенные требования человека; мало доказательств — missing/unclear, а не повод выполнять задачу.',
    'Совместимость с прежним хуком: если DSH сам пришлёт предупреждение «⛔ DSH-ХУК ВОРОТ РЕЗУЛЬТАТА», разрешено выполнить только его служебные команды открытия/проверки/закрытия собственных ворот как книгу учёта — это не часть оценки и не разрешает менять результат, запускать тесты или решать задачу.',
  ].join('\n');
  const template = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'prompts', 'acceptance-judge.md'), 'utf8');
  const values = { USER_WORDS: userWords, SESSION_CONTEXT: sessionContext, GATE_CLAIMS: gateClaims, ARTIFACTS: artifacts, EXECUTOR_ANSWER: executorAnswer, SELF_CHECK: selfCheck, SUBMISSION_HASHES: submissionHashes, REGISTRIES: readRegistries, OPERATIONAL: operational };
  let prompt = template;
  for (const [key, value] of Object.entries(values)) prompt = prompt.split(`{{${key}}}`).join(value);
  return prompt;
}

/** Запустить судью как дочернего субагента; top-level сессия не создаётся. */
export async function dispatchAcceptanceJudge(root, gate, sessionId, deps = {}) {
  const existingJudge = gate.acceptance?.judgeSessionId || deps.judgeSessionId || null;
  const judgeSessionId = existingJudge || `session-${randomUUID()}`;
  let sessionInfo = deps.sessionInfo || null;
  if (!sessionInfo && Array.isArray(deps.sessions)) sessionInfo = deps.sessions.find((s) => String(s.id) === String(sessionId)) || null;
  if (!sessionInfo && typeof deps.startJudgeSubagent !== 'function' && typeof deps.sendJudge !== 'function') {
    try { const r = await N.запросJson(`${N.ПО_УМОЛЧАНИЮ.busUrl}/sessions`, { токен: N.токенШины(), timeoutMs: 5000 }); sessionInfo = (r.данные?.sessions || []).find((s) => String(s.id) === String(sessionId)) || {}; } catch { sessionInfo = {}; }
  }
  const prompt = buildJudgePrompt(root, gate, sessionId, judgeSessionId, { session: sessionInfo || {} });
  let started = null;
  if (typeof deps.startJudgeSubagent === 'function') {
    try { started = await deps.startJudgeSubagent({ parentSessionId: sessionId, childId: judgeSessionId, prompt, label: 'Независимый судья приёмки', provider: 'spawn', readOnly: true }); }
    catch (e) { started = { ok: false, error: String(e?.message || e) }; }
  } else if (typeof deps.sendJudge === 'function') {
    // Совместимость с тестовыми/кастомными транспортами; production сюда не идёт.
    try { const sent = await deps.sendJudge(judgeSessionId, prompt); started = sent?.ok ? { ok: true, childId: judgeSessionId, messageId: sent.messageId || null } : { ok: false, error: sent?.error || 'sendJudge failed' }; }
    catch (e) { started = { ok: false, error: String(e?.message || e) }; }
  } else {
    try {
      const r = await N.запросJson(`${N.ПО_УМОЛЧАНИЮ.busUrl}/subagent/start`, { метод: 'POST', тело: { parentSessionId: sessionId, childId: judgeSessionId, prompt, label: 'Независимый судья приёмки', provider: 'spawn', readOnly: true }, токен: N.токенШины(), timeoutMs: 30000 });
      if (r?.ok && r?.данные?.ok) started = { ok: true, childId: String(r.данные.childId || ''), name: r.данные.name || '', messageId: r.данные.messageId || null };
      else started = { ok: false, error: r?.ошибка || r?.данные?.error || `HTTP ${r?.status ?? '?'}` };
    } catch (e) { started = { ok: false, error: String(e?.message || e) }; }
  }
  if (!started?.ok) return { ok: false, judgeSessionId: null, error: started?.error || 'субагент-судья не запущен' };
  const actualJudgeId = String(started.childId || judgeSessionId);
  if (actualJudgeId !== judgeSessionId) return { ok: false, judgeSessionId: null, error: `субагент получил неожиданный id ${actualJudgeId} вместо ${judgeSessionId}` };
  return { ok: true, judgeSessionId, prompt, messageId: started.messageId || null, verdictFile: verdictPath(root, sessionId, gate), subagent: true, promptTransferNotice: null };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  const cmd = process.argv[2];
  const fileIndex = process.argv.indexOf('--file');
  const fileArg = fileIndex >= 0 ? process.argv[fileIndex + 1] : '';
  if (cmd === 'validate' && fileArg) {
    try {
      const value = JSON.parse(fs.readFileSync(fileArg, 'utf8').replace(/^\uFEFF/, ''));
      const errors = validateVerdict(value);
      if (errors.length) { console.error('вердикт невалиден: ' + errors.join('; ')); process.exit(1); }
      console.log(`вердикт валиден: ${value.verdict}`);
      process.exit(0);
    } catch (error) { console.error('вердикт невалиден: ' + String(error?.message || error)); process.exit(1); }
  }
  if (cmd === 'show' && process.argv.includes('--сессия')) {
    console.log(JSON.stringify(readVerdict('.', process.argv[process.argv.indexOf('--сессия') + 1]), null, 2));
    process.exit(0);
  }
  console.error('usage: acceptance-judge.mjs validate --file <path.verdict.json>');
  process.exit(2);
}
