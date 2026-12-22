#!/usr/bin/env node
'use strict';

/**
 * Проверка заголовков страниц для выкачки первоисточников.
 * Страница ошибки/заглушка не должна выглядеть успешным сохранением только
 * потому, что Chrome напечатал её в PDF с каким-то текстом.
 */

const assert = require('node:assert');
const path = require('node:path');
const { заголовокПохожНаОшибку, разобратьАргументы } = require(path.join(
  __dirname, '..', '..', '..', '.qwen', 'skills', 'site-parsing', 'scripts', 'сохранить-пдф.js',
));

for (const bad of [
  'ERROR: The request could not be satisfied',
  'ResearchGate - Temporarily Unavailable',
  'Just a moment...',
  'Access denied',
  '404 Not Found',
  'Ошибка 403 — доступ ограничен',
  'Не удается получить доступ к сайту',
  'This site can’t be reached',
]) {
  assert.ok(заголовокПохожНаОшибку(bad), `должен отклоняться заголовок: ${bad}`);
}

for (const good of [
  'DORA | A history of DORA’s software delivery metrics',
  '$\\tau$-bench: A Benchmark for Tool-Agent-User Interaction in Real-World Domains',
  'Error handling in distributed systems',
  'The Design of Everyday Things',
]) {
  assert.ok(!заголовокПохожНаОшибку(good), `не должен отклоняться нормальный заголовок: ${good}`);
}

const args = разобратьАргументы([
  'https://example.org/article', '--папка=C:\\temp', '--выход=C:\\temp\\out.pdf',
  '--проверить-заголовок', '--таймаут=60000',
]);
assert.ok(args.медленный, 'проверка DOM-заголовка должна включать CDP-путь');
assert.ok(args.проверитьЗаголовок);
console.log('title validation OK');
