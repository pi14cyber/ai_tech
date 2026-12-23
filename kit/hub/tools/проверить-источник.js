#!/usr/bin/env node
'use strict';

/**
 * Проверка источника на живой странице: доступ по robots.txt и сколько карточек
 * даёт правило извлечения. Ничего не пишет в хранилище.
 *
 *   node kit\tools\проверить-источник.js --проект=77k-documents
 *   node kit\tools\проверить-источник.js --source=i-moscow-ventures
 *   node kit\tools\проверить-источник.js --все
 *
 * Код возврата 1, если у какого-то источника ноль карточек, запрет robots или ошибка.
 */

const fs = require('node:fs');
const path = require('node:path');

const сеть = require('../src/collectors/сеть');
const состояние = require('../src/library/состояние');
const веб = require('../src/collectors/веб');
const телеграм = require('../src/collectors/телеграм');
const пути = require('../config/paths');

function аргументы(список) {
  const итог = { источник: null, проект: null, все: false };
  for (const а of список) {
    if (а.startsWith('--source=')) итог.источник = а.slice('--source='.length);
    else if (а.startsWith('--проект=')) итог.проект = а.slice('--проект='.length);
    else if (а === '--все') итог.все = true;
    else throw new Error(`неизвестный аргумент: ${а}`);
  }
  return итог;
}

function первыйАдрес(источник) {
  if (источник.type === 'html' && источник.pagination?.kind === 'query') {
    const url = new URL(источник.locator);
    url.searchParams.set(источник.pagination.param, String(источник.pagination.firstPage));
    return url.toString();
  }
  if (источник.type === 'json') {
    const url = new URL(источник.locator);
    url.searchParams.set(источник.request?.pageParam || 'page', String(источник.request?.firstPage ?? 0));
    return url.toString();
  }
  return источник.locator;
}

async function проверить(источник) {
  const итог = { проект: источник.проект, источник: источник.name, тип: источник.type, ок: false, замечания: [], числа: {} };

  if (источник.type === 'telegram') {
    const г = телеграм.готовность();
    итог.числа.готовность = г.ok ? 'да' : 'нет';
    if (!г.ok) итог.замечания.push(...г.причины);
    итог.ок = г.ok;
    return итог;
  }

  const решение = await сеть.доступ(источник.locator);
  итог.числа.robots = решение.разрешено ? 'разрешено' : `закрыто «${решение.шаблон}»${решение.нестандартное ? ' (нестандартное правило)' : ''}`;
  if (!решение.разрешено) {
    итог.замечания.push('robots.txt закрывает адрес источника');
    return итог;
  }

  if (источник.type === 'html' && источник.pagination?.kind === 'sitemap') {
    const ответ = await сеть.получить(источник.pagination.url);
    const отбор = new RegExp(источник.pagination.include);
    const адреса = [...ответ.тело.matchAll(/<loc>([^<]+)<\/loc>/g)].map((м) => м[1].trim()).filter((а) => отбор.test(а));
    итог.числа.карта = `${адреса.length} адресов`;
    if (адреса.length) {
      const карточка = await сеть.доступ(адреса[0]);
      итог.числа.robotsКарточки = карточка.разрешено ? 'разрешено' : `закрыто «${карточка.шаблон}»`;
    }
    итог.ок = адреса.length > 0;
    if (!адреса.length) итог.замечания.push('шаблон include не выбрал ни одного адреса из карты');
    return итог;
  }

  const адрес = первыйАдрес(источник);
  const ответ = await сеть.получить(адрес, { заголовки: источник.request?.headers || {} });

  if (источник.type === 'rss') {
    const записи = веб.записиЛенты(ответ.тело);
    итог.числа.записейВЛенте = записи.length;
    итог.ок = записи.length > 0;
    if (!записи.length) итог.замечания.push('в ленте не нашлось ни одной записи');
    return итог;
  }

  if (источник.type === 'json') {
    let данные;
    try {
      данные = JSON.parse(ответ.тело);
    } catch (ошибка) {
      итог.замечания.push(`ответ не JSON: ${ошибка.message}`);
      return итог;
    }
    const список = веб.взятьПуть(данные, источник.items);
    const шаблон = new RegExp(источник.extract.item);
    const сИдентификатором = Array.isArray(список) ? список.filter((э) => шаблон.test(String(веб.взятьПуть(э, источник.extract.itemField || 'name') ?? ''))).length : 0;
    итог.числа.записей = Array.isArray(список) ? список.length : 0;
    итог.числа.сИдентификатором = сИдентификатором;
    итог.ок = сИдентификатором > 0;
    if (!итог.ок) итог.замечания.push('правило item не даёт идентификатор ни у одной записи');
    return итог;
  }

  if (источник.type === 'html') {
    const совпадений = [...ответ.тело.matchAll(new RegExp(источник.extract.item, 'g'))].length;
    итог.числа.карточек = совпадений;
    итог.ок = совпадений > 0;
    if (!совпадений) итог.замечания.push('правило item не нашло карточек на первой странице');
    return итог;
  }

  if (источник.type === 'page') {
    const заполнено = Object.entries(источник.extract.fields || {})
      .filter(([, шаблон]) => веб.взять(ответ.тело, шаблон) !== null);
    итог.числа.полейЗаполнено = `${заполнено.length} из ${Object.keys(источник.extract.fields || {}).length}`;
    итог.ок = заполнено.length > 0;
    if (!итог.ок) итог.замечания.push('ни одно поле не нашлось на странице');
    return итог;
  }

  итог.замечания.push(`тип ${источник.type} не проверяется`);
  return итог;
}

(async () => {
  const арг = аргументы(process.argv.slice(2));
  let источники = состояние.источники();
  if (арг.источник) источники = источники.filter((и) => и.name === арг.источник);
  if (арг.проект) источники = источники.filter((и) => и.проект === арг.проект);
  if (!источники.length) {
    console.error('нечего проверять: под условия не подошёл ни один источник');
    process.exitCode = 1;
    return;
  }

  const итоги = [];
  for (const источник of источники) {
    const метка = `${источник.проект}/${источник.name}`;
    try {
      const итог = await проверить(источник);
      итоги.push(итог);
      const числа = Object.entries(итог.числа).map(([к, з]) => `${к}: ${з}`).join(', ');
      console.log(`${итог.ок ? 'ок  ' : 'НЕТ '} ${метка} — ${числа}${итог.замечания.length ? `; ${итог.замечания.join('; ')}` : ''}`);
    } catch (ошибка) {
      итоги.push({ проект: источник.проект, источник: источник.name, тип: источник.type, ок: false, замечания: [String(ошибка.message || ошибка)] });
      console.log(`НЕТ  ${метка} — ${String(ошибка.message || ошибка)}`);
    }
  }

  const неГодных = итоги.filter((и) => !и.ок).length;
  console.log(`\nпроверено ${итоги.length}, годных ${итоги.length - неГодных}, проблемных ${неГодных}, запросов за час ${сеть.сколькоЗаЧас()}`);

  const файл = path.join(пути.СОСТОЯНИЕ, 'проверка-источников.json');
  fs.mkdirSync(path.dirname(файл), { recursive: true });
  fs.writeFileSync(файл, `${JSON.stringify({ проверено: new Date().toISOString(), итоги }, null, 1)}\n`, 'utf8');
  if (неГодных) process.exitCode = 1;
})();
