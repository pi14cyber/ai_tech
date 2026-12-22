'use strict';

/**
 * Сеть: один GET за раз на хост, общий часовой предел, проверка robots.txt.
 * Только GET, только https, представление честной строкой, без браузера.
 */

const fs = require('node:fs');
const path = require('node:path');
const { разобрать, проверить, путьЗапроса } = require('./роботс');

const пути = require('../config/paths');
const КОРЕНЬ = пути.КОРЕНЬ;
const КЭШ = path.join(пути.СОСТОЯНИЕ, 'robots');
const ПРЕДСТАВЛЕНИЕ = 'watcher/0.1 (+local collector; robots.txt respected)';
const ЧАС = 60 * 60 * 1000;
const СУТКИ = 24 * ЧАС;

const настройки = {
  интервалХостаМс: 1000,
  максЗаЧас: 60,
  таймаутМс: 20000,
  черпатьРоботс: true,
};

const последнийЗапрос = new Map();
const журнал = [];
const кэшРоботс = new Map();
const ЖУРНАЛ = path.join(пути.СОСТОЯНИЕ, 'журнал-сети.json');

// Бюджет должен переживать перезапуск: наблюдатель работает отдельными проходами.
try {
  if (fs.existsSync(ЖУРНАЛ)) {
    const данные = JSON.parse(fs.readFileSync(ЖУРНАЛ, 'utf8'));
    const метки = Array.isArray(данные.запросы) ? данные.запросы : [];
    const граница = Date.now() - ЧАС;
    журнал.push(...метки.filter((м) => Number(м) > граница).sort((а, б) => а - б));
  }
} catch {
  // битый журнал не должен блокировать сбор
}

function сохранитьЖурнал() {
  try {
    fs.mkdirSync(path.dirname(ЖУРНАЛ), { recursive: true });
    fs.writeFileSync(ЖУРНАЛ, JSON.stringify({ запросы: журнал }, null, 1), 'utf8');
  } catch {
    // журнал — учёт, а не данные: сбой записи не повод терять запись источника
  }
}

const ждать = (мс) => new Promise((готово) => setTimeout(готово, мс));

function бюджетЦел() {
  const граница = Date.now() - ЧАС;
  while (журнал.length && журнал[0] < граница) журнал.shift();
  return журнал.length < настройки.максЗаЧас;
}

function сколькоЗаЧас() {
  бюджетЦел();
  return журнал.length;
}

function сброситьСчётчики() {
  журнал.length = 0;
  последнийЗапрос.clear();
  кэшРоботс.clear();
  сохранитьЖурнал();
}

async function придержатьХост(хост) {
  const прошлый = последнийЗапрос.get(хост) || 0;
  const пауза = настройки.интервалХостаМс - (Date.now() - прошлый);
  if (пауза > 0) await ждать(пауза);
  последнийЗапрос.set(хост, Date.now());
}

/**
 * Один GET. Возвращает тело и заголовки; 304 — не ошибка, тело пустое.
 * Бросает, если бюджет исчерпан или сервер ответил ошибкой.
 */
async function получить(адрес, { заголовки = {}, etag, lastModified, таймаутМс } = {}) {
  const url = new URL(адрес);
  if (url.protocol !== 'https:') throw new Error(`только https: ${адрес}`);
  if (!бюджетЦел()) throw new Error(`часовой бюджет сети исчерпан (${настройки.максЗаЧас} запросов)`);

  await придержатьХост(url.host);
  const шапка = { 'user-agent': ПРЕДСТАВЛЕНИЕ, accept: '*/*', ...заголовки };
  if (etag) шапка['if-none-match'] = etag;
  if (lastModified) шапка['if-modified-since'] = lastModified;

  журнал.push(Date.now());
  сохранитьЖурнал();
  let ответ;
  try {
    ответ = await fetch(адрес, {
      headers: шапка,
      redirect: 'follow',
      signal: AbortSignal.timeout(таймаутМс || настройки.таймаутМс),
    });
  } catch (ошибка) {
    throw new Error(`сеть: ${адрес} — ${ошибка.message}`);
  }
  const тип = ответ.headers.get('content-type') || '';
  const тело = ответ.status === 304 ? '' : await расшифровать(ответ, тип);
  if (!ответ.ok && ответ.status !== 304) {
    throw new Error(`HTTP ${ответ.status}: ${адрес}`);
  }
  return {
    статус: ответ.status,
    тело,
    etag: ответ.headers.get('etag'),
    lastModified: ответ.headers.get('last-modified'),
    тип,
    url: ответ.url || адрес,
  };
}

/**
 * Бинарный GET (например, прилинкованный PDF): те же https, пауза на хост и
 * часовой бюджет, что и у текстового получить(). Тело читается потоком с
 * ограничением размера, чтобы не утащить в память гигантский файл.
 */
async function получитьБуфер(адрес, {
  заголовки = {},
  таймаутМс,
  максимумБайт = 100 * 1024 * 1024,
} = {}) {
  const url = new URL(адрес);
  if (url.protocol !== 'https:') throw new Error(`только https: ${адрес}`);
  if (!Number.isFinite(максимумБайт) || максимумБайт <= 0) throw new Error('максимумБайт: положительное число');
  if (!бюджетЦел()) throw new Error(`часовой бюджет сети исчерпан (${настройки.максЗаЧас} запросов)`);

  await придержатьХост(url.host);
  const шапка = { 'user-agent': ПРЕДСТАВЛЕНИЕ, accept: '*/*', ...заголовки };
  журнал.push(Date.now());
  сохранитьЖурнал();
  let ответ;
  try {
    ответ = await fetch(адрес, {
      headers: шапка,
      redirect: 'follow',
      signal: AbortSignal.timeout(таймаутМс || настройки.таймаутМс),
    });
  } catch (ошибка) {
    throw new Error(`сеть: ${адрес} — ${ошибка.message}`);
  }
  const итоговый = new URL(ответ.url || адрес);
  if (итоговый.protocol !== 'https:') {
    try { await ответ.body?.cancel?.(); } catch { /* */ }
    throw new Error(`редирект на не-https: ${итоговый.toString()}`);
  }
  if (!ответ.ok) {
    try { await ответ.body?.cancel?.(); } catch { /* */ }
    throw new Error(`HTTP ${ответ.status}: ${адрес}`);
  }
  const длина = Number(ответ.headers.get('content-length') || 0);
  if (Number.isFinite(длина) && длина > максимумБайт) {
    try { await ответ.body?.cancel?.(); } catch { /* */ }
    throw new Error(`файл больше лимита ${максимумБайт} байт: ${адрес}`);
  }
  const части = [];
  let всего = 0;
  if (ответ.body?.getReader) {
    const читатель = ответ.body.getReader();
    try {
      while (true) {
        const { done, value } = await читатель.read();
        if (done) break;
        всего += value.byteLength;
        if (всего > максимумБайт) {
          try { await читатель.cancel(); } catch { /* */ }
          throw new Error(`файл больше лимита ${максимумБайт} байт: ${адрес}`);
        }
        части.push(Buffer.from(value));
      }
    } finally {
      try { читатель.releaseLock(); } catch { /* */ }
    }
  } else {
    const буфер = Buffer.from(await ответ.arrayBuffer());
    if (буфер.length > максимумБайт) throw new Error(`файл больше лимита ${максимумБайт} байт: ${адрес}`);
    части.push(буфер);
  }
  const буфер = Buffer.concat(части);
  return {
    статус: ответ.status,
    буфер,
    тип: ответ.headers.get('content-type') || '',
    etag: ответ.headers.get('etag'),
    lastModified: ответ.headers.get('last-modified'),
    url: ответ.url || адрес,
    bytes: буфер.length,
  };
}

/**
 * Кодировку берём из заголовка, иначе из <meta charset>. Российские площадки
 * до сих пор отдают windows-1251, а fetch по умолчанию считает UTF-8.
 */
async function расшифровать(ответ, тип) {
  const буфер = await ответ.arrayBuffer();
  let кодировка = (тип.match(/charset=([^;]+)/i) || [])[1];
  if (!кодировка) {
    const начало = Buffer.from(буфер).subarray(0, 2048).toString('latin1');
    кодировка = (начало.match(/<meta[^>]+charset=["']?([A-Za-z0-9_-]+)/i) || [])[1];
  }
  const имя = String(кодировка || 'utf-8').trim().toLowerCase();
  try {
    return new TextDecoder(имя === 'utf8' ? 'utf-8' : имя).decode(буфер);
  } catch {
    return new TextDecoder('utf-8').decode(буфер);
  }
}

function файлКэша(хост) {
  return path.join(КЭШ, `${хост.replace(/[^A-Za-z0-9._-]+/g, '_')}.json`);
}

function изФайла(хост) {
  const файл = файлКэша(хост);
  if (!fs.existsSync(файл)) return null;
  try {
    const данные = JSON.parse(fs.readFileSync(файл, 'utf8'));
    if (!данные.до || данные.до < Date.now()) return null;
    return данные.правила || [];
  } catch {
    return null;
  }
}

function вФайл(хост, правила) {
  fs.mkdirSync(КЭШ, { recursive: true });
  fs.writeFileSync(файлКэша(хост), JSON.stringify({ до: Date.now() + СУТКИ, правила }, null, 1), 'utf8');
}

/** Правила для хоста: память → файл → загрузка. 404 означает «всё можно». */
async function роботс(адрес) {
  const url = new URL(адрес);
  if (!настройки.черпатьРоботс) return { правила: [], crawlDelay: 0, найдено: false, источник: 'выключено' };
  if (кэшРоботс.has(url.origin)) return кэшРоботс.get(url.origin);

  const изПамяти = изФайла(url.host);
  if (изПамяти) {
    const готово = { правила: изПамяти, crawlDelay: 0, найдено: true, источник: 'файл' };
    кэшРоботс.set(url.origin, готово);
    return готово;
  }

  let готово;
  try {
    const ответ = await получить(`${url.origin}/robots.txt`);
    готово = { ...разобрать(ответ.тело), источник: 'сеть' };
    вФайл(url.host, готово.правила);
  } catch (ошибка) {
    if (String(ошибка.message).includes('HTTP 404')) готово = { правила: [], crawlDelay: 0, найдено: false, источник: 'нет файла' };
    else if (String(ошибка.message).includes('HTTP 4')) готово = { правила: [], crawlDelay: 0, найдено: false, источник: 'нет доступа' };
    else throw ошибка;
  }
  кэшРоботс.set(url.origin, готово);
  return готово;
}

/** Можно ли ходить по адресу: решение с шаблоном, который его накрыл. */
async function доступ(адрес) {
  const правила = await роботс(адрес);
  return { ...проверить(правила.правила, путьЗапроса(адрес)), источник: правила.источник };
}

module.exports = {
  ПРЕДСТАВЛЕНИЕ,
  настройки,
  получить,
  получитьБуфер,
  роботс,
  доступ,
  сколькоЗаЧас,
  сброситьСчётчики,
};
