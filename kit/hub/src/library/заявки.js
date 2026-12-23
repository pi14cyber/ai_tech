'use strict';

/**
 * Очередь заявок на сбор и её применение.
 *
 * Проект кладёт заявку в проекты/<проект>/заявки/, наблюдатель разбирает её здесь:
 * проверяет, применяет источники в kit/state/subscriptions.json, пишет проекты/<проект>/стор/status.json
 * и меняет статус файла в проекты/<проект>/заявки на applied или rejected.
 *
 * Версия 1 — плоский список каналов Telegram (`channels`).
 * Версия 2 — список источников с типом (`sources`), см. проекты/ФОРМА.md.
 */

const fs = require('node:fs');
const path = require('node:path');

const пути = require('../../config/paths');
const КОРЕНЬ = пути.КОРЕНЬ;
const ЗАЯВКИ = пути.ПРОЕКТЫ;
const ХРАНИЛИЩЕ = пути.ПРОЕКТЫ;
const СОСТОЯНИЕ = пути.СОСТОЯНИЕ;
const ПОДПИСКИ = path.join(СОСТОЯНИЕ, 'subscriptions.json');
const ОБРАЗЕЦ = 'пример-заявки.json';

/** Папка заявок проекта: один плоский список, статус лежит внутри файла. */
function папки(проект) {
  return path.join(ЗАЯВКИ, проект, 'заявки');
}

/** Папка результатов проекта: проекты/<проект>/стор. */
function папкаСтора(проект) {
  return path.join(ХРАНИЛИЩЕ, проект, 'стор');
}

const ПРИОРИТЕТЫ = new Set(['high', 'normal', 'low']);
const РЕЖИМЫ = new Set(['новое', 'история']);
const ТИПЫ = new Set(['telegram', 'json', 'rss', 'html', 'page']);
const ВИДЫ_ПАГИНАЦИИ = new Set(['query', 'sitemap', 'none']);
const МАКС_КАНАЛОВ = 20;
const МАКС_ИСТОЧНИКОВ = 20;
const ИМЯ_КАНАЛА = /^[A-Za-z0-9_]{4,64}$/;
const ИМЯ_ПРОЕКТА = /^[A-Za-z0-9_-]{1,40}$/;
const ИМЯ_ИСТОЧНИКА = /^[a-z0-9_-]{1,32}$/;

function прочитатьJson(файл) {
  const текст = fs.readFileSync(файл, 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(текст);
}

function записатьJson(файл, данные) {
  fs.mkdirSync(path.dirname(файл), { recursive: true });
  const временный = `${файл}.tmp-${process.pid}`;
  fs.writeFileSync(временный, `${JSON.stringify(данные, null, 1)}\n`, 'utf8');
  fs.renameSync(временный, файл);
}

function строки(значение) {
  if (!Array.isArray(значение)) return null;
  return значение.every((э) => typeof э === 'string') ? значение.map((э) => э.trim()).filter(Boolean) : null;
}

function целое(значение, минимум, максимум) {
  const ч = Number(значение);
  if (!Number.isInteger(ч) || ч < минимум) return false;
  return максимум === undefined || ч <= максимум;
}

function группВРегулярке(исходник) {
  let счёт = 0;
  for (let i = 0; i < исходник.length; i += 1) {
    const с = исходник[i];
    if (с === '\\') {
      i += 1;
      continue;
    }
    if (с === '(' && исходник[i + 1] !== '?') счёт += 1;
  }
  return счёт;
}

function проверитьРегулярку(значение, где, ошибки) {
  if (typeof значение !== 'string' || !значение) {
    ошибки.push(`${где}: строка с регулярным выражением`);
    return;
  }
  try {
    new RegExp(значение);
  } catch (ошибка) {
    ошибки.push(`${где}: не компилируется — ${ошибка.message}`);
    return;
  }
  const групп = группВРегулярке(значение);
  if (групп !== 1) ошибки.push(`${где}: нужна ровно одна группа, найдено ${групп}`);
}

/** Шаблон-фильтр: группа не нужна, важно только, что выражение компилируется. */
function проверитьШаблон(значение, где, ошибки) {
  if (typeof значение !== 'string' || !значение) {
    ошибки.push(`${где}: строка с регулярным выражением`);
    return;
  }
  try {
    new RegExp(значение);
  } catch (ошибка) {
    ошибки.push(`${где}: не компилируется — ${ошибка.message}`);
  }
}

function проверитьАдрес(значение, где, ошибки) {
  if (typeof значение !== 'string' || !значение) {
    ошибки.push(`${где}: адрес https://`);
    return;
  }
  let адрес;
  try {
    адрес = new URL(значение);
  } catch {
    ошибки.push(`${где}: не разбирается как адрес`);
    return;
  }
  if (адрес.protocol !== 'https:') ошибки.push(`${где}: только https`);
}

function проверитьПоляРегулярками(значение, где, ошибки) {
  if (значение === undefined) return;
  if (!значение || typeof значение !== 'object' || Array.isArray(значение)) {
    ошибки.push(`${где}: объект «поле записи → регулярное выражение»`);
    return;
  }
  for (const [поле, шаблон] of Object.entries(значение)) {
    проверитьРегулярку(шаблон, `${где}.${поле}`, ошибки);
  }
}

/** Необязательный блок archives: pagePdf и/или documents (ссылки на PDF в записи). */
function проверитьАрхивы(значение, где, ошибки) {
  if (значение === undefined) return;
  if (!значение || typeof значение !== 'object' || Array.isArray(значение)) {
    ошибки.push(`${где}: объект archives`);
    return;
  }
  if (значение.pagePdf !== undefined && typeof значение.pagePdf !== 'boolean') {
    ошибки.push(`${где}.pagePdf: true или false`);
  }
  if (значение.documents !== undefined) {
    const д = значение.documents;
    if (!д || typeof д !== 'object' || Array.isArray(д)) {
      ошибки.push(`${где}.documents: объект`);
    } else {
      if (д.linkPattern !== undefined) {
        проверитьШаблон(д.linkPattern, `${где}.documents.linkPattern`, ошибки);
      }
      if (д.maxFiles !== undefined && !целое(д.maxFiles, 1, 50)) {
        ошибки.push(`${где}.documents.maxFiles: целое 1–50`);
      }
      if (д.maxBytes !== undefined && !целое(д.maxBytes, 1024, 100 * 1024 * 1024)) {
        ошибки.push(`${где}.documents.maxBytes: целое 1024–104857600`);
      }
    }
  }
}

function нормализоватьАрхивы(значение) {
  if (!значение || typeof значение !== 'object' || Array.isArray(значение)) return undefined;
  const итог = {};
  if (значение.pagePdf !== undefined) итог.pagePdf = Boolean(значение.pagePdf);
  if (значение.documents && typeof значение.documents === 'object' && !Array.isArray(значение.documents)) {
    итог.documents = {
      linkPattern: значение.documents.linkPattern ?? '\\.pdf(?:[?#]|$)',
      maxFiles: Number(значение.documents.maxFiles ?? 5),
      maxBytes: Number(значение.documents.maxBytes ?? 100 * 1024 * 1024),
    };
  }
  return Object.keys(итог).length ? итог : undefined;
}

function проверитьПоляПутями(значение, где, ошибки) {
  if (значение === undefined) return;
  if (!значение || typeof значение !== 'object' || Array.isArray(значение)) {
    ошибки.push(`${где}: объект «поле записи → поле ответа»`);
    return;
  }
  for (const [поле, путь] of Object.entries(значение)) {
    if (typeof путь !== 'string' || !путь) ошибки.push(`${где}.${поле}: строка с полем ответа`);
  }
}

/** Проверка каналов версии 1. */
function проверитьКаналы(заявка, ошибки) {
  if (!РЕЖИМЫ.has(String(заявка.mode || ''))) ошибки.push('mode: «новое» или «история»');

  const каналы = заявка.channels;
  if (!Array.isArray(каналы) || каналы.length === 0) {
    ошибки.push('channels: нужен хотя бы один канал');
    return;
  }
  if (каналы.length > МАКС_КАНАЛОВ) ошибки.push(`channels: не больше ${МАКС_КАНАЛОВ} каналов`);

  const видели = new Set();
  каналы.forEach((к, i) => {
    const где = `channels[${i}]`;
    if (!к || typeof к !== 'object') {
      ошибки.push(`${где}: должен быть объект`);
      return;
    }
    const имя = String(к.username || '').replace(/^@/, '');
    if (!ИМЯ_КАНАЛА.test(имя)) ошибки.push(`${где}.username: без «@», 4–64 символа латиницы, цифр и «_»`);
    if (видели.has(имя)) ошибки.push(`${где}.username: канал повторяется`);
    видели.add(имя);
    if (!ПРИОРИТЕТЫ.has(String(к.priority || ''))) ошибки.push(`${где}.priority: high, normal или low`);
    const since = Number(к.sinceId ?? 0);
    if (!Number.isInteger(since) || since < 0) ошибки.push(`${где}.sinceId: целое ≥ 0`);
    if (к.trackDeletions !== undefined && typeof к.trackDeletions !== 'boolean') {
      ошибки.push(`${где}.trackDeletions: true или false`);
    }
    if (к.filter !== undefined) {
      const х = строки(к.filter.hashtags ?? []);
      const с = строки(к.filter.keywords ?? []);
      if (х === null) ошибки.push(`${где}.filter.hashtags: массив строк`);
      if (с === null) ошибки.push(`${где}.filter.keywords: массив строк`);
    }
  });
}

function проверитьИсточник(источник, где, ошибки) {
  if (!источник || typeof источник !== 'object') {
    ошибки.push(`${где}: должен быть объект`);
    return;
  }
  if (!ИМЯ_ИСТОЧНИКА.test(String(источник.name || ''))) {
    ошибки.push(`${где}.name: латиница в нижнем регистре, цифры, «_» и «-», до 32 символов`);
  }
  const тип = String(источник.type || '');
  if (!ТИПЫ.has(тип)) {
    ошибки.push(`${где}.type: telegram, json, rss, html или page`);
    return;
  }
  if (!ПРИОРИТЕТЫ.has(String(источник.priority || ''))) ошибки.push(`${где}.priority: high, normal или low`);
  if (!РЕЖИМЫ.has(String(источник.mode || ''))) ошибки.push(`${где}.mode: «новое» или «история»`);

  const локатор = String(источник.locator || '').replace(/^@/, '');
  if (тип === 'telegram') {
    if (!ИМЯ_КАНАЛА.test(локатор)) ошибки.push(`${где}.locator: имя публичного канала без «@»`);
  } else {
    проверитьАдрес(локатор, `${где}.locator`, ошибки);
    проверитьАрхивы(источник.archives, `${где}.archives`, ошибки);
  }

  if (тип === 'telegram') {
    const since = Number(источник.sinceId ?? 0);
    if (!Number.isInteger(since) || since < 0) ошибки.push(`${где}.sinceId: целое ≥ 0`);
    if (источник.trackDeletions !== undefined && typeof источник.trackDeletions !== 'boolean') {
      ошибки.push(`${где}.trackDeletions: true или false`);
    }
    if (источник.filter !== undefined) {
      if (строки(источник.filter.hashtags ?? []) === null) ошибки.push(`${где}.filter.hashtags: массив строк`);
      if (строки(источник.filter.keywords ?? []) === null) ошибки.push(`${где}.filter.keywords: массив строк`);
    }
    return;
  }

  if (тип === 'json') {
    if (typeof источник.items !== 'string' || !источник.items) ошибки.push(`${где}.items: путь к массиву в ответе`);
    if (источник.request !== undefined) {
      const запрос = источник.request;
      if (!запрос || typeof запрос !== 'object' || Array.isArray(запрос)) {
        ошибки.push(`${где}.request: объект`);
      } else {
        if (запрос.headers !== undefined) {
          if (!запрос.headers || typeof запрос.headers !== 'object' || Array.isArray(запрос.headers)) {
            ошибки.push(`${где}.request.headers: объект «заголовок → значение»`);
          } else {
            for (const [имя, значение] of Object.entries(запрос.headers)) {
              if (typeof значение !== 'string') ошибки.push(`${где}.request.headers.${имя}: строка`);
            }
          }
        }
        if (запрос.pageParam !== undefined && (typeof запрос.pageParam !== 'string' || !запрос.pageParam)) {
          ошибки.push(`${где}.request.pageParam: имя параметра страницы`);
        }
        if (запрос.firstPage !== undefined && !целое(запрос.firstPage, 0)) {
          ошибки.push(`${где}.request.firstPage: целое ≥ 0`);
        }
      }
    }
    if (!источник.extract || typeof источник.extract !== 'object') {
      ошибки.push(`${где}.extract: правило извлечения`);
    } else {
      проверитьРегулярку(источник.extract.item, `${где}.extract.item`, ошибки);
      if (источник.extract.itemField !== undefined && typeof источник.extract.itemField !== 'string') {
        ошибки.push(`${где}.extract.itemField: имя поля ответа`);
      }
      проверитьПоляПутями(источник.extract.fields, `${где}.extract.fields`, ошибки);
      if (источник.extract.stripHtml !== undefined && строки(источник.extract.stripHtml) === null) {
        ошибки.push(`${где}.extract.stripHtml: массив строк`);
      }
    }
    return;
  }

  if (тип === 'rss') {
    проверитьПоляПутями(источник.extract?.fields, `${где}.extract.fields`, ошибки);
    return;
  }

  if (тип === 'html') {
    const п = источник.pagination;
    if (!п || typeof п !== 'object' || Array.isArray(п)) {
      ошибки.push(`${где}.pagination: объект с полем kind`);
    } else if (!ВИДЫ_ПАГИНАЦИИ.has(String(п.kind || ''))) {
      ошибки.push(`${где}.pagination.kind: query, sitemap или none`);
    } else if (п.kind === 'query') {
      if (typeof п.param !== 'string' || !п.param) ошибки.push(`${где}.pagination.param: имя параметра страницы`);
      if (!целое(п.firstPage, 1)) ошибки.push(`${где}.pagination.firstPage: целое ≥ 1`);
      if (п.maxPages !== undefined && !целое(п.maxPages, 1, 50)) ошибки.push(`${где}.pagination.maxPages: целое 1–50`);
    } else if (п.kind === 'sitemap') {
      проверитьАдрес(п.url, `${где}.pagination.url`, ошибки);
      проверитьШаблон(п.include, `${где}.pagination.include`, ошибки);
    }
    if (источник.detail !== undefined && typeof источник.detail !== 'boolean') {
      ошибки.push(`${где}.detail: true или false`);
    }
    if (!источник.extract || typeof источник.extract !== 'object') {
      ошибки.push(`${где}.extract: правило извлечения`);
    } else {
      const изКарты = п && typeof п === 'object' && п.kind === 'sitemap';
      if (!изКарты || источник.extract.item !== undefined) {
        проверитьРегулярку(источник.extract.item, `${где}.extract.item`, ошибки);
      }
      проверитьПоляРегулярками(источник.extract.fields, `${где}.extract.fields`, ошибки);
    }
    return;
  }

  if (тип === 'page') {
    проверитьПоляРегулярками(источник.extract?.fields, `${где}.extract.fields`, ошибки);
  }
}

/** Проверка источников версии 2. */
function проверитьИсточники(заявка, ошибки) {
  const источники = заявка.sources;
  if (!Array.isArray(источники) || источники.length === 0) {
    ошибки.push('sources: нужен хотя бы один источник');
    return;
  }
  if (источники.length > МАКС_ИСТОЧНИКОВ) ошибки.push(`sources: не больше ${МАКС_ИСТОЧНИКОВ} источников`);

  const видели = new Set();
  источники.forEach((и, i) => {
    const где = `sources[${i}]`;
    проверитьИсточник(и, где, ошибки);
    if (и && typeof и === 'object') {
      const имя = String(и.name || '');
      if (видели.has(имя)) ошибки.push(`${где}.name: источник повторяется`);
      видели.add(имя);
    }
  });
}

/** Возвращает массив причин отказа; пустой массив — заявка годная. */
function проверить(заявка) {
  if (!заявка || typeof заявка !== 'object' || Array.isArray(заявка)) {
    return ['заявка должна быть объектом JSON'];
  }
  const ошибки = [];
  if (!ИМЯ_ПРОЕКТА.test(String(заявка.project || ''))) {
    ошибки.push('project: буквы, цифры, «_» и «-», до 40 символов');
  }
  const версия = Number(заявка.version);
  if (версия === 2) проверитьИсточники(заявка, ошибки);
  else if (версия === 1) проверитьКаналы(заявка, ошибки);
  else ошибки.push('version: поддерживаются 1 (каналы) и 2 (источники)');
  return ошибки;
}

function нормализоватьИсточник(и) {
  const общий = {
    name: и.name,
    type: и.type,
    locator: String(и.locator).replace(/^@/, ''),
    priority: и.priority,
    mode: и.mode,
  };
  if (и.type === 'telegram') {
    return {
      ...общий,
      sinceId: Number(и.sinceId ?? 0),
      trackDeletions: Boolean(и.trackDeletions),
      filter: {
        hashtags: строки(и.filter?.hashtags ?? []) || [],
        keywords: строки(и.filter?.keywords ?? []) || [],
      },
    };
  }
  if (и.type === 'html') {
    return {
      ...общий,
      pagination: и.pagination.kind === 'sitemap'
        ? { kind: 'sitemap', url: и.pagination.url, include: и.pagination.include }
        : и.pagination.kind === 'query'
          ? { kind: 'query', param: и.pagination.param, firstPage: Number(и.pagination.firstPage), maxPages: Number(и.pagination.maxPages ?? 10) }
          : { kind: 'none' },
      detail: Boolean(и.detail),
      extract: {
        ...(и.extract.item ? { item: и.extract.item } : {}),
        fields: и.extract.fields || {},
      },
    };
  }
  if (и.type === 'json') {
    return {
      ...общий,
      request: {
        headers: и.request?.headers || {},
        pageParam: и.request?.pageParam ?? 'page',
        firstPage: Number(и.request?.firstPage ?? 0),
      },
      items: и.items,
      extract: {
        item: и.extract.item,
        itemField: и.extract.itemField || 'name',
        fields: и.extract.fields || {},
        stripHtml: и.extract.stripHtml || [],
      },
    };
  }
  if (и.type === 'rss') {
    return { ...общий, extract: { fields: и.extract?.fields || {} } };
  }
  return { ...общий, extract: { fields: и.extract?.fields || {} } };
}

function нормализовать(заявка) {
  if (Number(заявка.version) === 2) {
    return {
      project: заявка.project,
      version: 2,
      comment: typeof заявка.comment === 'string' ? заявка.comment.trim() : '',
      sources: заявка.sources.map((и) => {
        const нормальный = нормализоватьИсточник(и);
        const архивы = и.type === 'telegram' ? undefined : нормализоватьАрхивы(и.archives);
        return архивы ? { ...нормальный, archives: архивы } : нормальный;
      }),
    };
  }
  return {
    project: заявка.project,
    version: 1,
    mode: заявка.mode,
    comment: typeof заявка.comment === 'string' ? заявка.comment.trim() : '',
    channels: заявка.channels.map((к) => ({
      username: String(к.username).replace(/^@/, ''),
      priority: к.priority,
      sinceId: Number(к.sinceId ?? 0),
      trackDeletions: Boolean(к.trackDeletions),
      filter: {
        hashtags: строки(к.filter?.hashtags ?? []) || [],
        keywords: строки(к.filter?.keywords ?? []) || [],
      },
    })),
  };
}

function подписки() {
  if (!fs.existsSync(ПОДПИСКИ)) return { projects: {} };
  const данные = прочитатьJson(ПОДПИСКИ);
  if (!данные || typeof данные !== 'object' || !данные.projects) return { projects: {} };
  return данные;
}

function статус(проект) {
  const файл = path.join(папкаСтора(проект), 'status.json');
  if (!fs.existsSync(файл)) return { project: проект, channels: [], lastRequest: null, errors: [] };
  return прочитатьJson(файл);
}

function применитьИсточники(заявка) {
  const время = new Date().toISOString();
  const все = подписки();
  const проект = все.projects[заявка.project] || {};
  const было = Array.isArray(проект.sources) ? проект.sources : [];
  const по_имени = new Map(было.map((и) => [и.name, и]));
  for (const источник of заявка.sources) по_имени.set(источник.name, { ...источник, addedAt: время });
  все.projects[заявка.project] = {
    ...проект,
    updated: время,
    sources: [...по_имени.values()].sort((a, b) => a.name.localeCompare(b.name)),
  };
  записатьJson(ПОДПИСКИ, все);

  const текущий = статус(заявка.project);
  записатьJson(path.join(папкаСтора(заявка.project), 'status.json'), {
    ...текущий,
    project: заявка.project,
    updated: время,
    lastRequest: заявка.requestName,
    sources: все.projects[заявка.project].sources,
    errors: (текущий.errors || []).filter((э) => э.request !== заявка.requestName),
  });
  return все.projects[заявка.project].sources.length;
}

function применитьКаналы(заявка) {
  const время = new Date().toISOString();
  const все = подписки();
  const проект = все.projects[заявка.project] || {};
  const было = проект.channels || [];
  const по_имени = new Map(было.map((к) => [к.username, к]));
  for (const к of заявка.channels) по_имени.set(к.username, { ...к, addedAt: время });
  все.projects[заявка.project] = {
    ...проект,
    updated: время,
    channels: [...по_имени.values()].sort((a, b) => a.username.localeCompare(b.username)),
  };
  записатьJson(ПОДПИСКИ, все);

  const текущий = статус(заявка.project);
  записатьJson(path.join(папкаСтора(заявка.project), 'status.json'), {
    ...текущий,
    project: заявка.project,
    updated: время,
    lastRequest: заявка.requestName,
    channels: все.projects[заявка.project].channels,
    errors: (текущий.errors || []).filter((э) => э.request !== заявка.requestName),
  });
  return все.projects[заявка.project].channels.length;
}

function применить(заявка) {
  return Number(заявка.version) === 2 ? применитьИсточники(заявка) : применитьКаналы(заявка);
}

function свободноеИмя(проект) {
  const дата = new Date();
  const метка = `${дата.getFullYear()}${String(дата.getMonth() + 1).padStart(2, '0')}${String(дата.getDate()).padStart(2, '0')}`;
  const папка = папки(проект);
  fs.mkdirSync(папка, { recursive: true });
  for (let n = 1; n < 1000; n += 1) {
    const имя = `${проект}-${метка}-${n}.json`;
    if (!fs.existsSync(path.join(папка, имя)) && !fs.existsSync(path.join(папка, `${имя}.applied.json`))) return имя;
  }
  throw new Error('не нашлось свободного номера заявки за сегодня');
}

/** Кладёт заявку в плоский список проекта со статусом queued. Возвращает имя файла. */
function подать(заявка) {
  const ошибки = проверить(заявка);
  if (ошибки.length) {
    const err = new Error(`заявка не принята: ${ошибки.join('; ')}`);
    err.ошибки = ошибки;
    throw err;
  }
  const нормальная = нормализовать(заявка);
  const имя = свободноеИмя(нормальная.project);
  const папка = папки(нормальная.project);
  fs.mkdirSync(папка, { recursive: true });
  записатьJson(path.join(папка, имя), { ...нормальная, status: 'queued', queued_at: new Date().toISOString() });
  return имя;
}

/** Старые заявки из корня проектов раскладываются по папкам, чтобы не остались вне очереди. */
function разложитьСтарые() {
  for (const запись of fs.readdirSync(ЗАЯВКИ, { withFileTypes: true })) {
    if (!запись.isFile() || !запись.name.endsWith('.json') || запись.name === ОБРАЗЕЦ) continue;
    const файл = path.join(ЗАЯВКИ, запись.name);
    let заявка;
    try {
      заявка = прочитатьJson(файл);
    } catch {
      continue;
    }
    if (!ИМЯ_ПРОЕКТА.test(String(заявка.project || ''))) continue;
    const папка = папки(заявка.project);
    fs.mkdirSync(папка, { recursive: true });
    if (!заявка.status) заявка.status = 'queued';
    записатьJson(path.join(папка, запись.name), заявка);
    fs.rmSync(файл, { force: true });
  }
}

/** Все заявки проекта: обработанные тоже лежат здесь, но со статусом applied/rejected. */
function очередь(проект) {
  const папка = папки(проект);
  if (!fs.existsSync(папка)) return [];
  return fs.readdirSync(папка).filter((и) => и.endsWith('.json')).sort();
}

/** Разбирает заявки проектов. Возвращает {принято: [], отклонено: []}.
 *  Опция `живая` — функция от заявки, возвращает список причин отказа:
 *  так регламент «сайт без живой проверки не принимается» держится кодом, а не дисциплиной. */
function разобрать({ живая } = {}) {
  const итог = { принято: [], отклонено: [] };
  if (!fs.existsSync(ЗАЯВКИ)) return итог;
  разложитьСтарые();

  const проекты = fs.readdirSync(ЗАЯВКИ, { withFileTypes: true })
    .filter((з) => з.isDirectory() && ИМЯ_ПРОЕКТА.test(з.name))
    .map((з) => з.name)
    .sort();

  for (const проект of проекты) {
    const папка = папки(проект);
    fs.mkdirSync(папка, { recursive: true });

    for (const имя of очередь(проект)) {
      const файл = path.join(папка, имя);
      let заявка;
      try {
        заявка = прочитатьJson(файл);
      } catch (ошибка) {
        const причина = `файл не читается как JSON: ${ошибка.message}`;
        записатьJson(файл, { status: 'rejected', reason: причина, rejected_at: new Date().toISOString() });
        итог.отклонено.push({ имя, причина });
        continue;
      }

      if (заявка.status === 'applied' || заявка.status === 'rejected') continue;

      if (String(заявка.project || '') !== проект) {
        const причина = `проект в заявке (${заявка.project || 'нет'}) не совпадает с папкой ${проект}`;
        записатьJson(файл, { ...заявка, status: 'rejected', reason: причина, rejected_at: new Date().toISOString() });
        итог.отклонено.push({ имя, причина });
        continue;
      }

      const ошибки = проверить(заявка);
      if (ошибки.length) {
        записатьJson(файл, { ...заявка, status: 'rejected', reason: ошибки.join('; '), rejected_at: new Date().toISOString() });
        итог.отклонено.push({ имя, причина: ошибки.join('; ') });
        continue;
      }

      if (typeof живая === 'function') {
        const причиныЖивой = живая(заявка) || [];
        if (причиныЖивой.length) {
          записатьJson(файл, { ...заявка, status: 'rejected', reason: причиныЖивой.join('; '), rejected_at: new Date().toISOString() });
          итог.отклонено.push({ имя, причина: причиныЖивой.join('; ') });
          continue;
        }
      }

      const нормальная = нормализовать(заявка);
      нормальная.requestName = имя;
      const всего = применить(нормальная);
      записатьJson(файл, {
        ...нормальная,
        status: 'applied',
        applied_at: new Date().toISOString(),
        applied_by: 'scan-requests',
        total: всего,
      });
      const видов = нормальная.version === 2
        ? { вид: 'источников', элементов: нормальная.sources.length }
        : { вид: 'каналов', элементов: нормальная.channels.length };
      итог.принято.push({ имя, ...видов, всего, проект });
    }
  }
  return итог;
}

module.exports = {
  КОРЕНЬ,
  ЗАЯВКИ,
  ХРАНИЛИЩЕ,
  ПОДПИСКИ,
  папки,
  проверить,
  нормализовать,
  подать,
  разобрать,
  подписки,
  статус,
};
