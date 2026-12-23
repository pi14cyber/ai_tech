'use strict';

/**
 * Импорт выгрузки Telegram Desktop (result.json) в записи watcher.
 * Один файл — один канал. Повторный запуск не дублирует записи.
 *
 *   node kit\tools\импорт-канала.js --файл <result.json> --проект MAI_documents --канал ivanov_NS_emotion
 */

const fs = require('node:fs');
const path = require('node:path');
const хранилище = require('../src/archive/хранилище.js');

const СПРАВКА = `Импорт канала из result.json.

  node kit\\tools\\импорт-канала.js --файл <result.json> --проект <проект> --канал <username> [--источник=<имя>]`;

function аргументы(список) {
  const итог = { файл: null, проект: null, канал: null, источник: null };
  for (let i = 0; i < список.length; i += 1) {
    const а = список[i];
    if (а === '--файл') итог.файл = список[(i += 1)];
    else if (а === '--проект') итог.проект = список[(i += 1)];
    else if (а === '--канал') итог.канал = список[(i += 1)];
    else if (а.startsWith('--источник=')) итог.источник = а.slice('--источник='.length);
    else if (а === '--справка' || а === '-h') итог.справка = true;
    else throw new Error(`неизвестный аргумент: ${а}`);
  }
  return итог;
}

function текстСообщения(значение) {
  if (typeof значение === 'string') return значение;
  if (Array.isArray(значение)) {
    return значение.map((часть) => (typeof часть === 'string' ? часть : часть?.text || '')).join('');
  }
  return '';
}

function заголовок(текст, id) {
  const первая = String(текст).split(/\r?\n/).map((с) => с.trim()).find(Boolean);
  if (!первая) return null;
  return первая.replace(/^[#*\s]+/, '').slice(0, 120);
}

function медиаТип(сообщение) {
  if (сообщение.photo) return 'photo';
  if (сообщение.video_file) return 'video';
  if (сообщение.voice_message) return 'voice';
  if (сообщение.audio_file) return 'audio';
  if (сообщение.file) return 'file';
  return null;
}

function main() {
  let а;
  try {
    а = аргументы(process.argv.slice(2));
  } catch (ошибка) {
    console.error(`ошибка: ${ошибка.message}\n${СПРАВКА}`);
    process.exit(2);
  }
  if (а.справка || !а.файл || !а.проект || !а.канал) {
    console.log(СПРАВКА);
    process.exit(а.справка ? 0 : 2);
  }
  if (!fs.existsSync(а.файл)) {
    console.error(`файла нет: ${а.файл}`);
    process.exit(2);
  }

  const экспорт = JSON.parse(fs.readFileSync(а.файл, 'utf8').replace(/^\uFEFF/, ''));
  const источник = а.источник || а.канал;
  const сообщения = Array.isArray(экспорт.messages) ? экспорт.messages : [];
  let создано = 0;
  let пропущено = 0;
  let служебных = 0;

  for (const сообщение of сообщения) {
    if (сообщение.type === 'service') {
      служебных += 1;
      continue;
    }
    const id = Number(сообщение.id);
    if (!Number.isInteger(id)) continue;
    const текст = текстСообщения(сообщение.text).trim();
    const медиа = медиаТип(сообщение);
    if (!текст && !медиа) continue;

    const поля = {};
    if (медиа) поля.media = медиа;
    if (Number.isFinite(Number(сообщение.views))) поля.views = Number(сообщение.views);
    if (сообщение.edited) поля.edited = сообщение.edited;
    if (сообщение.forwarded_from) поля.forwardedFrom = сообщение.forwarded_from;
    if (сообщение.reply_to_message_id) поля.replyTo = сообщение.reply_to_message_id;

    const итог = хранилище.записать({
      проект: а.проект,
      источник,
      sourceType: 'telegram',
      locator: `https://t.me/${а.канал.replace(/^@/, '')}`,
      recordId: `tg-${id}`,
      url: `https://t.me/${а.канал.replace(/^@/, '')}/${id}`,
      title: заголовок(текст, id),
      text: текст || null,
      publishedAt: сообщение.date || null,
      fields: поля,
    });
    if (итог.создано) создано += 1;
    else пропущено += 1;
  }

  console.log(`файл: ${path.basename(а.файл)}`);
  console.log(`проект ${а.проект}, источник ${источник}: создано ${создано}, уже было ${пропущено}, служебных ${служебных}`);
  console.log(`каталог: ${хранилище.каталог(а.проект, источник)}`);
}

main();
