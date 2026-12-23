'use strict';

/**
 * Сеть: общий persisted-планировщик хостов (пауза с джиттером, часовые бюджеты,
 * backoff на 403/429/5xx с Retry-After), проверка robots.txt.
 * Только GET, только https, представление честной строкой, без браузера.
 */

const fs = require('node:fs');
const path = require('node:path');
const { разобрать, проверить, путьЗапроса } = require('./роботс');
const планировщик = require('./планировщик');

const пути = require('../../config/paths');
const КОРЕНЬ = пути.КОРЕНЬ;
const КЭШ = path.join(пути.СОСТОЯНИЕ, 'robots');
const ПРЕДСТАВЛЕНИЕ = 'watcher/0.1 (+local collector; robots.txt respected)';
function представление() {
  const контакт = String(process.env.HUB_CONTACT_EMAIL || '').trim();
  return контакт ? `${ПРЕДСТАВЛЕНИЕ} contact:${контакт}` : ПРЕДСТАВЛЕНИЕ;
}
const СУТКИ = 24 * 60 * 60 * 1000;

const настройки = {
  ...планировщик.настройки,
  таймаутМс: 20000,
  черпатьРоботс: true,
};

const кэшРоботс = new Map();

function сколькоЗаЧас() {
  return планировщик.сколькоЗаЧас();
}

function сброситьСчётчики() {
  планировщик.сброситьСчётчики();
  кэшРоботс.clear();
}

/**
 * Один GET. Возвращает тело и заголовки; 304 — не ошибка, тело пустое.
 * Бросает, если бюджет исчерпан или сервер ответил ошибкой.
 */
async function получить(адрес, { заголовки = {}, etag, lastModified, таймаутМс } = {}) {
  const url = new URL(адрес);
  if (url.protocol !== 'https:') throw new Error(`только https: ${адрес}`);
  await планировщик.ожидатьСлот(адрес);
  const шапка = { 'user-agent': представление(), accept: '*/*', ...заголовки };
  if (etag) шапка['if-none-match'] = etag;
  if (lastModified) шапка['if-modified-since'] = lastModified;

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
  if (!ответ.ok && ответ.status !== 304) {
    const retryAfter = ответ.headers.get('retry-after');
    try { await ответ.body?.cancel?.(); } catch { /* */ }
    await планировщик.зафиксироватьИсход(адрес, { ok: false, status: ответ.status, retryAfter });
    throw new Error(`HTTP ${ответ.status}: ${адрес}`);
  }
  const тело = ответ.status === 304 ? '' : await расшифровать(ответ, тип);
  await планировщик.зафиксироватьИсход(адрес, { ok: true });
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
  etag,
  lastModified,
  таймаутМс,
  максимумБайт = 100 * 1024 * 1024,
} = {}) {
  const url = new URL(адрес);
  if (url.protocol !== 'https:') throw new Error(`только https: ${адрес}`);
  if (!Number.isFinite(максимумБайт) || максимумБайт <= 0) throw new Error('максимумБайт: положительное число');
  await планировщик.ожидатьСлот(адрес);
  const шапка = { 'user-agent': представление(), accept: '*/*', ...заголовки };
  if (etag) шапка['if-none-match'] = etag;
  if (lastModified) шапка['if-modified-since'] = lastModified;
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
  if (!ответ.ok && ответ.status !== 304) {
    const retryAfter = ответ.headers.get('retry-after');
    try { await ответ.body?.cancel?.(); } catch { /* */ }
    await планировщик.зафиксироватьИсход(адрес, { ok: false, status: ответ.status, retryAfter });
    throw new Error(`HTTP ${ответ.status}: ${адрес}`);
  }
  if (ответ.status === 304) {
    await планировщик.зафиксироватьИсход(адрес, { ok: true });
    return {
      статус: 304, буфер: Buffer.alloc(0), тип: ответ.headers.get('content-type') || '',
      etag: ответ.headers.get('etag') || etag || null,
      lastModified: ответ.headers.get('last-modified') || lastModified || null,
      url: ответ.url || адрес, bytes: 0,
    };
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
  await планировщик.зафиксироватьИсход(адрес, { ok: true });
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
    return {
      правила: данные.правила || [],
      crawlDelay: Math.max(0, Number(данные.crawlDelay) || 0),
    };
  } catch {
    return null;
  }
}

function вФайл(хост, правила, crawlDelay = 0) {
  fs.mkdirSync(КЭШ, { recursive: true });
  fs.writeFileSync(файлКэша(хост), JSON.stringify({
    до: Date.now() + СУТКИ,
    правила,
    crawlDelay: Number(crawlDelay) || 0,
  }, null, 1), 'utf8');
}

/** Правила для хоста: память → файл → загрузка. 404 означает «всё можно». */
async function роботс(адрес) {
  const url = new URL(адрес);
  if (!настройки.черпатьРоботс) return { правила: [], crawlDelay: 0, найдено: false, источник: 'выключено' };
  if (кэшРоботс.has(url.origin)) return кэшРоботс.get(url.origin);

  const изПамяти = изФайла(url.host);
  if (изПамяти) {
    const готово = { правила: изПамяти.правила, crawlDelay: изПамяти.crawlDelay, найдено: true, источник: 'файл' };
    await планировщик.установитьCrawlDelay(url.host, готово.crawlDelay);
    кэшРоботс.set(url.origin, готово);
    return готово;
  }

  let готово;
  try {
    const ответ = await получить(`${url.origin}/robots.txt`);
    готово = { ...разобрать(ответ.тело), источник: 'сеть' };
    вФайл(url.host, готово.правила, готово.crawlDelay);
  } catch (ошибка) {
    if (String(ошибка.message).includes('HTTP 404')) готово = { правила: [], crawlDelay: 0, найдено: false, источник: 'нет файла' };
    else if (String(ошибка.message).includes('HTTP 4')) готово = { правила: [], crawlDelay: 0, найдено: false, источник: 'нет доступа' };
    else throw ошибка;
  }
  await планировщик.установитьCrawlDelay(url.host, готово.crawlDelay || 0);
  кэшРоботс.set(url.origin, готово);
  return готово;
}

/** Можно ли ходить по адресу: решение с шаблоном, который его накрыл. */
async function доступ(адрес) {
  const правила = await роботс(адрес);
  return { ...проверить(правила.правила, путьЗапроса(адрес)), источник: правила.источник, crawlDelay: правила.crawlDelay || 0 };
}

module.exports = {
  ПРЕДСТАВЛЕНИЕ,
  представление,
  настройки,
  получить,
  получитьБуфер,
  роботс,
  доступ,
  сколькоЗаЧас,
  сброситьСчётчики,
};
