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
    let r = run(root, ['открыть', '--сессия', sid, '--приёмка', '--цель', 'сделать X', '--результат', 'X готов', '--проверка', 'python -c "import sys; sys.exit(0)"']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    let gate = read(gateFile);
    assert.equal(gate.acceptanceRequired, true);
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
    const firstJudge = gate.acceptance.judgeSessionId;
    assert.match(firstJudge, /^session-/); assert.notEqual(firstJudge, sid);
    const judgeMsg = sent.find((x) => x.kind === 'judge');
    assert.ok(judgeMsg, 'промпт передан субагенту');
    assert.match(judgeMsg.text, /Сделай X полностью, с доказательством/);
    assert.ok(judgeMsg.text.includes('Название сессии: Тестовая сессия'), 'в промте есть название сессии');
    assert.ok(judgeMsg.text.includes('Рабочий каталог (объект разработки): D:/work/project'), 'в промте есть объект разработки/каталог');
    assert.ok(judgeMsg.text.includes('Рабочая область / проект: Проект X'), 'в промте есть контекст проекта');
    assert.ok(judgeMsg.text.includes('Ответ исполнителя (заявленный итог)'), 'в промте есть ответ исполнителя');
    assert.ok(judgeMsg.text.includes('X сделан'));
    assert.ok(judgeMsg.text.includes('m3-judge/SKILL.md'), 'судья обязан прочитать стандартный навык проверки');
    assert.ok(judgeMsg.text.includes('Цель ворот (позиция автора, не критерий):'), 'цель автора помечена как заявление, а не критерий');
    assert.ok(!judgeMsg.text.includes('old-verdict-xyz'), 'служебные уведомления не подмешиваются в слова человека');
    assert.ok(judgeMsg.text.includes('accept|return|needs_owner'));
    assert.ok(judgeMsg.text.includes(`открыть --сессия ${firstJudge} `), 'судья открывает собственные ворота по своему id');
    assert.ok(!judgeMsg.text.includes(`открыть --сессия ${sid} `), 'нельзя отправлять судью закрывать чужие ворота автора');
    assert.match(judgeMsg.text, /result-gate[\\/]+acceptance[\\/]+session-acceptance-test\.[^\\/]+\.r1\.verdict\.json/);
    assert.ok(judgeMsg.text.includes('только служебный артефакт на диске'));
    assert.ok(judgeMsg.text.includes('не вставляй путь или ссылку на него в финальный ответ'));
    assert.equal(notified.length, 1, 'в TG ушло уведомление о передаче промпта судье');
    assert.equal(notified[0].kind, 'acceptance_judge');
    assert.equal(notified[0].quote, true, 'длинный промпт судьи уходит в TG в свёрнутой цитате');
    assert.equal(notified[0].fromSessionId, sid);
    assert.equal(notified[0].toSessionId, firstJudge);
    assert.equal(notified[0].prompt, judgeMsg.text, 'уведомление содержит фактически переданный промпт');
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
    r = run(root, ['открыть', '--сессия', sid, '--приёмка', '--цель', 'новая задача', '--результат', 'новый результат', '--проверка', 'python -c "import sys; sys.exit(0)"']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    gate = read(gateFile);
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
