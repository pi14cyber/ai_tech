#!/usr/bin/env node
'use strict';

/**
 * Подача заявки на парсинг в очередь наблюдателя.
 *
 *   node kit\tools\подать-заявку.js --файл "F:\...\запрос-на-парсинг.json"
 *   node kit\tools\подать-заявку.js --файл ... --проверка   только проверить, не кладя
 *
 * Заявка валидируется тем же кодом, что и при разборе очереди, поэтому
 * отклонённая здесь заявка не попадёт в проекты/<проект>/заявки/ вовсе.
 */

const fs = require('node:fs');
const path = require('node:path');
const заявки = require('../src/library/заявки.js');

function аргументы(список) {
  const итог = { файл: null, проверкаТолько: false };
  for (let i = 0; i < список.length; i += 1) {
    const а = список[i];
    if (а === '--файл') итог.файл = путь(список[(i += 1)]);
    else if (а === '--проверка') итог.проверкаТолько = true;
    else if (а === '--помощь' || а === '-h') итог.помощь = true;
    else throw new Error(`неизвестный аргумент: ${а}`);
  }
  return итог;
}

function путь(значение) {
  if (!значение) throw new Error('после --файл нужен путь к заявке');
  return path.resolve(значение.replace(/^"|"$/g, ''));
}

function описаниеОбъёма(заявка) {
  if (Array.isArray(заявка.sources)) return `источников ${заявка.sources.length}`;
  if (Array.isArray(заявка.channels)) return `каналов ${заявка.channels.length}`;
  return 'содержимое не описано';
}

function main() {
  const а = аргументы(process.argv.slice(2));
  if (а.помощь || !а.файл) {
    console.log('node kit\tools\\подать-заявку.js --файл <заявка.json> [--проверка]');
    return а.файл ? 0 : 2;
  }
  if (!fs.existsSync(а.файл)) {
    console.error(`файла нет: ${а.файл}`);
    return 2;
  }
  const заявка = JSON.parse(fs.readFileSync(а.файл, 'utf8').replace(/^\uFEFF/, ''));

  if (а.проверкаТолько) {
    const ошибки = заявки.проверить(заявка);
    if (ошибки.length) {
      console.error(`заявка негодная (${ошибки.length}):`);
      for (const о of ошибки) console.error(`  - ${о}`);
      return 1;
    }
    console.log(`заявка годная: проект ${заявка.project}, ${описаниеОбъёма(заявка)}`);
    return 0;
  }

  const имя = заявки.подать(заявка);
  console.log(`заявка в очереди: проекты\\${заявка.project}\\заявки\\${имя}`);
  console.log('разобрать очередь: node kit\tools\\scan-requests.js');
  return 0;
}

let код = 2;
try {
  код = main();
} catch (ошибка) {
  console.error(`ошибка: ${ошибка.message}`);
  код = 1;
}
process.exit(код);
