'use strict';

/**
 * Хранилище: одна запись — один файл, повторов не создаёт.
 * Формат записи описан в docs/формат-записи.md.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const пути = require('../../config/paths');
const КОРЕНЬ = пути.КОРЕНЬ;
const ХРАНИЛИЩЕ = пути.ПРОЕКТЫ;

/** Папка результатов одного проекта: проекты/<проект>/стор. */
function папкаПроекта(проект) {
  return path.join(ХРАНИЛИЩЕ, проект, 'стор');
}

function каталог(проект, источник) {
  return path.join(папкаПроекта(проект), источник);
}

/** Идентификатор превращается в безопасное имя файла. */
function очиститьИдентификатор(recordId) {
  const чистое = String(recordId)
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^[._]+/, '')
    .slice(0, 120);
  if (!чистое) throw new Error(`пустой идентификатор записи: ${recordId}`);
  return чистое;
}

function имяФайла(recordId) {
  return `${очиститьИдентификатор(recordId)}.json`;
}

/** Устойчивая сериализация: одинаковые данные дают одинаковую строку. */
function канонический(значение) {
  if (Array.isArray(значение)) return `[${значение.map(канонический).join(',')}]`;
  if (значение && typeof значение === 'object') {
    const ключи = Object.keys(значение).sort();
    return `{${ключи.map((к) => `${JSON.stringify(к)}:${канонический(значение[к])}`).join(',')}}`;
  }
  return JSON.stringify(значение ?? null);
}

/** SHA-256 по канонической записи: без счётчиков, дат сборки и разметки. */
function хэш(значение) {
  const сумма = crypto.createHash('sha256').update(канонический(значение), 'utf8').digest('hex');
  return `sha256:${сумма.slice(0, 16)}`;
}

function записать({ проект, источник, sourceType, locator, recordId, url, title, text, publishedAt, fields, documents }) {
  const папка = каталог(проект, источник);
  fs.mkdirSync(папка, { recursive: true });
  const имя = имяФайла(recordId);
  const файл = path.join(папка, имя);
  if (fs.existsSync(файл)) return { создано: false, файл };

  const запись = {
    recordId: String(recordId),
    source: источник,
    sourceType,
    locator,
    url: url || null,
    title: title || null,
    text: text || null,
    publishedAt: publishedAt || null,
    fetchedAt: new Date().toISOString(),
    fields: fields && typeof fields === 'object' ? fields : {},
  };
  if (Array.isArray(documents) && documents.length) запись.documents = documents;
  запись.hash = хэш({ title: запись.title, text: запись.text, fields: запись.fields });

  const временный = `${файл}.tmp-${process.pid}`;
  fs.writeFileSync(временный, `${JSON.stringify(запись, null, 1)}\n`, 'utf8');
  fs.renameSync(временный, файл);

  const строка = JSON.stringify({
    recordId: запись.recordId,
    source: запись.source,
    sourceType: запись.sourceType,
    title: запись.title,
    publishedAt: запись.publishedAt,
    fetchedAt: запись.fetchedAt,
    file: имя,
    ...(запись.documents ? { documents: запись.documents.length } : {}),
  });
  fs.appendFileSync(path.join(папка, 'index.jsonl'), `${строка}\n`, 'utf8');
  return { создано: true, файл, запись };
}

/** Что уже лежит в каталоге источника: используется как «уже видели». */
function известные(проект, источник) {
  const папка = каталог(проект, источник);
  if (!fs.existsSync(папка)) return new Set();
  return new Set(
    fs.readdirSync(папка)
      .filter((и) => и.endsWith('.json'))
      .map((и) => и.slice(0, -'.json'.length)),
  );
}

function пересобратьИндекс(проект, источник) {
  const папка = каталог(проект, источник);
  if (!fs.existsSync(папка)) return 0;
  const строки = [];
  for (const имя of fs.readdirSync(папка).filter((и) => и.endsWith('.json')).sort()) {
    const запись = JSON.parse(fs.readFileSync(path.join(папка, имя), 'utf8'));
    строки.push(JSON.stringify({
      recordId: запись.recordId,
      source: запись.source,
      sourceType: запись.sourceType,
      title: запись.title,
      publishedAt: запись.publishedAt,
      fetchedAt: запись.fetchedAt,
      file: имя,
      ...(запись.documents ? { documents: запись.documents.length } : {}),
    }));
  }
  fs.writeFileSync(path.join(папка, 'index.jsonl'), строки.length ? `${строки.join('\n')}\n` : '', 'utf8');
  return строки.length;
}

function счёт(проект, источник) {
  return известные(проект, источник).size;
}

/** Последняя запись источника по времени сбора: нужно для типа `page`. */
function последняя(проект, источник) {
  const папка = каталог(проект, источник);
  if (!fs.existsSync(папка)) return null;
  let лучшая = null;
  for (const имя of fs.readdirSync(папка).filter((и) => и.endsWith('.json'))) {
    const запись = JSON.parse(fs.readFileSync(path.join(папка, имя), 'utf8'));
    if (!лучшая || String(запись.fetchedAt) > String(лучшая.fetchedAt)) лучшая = запись;
  }
  return лучшая;
}

module.exports = {
  КОРЕНЬ,
  ХРАНИЛИЩЕ,
  папкаПроекта,
  каталог,
  имяФайла,
  очиститьИдентификатор,
  канонический,
  хэш,
  записать,
  известные,
  пересобратьИндекс,
  счёт,
  последняя,
};
