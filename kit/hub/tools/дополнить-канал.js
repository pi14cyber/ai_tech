#!/usr/bin/env node
'use strict';

/**
 * Добор новинок канала через публичное превью t.me/s.
 * Читает страницу ?after=<id>, разбирает посты и пишет недостающие записи.
 *
 *   node kit\tools\дополнить-канал.js --проект MAI_documents --канал ivanov_NS_emotion --после 374
 */

const path = require('node:path');
const хранилище = require('../src/archive/хранилище.js');
const { получить } = require('../src/collectors/сеть.js');

const СПРАВКА = `Добор канала из t.me/s.

  node kit\\tools\\дополнить-канал.js --проект <проект> --канал <username> --после <id> [--источник=<имя>]`;

function аргументы(список) {
  const итог = { проект: null, канал: null, после: null, источник: null };
  for (let i = 0; i < список.length; i += 1) {
    const а = список[i];
    if (а === '--проект') итог.проект = список[(i += 1)];
    else if (а === '--канал') итог.канал = список[(i += 1)];
    else if (а === '--после') итог.после = Number(список[(i += 1)]);
    else if (а.startsWith('--источник=')) итог.источник = а.slice('--источник='.length);
    else if (а === '--справка' || а === '-h') итог.справка = true;
    else throw new Error(`неизвестный аргумент: ${а}`);
  }
  return итог;
}

function расшить(текст) {
  return String(текст)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&laquo;/g, '«')
    .replace(/&raquo;/g, '»')
    .replace(/&mdash;/g, '—')
    .replace(/&ndash;/g, '–')
    .replace(/&#(\d+);/g, (_, код) => String.fromCodePoint(Number(код)))
    .replace(/\s+\n/g, '\n')
    .trim();
}

function посты(html, канал) {
  const найдено = [];
  for (const кусок of html.split('tgme_widget_message_wrap')) {
    const dataPost = /data-post="([^"]+)"/.exec(кусок)?.[1];
    if (!dataPost || !dataPost.startsWith(`${канал}/`)) continue;
    const id = Number(dataPost.split('/').pop());
    if (!Number.isInteger(id)) continue;
    const текстHtml = /tgme_widget_message_text[^>]*>([\s\S]*?)<\/div>/.exec(кусок)?.[1] || '';
    const время = /<time[^>]*datetime="([^"]+)"/.exec(кусок)?.[1] || null;
    const просмотры = /tgme_widget_message_views[^>]*>([^<]+)</.exec(кусок)?.[1] || null;
    const медиа = /tgme_widget_message_(photo|video|voice|audio|document)/.exec(кусок)?.[1] || null;
    const текст = расшить(текстHtml);
    if (!текст && !медиа) continue;
    найдено.push({ id, текст, время, просмотры, медиа });
  }
  return найдено;
}

async function main() {
  let а;
  try {
    а = аргументы(process.argv.slice(2));
  } catch (ошибка) {
    console.error(`ошибка: ${ошибка.message}\n${СПРАВКА}`);
    process.exit(2);
  }
  if (а.справка || !а.проект || !а.канал || !Number.isInteger(а.после)) {
    console.log(СПРАВКА);
    process.exit(а.справка ? 0 : 2);
  }

  const канал = а.канал.replace(/^@/, '');
  const источник = а.источник || канал;
  const адрес = `https://t.me/s/${канал}?after=${а.после}`;
  const страница = await получить(адрес);
  const найдено = посты(страница.тело, канал).filter((п) => п.id > а.после).sort((х, у) => х.id - у.id);
  if (!найдено.length) {
    console.log(`новых постов после ${а.после} нет`);
    return;
  }

  let создано = 0;
  let уже = 0;
  for (const пост of найдено) {
    const поля = {};
    if (пост.медиа) поля.media = пост.медиа;
    if (пост.просмотры) поля.views = пост.просмотры;
    const итог = хранилище.записать({
      проект: а.проект,
      источник,
      sourceType: 'telegram',
      locator: `https://t.me/${канал}`,
      recordId: `tg-${пост.id}`,
      url: `https://t.me/${канал}/${пост.id}`,
      title: пост.текст.split(/\r?\n/).map((с) => с.trim()).find(Boolean)?.slice(0, 120) || null,
      text: пост.текст || null,
      publishedAt: пост.время,
      fields: поля,
    });
    if (итог.создано) создано += 1;
    else уже += 1;
  }

  const ids = найдено.map((п) => п.id);
  const дыры = [];
  for (let i = 1; i < ids.length; i += 1) {
    if (ids[i] - ids[i - 1] > 1) дыры.push(`${ids[i - 1]}→${ids[i]}`);
  }
  console.log(`после ${а.после}: постов ${найдено.length}, создано ${создано}, уже было ${уже}`);
  console.log(`ids: ${ids.join(' ')}`);
  if (дыры.length) console.log(`пропуски в нумерации: ${дыры.join(', ')}`);
  console.log(`каталог: ${хранилище.каталог(а.проект, источник)}`);
}

main().catch((ошибка) => {
  console.error(`не добрано: ${ошибка.message}`);
  process.exit(4);
});
