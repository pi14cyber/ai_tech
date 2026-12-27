import test from 'node:test';
import assert from 'node:assert/strict';
import { applyCompactionPatch, isCompactionPatched, MARKER } from '../tools/tg-bus-compaction-patch.js';

const FIXTURE = [
  "const VERSION = '1.8.9';",
  "export const inject = ['agents', 'llm', 'approval', 'commands'];",
  "// model lock and other routes stay untouched",
  "function apply(ctx) {",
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
  assert.match(result.text, /const VERSION = '1\.8\.10';/);
  assert.match(result.text, /const after = \(\) => 'untouched';/);
  assert.equal(applyCompactionPatch(result.text).changed, false, 'повторное применение идемпотентно');
  assert.equal(applyCompactionPatch(result.text).text, result.text);
});

test('tg-bus compaction patch отказывается угадывать незнакомый исходник', () => {
  assert.throws(() => applyCompactionPatch("const VERSION = '1.8.9';\nexport function nope() {}"), /якорь compact/);
  assert.throws(() => applyCompactionPatch("const VERSION = '1.8.9';\n  const compact = async (sessionId) => {\n    return false;\n  };\n"), /не похож/);
});
