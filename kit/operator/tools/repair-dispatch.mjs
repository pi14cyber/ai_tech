#!/usr/bin/env node
// Мост между очередью заявок ремонта и отдельной долгоживущей сессией-ремонтником.
// Его вызывает единый watcher инбокса; сам он только доставляет заявки через DSH bus.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const N = require('../../inbox/src/research/inbox-notify.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toISOString();
const STATE_REL = ['hub', '.state', 'repair'];
const readJson = (p, d = null) => { try { return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')); } catch { return d; } };
const writeJson = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); const tmp = `${p}.tmp-${process.pid}-${crypto.randomBytes(3).toString('hex')}`; fs.writeFileSync(tmp, JSON.stringify(v, null, 2) + '\n', 'utf8'); fs.renameSync(tmp, p); };

export function repairPaths(root) {
  const base = path.join(root, ...STATE_REL);
  return { base, tickets: path.join(base, 'tickets'), config: path.join(base, 'config.json'), configTemplate: path.join(base, 'repair-session.md'), journal: path.join(base, 'dispatcher.jsonl') };
}

export function repairRolePrompt(root) {
  const main = path.resolve(root);
  return [
    'Ты — дежурный ремонтник ai_tech. Ты работаешь в отдельной долгоживущей сессии и получаешь заявки от хаба.',
    'Не выполняй внешнюю проверку вместо владельца запроса и не закрывай его инбокс. Твоя зона — только заявки ремонта.',
    '',
    'Для каждой новой заявки:',
    `1. Прочитай её: python -X utf8 "${main}\\kit\\checks\\tests\\repair.py" показать <id> (всегда вызывай скрипты по абсолютному пути основной копии; AI_TECH_ROOT="${main}" при необходимости).`,
    `2. Прими: python -X utf8 "${main}\\kit\\checks\\tests\\repair.py" принять <id>.`,
    '3. Работай только в изолированном git worktree: создай его в runs/repair-worktrees/<id> на ветке repair/<id> от HEAD (git -C основной-корень worktree add -b repair/<id> runs/repair-worktrees/<id> HEAD). Не меняй общий рабочий каталог и чужие рабочие ветки, не перезапускай и не останавливай чужие службы. Если рабочая копия основной ветки грязная — это нормально, твои правки идут только в worktree.',
    '4. Изучи симптом, найди причину, внеси минимальную правку в worktree. Сначала прочитай AGENTS.md и применимые правила репозитория; не откатывай чужие изменения.',
    '5. Запусти команду проверки из заявки внутри своего worktree и убедись, что она проходит; при необходимости добавь отдельный регрессионный тест в той же ветке.',
    '6. Закоммить исправление в ветку repair/<id> (git add только свои файлы и git commit). Затем зафиксируй результат:',
    `   python -X utf8 "${main}\\kit\\checks\\tests\\repair.py" результат <id> --статус fixed --сообщение "что исправлено и почему" --ветка repair/<id> --коммит <sha> --проверка-вывод "какая проверка и код"`,
    '   Если починить нельзя без решения человека или информации — --статус needs_owner и объясни, что именно нужно. Если попытка не удалась — --статус failed и причина.',
    '7. Не сливай ветку в общий рабочий каталог автоматически: результат ремонта — проверенная ветка и коммит. После записи результата коротко сообщи итог и жди следующую заявку.',
    '',
    'Если заявок сейчас нет — просто коротко подтверди, что дежурство принято, и заверши ход; хаб разбудит тебя при новой заявке.',
  ].join('\n');
}

async function getSessions() {
  const r = await N.запросJson(`${N.ПО_УМОЛЧАНИЮ.busUrl}/sessions`, { токен: N.токенШины(), timeoutMs: 5000 });
  if (!r.ok || !r.данные?.sessions) throw new Error(r.ошибка || `sessions HTTP ${r.status}`);
  return r.данные.sessions;
}

export async function ensureRepairSession(root, log = () => {}) {
  const p = repairPaths(root);
  fs.mkdirSync(p.base, { recursive: true });
  fs.mkdirSync(p.tickets, { recursive: true });
  let cfg = readJson(p.config, {});
  let sessions = [];
  try { sessions = await getSessions(); } catch (e) { log({ event: 'sessions_error', error: String(e.message || e) }); }
  if (cfg.repairSessionId && vsessionOk(sessions, cfg.repairSessionId)) {
    if (!cfg.rolePromptVersion) {
      cfg.rolePromptVersion = 1; cfg.updatedAt = now(); writeJson(p.config, cfg);
    }
    return cfg.repairSessionId;
  }
  const made = await N.создатьСессию(N.ПО_УМОЛЧАНИЮ.busUrl, root, { token: N.токенШины() });
  if (!made.ok || !made.sessionId) throw new Error(`не удалось создать сессию-ремонтника: ${made.error || 'нет id'}`);
  cfg = { repairSessionId: made.sessionId, createdAt: now(), rolePromptVersion: 1, title: 'Служба ремонта' };
  writeJson(p.config, cfg);
  fs.writeFileSync(p.configTemplate, repairRolePrompt(root) + '\n', 'utf8');
  const sent = await N.отправитьВШину(N.ПО_УМОЛЧАНИЮ.busUrl, made.sessionId, repairRolePrompt(root), { token: N.токенШины(), timeoutMs: 10000 });
  log({ event: 'repair_session_created', sessionId: made.sessionId, promptSent: sent.ok, messageId: sent.messageId || null, error: sent.error || null });
  return made.sessionId;
}

function vsessionOk(sessions, sid) {
  const s = (sessions || []).find((x) => String(x.id) === String(sid));
  // hasAgent=false — холодная сессия; её разбудит inject, если она есть в списке.
  return Boolean(s);
}

export function ticketPrompt(ticket, root) {
  const main = path.resolve(root);
  const id = ticket.id;
  return [
    `[ремонт] Новая заявка ${id}: ${ticket.title}`,
    `Симптом: ${ticket.symptom}`,
    `Ожидаемый результат: ${ticket.expected}`,
    `Автоматическая проверка: ${ticket.verification}`,
    `Область/файлы: ${(ticket.scope || []).join(', ') || 'не указаны — определи по симптому, не выходи за минимальный необходимый набор'}`,
    ticket.evidence ? `Доказательство:\n${String(ticket.evidence).slice(0, 8000)}` : '',
    '',
    'Действуй по роли дежурного ремонтника. Сначала зафиксируй принятие заявки через CLI, работай только в изолированном worktree ветки repair/' + id + ', проверь исправление и запиши результат через CLI (--статус fixed/failed/needs_owner). Не меняй основной рабочий каталог и не трогай пайплайны других служб.',
    `Карточка заявки: ${path.join(main, 'hub', '.state', 'repair', 'tickets', id + '.json')}`,
  ].filter(Boolean).join('\n');
}

export async function dispatchOnce(root, log = () => {}, deps = {}) {
  const p = repairPaths(root);
  fs.mkdirSync(p.tickets, { recursive: true });
  let files = [];
  try { files = fs.readdirSync(p.tickets).filter((f) => /^rep_\d+\.json$/.test(f)).sort(); } catch { return { dispatched: 0 }; }
  let queued = [];
  for (const f of files) {
    const t = readJson(path.join(p.tickets, f));
    if (t && t.status === 'queued' && !t.dispatchedAt) queued.push(t);
  }
  if (!queued.length) return { dispatched: 0 };
  let sid;
  try { sid = deps.ensureSession ? await deps.ensureSession(root, log) : await ensureRepairSession(root, log); } catch (e) { log({ event: 'repair_session_error', error: String(e.message || e) }); return { dispatched: 0, error: String(e.message || e) }; }
  let dispatched = 0;
  for (const t of queued) {
    const sent = deps.send ? await deps.send(sid, ticketPrompt(t, root)) : await N.отправитьВШину(N.ПО_УМОЛЧАНИЮ.busUrl, sid, ticketPrompt(t, root), { token: N.токенШины(), timeoutMs: 10000 });
    if (!sent.ok) { log({ event: 'repair_dispatch_failed', id: t.id, sessionId: sid, error: sent.error || null }); continue; }
    t.dispatchedAt = now(); t.dispatchedTo = sid; t.dispatchMessageId = sent.messageId || null;
    t.updatedAt = now();
    t.history = Array.isArray(t.history) ? t.history : [];
    t.history.push({ at: now(), status: 'queued', note: `передана ремонтнику ${sid}` });
    writeJson(path.join(p.tickets, t.id + '.json'), t);
    fs.appendFileSync(p.journal, JSON.stringify({ at: now(), event: 'dispatched', id: t.id, sessionId: sid, messageId: sent.messageId || null }) + '\n', 'utf8');
    log({ event: 'repair_dispatched', id: t.id, sessionId: sid, messageId: sent.messageId || null });
    dispatched += 1;
  }
  return { dispatched, sessionId: sid };
}

export async function watchRepair(root, intervalMs = 3000) {
  const log = (e) => { try { fs.appendFileSync(repairPaths(root).journal, JSON.stringify({ at: now(), ...e }) + '\n', 'utf8'); } catch { /* ignore */ } };
  while (true) {
    try { await dispatchOnce(root, log); } catch (e) { log({ event: 'dispatch_error', error: String(e?.message || e) }); }
    await sleep(intervalMs);
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
if (isMain) {
  const rootArg = process.argv.slice(2).find((a) => !String(a).startsWith('--'));
  const root = path.resolve(rootArg || path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..', '..'));
  if (process.argv.includes('--once')) {
    dispatchOnce(root, (e) => console.log(JSON.stringify(e))).then((r) => console.log(JSON.stringify(r)));
  } else {
    console.log(JSON.stringify({ event: 'repair_dispatcher_start', root }));
    watchRepair(root).catch((e) => { console.error(e); process.exitCode = 1; });
  }
}
