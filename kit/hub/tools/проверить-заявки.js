'use strict';

/**
 * Проверка проектов: реестр в корне, плоские заявки со статусами, хранилище.
 * Отчёт — kit/state/проверка-заявок.json. Код возврата 1 — есть нарушения.
 */

const fs = require('node:fs');
const path = require('node:path');
const заявки = require('../src/library/заявки.js');
const пути = require('../config/paths');

const ПРОЕКТЫ = заявки.ЗАЯВКИ;
const ИМЯ_ПРОЕКТА = /^[A-Za-z0-9_-]{1,40}$/;
const РАЗРЕШЕНЫ_В_КОРНЕ = new Set(['README.md', 'ФОРМА.md', 'пример-заявки.json']);
const СТАТУСЫ = new Set(['queued', 'applied', 'rejected']);
const СТАТУСЫ_ИСТОЧНИКА = new Set(['active', 'paused', 'error', 'archived']);

const нарушения = [];
const счёт = { проектов: 0, входящие: 0, принятые: 0, отклонённые: 0, выполнено: 0 };

function прочитать(файл) {
  return JSON.parse(fs.readFileSync(файл, 'utf8').replace(/^\uFEFF/, ''));
}

const реестрИсточников = заявки.подписки().projects || {};

if (fs.existsSync(ПРОЕКТЫ)) {
  for (const запись of fs.readdirSync(ПРОЕКТЫ, { withFileTypes: true })) {
    if (запись.isFile() && !РАЗРЕШЕНЫ_В_КОРНЕ.has(запись.name)) {
      нарушения.push(`лишний файл в корне проектов: ${запись.name}`);
    }
    if (!запись.isDirectory()) continue;
    if (!ИМЯ_ПРОЕКТА.test(запись.name)) {
      нарушения.push(`папка проекта с недопустимым именем: ${запись.name}`);
      continue;
    }

    счёт.проектов += 1;
    const база = path.join(ПРОЕКТЫ, запись.name);
    for (const элемент of fs.readdirSync(база, { withFileTypes: true })) {
      if (элемент.isFile() && элемент.name !== 'реестр.json') {
        нарушения.push(`${запись.name}: лишний файл в корне проекта — ${элемент.name}`);
      }
      if (элемент.isDirectory() && !['заявки', 'стор'].includes(элемент.name)) {
        нарушения.push(`${запись.name}: посторонняя папка — ${элемент.name}`);
      }
    }

    const файлРеестра = path.join(база, 'реестр.json');
    if (!fs.existsSync(файлРеестра)) {
      нарушения.push(`${запись.name}: нет реестр.json`);
    } else {
      const реестр = прочитать(файлРеестра);
      if (реестр.project !== запись.name) нарушения.push(`${запись.name}: project в реестре не совпадает с папкой`);
      for (const источник of реестр.sources || []) {
        if (!источник.name) нарушения.push(`${запись.name}: источник без name`);
        if (!СТАТУСЫ_ИСТОЧНИКА.has(источник.status)) нарушения.push(`${запись.name}/${источник.name}: неизвестный статус ${источник.status}`);
      }
      const вПодписках = new Set((реестрИсточников[запись.name]?.sources || []).map((и) => и.name));
      for (const имя of вПодписках) {
        if (!(реестр.sources || []).some((и) => и.name === имя)) нарушения.push(`${запись.name}: источник ${имя} есть в подписках, но не в реестре`);
      }
    }

    const папкаЗаявок = path.join(база, 'заявки');
    if (!fs.existsSync(папкаЗаявок)) {
      нарушения.push(`${запись.name}: нет папки заявки`);
      continue;
    }
    for (const элемент of fs.readdirSync(папкаЗаявок, { withFileTypes: true })) {
      if (элемент.isDirectory()) нарушения.push(`${запись.name}/заявки: лишняя папка — ${элемент.name}`);
    }

    for (const файл of fs.readdirSync(папкаЗаявок).filter((и) => и.endsWith('.json'))) {
      const полный = path.join(папкаЗаявок, файл);
      let тело;
      try {
        тело = прочитать(полный);
      } catch (ошибка) {
        нарушения.push(`${запись.name}/заявки/${файл}: не читается как JSON — ${ошибка.message}`);
        continue;
      }
      if (!СТАТУСЫ.has(тело.status)) {
        нарушения.push(`${запись.name}/заявки/${файл}: статус ${тело.status || 'нет'} вместо queued/applied/rejected`);
        continue;
      }
      if (тело.status === 'queued') {
        счёт.входящие += 1;
        if (!файл.startsWith(`${запись.name}-`)) нарушения.push(`${запись.name}/заявки/${файл}: имя не начинается с проекта`);
        for (const ошибка of заявки.проверить(тело)) нарушения.push(`${запись.name}/заявки/${файл}: ${ошибка}`);
      }
      if (тело.status === 'applied') {
        счёт.принятые += 1;
        if (!тело.applied_at) нарушения.push(`${запись.name}/заявки/${файл}: нет applied_at`);
        if (!тело.applied_by) нарушения.push(`${запись.name}/заявки/${файл}: нет applied_by`);
        const источники = new Set((реестрИсточников[запись.name]?.sources || []).map((и) => и.name));
        const каналы = new Set((реестрИсточников[запись.name]?.channels || []).map((к) => к.username));
        const всё = (тело.sources || []).every((и) => источники.has(и.name))
          && (тело.channels || []).every((к) => каналы.has(к.username));
        if (всё) счёт.выполнено += 1;
        else нарушения.push(`${запись.name}: принятая заявка ${файл} не применена в реестре`);
      }
      if (тело.status === 'rejected') {
        счёт.отклонённые += 1;
        if (!тело.reason) нарушения.push(`${запись.name}/заявки/${файл}: нет reason`);
        if (!тело.rejected_at) нарушения.push(`${запись.name}/заявки/${файл}: нет rejected_at`);
      }
    }

    if (!fs.existsSync(path.join(база, 'стор'))) нарушения.push(`${запись.name}: нет папки стор`);
  }
}

const отчёт = {
  проверено: new Date().toISOString(),
  счёт,
  нарушения,
  итог: нарушения.length ? 'есть нарушения' : 'в порядке',
};

const папкаОтчёта = пути.СОСТОЯНИЕ;
fs.mkdirSync(папкаОтчёта, { recursive: true });
const файлОтчёта = path.join(папкаОтчёта, 'проверка-заявок.json');
fs.writeFileSync(файлОтчёта, `${JSON.stringify(отчёт, null, 2)}\n`, 'utf8');

for (const нарушение of нарушения) console.log(`✖ ${нарушение}`);
console.log(`проектов: ${счёт.проектов}; в очереди: ${счёт.входящие}; принятых: ${счёт.принятые} (выполнено ${счёт.выполнено}); отклонённых: ${счёт.отклонённые}`);
console.log(`отчёт: ${файлОтчёта}`);
process.exit(нарушения.length ? 1 : 0);
