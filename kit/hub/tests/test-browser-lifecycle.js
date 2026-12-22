#!/usr/bin/env node
'use strict';

/**
 * Регрессия: отработка инбокса не должна закрывать Chrome.
 * Chrome 9222 — постоянный отладочный контур; после запроса инструмент
 * разрывает только CDP-соединение. Проверяются также диапазоны антибан-пауз.
 * Тест статический и офлайн: он не запускает и не закрывает Chrome.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'tools', 'отработать-инбокс.js'), 'utf8');
const code = source
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')
  .replace(/\s+\/\/.*$/gm, '');

for (const forbidden of ['Browser.close', 'Target.closeTarget', 'taskkill', 'процесс.kill', 'погасить(']) {
  assert.ok(!code.includes(forbidden), `в коде осталось закрытие Chrome: ${forbidden}`);
}
assert.ok(code.includes('браузер.cdp.закрыть()'), 'CDP-соединение должно закрываться');
assert.ok(!code.includes('оставитьОкно'), 'режим закрытия открытого инструментом Chrome удалён');

assert.ok(code.includes("пауза('beforeAttachMs'"), 'beforeAttachMs should be used');
const config = JSON.parse(fs.readFileSync(path.join(root, 'config', 'research.json'), 'utf8'));
for (const [name, range] of Object.entries(config.delays || {})) {
  assert.ok(Array.isArray(range) && range.length === 2, `${name}: нужна пара границ`);
  assert.ok(Number.isFinite(range[0]) && Number.isFinite(range[1]), `${name}: границы должны быть числами`);
  assert.ok(range[0] >= 0 && range[0] <= range[1], `${name}: неверный диапазон ${range.join('–')}`);
}
const script = path.join(root, 'tools', 'отработать-инбокс.js');
assert.ok(fs.existsSync(script));
console.log('browser lifecycle OK: Chrome stays open; delay ranges valid');
