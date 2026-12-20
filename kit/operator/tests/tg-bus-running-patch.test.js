import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { applyRunningPatch, isRunningPatched, RUNNING_LINE, defaultTargets } from '../tools/tg-bus-running-patch.js';

const SAMPLE = [
  '    const sessions = list.map((entry) => ({',
  '      id: entry.id,',
  '      hasAgent: (() => {',
  '        try {',
  '          return Boolean(agents?.get?.(entry.id));',
  '        } catch {',
  '          return false;',
  '        }',
  '      })(),',
  '    }));',
].join('\n');

test('tg-bus patch adds running without dropping hasAgent', () => {
  const out = applyRunningPatch(SAMPLE);
  assert.equal(out.changed, true);
  assert.ok(isRunningPatched(out.text));
  assert.match(out.text, /running: \(\(\) => \{/);
  assert.match(out.text, /hasAgent: \(\(\) => \{/);
  assert.match(out.text, new RegExp(RUNNING_LINE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.ok(out.text.includes('\n      running: (() => {\n        try {\n          return agents?.get?.(entry.id)?.status === \'running\';'));
});

test('tg-bus patch is idempotent and keeps CRLF', () => {
  const crlf = SAMPLE.replace(/\n/g, '\r\n');
  const once = applyRunningPatch(crlf);
  assert.equal(once.changed, true);
  assert.ok(once.text.includes('\r\n'));
  assert.equal(once.text.split('\n').length - 1, crlf.split('\n').length - 1 + 8);
  const twice = applyRunningPatch(once.text);
  assert.equal(twice.changed, false);
  assert.equal(twice.text, once.text);
});

test('tg-bus patch refuses unknown source instead of writing blindly', () => {
  assert.throws(() => applyRunningPatch('export function apply() { return 1 }\n'), /якорь hasAgent/);
});

test('installed tg-bus copies are patched when present', () => {
  const targets = defaultTargets();
  const present = targets.filter((file) => fs.existsSync(file));
  for (const file of present) {
    assert.ok(isRunningPatched(fs.readFileSync(file, 'utf8')), `не пропатчен ${file} — запустите tools/tg-bus-running-patch.js --apply`);
  }
});
