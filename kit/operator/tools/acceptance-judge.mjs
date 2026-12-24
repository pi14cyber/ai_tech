#!/usr/bin/env node
// Независимая приёмка готового результата: отдельная сессия-судья сверяет
// результат с дословными сообщениями пользователя, а не с self-check автора.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { announcePromptTransfer } from './prompt-transfer-notice.mjs';

const require = createRequire(import.meta.url);
const N = require('../../inbox/src/research/inbox-notify.js');
const now = () => new Date().toISOString();

function transferNotifierFor(deps = {}) {
  if (typeof deps.notifyTransfer === 'function') return deps.notifyTransfer;
  if (deps.notifyTransfer === false) return null;
  // В тестах/кастомном транспорте не шлём реальные сообщения в Telegram.
  if (typeof deps.sendJudge === 'function' || typeof deps.createJudgeSession === 'function' || typeof deps.permitJudge === 'function') return null;
  return announcePromptTransfer;
}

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

export function buildJudgePrompt(root, gate, ownerSessionId, judgeSessionId = ownerSessionId) {
  const result = gate.pendingResult || {};
  const check = gate.lastCheck || {};
  const messages = Array.isArray(gate.originalUserMessages) ? gate.originalUserMessages : [];
  const userWords = messages.length
    ? messages.map((m, i) => `[сообщение пользователя ${i + 1}]\n${String(m.text || '')}`).join('\n\n---\n\n')
    : '(дословные сообщения не были сохранены; прочитай их из журнала своей сессии)';
  const gatePy = path.join(root, 'kit', 'checks', 'tests', 'result_gate.py');
  const judgeTool = path.join(root, 'kit', 'operator', 'tools', 'acceptance-judge.mjs');
  const gateFile = path.join(root, 'hub', '.state', 'result-gate', 'gates', `${ownerSessionId}.json`);
  const outFile = verdictPath(root, ownerSessionId, gate);
  const slash = (p) => path.resolve(p).replace(/\\/g, '/');
  const gatePyCmd = slash(gatePy);
  const judgeToolCmd = slash(judgeTool);
  const outFileCmd = slash(outFile);
  const cap = (s, n) => String(s || '').slice(-n);
  return [
    '[приёмка] Независимая приёмка готового результата.',
    'Ты — отдельный судья-приёмщик, не автор результата. Не редактируй код, артефакты и файлы результата; твоя задача — проверить полноту выполнения задачи и записать вердикт.',
    'Главный критерий: дословная формулировка пользователя, а не цель, которую автор сам написал в воротах. Сверь каждый пункт запроса с фактическим итогом и артефактами. Не верь одному обещанию автора: citations/evidence должны указывать на файлы, строки, вывод команд или факты. Если требование нельзя проверить — статус unclear.',
    '',
    'ИСХОДНЫЕ СЛОВА ПОЛЬЗОВАТЕЛЯ:',
    userWords,
    '',
    'ЗАЯВЛЕННЫЙ ИТОГ АВТОРА:',
    String(result.summary || result.text || '(не указан)'),
    '',
    `Цель ворот (авторская): ${gate.goal || ''}`,
    `Ожидаемый результат (авторский): ${gate.expectedResult || ''}`,
    `Команда самопроверки автора: ${gate.checkCommand || ''}`,
    `Код самопроверки: ${check.exitCode}; stdout:\n${cap(check.stdout, 1600)}`,
    `stderr:\n${cap(check.stderr, 1600)}`,
    `Файл ворот: ${slash(gateFile)}`,
    `Файл вердикта (его должен создать ты): ${outFileCmd}`,
    '',
    'ПОРЯДОК РАБОТЫ:',
    'У сессии уже выставлен preset danger-full-access и approval policy never; отдельное подтверждение команд не требуется.',
    `1. Открой собственные ворота (без приёмки и без автозаявки): python -X utf8 ${gatePyCmd} открыть --сессия ${judgeSessionId} --без-приёмки --без-автозаявки --цель "Независимая приёмка результата" --результат "Записан и проверен JSON-вердикт" --проверка "node ${judgeToolCmd} validate --file ${outFileCmd}"`,
    '2. Изучи исходный запрос, заявленный итог, ворота и реальные артефакты по указанным путям. Не используй только самопроверку автора.',
    '3. Создай JSON-файл вердикта. Требуемый формат: {"verdict":"accept|return|needs_owner","summary":"краткий мотивированный итог","requirements":[{"requirement":"пункт исходного запроса","status":"met|missing|unclear","evidence":"файл, строка, вывод или факт"}]}',
    '   accept — все существенные требования исходного запроса выполнены; return — есть missing и результат возвращается автору на доработку; needs_owner — требуется решение или доступ владельца.',
    `4. Проверь JSON: node ${judgeToolCmd} validate --file ${outFileCmd}. Затем закрой свои ворота: python -X utf8 ${gatePyCmd} проверить --сессия ${judgeSessionId} и python -X utf8 ${gatePyCmd} завершить --сессия ${judgeSessionId} --итог "Вердикт приёмки записан: <verdict>"`,
    'Не меняй и не удаляй файлы результата. Не подписывай итог за владельца.',
    'Файл вердикта — только служебный артефакт на диске. Не прикрепляй его к ответу, не вызывай для него present/deliverables и не вставляй в финальный ответ ссылку или путь к файлу. В ответе пользователю напиши только вердикт и краткий мотивированный итог.',
  ].join('\n');
}

/** Создать отдельную сессию-судью и передать ей промпт приёмки. */
export async function dispatchAcceptanceJudge(root, gate, sessionId, deps = {}) {
  let judgeSessionId = gate.acceptance?.judgeSessionId || deps.judgeSessionId || null;
  if (!judgeSessionId) {
    const created = deps.createJudgeSession
      ? await deps.createJudgeSession(root)
      : await N.создатьСессию(N.ПО_УМОЛЧАНИЮ.busUrl, root, { token: N.токенШины(), timeoutMs: 10000 });
    if (!created?.ok || !created.sessionId) return { ok: false, error: created?.error || 'не удалось создать сессию-судью' };
    judgeSessionId = String(created.sessionId);
  }
  let permissionOk = true;
  try {
    if (deps.permitJudge) {
      const pr = await deps.permitJudge(judgeSessionId);
      permissionOk = pr?.ok !== false;
    } else {
      const pr = await N.запросJson(`${N.ПО_УМОЛЧАНИЮ.busUrl}/command`, {
        метод: 'POST', тело: { sessionId: judgeSessionId, line: '/permission danger-full-access' },
        токен: N.токенШины(), timeoutMs: 70000,
      });
      permissionOk = Boolean(pr?.ok && pr?.данные?.ok);
    }
  } catch { permissionOk = false; }
  const prompt = buildJudgePrompt(root, gate, sessionId, judgeSessionId);
  const sent = deps.sendJudge
    ? await deps.sendJudge(judgeSessionId, prompt)
    : await N.отправитьВШину(N.ПО_УМОЛЧАНИЮ.busUrl, judgeSessionId, prompt, { token: N.токенШины(), timeoutMs: 10000 });
  if (!sent?.ok) return { ok: false, judgeSessionId, error: sent?.error || 'inject судье не подтверждён' };
  let promptTransferNotice = null;
  const notify = transferNotifierFor(deps);
  if (notify) {
    try {
      promptTransferNotice = await notify({
        root, kind: 'acceptance_judge', prompt,
        fromSessionId: sessionId, fromLabel: 'ворота результата · автор',
        toSessionId: judgeSessionId, toLabel: 'Независимый судья',
      });
    } catch (error) {
      promptTransferNotice = { ok: false, deliveryError: String(error?.message || error) };
    }
  }
  return { ok: true, judgeSessionId, prompt, messageId: sent.messageId || null, verdictFile: verdictPath(root, sessionId, gate), permissionOk, promptTransferNotice };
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
