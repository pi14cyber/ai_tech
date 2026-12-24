#!/usr/bin/env node
// Внешний наблюдатель ворот результата. Он не меняет код и не закрывает
// задачу вместо агента: он будит сессию, если агент остановился с открытыми
// воротами, запускает автоматическую проверку при затишье, а при её провале
// гарантированно создаёт заявку ремонта через result_gate.py.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const N = require('../../inbox/src/research/inbox-notify.js');
const ROOT = path.resolve(process.env.AI_TECH_ROOT || path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..', '..'));
const PYTHON = process.env.AI_TECH_PYTHON || 'python';
const GATE_PY = path.join(ROOT, 'kit', 'checks', 'tests', 'result_gate.py');
const STATE = path.join(ROOT, 'hub', '.state', 'result-gate');
const GATES = path.join(STATE, 'gates');
const JOURNAL = path.join(STATE, 'journal.jsonl');
const now = () => new Date().toISOString();
const readJson = (p, d = null) => { try { return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')); } catch { return d; } };
const writeJson = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); const tmp = `${p}.tmp-${process.pid}-${crypto.randomBytes(3).toString('hex')}`; fs.writeFileSync(tmp, JSON.stringify(v, null, 2) + '\n', 'utf8'); fs.renameSync(tmp, p); };
function logAt(root, event, data = {}) { try { const st = path.join(root, 'hub', '.state', 'result-gate'); fs.mkdirSync(st, { recursive: true }); fs.appendFileSync(path.join(st, 'journal.jsonl'), JSON.stringify({ at: now(), event, ...data }) + '\n', 'utf8'); } catch { /* ignore */ } }
const log = (event, data = {}) => logAt(ROOT, event, data);

function runPython(args, timeoutMs = 600000, root = ROOT) {
  return new Promise((resolve) => {
    const child = spawn(PYTHON, ['-X', 'utf8', GATE_PY, ...args], { cwd: root, windowsHide: true, env: { ...process.env, AI_TECH_ROOT: root } });
    let out = '', err = '';
    const timer = setTimeout(() => { try { child.kill(); } catch { /* */ } }, timeoutMs);
    child.stdout.on('data', (b) => { out = (out + b).slice(-6000); });
    child.stderr.on('data', (b) => { err = (err + b).slice(-6000); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out, err: String(e.message || e) }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? -1, out, err }); });
  });
}

async function getSessions() {
  const r = await N.запросJson(`${N.ПО_УМОЛЧАНИЮ.busUrl}/sessions`, { токен: N.токенШины(), timeoutMs: 5000 });
  if (!r.ok || !r.данные?.sessions) throw new Error(r.ошибка || `sessions HTTP ${r.status}`);
  return r.данные.sessions;
}

async function inject(sessionId, text, deps) {
  if (deps && deps.inject) return deps.inject(sessionId, text);
  const r = await N.отправитьВШину(N.ПО_УМОЛЧАНИЮ.busUrl, sessionId, text, { token: N.токенШины(), timeoutMs: 10000 });
  return { ok: r.ok, messageId: r.messageId || null, error: r.error || null };
}

const manifestReady = (root, id) => {
  const mf = readJson(path.join(root, 'hub', 'knowledge', 'research', id, 'манифест.json'), null);
  return mf && mf.статус === 'ответ записан';
};

export async function tick(root = ROOT, deps = {}) {
  const gates = path.join(root, 'hub', '.state', 'result-gate', 'gates');
  fs.mkdirSync(gates, { recursive: true });
  let sessions = deps.sessions;
  if (!sessions) {
    try { sessions = await getSessions(); } catch (e) { logAt(root, 'sessions_error', { error: String(e?.message || e) }); return { skipped: 'sessions_error' }; }
  }
  const byId = new Map((sessions || []).map((s) => [String(s.id), s]));
  const summary = [];
  const files = fs.readdirSync(gates).filter((f) => f.endsWith('.json')).sort();
  for (const file of files) {
    const p = path.join(gates, file);
    let g = readJson(p, null);
    if (!g || !g.sessionId) continue;
    const sid = String(g.sessionId);
    const st = g.status;
    if (st === 'done' || st === 'cancelled' || st === 'waiting_user') continue;
    const session = byId.get(sid);
    const running = Boolean(session?.running);
    const injectMsg = async (text) => {
      const r = await inject(sid, text, deps);
      if (r.ok) { g.notifyCount = (g.notifyCount || 0) + 1; g.lastNotifyAt = now(); }
      g.updatedAt = now(); writeJson(p, g);
      logAt(root, r.ok ? 'gate_reminder_injected' : 'gate_inject_failed', { sessionId: sid, ok: r.ok, messageId: r.messageId || null, error: r.error || null, count: g.notifyCount });
      summary.push({ sessionId: sid, action: r.ok ? 'injected' : 'inject_failed' });
      return r;
    };

    if (st === 'waiting_external') {
      const rid = g.waiting?.requestId;
      if (!rid) continue;
      if (manifestReady(root, rid)) {
        g.status = 'active'; g.waiting = null; g.lastResumeAt = now(); g.autoCheckDueAt = new Date(Date.now() + 120000).toISOString(); g.updatedAt = now(); writeJson(p, g);
        logAt(root, 'external_ready', { sessionId: sid, requestId: rid });
        await injectMsg(`Внешний ответ по ${rid} готов и записан. Продолжай: проверь его, оформи разбор/депозит и закрой запрос; затем вернись к result gate (python kit/checks/tests/result_gate.py проверить / завершить). Работа не завершена, пока ворота не закрыты.`);
      }
      continue;
    }
    if (st === 'waiting_repair') {
      const tid = g.waiting?.ticketId;
      if (!tid) continue;
      const t = readJson(path.join(root, 'hub', '.state', 'repair', 'tickets', tid + '.json'), null);
      if (!t) continue;
      if (t.status === 'fixed') {
        g.status = 'active'; g.waiting = null; g.lastResumeAt = now(); g.autoCheckDueAt = new Date(Date.now() + 120000).toISOString(); g.updatedAt = now(); writeJson(p, g);
        logAt(root, 'repair_ready', { sessionId: sid, ticketId: tid, branch: t.branch || null });
        await injectMsg(`Ремонт по заявке ${tid} готов: ${t.resultSummary || 'см. заявку'}. Ветка ${t.branch || '—'}, коммит ${t.commit || '—'}. Проверь интеграцию/результат в своей задаче, затем снова выполни result gate: проверить и завершить. Работа не завершена, пока ворота не закрыты.`);
      } else if (['failed', 'needs_owner', 'closed', 'cancelled'].includes(t.status)) {
        g.status = 'waiting_user'; g.updatedAt = now(); writeJson(p, g);
        logAt(root, 'repair_not_fixed', { sessionId: sid, ticketId: tid, status: t.status });
        await injectMsg(`Ремонт по заявке ${tid} завершился статусом ${t.status}: ${t.resultSummary || 'причина не указана'}. Сообщи владельцу, что именно требуется, и жди решения; ворота остаются открытыми.`);
      }
      continue;
    }
    if (st === 'active') {
      if (running || !session) continue;
      const grace = 25000;
      if (g.lastResumeAt && Date.now() - Date.parse(g.lastResumeAt) < grace) continue;
      // При первом затишье не запускаем проверку сразу: возможно, агент задал
      // вопрос человеку. Будим его; если он ждёт человека, обязан поставить
      // waiting_user. Через 2 минуты повторного затишья запускаем проверку.
      if (!g.autoCheckDueAt) {
        g.autoCheckDueAt = new Date(Date.now() + 120000).toISOString(); writeJson(p, g);
        await injectMsg(`Работа не завершена: result gate active — проверка ещё не пройдена. Продолжай. Когда результат готов, выполни python kit/checks/tests/result_gate.py проверить и завершить --итог "...". Если ждёшь ответа/решения владельца, переведи ворота в ожидание: result_gate.py ждать-владельца --вопрос "что именно нужно". Закрыть работу без результата нельзя.`);
        continue;
      }
      if (Date.now() < Date.parse(g.autoCheckDueAt)) continue;
      // Автоматическая проверка — через тот же CLI, что использует агент.
      const r = await runPython(['проверить', '--сессия', sid], 600000, root);
      g = readJson(p, g);
      logAt(root, 'gate_auto_check', { sessionId: sid, code: r.code, status: g?.status || null });
      summary.push({ sessionId: sid, action: 'checked', code: r.code, status: g?.status || null });
      if (g?.status === 'waiting_repair') continue;
      if (g?.status === 'verified') {
        if (!running) await injectMsg(`Автоматическая проверка прошла (${g.checkCommand}). Заверши работу явно: python kit/checks/tests/result_gate.py завершить --итог "что конкретно получено". Без этого ворота остаются открытыми.`);
      } else if (g?.status === 'active') {
        const last = g.lastNotifyAt ? Date.parse(g.lastNotifyAt) : 0;
        if (Date.now() - last > 300000) await injectMsg(`Работа не завершена: result gate active, проверка не пройдена. Продолжай, пока не получишь конкретный результат и не закроешь ворота.`);
      }
      continue;
    }
    if (st === 'verified') {
      if (running) continue;
      const last = g.lastNotifyAt ? Date.parse(g.lastNotifyAt) : 0;
      if ((g.notifyCount || 0) < 20 && Date.now() - last > 300000) {
        await injectMsg(`Проверка уже пройдена, но result gate ещё не закрыт. Верни конкретный итог: python kit/checks/tests/result_gate.py завершить --итог "что получено".`);
      }
      continue;
    }
  }
  return { checked: files.length, summary };
}

export async function watch() {
  console.log(JSON.stringify({ event: 'result_gate_service_start', root: ROOT }));
  while (true) {
    try { await tick(ROOT); } catch (e) { log('tick_error', { error: String(e?.message || e) }); }
    await new Promise((r) => setTimeout(r, 4000));
  }
}

async function acquireSingleton() {
  fs.mkdirSync(STATE, { recursive: true });
  const lock = path.join(STATE, 'service.lock');
  const alive = () => { try { const old = JSON.parse(fs.readFileSync(lock, 'utf8')); if (old && Number.isInteger(old.pid) && old.pid !== process.pid) { try { process.kill(old.pid, 0); return old.pid; } catch { /* stale */ } } } catch { /* no lock */ } return null; };
  let oldPid = alive();
  while (oldPid) {
    console.log(JSON.stringify({ event: 'standby_existing_instance', pid: oldPid }));
    await new Promise((r) => setTimeout(r, 5000));
    oldPid = alive();
  }
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, startedAt: now() }) + '\n', 'utf8');
  const cleanup = () => { try { const cur = JSON.parse(fs.readFileSync(lock, 'utf8')); if (cur.pid === process.pid) fs.unlinkSync(lock); } catch { /* ignore */ } };
  process.on('exit', cleanup); process.on('SIGTERM', () => { cleanup(); process.exit(0); }); process.on('SIGINT', () => { cleanup(); process.exit(0); });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  if (process.argv.includes('--once')) tick(ROOT).then((r) => console.log(JSON.stringify(r))).catch((e) => { console.error(e); process.exitCode = 1; });
  else { acquireSingleton().then(() => watch()).catch((e) => { console.error(e); process.exitCode = 1; }); }
}
