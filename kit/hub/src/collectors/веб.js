'use strict';

/**
 * Коллектор сайтов: лента (rss), список из JSON, список из HTML, одна страница.
 * Правило извлечения берётся из заявки, код площадку не знает.
 */

const { хэш, очиститьИдентификатор } = require('../archive/хранилище');

function очиститьРазметку(текст) {
  if (текст === null || текст === undefined) return null;
  const чистое = String(текст)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  return чистое || null;
}

function взять(текст, шаблон) {
  const выражение = шаблон instanceof RegExp ? шаблон : new RegExp(шаблон);
  const найдено = выражение.exec(String(текст || ''));
  return найдено ? найдено[1] : null;
}

function взятьПуть(объект, путь) {
  let текущий = объект;
  for (const кусок of String(путь || '').split('.').filter(Boolean)) {
    if (текущий === null || текущий === undefined) return undefined;
    текущий = текущий[кусок];
  }
  return текущий;
}

function адресСПараметром(база, имя, значение) {
  const url = new URL(база);
  url.searchParams.set(имя, String(значение));
  return url.toString();
}

function путьОтСсылки(ссылка, база) {
  try {
    return new URL(ссылка, база).pathname.replace(/^\/+|\/+$/g, '');
  } catch {
    return null;
  }
}

function слаг(адрес) {
  return очиститьИдентификатор(new URL(адрес).pathname.replace(/^\/|\/$/g, '')).slice(0, 60) || 'page';
}

/** Разбирает recordId и раскладывает поля по местам: title, text, остальное. */
function разложить(источник, сырые) {
  const поля = {};
  let title = null;
  let text = null;
  for (const [поле, значение] of Object.entries(сырые)) {
    if (значение === null || значение === undefined || значение === '') continue;
    if (поле === 'title') title = значение;
    else if (поле === 'text') text = значение;
    else поля[поле] = значение;
  }
  return { title, text, fields: поля };
}

function записиЛенты(xml) {
  const блоки = [...String(xml).matchAll(/<(item|entry)\b[\s\S]*?<\/\1>/g)].map((м) => м[0]);
  return блоки.map((блок) => {
    const title = взять(блок, /<title[^>]*>([\s\S]*?)<\/title>/);
    const guid = взять(блок, /<guid[^>]*>([\s\S]*?)<\/guid>/) || взять(блок, /<id>([\s\S]*?)<\/id>/);
    const ссылка = взять(блок, /<link[^>]*href="([^"]+)"/) || взять(блок, /<link>([\s\S]*?)<\/link>/);
    const дата = взять(блок, /<pubDate>([\s\S]*?)<\/pubDate>/)
      || взять(блок, /<published>([\s\S]*?)<\/published>/)
      || взять(блок, /<updated>([\s\S]*?)<\/updated>/);
    return {
      блок,
      идентификатор: очиститьРазметку(guid) || ссылка,
      link: очиститьРазметку(ссылка),
      title: очиститьРазметку(title),
      publishedAt: дата ? new Date(очиститьРазметку(дата)).toISOString() : null,
    };
  });
}

async function собратьЛенту(источник, п) {
  const ответ = await п.загрузить(источник.locator);
  const элементы = записиЛенты(ответ.тело);
  const записи = [];
  for (const элемент of элементы) {
    const путь = элемент.link ? путьОтСсылки(элемент.link, источник.locator) : null;
    const recordId = очиститьИдентификатор(путь || элемент.идентификатор || элемент.title || '');
    if (п.известные.has(recordId)) continue;
    const сырые = {};
    for (const [поле, тег] of Object.entries(источник.extract?.fields || {})) {
      сырые[поле] = очиститьРазметку(взять(элемент.блок, `<${тег}[^>]*>([\\s\\S]*?)</${тег}>`));
    }
    const { title, text, fields } = разложить(источник, { title: элемент.title, ...сырые });
    записи.push({ recordId, url: элемент.link, title, text, publishedAt: элемент.publishedAt, fields });
    п.известные.add(recordId);
    if (записи.length >= п.пределы.записей) break;
  }
  return { записи, страниц: 1 };
}

async function собратьСписокJson(источник, п) {
  const имяПараметра = источник.request?.pageParam || 'page';
  const смещение = Number(п.сСтраницы || 0);
  const первая = Number(источник.request?.firstPage ?? 0) + смещение;
  const история = источник.mode === 'история';
  const шаблон = new RegExp(источник.extract.item);
  const записи = [];
  let страниц = 0;
  let завершено = false;

  for (let i = 0; i < п.пределы.страниц; i += 1) {
    const адрес = адресСПараметром(источник.locator, имяПараметра, первая + i);
    const ответ = await п.загрузить(адрес, { заголовки: источник.request?.headers || {} });
    страниц += 1;
    let данные;
    try {
      данные = JSON.parse(ответ.тело);
    } catch {
      завершено = true;
      break;
    }
    const список = взятьПуть(данные, источник.items);
    if (!Array.isArray(список) || !список.length) {
      завершено = true;
      break;
    }

    let новых = 0;
    for (const элемент of список) {
      const значениеПоля = взятьПуть(элемент, источник.extract.itemField || 'name');
      const совпадение = шаблон.exec(String(значениеПоля ?? ''));
      const сырые = {};
      for (const [поле, свойство] of Object.entries(источник.extract.fields || {})) {
        const значение = взятьПуть(элемент, свойство);
        const вырезать = (источник.extract.stripHtml || []).includes(свойство);
        сырые[поле] = вырезать ? очиститьРазметку(значение) : (значение ?? null);
      }
      const { title, text, fields } = разложить(источник, сырые);
      const recordId = совпадение
        ? очиститьИдентификатор(совпадение[1])
        : `hash-${хэш({ title, text, fields }).slice(-16)}`;
      if (п.известные.has(recordId)) continue;
      записи.push({ recordId, url: null, title, text, publishedAt: null, fields });
      п.известные.add(recordId);
      новых += 1;
      if (записи.length >= п.пределы.записей) break;
    }
    // «Новое» останавливается на первой странице без новинок, «история» идёт до пустой страницы
    if (!история && !новых) break;
    if (записи.length >= п.пределы.записей) break;
  }
  return { записи, страниц, завершено, следующаяСтраница: смещение + страниц };
}

async function адресаИзКарты(источник, п) {
  const карта = источник.pagination;
  const ответ = await п.загрузить(карта.url);
  let адреса = [...ответ.тело.matchAll(/<loc>([^<]+)<\/loc>/g)].map((м) => м[1].trim());

  if (/<sitemapindex/i.test(ответ.тело)) {
    const вложенные = адреса.slice(0, 5);
    адреса = [];
    for (const вложенная of вложенные) {
      const дочерняя = await п.загрузить(вложенная);
      адреса.push(...[...дочерняя.тело.matchAll(/<loc>([^<]+)<\/loc>/g)].map((м) => м[1].trim()));
    }
  }

  const отбор = new RegExp(карта.include);
  return [...new Set(адреса.filter((а) => отбор.test(а)))];
}

async function карточка(адрес, источник, п) {
  const ответ = await п.загрузить(адрес);
  const сырые = {};
  for (const [поле, шаблон] of Object.entries(источник.extract.fields || {})) {
    сырые[поле] = очиститьРазметку(взять(ответ.тело, шаблон));
  }
  return { ...разложить(источник, сырые), url: адрес };
}

async function собратьСписокHtml(источник, п) {
  const записи = [];
  const пропущено = [];
  const смещение = Number(п.сСтраницы || 0);
  const история = источник.mode === 'история';
  let страниц = 0;
  let завершено = false;

  if (источник.pagination.kind === 'sitemap') {
    const адреса = await адресаИзКарты(источник, п);
    страниц += 1;
    for (const адрес of адреса) {
      const recordId = очиститьИдентификатор(путьОтСсылки(адрес, источник.locator) || адрес);
      if (п.известные.has(recordId)) continue;
      let карточка_;
      try {
        карточка_ = источник.detail
          ? await карточка(адрес, источник, п)
          : { title: null, text: null, fields: {}, url: адрес };
      } catch (ошибка) {
        пропущено.push({ url: адрес, причина: String(ошибка.message || ошибка) });
        continue;
      }
      записи.push({ ...карточка_, recordId, publishedAt: карточка_.publishedAt || null });
      п.известные.add(recordId);
      if (записи.length >= п.пределы.записей) break;
    }
    return { записи, страниц, пропущено, завершено: true, следующаяСтраница: 0 };
  }

  const страницы = источник.pagination.kind === 'query'
    ? Array.from({ length: п.пределы.страниц }, (_, i) => адресСПараметром(источник.locator, источник.pagination.param, Number(источник.pagination.firstPage) + смещение + i))
    : [источник.locator];

  for (let страница = 0; страница < страницы.length; страница += 1) {
    const адрес = страницы[страница];
    let ответ;
    try {
      ответ = await п.загрузить(адрес);
    } catch (ошибка) {
      пропущено.push({ url: адрес, причина: String(ошибка.message || ошибка) });
      break;
    }
    страниц += 1;
    const совпадения = [...ответ.тело.matchAll(new RegExp(источник.extract.item, 'g'))];
    if (!совпадения.length) {
      завершено = true;
      break;
    }
    const было = записи.length;

    for (let i = 0; i < совпадения.length; i += 1) {
      const совпадение = совпадения[i];
      const найденный = совпадение[1];
      const полный = new URL(найденный, адрес).toString();
      const recordId = очиститьИдентификатор(путьОтСсылки(найденный, адрес) || найденный);
      if (п.известные.has(recordId)) continue;

      let карточка_;
      try {
        if (источник.detail) {
          карточка_ = await карточка(полный, источник, п);
        } else {
          const конец = i + 1 < совпадения.length ? совпадения[i + 1].index : ответ.тело.length;
          const кусок = ответ.тело.slice(совпадение.index, конец);
          const сырые = {};
          for (const [поле, шаблон] of Object.entries(источник.extract.fields || {})) {
            сырые[поле] = очиститьРазметку(взять(кусок, шаблон));
          }
          карточка_ = { ...разложить(источник, сырые), url: полный };
        }
      } catch (ошибка) {
        пропущено.push({ url: полный, причина: String(ошибка.message || ошибка) });
        continue;
      }
      записи.push({ recordId, publishedAt: null, ...карточка_ });
      п.известные.add(recordId);
      if (записи.length >= п.пределы.записей) break;
    }
    if (записи.length >= п.пределы.записей) break;
    if (!история && записи.length === было) break;
  }
  return { записи, страниц, пропущено, завершено, следующаяСтраница: смещение + страниц };
}

async function собратьСтраницу(источник, п) {
  const ответ = await п.загрузить(источник.locator);
  const сырые = {};
  for (const [поле, шаблон] of Object.entries(источник.extract.fields || {})) {
    сырые[поле] = очиститьРазметку(взять(ответ.тело, шаблон));
  }
  const { title, text, fields } = разложить(источник, сырые);
  const отпечаток = хэш({ title, text, fields }).slice(-8);
  const recordId = `page-${слаг(источник.locator)}-${отпечаток}`;
  if (п.известные.has(recordId)) return { записи: [], страниц: 1 };
  return {
    записи: [{ recordId, url: источник.locator, title, text, publishedAt: null, fields }],
    страниц: 1,
  };
}

async function собрать(источник, п) {
  if (источник.type === 'rss') return собратьЛенту(источник, п);
  if (источник.type === 'json') return собратьСписокJson(источник, п);
  if (источник.type === 'html') return собратьСписокHtml(источник, п);
  if (источник.type === 'page') return собратьСтраницу(источник, п);
  throw new Error(`тип ${источник.type} не обслуживается веб-коллектором`);
}

module.exports = {
  очиститьРазметку,
  взять,
  взятьПуть,
  записиЛенты,
  адресаИзКарты,
  собрать,
  собратьЛенту,
  собратьСписокJson,
  собратьСписокHtml,
  собратьСтраницу,
};
