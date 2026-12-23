'use strict';

/**
 * Запуск всех офлайн-тестов hub: node kit/hub/tests/run-tests.js (или npm test в hub/).
 * Каждый тест — отдельный процесс; он сам создаёт временный корень и не трогает
 * workspace/n0001_ai_tech/n0001_workspace/artifacts/hub. Сеть не нужна.
 */

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const каталог = __dirname;
const тесты = fs.readdirSync(каталог).filter((имя) => /^test-.*\.js$/.test(имя)).sort();
let провалено = 0;

for (const тест of тесты) {
  console.log(`\n=== ${тест}`);
  const результат = spawnSync(process.execPath, [path.join(каталог, тест)], { stdio: 'inherit' });
  if (результат.status !== 0) {
    провалено += 1;
    console.log(`ПРОВАЛЕН: ${тест} (код ${результат.status})`);
  }
}

console.log(`\nИТОГ: тестов ${тесты.length}, провалено ${провалено}`);
process.exit(провалено ? 1 : 0);
