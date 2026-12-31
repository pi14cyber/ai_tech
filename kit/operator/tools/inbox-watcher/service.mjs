#!/usr/bin/env node
// Непрерывный сервис под внешним супервизором DSH: заполняет пустые ответы инбокса
// через штатный hub. Качество ответа, импакт и закрытие остаются сессии-создателю.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { dispatchOnce as dispatchRepairOnce, repairPaths } from '../repair-dispatch.mjs';
const HERE = path.dirname(fileURLToPath(import.meta.url));
let ROOT = HERE;
while (!(fs.existsSync(path.join(ROOT, 'node.yaml')) && fs.existsSync(path.join(ROOT, 'kit', 'AGENTS.md'))) && path.dirname(ROOT) !== ROOT) ROOT = path.dirname(ROOT);
const require = createRequire(import.meta.url);
const уведомления = require(path.join(ROOT, 'kit', 'inbox', 'src', 'research', 'inbox-notify.js'));
const stateFile = path.join(HERE, 'service-state.json');
const journalFile = path.join(HERE, 'service-journal.jsonl');
const hubTool = path.join(ROOT, 'kit', 'hub', 'tools', 'отработать-инбокс.js');
const primaryProject = path.basename(ROOT).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40) || 'ai_tech';
// Ждём ответ или явную ошибку страницы. Таймаута нет, а процесс Chrome
// сервис не завершает: браузер остаётся жить после выхода из сервиса и hub.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toISOString();
const text = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };
function claimFor(id) {
  try { return JSON.parse(text(path.join(ROOT, 'hub', '.state', 'inbox-claims', id + '.json'))); } catch { return null; }
}
function claimIsActive(claim) {
  return Boolean(claim && typeof claim.sessionId === 'string' && claim.sessionId.trim()
    && claim.status !== 'closed' && claim.state !== 'closed');
}
let state = {};
try { state = JSON.parse(text(stateFile)); } catch { state = {}; }
const log = (e) => fs.appendFileSync(journalFile, JSON.stringify({ ts: now(), ...e }) + '\n');
const save = () => fs.writeFileSync(stateFile, JSON.stringify(state, null, 2) + '\n');
function ready(id) {
  try {
    const dir = path.join(ROOT, 'hub', 'knowledge', 'research', id);
    const manifest = JSON.parse(text(path.join(dir, 'манифест.json')));
    if (manifest.статус !== 'ответ записан') return false;
    // Смотрим не только статус: оба свежих прохода и итоговый ответ должны
    // быть непустыми. Если цикл перезапускался, исходный ответ тоже обязан
    // сохраниться — иначе цикл не считается полным.
    const fresh = ['ответ-1.md', 'ответ-2.md'].every((name) => text(path.join(dir, name)).trim().length > 0);
    const originalExists = fs.existsSync(path.join(dir, 'ответ-исходный.md'));
    const originalOk = !originalExists || text(path.join(dir, 'ответ-исходный.md')).trim().length > 0;
    return fresh && originalOk && text(path.join(ROOT, 'inbox', 'answers', id + '.answer.md')).trim().length > 0;
  } catch { return false; }
}
function pendingAnswer(id) {
  const t = text(path.join(ROOT, 'inbox', 'answers', id + '.answer.md'));
  if (!t.trim()) return true;
  const m = t.match(/^\*\*Статус обработки:\*\*\s*(.+)$/m);
  return !!m && /^(в очереди|в работе)/.test(m[1].trim());
}
function primarySourceName(id) {
  const base = String(id).toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'request';
  if (base.length <= 32) return base;
  return `${base.slice(0, 25)}_${crypto.createHash('sha1').update(id).digest('hex').slice(0, 6)}`;
}
function runHub(id, attempt) {
  return new Promise((resolve) => {
    // Не обнулять кулдаун: он берётся из hub/config/research.json (1800 с).
    // Watcher только собирает ответ и очередь кандидатов. Все ссылки заранее
    // не выкачиваются: заказчик сначала читает ответ, определяет импакт и
    // выбирает нужные ссылки в разборе, затем запускает первоисточник.js.
    const args = [
      hubTool, `--корень=${ROOT}`, `--id=${id}`,
      `--проект-первоисточников=${primaryProject}`,
      `--источник-первоисточников=${primarySourceName(id)}`,
      '--не-сохранять-первоисточники',
    ];
    // Обычная отработка продолжает текущий открытый чат или находит сохранённую
    // вкладку по адресу. Новый чат — только встроенное восстановление при потере
    // контекста; принудительный --перезапуск здесь не передаём.
    const child = spawn(process.execPath, args, { cwd: ROOT, windowsHide: true, env: process.env });
    let out = ''; let err = '';
    child.stdout.on('data', (b) => { out = (out + b).slice(-4000); });
    child.stderr.on('data', (b) => { err = (err + b).slice(-4000); });
    child.on('error', (e) => resolve({ code: -1, out, err: String(e) }));
    child.on('close', (code) => resolve({ code, out, err }));
  });
}
async function scan() {
  const dir = path.join(ROOT, 'inbox', 'requests');
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => /^req_.*\.md$/.test(f) && f !== 'README.md').sort(); } catch { return; }
  for (const file of files) {
    const id = file.replace(/\.md$/, '');
    if (ready(id)) {
      if (state[id]?.status !== 'ready') {
        let ownerSession = '';
        try { ownerSession = JSON.parse(text(path.join(ROOT, 'hub', '.state', 'inbox-claims', id + '.json'))).sessionId || ''; } catch { /* no claim */ }
        state[id] = { ...(state[id] || {}), status: 'ready', finishedAt: now(), ownerSession };
        save();
        log({ event: 'answer_ready', id, ownerSession, notification: 'manifest ready; session waiter returns 0' });
      }
      continue;
    }
    if (!pendingAnswer(id)) continue;
    let st = state[id] || { attempts: 0 };
    // Сначала ждём действующую привязку владельца. Иначе watcher сжигает три
    // попытки за секунды до того, как сессия закрепит только что созданный
    // запрос, и навсегда оставляет его в needs_human.
    const claim = claimFor(id);
    if (!claimIsActive(claim)) {
      if (st.status !== 'running' && st.status !== 'waiting_owner') {
        state[id] = { ...st, status: 'waiting_owner' };
        save();
        log({ event: 'waiting_owner', id, attempts: Number(st.attempts) || 0 });
      }
      continue;
    }
    if (st.status === 'waiting_owner' || (st.status === 'needs_human' && Number(st.exitCode) === 9)) {
      // Привязка появилась позже: старые отказы «не закреплён владельцем»
      // не считаем израсходованными попытками и возвращаем запрос в работу.
      st = { ...st, status: 'retry_wait', attempts: 0, exitCode: null, finishedAt: null };
      state[id] = st;
      save();
      log({ event: 'owner_claim_appeared', id });
    }
    if (st.status === 'running') {
      // После перезапуска watcher прежний hub-процесс мог ещё работать.
      // Не дублируем его, если жив замок сбора; иначе сбрасываем stale-статус.
      let alive = false;
      try {
        const lock = JSON.parse(text(path.join(ROOT, 'hub', '.state', 'cache', '.hub-collection.lock')));
        if (Number.isInteger(lock?.pid)) { try { process.kill(lock.pid, 0); alive = true; } catch { /* dead */ } }
      } catch { /* no lock */ }
      if (alive) continue;
      st = { ...st, status: 'retry_wait', finishedAt: now() };
      state[id] = st; save();
      log({ event: 'stale_running_reset', id, attempts: st.attempts || 0 });
    }
    if (st.status === 'needs_human') continue;
    const prevAttempts = Number(st.attempts) || 0;
    if (prevAttempts >= 3) { state[id] = { ...st, attempts: prevAttempts, status: 'needs_human', finishedAt: now() }; save(); log({ event: 'needs_human', id, attempts: prevAttempts }); continue; }
    const attempt = prevAttempts + 1;
    state[id] = { ...st, status: 'running', attempts: attempt, startedAt: now() }; save();
    log({ event: 'hub_started', id, attempt });
    const res = await runHub(id, attempt);
    const ok = ready(id);
    state[id] = { ...state[id], status: ok ? 'ready' : (attempt >= 3 ? 'needs_human' : 'retry_wait'), finishedAt: now(), exitCode: res.code ?? null }; save();
    log({ event: 'hub_finished', id, attempt, ok, exitCode: res.code ?? null, status: state[id].status, stdout: res.out, stderr: res.err });
    if (!ok && attempt < 3) await sleep(Math.min(30000, 2000 * attempt));
  }
}
async function notifyInbox() {
  try {
    const итог = await уведомления.обработатьГотовые(ROOT, {});
    const значимые = (итог || []).filter((x) => !['delivered_waiting', 'resolved', 'owner_running', 'owner_editing_waiting', 'retry_wait', 'reminder_retry_wait', 'duplicate_retry_wait'].includes(x.action));
    if (значимые.length) log({ event: 'inbox_notify', result: значимые });
  } catch (e) {
    log({ event: 'inbox_notify_error', error: String(e?.message || e) });
  }
}
async function repairLoop() {
  let last = '';
  while (true) {
    try {
      const p = repairPaths(ROOT);
      const r = await dispatchRepairOnce(ROOT, (e) => {
        try { fs.appendFileSync(path.join(p.base, 'dispatcher.jsonl'), JSON.stringify({ at: now(), ...e }) + '\n'); } catch { /* */ }
      });
      const sig = JSON.stringify(r);
      if (sig !== last && r.dispatched) { last = sig; }
    } catch (e) { /* независимый цикл: ошибка ремонта не мешает ВВ */ }
    await sleep(3000);
  }
}
void repairLoop();
log({ event: 'service_started', pid: process.pid, root: ROOT });
while (true) {
  try { await scan(); } catch (e) { log({ event: 'scan_error', error: String(e?.message || e) }); }
  await notifyInbox();
  await sleep(3000);
}
