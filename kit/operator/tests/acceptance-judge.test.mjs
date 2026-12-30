import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tick } from '../tools/result-gate-service.mjs';
import { verdictPath, validateVerdict } from '../tools/acceptance-judge.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..');
const PY = process.env.AI_TECH_PYTHON || 'python';

function run(root, args) {
  const r = spawnSync(PY, ['-X', 'utf8', path.join(ROOT, 'kit', 'checks', 'tests', 'result_gate.py'), ...args], {
    cwd: root, encoding: 'utf8', timeout: 30000, env: { ...process.env, AI_TECH_ROOT: root },
  });
  return r;
}
const read = (p) => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
const write = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v, null, 2) + '\n', 'utf8'); };

test('acceptance verdict validation rejects empty or unsubstantiated verdicts', () => {
  assert.ok(validateVerdict(null).length > 0);
  assert.ok(validateVerdict({ verdict: 'accept', summary: 'ok', requirements: [] }).length > 0);
  assert.ok(validateVerdict({ verdict: 'return', summary: 'x', requirements: [{ requirement: 'Q', status: 'missing', evidence: '' }] }).length > 0);
  assert.deepEqual(validateVerdict({ verdict: 'accept', summary: 'всё проверено', requirements: [{ requirement: 'Q', status: 'met', evidence: 'file:12' }] }), []);
});

test('finished result goes to independent judge: accept closes, return reopens and requires a fresh round', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tech-acceptance-'));
  try {
    const sid = 'session-acceptance-test';
    const gateFile = path.join(root, 'hub', '.state', 'result-gate', 'gates', sid + '.json');
    let r = run(root, ['открыть', '--сессия', sid, '--цель', 'сделать X', '--результат', 'X готов', '--проверка', 'python -c "import sys; sys.exit(0)"']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    let gate = read(gateFile);
    assert.equal(gate.acceptanceRequired, false, 'без сообщений человека в тестовой сессии приёмка не включается');
    gate.acceptanceRequired = true;
    gate.originalUserMessages = [{ at: Date.now(), text: 'Сделай X полностью, с доказательством' }];
    write(gateFile, gate);

    r = run(root, ['проверить', '--сессия', sid]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    r = run(root, ['завершить', '--сессия', sid, '--итог', 'X сделан']);
    assert.equal(r.status, 2, 'завершить не закрывает ворота без приёмки');
    gate = read(gateFile);
    assert.equal(gate.status, 'waiting_acceptance');
    assert.equal(gate.acceptance.status, 'pending');
    assert.equal(gate.pendingResult.summary, 'X сделан');

    gate.originalUserMessages = [{ at: Date.now(), text: 'Сделай X полностью, с доказательством' }, { at: Date.now(), text: 'Независимый судья принял результат: old-verdict-xyz' }];
    gate.pendingResult = gate.pendingResult || { summary: 'X сделан' }; write(gateFile, gate);
    const sent = [];
    const notified = [];
    let created = 0;
    const deps = {
      sessions: [{ id: sid, running: false, title: 'Тестовая сессия', cwd: 'D:/work/project', workspaceTitle: 'Проект X' }],
      inject: async (id, text) => { sent.push({ id, text, kind: 'owner' }); return { ok: true, messageId: 'm-' + sent.length }; },
      startJudgeSubagent: async (spec) => { created += 1; assert.equal(spec.parentSessionId, sid); assert.equal(spec.childId, spec.childId ? spec.childId : ''); assert.match(spec.childId, /^session-/); assert.notEqual(spec.childId, sid); sent.push({ id: spec.childId, text: spec.prompt, kind: 'judge', ...spec }); return { ok: true, childId: spec.childId, messageId: 'j-' + created }; },
      notifyTransfer: async (input) => { notified.push(input); return { ok: true, noticeMessageIds: [notified.length] }; },
    };
    await tick(root, deps);
    gate = read(gateFile);
    assert.equal(created, 1, 'создан субагент-судья, а не top-level сессия');
    assert.equal(gate.acceptance.status, 'judging');
    const cancelDuringJudge = run(root, ['отменить', '--сессия', sid, '--причина', 'новая заявка во время активного судьи']);
    assert.notEqual(cancelDuringJudge.status, 0, 'отмена ворот во время активного судьи должна быть отклонена');
    assert.match(cancelDuringJudge.stderr, /ждут вердикт независимого судьи/);
    assert.equal(read(gateFile).status, 'waiting_acceptance');
    assert.equal(read(gateFile).acceptance.status, 'judging');
    const firstJudge = gate.acceptance.judgeSessionId;
    assert.match(firstJudge, /^session-/); assert.notEqual(firstJudge, sid);
    const judgeMsg = sent.find((x) => x.kind === 'judge');
    assert.ok(judgeMsg, 'промпт передан субагенту');
    assert.match(judgeMsg.text, /Сделай X полностью, с доказательством/);
    assert.ok(!judgeMsg.text.includes('Название сессии: Тестовая сессия'), 'название сессии не передаётся судье');
    assert.ok(judgeMsg.text.includes('Каталог только для чтения артефактов: D:/work/project'), 'для чтения доказательств нужен только каталог');
    assert.ok(!judgeMsg.text.includes('Рабочая область / проект: Проект X'), 'контекст проекта не должен попадать судье');
    assert.ok(judgeMsg.text.includes('Замороженный результат — объект проверки'), 'в промте есть замороженный результат');
    assert.ok(judgeMsg.text.includes('X сделан'));
    assert.ok(judgeMsg.text.includes('m3-judge/SKILL.md'), 'судья обязан прочитать стандартный навык проверки');
    assert.ok(judgeMsg.text.includes('Цель ворот (позиция автора, не критерий):'), 'цель автора помечена как заявление, а не критерий');
    assert.ok(!judgeMsg.text.includes('old-verdict-xyz'), 'служебные уведомления не подмешиваются в слова человека');
    assert.ok(judgeMsg.text.includes('accept|return|needs_owner'));
    assert.ok(judgeMsg.text.includes('judge_verdict(verdict, summary, requirements)'), 'судье указан специальный инструмент вердикта');
    assert.ok(judgeMsg.text.includes('ТОЛЬКО специальным инструментом judge_verdict'), 'общая запись судье запрещена, вердикт — только через специальный инструмент');
    assert.ok(judgeMsg.text.includes('в workspace-write песочнице'), 'судья знает свой режим песочницы');
    assert.ok(!judgeMsg.text.includes('Создай JSON-файл вердикта'), 'судья больше не получает противоречивое указание создавать файл общим write');
    assert.ok(!judgeMsg.text.includes('result_gate.py'), 'судья больше не получает команд открывать/закрывать ворота');
    assert.ok(!judgeMsg.text.includes('открыть --сессия'), 'судья не запускает собственных ворот');
    assert.ok(judgeMsg.text.includes('только оценивающий субагент'), 'роль судьи ограничена оценкой');
    assert.ok(judgeMsg.text.includes('не запускай команды'), 'запуск команд судье запрещён контрактом');
    for (const registry of ['agent-laws.md', 'laws.json', 'standards.json', 'principles.md', 'practices/registry.json', 'RESULT-GATE.md']) assert.ok(judgeMsg.text.includes(registry), 'судье передана ссылка на реестр ' + registry);
    assert.ok(judgeMsg.text.includes('L-14'), 'в списке законов есть новый L-14');
    assert.ok(!judgeMsg.text.includes('{{'), 'в промпте не осталось незаполненных placeholder');
    assert.ok(judgeMsg.text.length < 5500, 'промпт судьи сокращён, детали читаются из реестров');
    assert.ok(judgeMsg.text.includes('submissionHash:'), 'в пакете есть submissionHash');
    assert.ok(judgeMsg.text.includes('rubricHash:'), 'в пакете есть rubricHash');
    assert.match(judgeMsg.text, /result-gate[\\/]+acceptance[\\/]+session-acceptance-test\.[^\\/]+\.r1\.verdict\.json/);
    assert.ok(judgeMsg.text.includes('только служебный артефакт на диске'));
    assert.ok(judgeMsg.text.includes('не вставляй путь или ссылку на него в финальный ответ'));
    assert.equal(notified.length, 0, 'промпт судьи больше не отправляется в Telegram');
    assert.equal(gate.acceptance.submissionHash.length, 64);
    assert.equal(gate.acceptance.rubricHash.length, 64);
    assert.equal(gate.acceptance.maxRounds, 3);
    await tick(root, deps);
    assert.equal(sent.filter((x) => x.kind === 'judge').length, 1, 'ожидание судьи не спамит повторной отправкой');

    const bad = { verdict: 'return', summary: 'Не выполнен пункт X', requirements: [{ requirement: 'Сделать X', status: 'missing', evidence: 'нет файла X' }] };
    const firstVerdict = verdictPath(root, sid, gate);
    write(firstVerdict, bad);
    await tick(root, deps);
    gate = read(gateFile);
    assert.equal(gate.status, 'active', 'return возвращает ворота в работу');
    assert.equal(gate.acceptance.status, 'returned');
    assert.ok(sent.some((x) => x.kind === 'owner' && /вернул результат/.test(x.text)));
    assert.ok(fs.existsSync(firstVerdict), 'вердикт раунда сохранён как артефакт');

    r = run(root, ['проверить', '--сессия', sid]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    r = run(root, ['завершить', '--сессия', sid, '--итог', 'X исправлен']);
    assert.equal(r.status, 2);
    gate = read(gateFile);
    assert.equal(gate.status, 'waiting_acceptance');
    assert.equal(gate.acceptance.round, 2);
    const secondVerdict = verdictPath(root, sid, gate);
    assert.notEqual(secondVerdict, firstVerdict, 'новый раунд имеет собственный путь вердикта');
    await tick(root, deps);
    gate = read(gateFile);
    assert.equal(created, 2, 'для нового раунда создан новый субагент-судья');
    assert.notEqual(gate.acceptance.judgeSessionId, firstJudge, 'у нового раунда новый id субагента');

    const good = { verdict: 'accept', summary: 'Пункт X выполнен', requirements: [{ requirement: 'Сделать X', status: 'met', evidence: 'файл X, строка 1' }] };
    write(secondVerdict, good);
    await tick(root, deps);
    gate = read(gateFile);
    assert.equal(gate.status, 'done');
    assert.equal(gate.result.summary, 'X исправлен');
    assert.equal(gate.result.acceptance.verdict, 'accept');
    assert.ok(sent.some((x) => x.kind === 'owner' && /Независимый судья принял результат/.test(x.text)));

    const acceptedVerdict = verdictPath(root, sid, gate);
    r = run(root, ['открыть', '--сессия', sid, '--цель', 'новая задача', '--результат', 'новый результат', '--проверка', 'python -c "import sys; sys.exit(0)"']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    gate = read(gateFile);
    gate.acceptanceRequired = true; gate.originalUserMessages = [{ at: Date.now(), text: 'Сделай новую задачу' }]; write(gateFile, gate);
    const newVerdict = verdictPath(root, sid, gate);
    assert.notEqual(newVerdict, acceptedVerdict, 'старый accept не может закрыть новые ворота');
    assert.ok(fs.existsSync(acceptedVerdict));
    r = run(root, ['проверить', '--сессия', sid]); assert.equal(r.status, 0, r.stdout + r.stderr);
    r = run(root, ['завершить', '--сессия', sid, '--итог', 'новый результат готов']); assert.equal(r.status, 2);
    await tick(root, deps);
    gate = read(gateFile);
    assert.equal(gate.status, 'waiting_acceptance', 'старый accept не закрывает новую задачу');
    assert.equal(gate.acceptance.status, 'judging');
    assert.equal(created, 3, 'на новую задачу создан ещё один субагент-судья');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

async function acceptanceFixture(root, sid, words, checkCommand = "python -c \"print('ok')\"") {
  let r = run(root, ['открыть', '--сессия', sid, '--цель', 'сделать Y', '--результат', 'Y готов', '--проверка', checkCommand]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const gateFile = path.join(root, 'hub', '.state', 'result-gate', 'gates', sid + '.json');
  let gate = read(gateFile);
  gate.acceptanceRequired = true;
  gate.originalUserMessages = [{ at: 1, text: words }];
  write(gateFile, gate);
  r = run(root, ['проверить', '--сессия', sid]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return { gateFile, gate };
}

function acceptanceDeps(sid, opts = {}) {
  const state = { created: [], injected: [], sessions: [{ id: sid, running: false, title: 'T', cwd: 'D:/work/project', workspaceTitle: 'P' }] };
  if (opts.running) state.sessions[0].running = true;
  state.deps = {
    sessions: state.sessions,
    inject: async (id, text, options = {}) => { state.injected.push({ id, text, options }); return { ok: true, messageId: 'm-' + state.injected.length }; },
    startJudgeSubagent: async (spec) => { state.created.push(spec.childId); return { ok: true, childId: spec.childId, messageId: 'j-' + state.created.length }; },
    notifyTransfer: async () => { throw new Error('acceptance judge must not send prompt-transfer notices'); },
  };
  return state;
}

const missingVerdict = (text = 'Не выполнен Y') => ({ verdict: 'return', summary: text, requirements: [{ requirement: 'Сделать Y', status: 'missing', evidence: 'результат не изменён' }] });
const acceptVerdict = { verdict: 'accept', summary: 'Y выполнен', requirements: [{ requirement: 'Сделать Y', status: 'met', evidence: 'файл Y, строка 1' }] };
function markReturned(gateFile) { const g = read(gateFile); g.acceptance.status = 'returned'; write(gateFile, g); return g; }

test('acceptance v2: no progress after return escalates to human without a new judge', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tech-ac-v2-'));
  try {
    const sid = 'session-ac-v2-noprogress';
    const { gateFile, gate } = await acceptanceFixture(root, sid, 'Сделай Y полностью');
    const state = acceptanceDeps(sid);
    let r = run(root, ['завершить', '--сессия', sid, '--итог', 'Y готов']);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    let g = read(gateFile);
    assert.equal(g.acceptance.version, 2); assert.equal(g.acceptance.round, 1); assert.equal(g.acceptance.maxRounds, 3); assert.equal(g.acceptance.submissionHash.length, 64);
    await tick(root, state.deps);
    assert.equal(state.created.length, 1);
    g = read(gateFile);
    write(verdictPath(root, sid, g), missingVerdict());
    await tick(root, state.deps);
    g = read(gateFile); assert.equal(g.status, 'active'); assert.equal(g.acceptance.status, 'returned');
    assert.ok(state.injected.some((x) => /вернул результат/.test(x.text)));
    r = run(root, ['проверить', '--сессия', sid]); assert.equal(r.status, 0, r.stdout + r.stderr);
    // Тот же итог и те же доказательства = тот же submissionHash. Новый судья не нужен.
    r = run(root, ['завершить', '--сессия', sid, '--итог', 'Y готов']);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /не изменился|submissionHash/i);
    g = read(gateFile);
    assert.equal(g.status, 'waiting_user');
    assert.equal(g.acceptance.status, 'escalated'); assert.equal(g.acceptance.escalationReason, 'no_progress'); assert.equal(g.acceptance.round, 1);
    await tick(root, state.deps);
    assert.equal(state.created.length, 1, 'повторный запуск судьи за тот же снимок запрещён');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('acceptance v2: max 3 rounds then waiting_user; accept is terminal and notice is not duplicated', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tech-ac-max-'));
  try {
    const sid = 'session-ac-v2-max';
    const { gateFile } = await acceptanceFixture(root, sid, 'Сделай Y полностью');
    const state = acceptanceDeps(sid);
    let r = run(root, ['завершить', '--сессия', sid, '--итог', 'Y v1']); assert.equal(r.status, 2, r.stdout + r.stderr);
    for (let round = 1; round <= 3; round += 1) {
      let g = read(gateFile);
      assert.equal(g.acceptance.round, round, 'round ' + round);
      await tick(root, state.deps);
      assert.equal(state.created.length, round, 'one judge for round ' + round);
      g = read(gateFile);
      write(verdictPath(root, sid, g), missingVerdict('Не выполнен Y, раунд ' + round));
      await tick(root, state.deps);
      g = read(gateFile); assert.equal(g.status, 'active');
      r = run(root, ['проверить', '--сессия', sid]); assert.equal(r.status, 0, r.stdout + r.stderr);
      r = run(root, ['завершить', '--сессия', sid, '--итог', 'Y v' + (round + 1)]);
      if (round < 3) assert.equal(r.status, 2, r.stdout + r.stderr);
      else {
        assert.equal(r.status, 1, r.stdout + r.stderr);
        assert.match(r.stdout, /лимит раундов/i);
      }
    }
    let g = read(gateFile);
    assert.equal(g.status, 'waiting_user'); assert.equal(g.acceptance.status, 'escalated'); assert.equal(g.acceptance.escalationReason, 'max_rounds'); assert.equal(g.acceptance.round, 3);
    await tick(root, state.deps); assert.equal(state.created.length, 3, 'после лимита судья больше не запускается');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('acceptance v2: verdict notice waits while session is running and is delivered once after idle', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tech-ac-running-'));
  try {
    const sid = 'session-ac-v2-running';
    const { gateFile } = await acceptanceFixture(root, sid, 'Сделай Y полностью');
    const state = acceptanceDeps(sid, { running: true });
    let r = run(root, ['завершить', '--сессия', sid, '--итог', 'Y running']);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    await tick(root, state.deps); assert.equal(state.created.length, 1);
    let g = read(gateFile);
    write(verdictPath(root, sid, g), acceptVerdict);
    await tick(root, state.deps);
    g = read(gateFile);
    assert.equal(g.status, 'done'); assert.equal(g.acceptance.verdictId.length, 16); assert.equal(g.acceptanceOutbox.length, 1); assert.equal(g.acceptanceOutbox[0].status, 'pending');
    assert.equal(state.injected.filter((x) => /Независимый судья принял/.test(x.text)).length, 0, 'running-сессия не получает очередь устаревшего уведомления');
    await tick(root, state.deps);
    assert.equal(state.injected.filter((x) => /Независимый судья принял/.test(x.text)).length, 0, 'пока ход идёт, уведомление не доставляется');
    state.sessions[0].running = false;
    await tick(root, state.deps);
    assert.equal(state.injected.filter((x) => /Независимый судья принял/.test(x.text)).length, 1);
    const acceptedNotice = state.injected.find((x) => /Независимый судья принял/.test(x.text));
    assert.equal(acceptedNotice.options.source.kind, 'plugin:result-gate-service');
    assert.equal(acceptedNotice.options.source.form, 'result_gate_acceptance');
    g = read(gateFile); assert.equal(g.acceptanceOutbox[0].status, 'delivered'); assert.equal(g.acceptanceOutbox[0].attempts, 1);
    await tick(root, state.deps);
    assert.equal(state.injected.filter((x) => /Независимый судья принял/.test(x.text)).length, 1, 'уведомление о принятии доставлено ровно один раз');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('acceptance v2: declared artifact hash changes submissionHash and forces a new round', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tech-ac-artifact-'));
  try {
    const sid = 'session-ac-v2-artifact';
    const gateFile = path.join(root, 'hub', '.state', 'result-gate', 'gates', sid + '.json');
    const artifact = path.join(root, 'result.txt');
    fs.writeFileSync(artifact, 'artifact bytes v1', 'utf8');
    let r = run(root, ['открыть', '--сессия', sid, '--цель', 'сделать файл', '--результат', 'файл готов', '--проверка', 'python -c "print(1)"']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    let g = read(gateFile); g.acceptanceRequired = true; g.originalUserMessages = [{ at: 1, text: 'Сделай файл полностью' }]; write(gateFile, g);
    r = run(root, ['проверить', '--сессия', sid]); assert.equal(r.status, 0, r.stdout + r.stderr);
    r = run(root, ['завершить', '--сессия', sid, '--итог', 'файл готов', '--артефакт', 'result.txt']);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    g = read(gateFile);
    const first = g.acceptance.submissionHash;
    assert.equal(g.pendingResult.artifacts[0].sha256.length, 64);
    assert.equal(g.acceptance.round, 1);
    g.status = 'verified'; g.acceptance.status = 'returned'; write(gateFile, g);
    fs.writeFileSync(artifact, 'artifact bytes v2', 'utf8');
    r = run(root, ['завершить', '--сессия', sid, '--итог', 'файл готов', '--артефакт', 'result.txt']);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    g = read(gateFile);
    assert.equal(g.acceptance.round, 2);
    assert.notEqual(g.acceptance.submissionHash, first, 'изменение байтов артефакта меняет submissionHash');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('acceptance v2: dispatchId+lease written before sending; expired lease retries same judge once then escalates', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tech-ac-lease-'));
  try {
    const sid = 'session-ac-v2-lease';
    const { gateFile } = await acceptanceFixture(root, sid, 'Сделай Y полностью');
    const state = acceptanceDeps(sid);
    let pre = null;
    const start = state.deps.startJudgeSubagent;
    state.deps.startJudgeSubagent = async (spec) => { const gg = read(gateFile); pre = { status: gg.acceptance.status, dispatchId: gg.acceptance.dispatchId, judgeSessionId: gg.acceptance.judgeSessionId, lease: gg.acceptance.dispatchLeaseUntil }; return start(spec); };
    let r = run(root, ['завершить', '--сессия', sid, '--итог', 'Y lease']); assert.equal(r.status, 2, r.stdout + r.stderr);
    await tick(root, state.deps);
    assert.equal(pre.status, 'dispatching', 'dispatchId/lease уже на диске ДО вызова startJudgeSubagent');
    assert.equal(pre.dispatchId.length, 36); assert.equal(pre.judgeSessionId, state.created[0]); assert.ok(Date.parse(pre.lease) > Date.now());
    let g = read(gateFile); const did = g.acceptance.dispatchId; assert.equal(g.acceptance.status, 'judging'); assert.equal(g.acceptance.dispatchAttempts, 1);
    await tick(root, state.deps);
    assert.equal(state.created.length, 1, 'живой lease не допускает второго судью');
    // Рестарт сервиса: состояние judging с истёкшим lease и без вердикта — один повтор тем же dispatchId/judgeSessionId.
    g.acceptance.dispatchLeaseUntil = new Date(Date.now() - 1000).toISOString(); write(gateFile, g);
    await tick(root, state.deps);
    assert.equal(state.created.length, 2); assert.equal(state.created[1], state.created[0], 'повтор использует того же субагента');
    g = read(gateFile); assert.equal(g.acceptance.dispatchId, did); assert.equal(g.acceptance.dispatchAttempts, 2); assert.equal(g.acceptance.status, 'judging');
    // Второе истечение lease: лимит попыток исчерпан → waiting_user, третьего запуска нет.
    g.acceptance.dispatchLeaseUntil = new Date(Date.now() - 1000).toISOString(); write(gateFile, g);
    await tick(root, state.deps);
    assert.equal(state.created.length, 2, 'после истечения lease разрешён ровно один повтор');
    g = read(gateFile); assert.equal(g.status, 'waiting_user'); assert.equal(g.acceptance.status, 'escalated'); assert.equal(g.acceptance.escalationReason, 'dispatch_lease_exhausted');
    const journal = fs.readFileSync(path.join(root, 'hub', '.state', 'result-gate', 'journal.jsonl'), 'utf8');
    assert.match(journal, /gate_acceptance_dispatch_prepared/); assert.ok(journal.includes(did)); assert.match(journal, /gate_acceptance_dispatch_lease_exhausted/);
    await tick(root, state.deps); assert.equal(state.created.length, 2, 'бесконечных повторов нет');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('acceptance v2: expired lease of a still-running judge is extended without a duplicate attempt', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tech-ac-lease-running-'));
  try {
    const sid = 'session-ac-v2-lease-running';
    const { gateFile } = await acceptanceFixture(root, sid, 'Сделай Y полностью');
    const state = acceptanceDeps(sid);
    let r = run(root, ['завершить', '--сессия', sid, '--итог', 'Y long judge']); assert.equal(r.status, 2, r.stdout + r.stderr);
    await tick(root, state.deps); let g = read(gateFile); const judgeId = g.acceptance.judgeSessionId; assert.equal(g.acceptance.dispatchAttempts, 1);
    state.deps.sessions.push({ id: judgeId, running: true });
    g.acceptance.dispatchLeaseUntil = new Date(Date.now() - 1000).toISOString(); write(gateFile, g);
    await tick(root, state.deps); g = read(gateFile);
    assert.equal(state.created.length, 1, 'живой судья не запускается вторым экземпляром');
    assert.equal(g.acceptance.dispatchAttempts, 1, 'продление lease не тратит попытку');
    assert.equal(g.acceptance.status, 'judging');
    assert.ok(Date.parse(g.acceptance.dispatchLeaseUntil) > Date.now(), 'lease продлён');
    const journal = fs.readFileSync(path.join(root, 'hub', '.state', 'result-gate', 'journal.jsonl'), 'utf8');
    assert.match(journal, /gate_acceptance_dispatch_lease_extended/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('acceptance v2: RESULT_GATE_ACCEPTANCE_V2=0 selects legacy dispatch branch without dispatchId/lease', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tech-ac-flag-'));
  try {
    const sid = 'session-ac-v2-flag';
    const { gateFile } = await acceptanceFixture(root, sid, 'Сделай Y полностью');
    const state = acceptanceDeps(sid);
    let r = run(root, ['завершить', '--сессия', sid, '--итог', 'Y flag']); assert.equal(r.status, 2, r.stdout + r.stderr);
    const oldFlag = process.env.RESULT_GATE_ACCEPTANCE_V2;
    process.env.RESULT_GATE_ACCEPTANCE_V2 = '0';
    try { await tick(root, state.deps); } finally { if (oldFlag === undefined) delete process.env.RESULT_GATE_ACCEPTANCE_V2; else process.env.RESULT_GATE_ACCEPTANCE_V2 = oldFlag; }
    let g = read(gateFile);
    assert.equal(state.created.length, 1); assert.equal(g.acceptance.status, 'judging');
    assert.equal(g.acceptance.dispatchId, undefined, 'legacy-ветка не использует v2 dispatchId');
    const journal = fs.readFileSync(path.join(root, 'hub', '.state', 'result-gate', 'journal.jsonl'), 'utf8');
    assert.match(journal, /"event":"gate_acceptance_judge_dispatched"[^\n]*"v2":false/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('acceptance v2: duplicate dispatch with same submissionHash raises alert', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tech-ac-dupalert-'));
  try {
    const sid = 'session-ac-v2-dupalert';
    const { gateFile } = await acceptanceFixture(root, sid, 'Сделай Y полностью');
    const state = acceptanceDeps(sid);
    let r = run(root, ['завершить', '--сессия', sid, '--итог', 'Y dupalert']); assert.equal(r.status, 2, r.stdout + r.stderr);
    await tick(root, state.deps);
    let g = read(gateFile);
    g.acceptance.dispatchId = 'wrong-second-dispatch-id'; g.acceptance.dispatchLeaseUntil = new Date(Date.now() - 1000).toISOString(); write(gateFile, g);
    await tick(root, state.deps);
    assert.equal(state.created.length, 2);
    assert.match(fs.readFileSync(path.join(root, 'hub', '.state', 'result-gate', 'journal.jsonl'), 'utf8'), /gate_acceptance_duplicate_dispatch_alert/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('acceptance v2: notice failure retries with the same idempotencyKey and is delivered after bus recovers', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tech-ac-notice-once-'));
  try {
    const sid = 'session-ac-v2-notice-once';
    const { gateFile } = await acceptanceFixture(root, sid, 'Сделай Y полностью');
    const state = acceptanceDeps(sid);
    let r = run(root, ['завершить', '--сессия', sid, '--итог', 'Y notice']); assert.equal(r.status, 2, r.stdout + r.stderr);
    await tick(root, state.deps);
    let g = read(gateFile); write(verdictPath(root, sid, g), acceptVerdict);
    let calls = 0; const keys = []; let during = null;
    state.deps.inject = async (id, text, options = {}) => {
      calls += 1; keys.push(options.idempotencyKey);
      const cur = read(gateFile); during = { status: cur.acceptanceOutbox[0].status, attempts: cur.acceptanceOutbox[0].attempts };
      if (calls === 1) return { ok: false, error: 'timeout' };
      return { ok: true, messageId: 'delivered-once' };
    };
    await tick(root, state.deps);
    assert.deepEqual(during, { status: 'sending', attempts: 1 }, 'claim и idempotencyKey записаны до вызова транспорта');
    g = read(gateFile); assert.equal(g.status, 'done'); assert.equal(g.acceptanceOutbox[0].status, 'pending'); assert.equal(g.acceptanceOutbox[0].attempts, 1);
    await tick(root, state.deps);
    g = read(gateFile); assert.equal(g.acceptanceOutbox[0].status, 'delivered'); assert.equal(g.acceptanceOutbox[0].notificationId, 'delivered-once'); assert.equal(g.acceptanceOutbox[0].attempts, 2);
    assert.equal(calls, 2); assert.ok(keys[0]); assert.equal(keys[1], keys[0], 'повтор использует тот же idempotencyKey для дедупликации на шине');
    await tick(root, state.deps); assert.equal(calls, 2, 'после подтверждения доставки повтора нет');
    const journal = fs.readFileSync(path.join(root, 'hub', '.state', 'result-gate', 'journal.jsonl'), 'utf8');
    assert.match(journal, /gate_acceptance_notice_claimed/); assert.match(journal, /gate_acceptance_notice_delivered/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('acceptance v2: two failed dispatch attempts exhaust the budget and escalate without infinite retry', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tech-ac-dispatchfail-'));
  try {
    const sid = 'session-ac-v2-dispatchfail';
    const { gateFile } = await acceptanceFixture(root, sid, 'Сделай Y полностью');
    const state = acceptanceDeps(sid); let calls = 0;
    state.deps.startJudgeSubagent = async () => { calls += 1; return { ok: false, error: 'dispatch boom' }; };
    let r = run(root, ['завершить', '--сессия', sid, '--итог', 'Y dispatchfail']); assert.equal(r.status, 2, r.stdout + r.stderr);
    await tick(root, state.deps); let g = read(gateFile); assert.equal(g.acceptance.dispatchAttempts, 1); assert.equal(g.acceptance.status, 'dispatch_retry'); assert.equal(calls, 1);
    await tick(root, state.deps); g = read(gateFile); assert.equal(g.acceptance.dispatchAttempts, 2); assert.equal(g.acceptance.status, 'dispatch_retry'); assert.equal(calls, 2);
    await tick(root, state.deps); g = read(gateFile); assert.equal(g.status, 'waiting_user'); assert.equal(g.acceptance.status, 'escalated'); assert.equal(g.acceptance.escalationReason, 'dispatch_failed'); assert.equal(calls, 2, 'третьего dispatch нет');
    assert.match(fs.readFileSync(path.join(root, 'hub', '.state', 'result-gate', 'journal.jsonl'), 'utf8'), /waiting_user_reason/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
test('acceptance v2: pending return notice survives next round in top-level outbox and is delivered once', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tech-ac-outbox-'));
  try {
    const sid = 'session-ac-v2-outbox';
    const { gateFile } = await acceptanceFixture(root, sid, 'Сделай Y полностью');
    const state = acceptanceDeps(sid, { running: true });
    let r = run(root, ['завершить', '--сессия', sid, '--итог', 'Y round1']); assert.equal(r.status, 2, r.stdout + r.stderr);
    await tick(root, state.deps);
    let g = read(gateFile); write(verdictPath(root, sid, g), missingVerdict());
    await tick(root, state.deps);
    g = read(gateFile);
    assert.equal(g.status, 'active'); assert.equal(g.acceptanceOutbox.length, 1); assert.equal(g.acceptanceOutbox[0].status, 'pending'); assert.match(g.acceptanceOutbox[0].text, /вернул результат/);
    // Новый раунд до освобождения сессии не должен затирать ожидающее уведомление.
    r = run(root, ['проверить', '--сессия', sid]); assert.equal(r.status, 0, r.stdout + r.stderr);
    r = run(root, ['завершить', '--сессия', sid, '--итог', 'Y round2 changed']); assert.equal(r.status, 2, r.stdout + r.stderr);
    await tick(root, state.deps);
    g = read(gateFile);
    assert.equal(g.acceptance.round, 2); assert.equal(g.acceptanceOutbox.length, 1); assert.equal(g.acceptanceOutbox[0].status, 'pending');
    assert.equal(state.created.length, 2, 'outbox не блокирует dispatch следующего раунда');
    assert.equal(state.injected.filter((x) => /вернул результат/.test(x.text)).length, 0, 'running-сессия не получает очередь');
    state.sessions[0].running = false;
    await tick(root, state.deps);
    g = read(gateFile); assert.equal(g.acceptanceOutbox[0].status, 'delivered');
    assert.equal(state.injected.filter((x) => /вернул результат/.test(x.text)).length, 1);
    await tick(root, state.deps);
    assert.equal(state.injected.filter((x) => /вернул результат/.test(x.text)).length, 1, 'outbox доставляет один раз');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('acceptance v2: terminal accept supersedes previous pending return notices and delivers only the accept notice', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tech-ac-supersede-'));
  try {
    const sid = 'session-ac-v2-supersede';
    const { gateFile } = await acceptanceFixture(root, sid, 'Сделай Y полностью');
    const state = acceptanceDeps(sid, { running: true });
    let r = run(root, ['завершить', '--сессия', sid, '--итог', 'Y v1']); assert.equal(r.status, 2, r.stdout + r.stderr);
    await tick(root, state.deps);
    let g = read(gateFile); write(verdictPath(root, sid, g), missingVerdict());
    await tick(root, state.deps);
    g = read(gateFile); const oldNotice = g.acceptanceOutbox[0]; assert.equal(oldNotice.status, 'pending');
    r = run(root, ['проверить', '--сессия', sid]); assert.equal(r.status, 0, r.stdout + r.stderr);
    r = run(root, ['завершить', '--сессия', sid, '--итог', 'Y v2 changed']); assert.equal(r.status, 2, r.stdout + r.stderr);
    await tick(root, state.deps);
    g = read(gateFile); assert.equal(g.acceptance.round, 2); assert.equal(g.acceptanceOutbox.filter((x) => x.status === 'pending').length, 1, 'pending return сохранён до accept');
    write(verdictPath(root, sid, g), acceptVerdict);
    await tick(root, state.deps);
    g = read(gateFile); assert.equal(g.status, 'done');
    assert.equal(g.acceptanceOutbox.find((x) => x.verdictId === oldNotice.verdictId).status, 'superseded_by_accept');
    assert.equal(g.acceptanceOutbox.find((x) => x.verdict === 'accept').status, 'pending');
    assert.equal(state.injected.filter((x) => /вернул результат/.test(x.text)).length, 0, 'устаревший возврат после accept не доставляется');
    state.sessions[0].running = false;
    await tick(root, state.deps);
    assert.equal(state.injected.filter((x) => /Независимый судья принял/.test(x.text)).length, 1);
    assert.equal(state.injected.filter((x) => /вернул результат/.test(x.text)).length, 0);
    await tick(root, state.deps);
    assert.equal(state.injected.filter((x) => /Независимый судья принял/.test(x.text)).length, 1, 'accept notice один раз');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
