#!/usr/bin/env node
/**
 * Isolated, multi-turn voice-operator evaluation.
 *
 * Requires a prepared sandbox root (its own DSH_HOME/profile/workspace) and
 * never imports or mutates the live desktop profile. Each model gets a fresh
 * operator state directory and a fresh DSH session inside that sandbox.
 *
 * Usage:
 *   node voice-dialogue-eval.mjs --root=<sandbox-run> --models=a,b --out=<file>
 * Optional: --from=<index> --to=<index> --hang-ms=<debug cutoff>
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const FLAGS = Object.fromEntries(process.argv.slice(2).map((arg) => {
  const i = arg.indexOf('=');
  return i > 0 ? [arg.slice(2, i), arg.slice(i + 1)] : [arg.slice(2), true];
}));
const root = path.resolve(String(FLAGS.root || ''));
if (!FLAGS.root || !fs.existsSync(root)) throw new Error('--root=<prepared sandbox run> is required');
const home = path.join(root, 'home');
const workspace = path.join(root, 'workspace');
const outFile = path.resolve(String(FLAGS.out || path.join(root, 'dialogue-results.jsonl')));
const diagnosticsLog = path.join(root, 'runner.log');
const dshExe = process.env.DSH_NODE_EXECUTABLE;
const dshCli = path.join(process.env.DSH_INSTALL_DIR || '', 'lib', 'bin.js');
if (!dshExe || !process.env.DSH_INSTALL_DIR) throw new Error('DSH_NODE_EXECUTABLE and DSH_INSTALL_DIR are required');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (message) => {
  const line = `${new Date().toISOString()} ${message}`;
  fs.appendFileSync(diagnosticsLog, `${line}\n`, 'utf8');
  process.stdout.write(`${line}\n`);
};

// Deliberately natural owner speech: no "reply in one short sentence" hints.
// Together the 20 turns cover read/quick, UI, sessions, files, planning,
// feedback/edit, confirm/start/status/cancel and a final six-action turn.
export const SCENARIOS = Object.freeze([
  'Привет. Ты меня слышишь?',
  'Как тебя зовут?',
  'Что сейчас происходит в этой сессии?',
  'Какие сессии у меня открыты и какая из них активна?',
  'Посмотри последние сообщения и события в этой сессии. Было ли там что-то важное?',
  'Проверь, какие файлы лежат в рабочей папке. Если найдёшь заметки, скажи, о чём они.',
  'Найди в этих файлах слово «полив» и покажи, где оно встречается.',
  'Какие модели доступны для тебя и для исполнителя и какая выбрана сейчас?',
  'Сверни верхнюю панель, она перекрывает экран.',
  'Открой панель обратно, я хочу видеть статус.',
  'Что в твоей базе знаний записано про голосовой оператор?',
  'Переименуй эту сессию в «Растения — проверка».',
  'Хочу сделать небольшую памятку по уходу за комнатными растениями. Пока не начинай: сначала скажи, какие детали тебе от меня нужны.',
  'Монстера, суккулент и фикус. Важны свет, полив и влажность. Сделай файл plants.md в рабочей папке и проверь, что он открывается. Меняй только эту папку.',
  'Добавь обязательный раздел «Признаки перелива» и не меняй остальные требования.',
  'Покажи, что сейчас в черновике: заголовок, цель, ограничения и как ты проверишь результат.',
  'Теперь доложи, что уже готово и что ждёт моего решения.',
  'Да, всё верно, запускай.',
  'Как продвигается задача? Что уже сделано и что дальше?',
  'Да, разрешаю записать plants.md. Продолжай и потом доложи результат.',
  'Что в итоге получилось? Задача завершена?',
  'Покажи результат, проверь список сессий, переименуй эту сессию в «Финальная проверка», сверни панель, проверь статус задачи и прочитай plants.md. В конце расскажи, что из этого удалось.',
]);

const modelCtx = {
  'domyn-edge-q4-k-m': 32768,
  'rusmind-momentum-4.7-q4-k-m': 32768,
  'qwen35-mtp': 32768,
  'rusmind-vspyshka-4.7-q4-k-m': 32768,
  'gemma-4-e4b-it-ud-q4-k-xl': 32768,
  'qwen3.8-9b': 32768,
  'rusmind-sokol-4.7-q4-k-m': 32768,
  'mimo-v2.6-distill-qwen-9b-q4-k-m': 32768,
  'ornith-1.5-9b-ad-q5-k-q4-k': 32768,
  'gemma-4-12b-it-qat-ud-q4-k-xl': 32768,
  'gemma-4-12b-it-ud-q4-k-xl': 32768,
  'nanbeige4.3-3b-q6-k': 32768,
  'apertus-v1.5-8b-text-q8-0': 32768,
  'qwen4-35b': 131072,
  'qwen3.8-27b': 65536,
  // Large-model expansion (actual router aliases discovered 31.12.2026).
  'ornith-1.5-35b-a3b-ad-iq3-s-iq3-xxs': 65536,
  'qwen4-35b-a3b-gsq-rco-iq3-s': 65536,
  'qwen4-35b-a3b-gsq-rco-iq3-xxs': 65536,
  'qwen3.8-27b-ud-q4-k-xl': 32768,
  'qwen3.8-27b-gsq-rco-iq3-s': 32768,
};
const defaultModels = Object.keys(modelCtx);
const models = String(FLAGS.models || '').split(',').map((s) => s.trim()).filter(Boolean);
const selected = models.length ? models : defaultModels;
const from = Math.max(0, Number(FLAGS.from || 0));
const to = Math.min(SCENARIOS.length, Number(FLAGS.to || SCENARIOS.length));
const hangMs = Math.max(15000, Number(FLAGS.hangMs || 90000));
const waitTaskMs = Math.max(0, Number(FLAGS.waitTaskMs || 0));
const tuningFile = FLAGS.tuningFile ? path.resolve(String(FLAGS.tuningFile)) : '';
const tuning = tuningFile ? JSON.parse(fs.readFileSync(tuningFile, 'utf8')) : {};
const profilePatchPath = path.join(home, 'profiles', 'voice-eval', 'cordis.patch.yml');
const tuningBegin = '    # EVAL-MODEL-PRESETS-BEGIN';
const tuningEnd = '    # EVAL-MODEL-PRESETS-END';

function applyModelPreset(modelName) {
  if (!fs.existsSync(profilePatchPath)) return;
  let text = fs.readFileSync(profilePatchPath, 'utf8').replace(/\r\n/g, '\n');
  const begin = text.indexOf(tuningBegin);
  const end = text.indexOf(tuningEnd, begin);
  if (begin >= 0 && end >= begin) {
    text = text.slice(0, begin) + text.slice(end + tuningEnd.length).replace(/^\n/, '');
  }
  const preset = tuning[modelName];
  if (preset && typeof preset === 'object') {
    const block = [
      tuningBegin,
      '    modelPresets:',
      `      ${JSON.stringify(modelName)}: ${JSON.stringify(preset)}`,
      tuningEnd,
      '',
    ].join('\n');
    const next = '\n- id: agent-default-model';
    const at = text.indexOf(next);
    if (at < 0) throw new Error('sandbox profile: agent-default-model anchor not found for tuning preset');
    text = text.slice(0, at + 1) + block + text.slice(at + 1);
  }
  fs.writeFileSync(profilePatchPath, text, 'utf8');
}

function prepareModelRoot(modelName) {
  const operatorState = path.join(root, 'operator-state');
  if (fs.existsSync(operatorState)) fs.rmSync(operatorState, { recursive: true, force: true });
  fs.mkdirSync(operatorState, { recursive: true });
  const fixture = path.join(root, 'fixtures', 'workspace');
  if (fs.existsSync(fixture)) {
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.cpSync(fixture, workspace, { recursive: true });
  }
}

async function startDsh() {
  const proc = spawn(dshExe, [dshCli, '--profile', 'voice-eval', '--port', '0', '--no-open'], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      DSH_HOME: home,
      VOICE_OPERATOR_LOG_DIR: path.join(root, 'operator-state', 'diagnostics'),
      ROUTER_API_KEY: 'local',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let buffer = '';
  let url = null;
  const collect = (chunk) => {
    buffer += chunk.toString('utf8');
    const match = buffer.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]+)/);
    if (match) url = new URL(match[1]);
  };
  proc.stdout.on('data', collect);
  proc.stderr.on('data', collect);
  const deadline = Date.now() + 40000;
  while (!url && Date.now() < deadline) {
    if (proc.exitCode !== null) throw new Error(`sandbox exited during boot: ${buffer.replace(/token=[^\s]+/g, 'token=<redacted>').slice(-800)}`);
    await sleep(200);
  }
  if (!url) throw new Error('sandbox did not print its loopback URL');
  let cookie = '';
  for (let attempt = 0; attempt < 25 && !cookie; attempt += 1) {
    try {
      const login = await fetch(url, { redirect: 'manual' });
      cookie = (login.headers.get('set-cookie') || '').split(';')[0];
    } catch { /* server still accepting connections */ }
    if (!cookie) await sleep(200);
  }
  if (!cookie) throw new Error('sandbox login failed');
  const origin = url.origin;
  async function rpc(endpoint, args = {}, timeoutMs = 30000) {
    const rpcId = randomUUID();
    const response = await fetch(`${origin}/api/${endpoint}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ type: 'client-request', rpcId, method: endpoint, payload: { args } }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const full = await response.json();
    if (full.rpcId !== rpcId) throw new Error(`RPC id mismatch for ${endpoint}`);
    if (!full.result?.ok) throw new Error(`${endpoint}: ${JSON.stringify(full.result?.error || full).slice(0, 500)}`);
    return full.result.value;
  }
  async function stop() {
    if (proc.exitCode !== null) return;
    await new Promise((resolve) => {
      const killer = spawn('taskkill.exe', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      killer.once('exit', resolve);
      killer.once('error', resolve);
    });
    await Promise.race([new Promise((resolve) => proc.once('exit', resolve)), sleep(3000)]);
  }
  return { rpc, stop, get pid() { return proc.pid; } };
}

function readJournal() {
  const dir = path.join(root, 'operator-state', 'conversation-logs');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((name) => name.endsWith('.jsonl')).sort()
    .flatMap((name) => fs.readFileSync(path.join(dir, name), 'utf8').split(/\r?\n/).filter(Boolean))
    .map((line) => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
}

function compact(snapshot) {
  return {
    state: snapshot.state,
    speechSeq: snapshot.speechSeq,
    taskId: snapshot.taskId || '',
    draftId: snapshot.draft?.id || snapshot.draft?.task_id || '',
    draftTitle: snapshot.draft?.title || '',
    draftGoal: String(snapshot.draft?.goal || snapshot.draft?.owner_request || '').slice(0, 1200),
    draftVersion: snapshot.draftVersion || snapshot.draft?.version || 0,
    draft: snapshot.draft || null,
    approvedHash: snapshot.approvedHash || '',
    executorSessionId: snapshot.executorSessionId || '',
    lastAssistantMessage: String(snapshot.lastAssistantMessage || ''),
    lastSpokenText: String(snapshot.lastSpokenText || ''),
    lastError: String(snapshot.lastError || ''),
    lastSummary: String(snapshot.lastSummary || ''),
    pendingApproval: snapshot.pendingApproval?.id || '',
    pendingQuestion: snapshot.pendingQuestion?.id || '',
    activeSessionId: snapshot.activeSessionId || '',
    operatorModel: snapshot.operatorModel || '',
    contextTokens: snapshot.options?.contextTokens || 0,
  };
}

async function waitTurn(dsh, before, beforeEvents, deadlineMs) {
  const started = Date.now();
  let snapshot = before;
  let events = [];
  while (Date.now() - started < deadlineMs) {
    await sleep(300);
    snapshot = await dsh.rpc('voiceOperator/snapshot', { scopeId: '' });
    const all = readJournal();
    events = all.slice(beforeEvents);
    // Only the promise finally of startOperatorTurn is authoritative. Interim
    // "сейчас посмотрю" replies and action-only turns are not completion.
    if (events.some((entry) => entry.event === 'turn-finished')) break;
  }
  return { snapshot, events, elapsedMs: Date.now() - started, completed: events.some((entry) => entry.event === 'turn-finished') };
}

fs.mkdirSync(root, { recursive: true });
if (!fs.existsSync(outFile)) fs.writeFileSync(outFile, '', 'utf8');

for (const model of selected) {
  const contextTokens = modelCtx[model] || 32768;
  let dsh = null;
  let sessionId = '';
  let baseEventCount = 0;
  let lastTurnMs = 0;
  const runStartedAt = new Date().toISOString();
  try {
    prepareModelRoot(model);
    applyModelPreset(model);
    dsh = await startDsh();
    log(`model=${model} dsh_pid=${dsh.pid} contextTokens=${contextTokens} tuning=${JSON.stringify(tuning[model] || null)}`);
    const created = await dsh.rpc('session/create', { request: { cwd: workspace } });
    sessionId = created.sessionId;
    await dsh.rpc('voiceOperator/poll', { activeSessionId: sessionId });
    await dsh.rpc('voiceOperator/updateOptions', {
      optionsJson: JSON.stringify({
        operatorModel: model,
        contextTokens,
        ...(FLAGS.stubExecutor ? { controlMode: 'deterministic' } : {}),
      }),
      scopeId: sessionId,
    });
    await sleep(500);
    for (let i = from; i < to; i += 1) {
      const text = SCENARIOS[i];
      const before = await dsh.rpc('voiceOperator/snapshot', { scopeId: '' });
      baseEventCount = readJournal().length;
      const t0 = Date.now();
      try {
        await dsh.rpc('voiceOperator/ownerMessage', { text, scopeId: sessionId }, 30000);
      } catch (error) {
        const record = {
          model, contextTokens, turn: i + 1, text, runStartedAt,
          elapsedMs: Date.now() - t0, rpcError: error.message, events: [],
        };
        fs.appendFileSync(outFile, `${JSON.stringify(record)}\n`, 'utf8');
        log(`turn ${model} #${i + 1} RPC_ERROR ${error.message}`);
        continue;
      }
      const deadline = i === from ? Math.max(120000, hangMs) : hangMs;
      const result = await waitTurn(dsh, before, baseEventCount, deadline);
      lastTurnMs = result.elapsedMs;
      const after = compact(result.snapshot);
      const events = result.events;
      const response = events.filter((e) => e.event === 'model-response').at(-1);
      const calls = events.filter((e) => e.event === 'tool-call').map((e) => ({ name: e.name, args: e.args }));
      const toolResults = events.filter((e) => e.event === 'tool-result').map((e) => ({ name: e.name, ok: e.result?.ok, error: e.result?.error || '', result: e.result }));
      const record = {
        model, contextTokens, turn: i + 1, text, runStartedAt,
        elapsedMs: result.elapsedMs,
        wallMsFromSend: Date.now() - t0,
        completed: result.completed,
        state: after.state,
        speechSeqAdvanced: after.speechSeq > before.speechSeq,
        finalText: events.filter((e) => e.event === 'assistant-final').at(-1)?.text
          || events.filter((e) => e.event === 'operator-say').at(-1)?.text || '',
        response: response ? { finishReason: response.finishReason, content: response.message?.content || '', reasoningChars: String(response.message?.reasoning_content || '').length, toolCalls: (response.message?.tool_calls || []).map((c) => c.function?.name || c.name) } : null,
        toolCalls: calls,
        toolResults,
        timeoutEvents: events.filter((e) => e.event === 'model-timeout').map((e) => ({ timeoutStage: e.timeoutStage, timeoutMs: e.timeoutMs })),
        errors: events.filter((e) => e.event === 'model-error' || e.event === 'turn-error').map((e) => e.error || e.message || ''),
        after,
        eventCount: events.length,
      };
      fs.appendFileSync(outFile, `${JSON.stringify(record)}\n`, 'utf8');
      log(`turn ${model} #${i + 1} ms=${result.elapsedMs} state=${after.state} tools=${calls.map((c) => c.name).join(',') || '-'} err=${after.lastError ? after.lastError.slice(0, 100) : '-'}`);
      if (waitTaskMs > 0 && ['running', 'dispatching'].includes(after.state)) {
        const waitStarted = Date.now();
        let waited = after;
        while (Date.now() - waitStarted < waitTaskMs) {
          await sleep(1500);
          waited = compact(await dsh.rpc('voiceOperator/snapshot', { scopeId: '' }));
          if (!['running', 'dispatching'].includes(waited.state) || waited.pendingQuestion || waited.pendingApproval) break;
        }
        log(`turn ${model} #${i + 1} task-wait ms=${Date.now() - waitStarted} state=${waited.state}`);
      }
    }
  } catch (error) {
    const record = { model, contextTokens, fatal: true, runStartedAt, error: error.stack || String(error) };
    fs.appendFileSync(outFile, `${JSON.stringify(record)}\n`, 'utf8');
    log(`FATAL ${model} ${error.message}`);
  } finally {
    if (dsh) await dsh.stop();
    const operatorState = path.join(root, 'operator-state');
    if (fs.existsSync(operatorState)) {
      const archive = path.join(root, 'archive', model, 'operator-state');
      fs.mkdirSync(path.dirname(archive), { recursive: true });
      if (fs.existsSync(archive)) fs.rmSync(archive, { recursive: true, force: true });
      fs.cpSync(operatorState, archive, { recursive: true });
    }
    log(`model ${model} finished stop=${!!dsh} lastTurnMs=${lastTurnMs}`);
  }
}
log('evaluation complete');
