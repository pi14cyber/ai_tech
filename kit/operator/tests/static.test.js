import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { OPERATOR_TOOL_NAMES, OPERATOR_PRESET_ID, OPERATOR_TAB_KIND } from '../lib/core.js';
import { VOICE_INVOCATIONS, VOICE_METHODS } from '../lib/wire.js';
import { TYPERT } from '../lib/typert.host.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const read = (name) => readFileSync(join(root, name), 'utf8');

test('package manifest exposes root, operator-tools, client, typert, locale and icon', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.name, '@local/dsh-voice-operator');
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
  assert.equal(pkg.dsh.client.platform, 'web');
  assert.equal(pkg.dsh.client.immediately, true);
  assert.equal(pkg.exports['.'], './lib/index.js');
  assert.equal(pkg.exports['./client'], './lib/client.js');
  assert.equal(pkg.exports['./typert'], './lib/typert.host.js');
  assert.equal(pkg.exports['./operator-tools'], './lib/operator-tools.js');
  assert.equal(pkg.exports['./locale/*.json'], './locale/*.json');
  assert.equal(pkg.exports['./icon'], './icon.svg');
  assert.equal(pkg.engines.dsh, '^0.3.0-rc.2');
  for (const required of ['lib', 'cordis.patch.yml', 'locale/*.json', 'docs', 'prompts', 'icon.svg', 'README.md']) {
    assert.equal(pkg.files.includes(required), true, required);
  }
});

test('Typert manifest matches wire descriptors and is valid host face', () => {
  assert.equal(TYPERT.package, '@local/dsh-voice-operator');
  assert.equal(TYPERT.face, 'host');
  assert.deepEqual(TYPERT.invocations, VOICE_INVOCATIONS);
  assert.equal(TYPERT.model.services.length, 0);
  for (const desc of VOICE_INVOCATIONS) {
    assert.equal(desc.id, '@local/dsh-voice-operator#voiceOperator/' + desc.method);
    assert.equal(desc.service, 'voiceOperator');
    assert.equal(desc.namespace, 'voiceOperator');
    assert.equal(desc.invocation.kind, 'direct');
    assert.equal(desc.result.mode, 'strict');
    assert.equal(typeof desc.result.create, 'function');
    assert.equal(typeof desc.result.typeSymbol, 'string');
    for (const parameter of desc.parameters) {
      assert.equal(parameter.source, 'json');
      assert.equal(parameter.codec.mode, 'strict');
      assert.equal(typeof parameter.codec.create, 'function');
      assert.equal(typeof parameter.codec.create().parse, 'function');
    }
  }
});

test('session-scoped remote methods carry scopeId and client forwards panel sessionId', () => {
  const byMethod = Object.fromEntries(VOICE_INVOCATIONS.map((desc) => [desc.method, desc]));
  for (const method of ['snapshot', 'ownerMessage', 'updateDraft', 'confirmBrief', 'cancelTask', 'resetTask', 'answerApproval', 'answerQuestion', 'setExecutorModel', 'selectExecutor', 'updateOptions', 'ackResultNotice', 'shutdownVoice']) {
    const params = byMethod[method].parameters;
    assert.ok(params.length > 0, method);
    assert.equal(params[params.length - 1].name, 'scopeId', method);
  }
  assert.equal(byMethod.poll.parameters.length, 1);
  assert.equal(byMethod.poll.parameters[0].name, 'activeSessionId');
  const client = read('lib/client.js');
  assert.match(client, /function scopeApi\(api, scopeId\)/);
  assert.match(client, /sessionId/);
  assert.match(client, /api\.poll\(activeSessionId\)/);
  assert.match(client, /open_session/);
  assert.match(client, /voiceEngine/);
});
test('client Remote contribution lists the same method names', () => {
  const client = read('lib/client.js');
  for (const method of VOICE_METHODS) {
    assert.match(client, new RegExp("descriptor\\('" + method + "'"), method);
  }
  const descriptors = [...client.matchAll(/descriptor\('([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(descriptors, [...VOICE_METHODS]);
  assert.equal(client.includes("id: '@local/dsh-voice-operator'"), true);
  assert.equal(client.includes('sidebarRightTabs'), true);
  assert.equal(client.includes('sidebar.right.pane.tab'), true);
  assert.equal(client.includes('conversation.composer.dock'), true);
});

test('cordis patch mounts deterministic conductor without an operator tool-agent preset', () => {
  const patch = read('cordis.patch.yml');
  assert.match(patch, /id:\s*voice-operator/);
  assert.match(patch, /name:\s*'@local\/dsh-voice-operator'/);
  assert.match(patch, /model:\s*qwen3\.8-9b/);
  assert.match(patch, /baseUrl:\s*http:\/\/127\.0\.0\.1:18080\/v1/);
  assert.equal(patch.includes('@deepseek-ai/dsh-agent-preset'), false);
  assert.equal(patch.includes('@local/dsh-voice-operator/operator-tools'), false);
  assert.equal(patch.includes('dsh-tool-bash'), false);
  assert.equal(patch.includes('dsh-tool-fs'), false);
  assert.equal(patch.includes('dsh-tool-web'), false);
  assert.equal(patch.includes('dsh-cua'), false);
});

test('operator tools module registers exactly the allowlist', () => {
  const tools = read('lib/operator-tools.js');
  const names = [...tools.matchAll(/name:\s*'([a-z_]+)'/g)].map((m) => m[1]);
  for (const tool of OPERATOR_TOOL_NAMES) {
    assert.equal(names.includes(tool), true, tool);
  }
  assert.equal(tools.includes('confirm_brief'), false);
  assert.equal(tools.includes('voiceUiAction'), true);
  assert.equal(OPERATOR_TAB_KIND, 'voice-operator');
});

test('locale files carry display metadata and detail document exists', () => {
  for (const locale of ['locale/ru.json', 'locale/en.json']) {
    const data = JSON.parse(read(locale));
    assert.equal(typeof data.meta.title, 'string');
    assert.equal(typeof data.meta.description, 'string');
    assert.equal(data.meta.detail, 'docs/DETAIL.md');
    assert.equal(typeof data.title, 'string');
  }
  assert.equal(read('docs/DETAIL.md').length > 100, true);
  const svg = read('icon.svg');
  assert.match(svg, /<svg/);
});

test('hot-test barge-in, loopback reference and operator tools are wired', () => {
  const client = read('lib/client.js');
  assert.match(client, /class LoopbackRef/);
  assert.match(client, /preGuard\(\)/);
  assert.match(client, /playbackEnvelopeMax/);
  assert.match(client, /interruptSpeech/);
  assert.match(client, /ensureLoopback/);
  const index = read('lib/index.js');
  assert.match(index, /spokenHistoryEntry/);
  assert.match(index, /ensureLoopback/);
  assert.match(index, /session_history/);
  assert.match(index, /session_trajectory/);
  assert.match(index, /readOperatorIndex/);
  assert.match(index, /runResearch/);
  assert.match(index, /compactDialogueIfNeeded/);
  assert.match(index, /resultSummary/);
  assert.match(index, /stopSpeech/);
  const core = read('lib/core.js');
  assert.match(core, /loopback-audio\.py/);
  assert.match(core, /dialogueMaxChars/);
});
