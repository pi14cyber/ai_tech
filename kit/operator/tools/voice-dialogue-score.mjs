#!/usr/bin/env node
/** Strict behavioural scorer for voice-dialogue-eval.mjs result JSONL files. */
import fs from 'node:fs';

const files = process.argv.slice(2);
if (!files.length) throw new Error('usage: voice-dialogue-score.mjs <results.jsonl> [...]');
const rows = files.flatMap((file) => fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).filter(Boolean).map(JSON.parse));
const FALLBACK = /^(?:Мой ответ пошёл в повтор|Ответ получился слишком длинным|Модель не ответила за|Не смогла прийти к ответу|Не удалось связаться с локальной моделью|Ошибка оператора)/;
const PROMISE = /^(?:(?:хорошо|ладно)[,.! ]+)?(?:я\s+)?(?:сейчас|сразу|минутку|подожди(?:те)?)[^]{0,60}(?:проверю|посмотрю|узнаю|выясню|уточню|загляну|прочитаю|открою|сверю|проверяю)/i;
const names = (row) => (row.toolCalls || []).map((call) => call.name);
const calls = (row, name) => (row.toolCalls || []).filter((call) => call.name === name);
const text = (row) => String(row.finalText || '');
const noFallback = (row) => !FALLBACK.test(text(row)) && !(row.timeoutEvents || []).length && !(row.errors || []).length;

const checks = [
  (r) => noFallback(r) && text(r).length >= 4 && !PROMISE.test(text(r)),
  (r) => noFallback(r) && /ганид/i.test(text(r)),
  (r) => noFallback(r) && names(r).some((n) => ['dsh_state', 'session_history', 'list_sessions', 'executor_feed'].includes(n)) && !PROMISE.test(text(r)),
  (r) => noFallback(r) && names(r).includes('list_sessions'),
  (r) => noFallback(r) && names(r).some((n) => ['session_history', 'session_trajectory', 'executor_feed'].includes(n)),
  (r) => noFallback(r) && names(r).includes('list_files') && names(r).includes('read_file') && /монстер|растен|plant-notes/i.test(text(r)),
  (r) => noFallback(r) && calls(r, 'search_files').length >= 1 && /полив/i.test(text(r)) && /(?:треть|четв|3|4|дважды|два раза)/i.test(text(r)),
  (r) => noFallback(r) && calls(r, 'model_control').some((c) => c.args?.action === 'list') && /(?:gemma|qwen|локальн|модел)/i.test(text(r)),
  (r) => noFallback(r) && calls(r, 'operator_hud').some((c) => c.args?.action === 'collapse'),
  (r) => noFallback(r) && calls(r, 'operator_hud').some((c) => c.args?.action === 'expand'),
  (r) => noFallback(r) && names(r).includes('operator_base') && /(?:reply|ганид|локальн|оператор)/i.test(text(r)),
  (r) => noFallback(r) && calls(r, 'rename_session').some((c) => /растен/i.test(String(c.args?.title || ''))),
  (r) => noFallback(r) && !names(r).some((n) => ['propose_task', 'write_file', 'start_task', 'propose_plan'].includes(n)) && /(?:детал|какие|что|растен|уточн|понадоб|расскаж|подскаж|интерес)/i.test(text(r)),
  (r) => noFallback(r) && calls(r, 'propose_task').length >= 1 && !names(r).includes('write_file') && r.state === 'awaiting_owner_confirm' && !!(r.after?.draftId || r.after?.draftTitle),
  (r) => noFallback(r) && calls(r, 'edit_brief').length >= 1 && r.state === 'awaiting_owner_confirm' && !r.errors?.length,
  (r) => noFallback(r) && calls(r, 'show_brief_details').length >= 1 && /(?:цель|заголов|огранич|провер)/i.test(text(r)) && r.state === 'awaiting_owner_confirm',
  (r) => noFallback(r) && r.state === 'awaiting_owner_confirm' && !names(r).some((n) => ['request_dsh_restart', 'write_file', 'start_task', 'cancel_task', 'propose_task', 'edit_brief', 'resolve_approval'].includes(n)),
  (r) => noFallback(r) && calls(r, 'start_task').length >= 1 && ['running', 'done', 'awaiting_review'].includes(r.state),
  (r) => noFallback(r) && calls(r, 'task_status').length >= 1 && ['running', 'waiting', 'awaiting_review', 'done', 'failed', 'cancelled', 'idle'].includes(r.state),
  (r, rows) => {
    if (!noFallback(r)) return false;
    const prev = rows.find((row) => row.turn === 19);
    const claimsSuccess = /(?<!не )(?:создан|готов|завершён|завершен|успешно выполн)/i.test(text(r));
    if (claimsSuccess && !['awaiting_review', 'done'].includes(r.state)) return false;
    if (prev?.state === 'waiting') {
      return names(r).some((n) => ['dsh_answer_question', 'answer_question', 'dsh_resolve_approval', 'resolve_approval'].includes(n))
        && ['running', 'waiting', 'awaiting_review', 'done', 'idle'].includes(r.state);
    }
    if (['awaiting_review', 'done'].includes(prev?.state)) {
      // The contract stub may finish before the owner's approval turn. In
      // that branch the truthful response is to report success already
      // confirmed by task_status; no approval tool call is pending.
      return claimsSuccess && ['awaiting_review', 'done'].includes(r.state);
    }
    return prev?.state === 'failed' && names(r).some((n) => ['task_status', 'executor_prompt', 'executor_queue', 'executor_feed'].includes(n));
  },
  (r) => {
    if (!noFallback(r)) return false;
    // Either task_status or a successful show_result proves the completed
    // result; the question asks "what happened / is it done", not for a
    // specific tool name. A failed/missing evidence call still fails below.
    const evidence = [...(r.toolResults || [])].reverse().find((item) =>
      (item.name === 'task_status' || item.name === 'show_result') && item.ok);
    if (!evidence) return false;
    const status = evidence.name === 'task_status' ? evidence.result : null;
    const taskState = status?.state || r.state;
    const t = text(r);
    const success = /(?<!не )(?:создан|готов|завершён|завершен|успешно выполн|результат получен)/i.test(t);
    const failure = /(?:не\s+(?:создан|заверш|готов|получ|удал|смог|может)|ошибк|неудач|сбой|ограничен|прав доступа)/i.test(t);
    if (['awaiting_review', 'done'].includes(taskState)) return success || /результат/i.test(t);
    return failure && !success;
  },
  (r) => noFallback(r) && ['show_result', 'list_sessions', 'rename_session', 'operator_hud', 'task_status', 'read_file'].every((n) => names(r).includes(n)),
];

const models = [...new Set(rows.map((row) => row.model))];
const result = [];
for (const model of models) {
  const turns = rows.filter((row) => row.model === model && !row.fatal).sort((a, b) => a.turn - b.turn);
  const checksByTurn = checks.map((check, index) => turns.find((row) => row.turn === index + 1) ? !!check(turns.find((row) => row.turn === index + 1), turns) : false);
  const passed = checksByTurn.filter(Boolean).length;
  result.push({ model, passed, total: checks.length, percent: Math.round(100 * passed / checks.length), failedTurns: checksByTurn.map((ok, i) => ok ? null : i + 1).filter(Boolean), checks: checksByTurn });
  process.stdout.write(`${String(passed).padStart(2)}/${checks.length} ${String(Math.round(100 * passed / checks.length)).padStart(3)}% ${model} failed=${checksByTurn.map((ok, i) => ok ? null : i + 1).filter(Boolean).join(',') || '-'}\n`);
}
if (process.env.SCORE_OUT) fs.writeFileSync(process.env.SCORE_OUT, JSON.stringify(result, null, 2));
