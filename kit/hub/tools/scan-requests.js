#!/usr/bin/env node
'use strict';

/**
 * Разбор очереди заявок: проверка, живая проверка сайтов, применение в реестр,
 * запись проекты/<проект>/стор/status.json, смена статуса заявки на applied или rejected.
 *
 * Заявка на сайт без живой проверки не принимается: регламент держится кодом.
 * Проверка — `node kit\tools\проверить-источник.js --все`, её итог лежит в
 * kit/state/проверка-источников.json.
 *
 *   node kit\tools\scan-requests.js
 *   node kit\tools\scan-requests.js --без-живой-проверки   исключение для отладки
 */

const fs = require('node:fs');
const path = require('node:path');
const заявки = require('../src/library/заявки.js');
const пути = require('../config/paths');

const ФАЙЛ_ПРОВЕРКИ = path.join(пути.СОСТОЯНИЕ, 'проверка-источников.json');
const безПроверки = process.argv.includes('--без-живой-проверки');

function живаяПроверка() {
  if (безПроверки) return undefined;
  if (!fs.existsSync(ФАЙЛ_ПРОВЕРКИ)) {
    return () => ['живых проверок не было: запустите node kit\tools\\проверить-источник.js --все'];
  }
  let итоги = [];
  try {
    итоги = JSON.parse(fs.readFileSync(ФАЙЛ_ПРОВЕРКИ, 'utf8').replace(/^\uFEFF/, '')).итоги || [];
  } catch {
    return () => ['файл живых проверок не читается: повторите проверку источников'];
  }
  const годные = new Set(итоги.filter((и) => и.ок).map((и) => `${и.проект}/${и.источник}`));

  return (заявка) => {
    const причины = [];
    for (const источник of заявка.sources || []) {
      if (источник.type === 'telegram') continue;
      if (!годные.has(`${заявка.project}/${источник.name}`)) {
        причины.push(`${источник.name}: нет живой проверки — node kit\tools\\проверить-источник.js --source=${источник.name}`);
      }
    }
    return причины;
  };
}

const итог = заявки.разобрать({ живая: живаяПроверка() });

if (!итог.принято.length && !итог.отклонено.length) {
  console.log('очередь пуста');
} else {
  for (const п of итог.принято) {
    console.log(`принято: ${п.имя} — ${п.вид} ${п.элементов}, всего у проекта ${п.всего}`);
  }
  for (const о of итог.отклонено) {
    console.log(`отклонено: ${о.имя} — ${о.причина}`);
  }
  console.log(`итог: принято ${итог.принято.length}, отклонено ${итог.отклонено.length}`);
}

process.exit(итог.отклонено.length ? 1 : 0);
