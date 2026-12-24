import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tick } from '../tools/result-gate-service.mjs';
import { dispatchOnce } from '../tools/repair-dispatch.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..');
const PY = process.env.AI_TECH_PYTHON || 'python';
const now = () => new Date().toISOString();

function run(root, script, args) {
  const r = spawnSync(PY, ['-X', 'utf8', path.join(ROOT, 'kit', 'checks', 'tests', script), ...args], {
    cwd: root, encoding: 'utf8', timeout: 30000, env: { ...process.env, AI_TECH_ROOT: root },
  });
  return r;
}
function read(p) { return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')); }
function write(p, v) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v, null, 2) + '\n', 'utf8'); }

test('result gate: failing verification auto-creates repair ticket and blocks completion', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tech-gate-'));
  const sid = 'session-test-gate';
  let r = run(root, 'result_gate.py', ['открыть', '--сессия', sid, '--цель', 'доказать пример', '--результат', 'зелёный тест', '--проверка', 'python -c "import sys; sys.exit(1)"']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const gateFile = path.join(root, 'hub', '.state', 'result-gate', 'gates', sid + '.json');
  r = run(root, 'result_gate.py', ['завершить', '--сессия', sid, '--итог', 'готово']);
  assert.equal(r.status, 1, 'нельзя завершить до проверки');
  r = run(root, 'result_gate.py', ['проверить', '--сессия', sid]);
  assert.equal(r.status, 1);
  let gate = read(gateFile);
  assert.equal(gate.status, 'waiting_repair');
  const tfile = path.join(root, 'hub', '.state', 'repair', 'tickets', gate.waiting.ticketId + '.json');
  const ticket = read(tfile);
  assert.equal(ticket.status, 'queued');
  assert.match(ticket.title, /Проверка не прошла/);
  // Повторный вызов не плодит дубль и не разблокирует ворота.
  r = run(root, 'result_gate.py', ['проверить', '--сессия', sid]);
  assert.equal(r.status, 1);
  assert.equal(fs.readdirSync(path.dirname(tfile)).filter((x) => x.endsWith('.json')).length, 1);

  let injected = [];
  const deps = { sessions: [{ id: sid, running: false }], inject: async (id, text) => { injected.push(text); return { ok: true, messageId: 'm' }; } };
  // Симулируем результат ремонтника: ветка + коммит.
  ticket.status = 'fixed'; ticket.branch = 'repair/test'; ticket.commit = 'abc123'; ticket.resultSummary = 'исправлено'; ticket.updatedAt = now();
  write(tfile, ticket);
  let sum = await tick(root, deps);
  gate = read(gateFile);
  assert.equal(gate.status, 'active');
  assert.ok(injected.some((x) => x.includes('repair/test') && x.includes('Ремонт')));
  // После фикса проверка красивая; ворота должны прийти к verified и напомнить закрыть.
  gate.checkCommand = 'python -c "print(\'ok\')"'; gate.lastResumeAt = new Date(Date.now() - 60000).toISOString(); gate.lastNotifyAt = new Date(Date.now() - 60000).toISOString(); gate.autoCheckDueAt = new Date(Date.now() - 1000).toISOString(); write(gateFile, gate);
  injected = [];
  await tick(root, deps);
  gate = read(gateFile);
  assert.equal(gate.status, 'verified', JSON.stringify(gate.lastCheck));
  assert.ok(injected.some((x) => x.includes('завершить')));
  r = run(root, 'result_gate.py', ['завершить', '--сессия', sid, '--итог', 'тест зелёный, файл готов']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  gate = read(gateFile);
  assert.equal(gate.status, 'done');
  assert.match(gate.result.summary, /тест зелёный/);
});

test('result gate: external dependency resumes only after answer manifest is ready', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tech-gate-ext-'));
  const sid = 'session-test-ext';
  const rid = 'req_test_ext';
  let r = run(root, 'result_gate.py', ['открыть', '--сессия', sid, '--цель', 'получить ответ', '--результат', 'разобранный ответ', '--проверка', 'python -c "print(1)"', '--внешний', rid]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const gf = path.join(root, 'hub', '.state', 'result-gate', 'gates', sid + '.json');
  const injected = [];
  const deps = { sessions: [{ id: sid, running: false }], inject: async (id, text) => { injected.push(text); return { ok: true, messageId: 'm' }; } };
  await tick(root, deps);
  assert.equal(injected.length, 0, 'пока ответа нет, агент не дёргается');
  assert.equal(read(gf).status, 'waiting_external');
  const mf = path.join(root, 'hub', 'knowledge', 'research', rid, 'манифест.json');
  write(mf, { статус: 'ответ записан' });
  await tick(root, deps);
  assert.ok(injected.some((x) => x.includes(rid) && x.includes('Продолжай')));
  assert.equal(read(gf).status, 'active');
});

test('repair tickets: accepted, fixed result, duplicate protection and required verification', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tech-repair-'));
  const base = ['подать', '--заголовок', 'Сломался тест', '--симптом', 'падает с exit 1', '--ожидание', 'зелёный тест', '--проверка', 'python -m unittest'];
  let r = run(root, 'repair.py', base);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const id = (r.stdout.match(/rep_\d+/) || [])[0];
  assert.ok(id);
  r = run(root, 'repair.py', base);
  assert.equal(r.status, 0);
  const files = fs.readdirSync(path.join(root, 'hub', '.state', 'repair', 'tickets')).filter((x) => x.endsWith('.json'));
  assert.equal(files.length, 1, 'активная заявка дедуплицируется');
  r = run(root, 'repair.py', ['принять', id, '--сессия', 'session-repair']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  r = run(root, 'repair.py', ['результат', id, '--статус', 'fixed', '--сообщение', 'починил', '--ветка', 'repair/' + id, '--коммит', 'abc']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  let t = read(path.join(root, 'hub', '.state', 'repair', 'tickets', id + '.json'));
  assert.equal(t.status, 'fixed'); assert.equal(t.verification, 'python -m unittest');
  r = run(root, 'repair.py', ['закрыть', id, '--итог', 'проверено']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(read(path.join(root, 'hub', '.state', 'repair', 'tickets', id + '.json')).status, 'closed');
  // без проверки заявка не создаётся
  r = run(root, 'repair.py', ['подать', '--заголовок', 'Беда', '--симптом', 'плохо', '--ожидание', 'хорошо']);
  assert.notEqual(r.status, 0);
});
test('repair hub dispatch: new ticket goes to repair session once and carries isolation instructions', async () => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ai-tech-dispatch-')); const tdir=path.join(root,'hub','.state','repair','tickets'); fs.mkdirSync(tdir,{recursive:true});
  const t={schema:1,id:'rep_0001',title:'Тест ремонта',symptom:'падает проверка',expected:'проверка зелёная',verification:'python -c "print(1)"',evidence:'exit 1',scope:['kit/x.py'],service:'test',requestedBy:'session-test',status:'queued',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),history:[]};
  fs.writeFileSync(path.join(tdir,'rep_0001.json'),JSON.stringify(t));
  let sent=[]; const deps={ensureSession:async()=> 'session-repair-test',send:async(sid,text)=>{sent.push({sid,text});return {ok:true,messageId:'m-1'};}};
  let r=await dispatchOnce(root,()=>{},deps);
  assert.equal(r.dispatched,1); assert.equal(sent.length,1); assert.equal(sent[0].sid,'session-repair-test'); assert.match(sent[0].text,/rep_0001/); assert.match(sent[0].text,/worktree/); assert.match(sent[0].text,/repair\/rep_0001/);
  const saved=JSON.parse(fs.readFileSync(path.join(tdir,'rep_0001.json'),'utf8')); assert.ok(saved.dispatchedAt); assert.equal(saved.dispatchedTo,'session-repair-test');
r=await dispatchOnce(root,()=>{},deps); assert.equal(r.dispatched,0); assert.equal(sent.length,1,'повторно та же заявка не передаётся');
});

test('result gate: --без-автозаявки не создаёт ремонтную заявку и оставляет ворота active', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tech-gate-no-repair-'));
  try {
    const sid = 'session-test-no-repair';
    const gateFile = path.join(root, 'hub', '.state', 'result-gate', 'gates', sid + '.json');
    let r = run(root, 'result_gate.py', [
      'открыть', '--сессия', sid, '--без-автозаявки',
      '--цель', 'проверить конспект', '--результат', 'заметка проверена',
      '--проверка', 'python -c "import sys; sys.exit(1)"',
    ]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    let gate = read(gateFile);
    assert.equal(gate.autoRepair, false);
    assert.equal(gate.status, 'active');

    r = run(root, 'result_gate.py', ['проверить', '--сессия', sid]);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /автотикет отключён/);
    gate = read(gateFile);
    assert.equal(gate.status, 'active', 'провал служебной проверки не уходит в ожидание ремонта');
    assert.equal(gate.waiting, null);
    const ticketsDir = path.join(root, 'hub', '.state', 'repair', 'tickets');
    assert.equal(fs.existsSync(ticketsDir) ? fs.readdirSync(ticketsDir).filter((x) => x.endsWith('.json')).length : 0, 0, 'ложная заявка ремонтнику не создана');

    gate.checkCommand = 'python -c "import sys; sys.exit(0)"';
    write(gateFile, gate);
    r = run(root, 'result_gate.py', ['проверить', '--сессия', sid]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    r = run(root, 'result_gate.py', ['завершить', '--сессия', sid, '--итог', 'конспект готов']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(read(gateFile).status, 'done');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
