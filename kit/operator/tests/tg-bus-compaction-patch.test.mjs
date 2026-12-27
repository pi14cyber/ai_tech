import test from 'node:test';
import assert from 'node:assert/strict';
import { applyCompactionPatch, isCompactionPatched, MARKER } from '../tools/tg-bus-compaction-patch.js';

const FIXTURE = [
  "const VERSION = '1.8.9';",
  "export const inject = ['agents', 'llm', 'approval', 'commands'];",
  "// model lock and other routes stay untouched",
  "function apply(ctx) {",
  "  const hostAgent = async (sessionId) => {",
  "    const agents = ctx.get('agents');",
  "    if (!agents) throw new Error('agents service is unavailable');",
  "    const live = agents.get?.(sessionId);",
  "    if (live) return live;",
  "    if (typeof agents.resume !== 'function') throw new Error('agents.resume is unavailable');",
  "    const handle = await agents.resume({ resumeSessionId: sessionId });",
  "    return handle?.agent ?? handle;",
  "  };",
  "  const compact = async (sessionId) => {",
  "    const compaction = ctx.get('compaction');",
  "    if (!compaction) return false;",
  "    try {",
  "      const agent = await hostAgent(sessionId);",
  "      if (!agent) return false;",
  "      const controller = new AbortController();",
  "      if (typeof compaction.compactNow === 'function') {",
  "        await compaction.compactNow(agent, controller.signal, `bus-compact-${Date.now()}`);",
  "        return true;",
  "      }",
  "      return false;",
  "    } catch (error) { return false; }",
  "  };",
  "  const after = () => 'untouched';",
  "}",
].join('\n');

test('tg-bus compaction patch читает сервис из preset-контура агента и не трогает inject', () => {
  const result = applyCompactionPatch(FIXTURE);
  assert.equal(result.changed, true);
  assert.equal(isCompactionPatched(result.text), true);
  assert.ok(result.text.includes(MARKER));
  assert.match(result.text, /export const inject = \['agents', 'llm', 'approval', 'commands'\];/);
  assert.doesNotMatch(result.text.match(/export const inject = [^;]+;/)?.[0] || '', /compaction/);
  assert.match(result.text, /ctx\.get\('agentPresets'\)/);
  assert.match(result.text, /serviceFor\?\.\(agent, 'compaction'\)/);
  assert.match(result.text, /const result = await compaction\.compactNow\(agent, controller\.signal/);
  assert.match(result.text, /if \(!result\)/);
  assert.match(result.text, /ManualCompactionError/);
  assert.match(result.text, /const VERSION = '1\.8\.13';/);
  assert.match(result.text, /presets\.presetForSession\?\.\(agent\.session\)/);
  assert.match(result.text, /\.\.\.\(setup \? \{ setup \} : \{\}\)/);
  assert.match(result.text, /await presets\.mount\(agentCtx, presetId\)/);
  assert.match(result.text, /SUMMARY_MAX_TOKENS = 131072/);
  assert.match(result.text, /const SUMMARY_PROVIDER = "opencode-go";/);
  assert.match(result.text, /const SUMMARY_MODEL = "kimi-k3";/);
  assert.match(result.text, /compaction\.config = \{ \.\.\.previousConfig, summarizationProvider: SUMMARY_PROVIDER, summarizationModel: SUMMARY_MODEL, maxTokens: SUMMARY_MAX_TOKENS \}/);
  assert.match(result.text, /try \{ compaction\.config = previousConfig; \}/);
  assert.match(result.text, /const after = \(\) => 'untouched';/);
  assert.equal(applyCompactionPatch(result.text).changed, false, 'повторное применение идемпотентно');
  assert.equal(applyCompactionPatch(result.text).text, result.text);
});

test('tg-bus compaction patch отказывается угадывать незнакомый исходник', () => {
  assert.throws(() => applyCompactionPatch("const VERSION = '1.8.9';\nexport function nope() {}"), /якорь compact/);
  assert.throws(() => applyCompactionPatch("const VERSION = '1.8.9';\n  const compact = async (sessionId) => {\n    return false;\n  };\n"), /не похож/);
});

test('tg-bus compaction patch не пропускает холодный resume без hostAgent-якоря', () => {
  const noHost = [
    "const VERSION = '1.8.9';",
    "function apply(ctx) {",
    "  const compact = async (sessionId) => {",
    "    const compaction = ctx.get('compaction');",
    "    await compaction.compactNow(agent, controller.signal);",
    "  };",
    "}",
  ].join('\n');
  assert.throws(() => applyCompactionPatch(noHost), /якорь hostAgent/);
});
