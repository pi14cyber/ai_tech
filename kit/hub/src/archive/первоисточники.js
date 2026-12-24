'use strict';

/**
 * Первоисточники: неизменяемый PDF + манифест в архиве хаба, TXT и указатель
 * в проекте. PDF — доказательство, TXT — только производная из PDF.
 *
 * Раскладка (kit/docs/план-hub-сбора.md, раздел 1.2):
 *   хранилище/первоисточники/<docId>.pdf
 *   хранилище/первоисточники/<docId>.json
 *   хранилище/первоисточники/index.jsonl
 *   проекты/<проект>/стор/<источник>/первоисточники/<docId>.txt
 *   проекты/<проект>/стор/<источник>/первоисточники/<docId>.json
 *   проекты/<проект>/стор/<источник>/первоисточники/index.jsonl
 *
 * docId — первые 16 hex от sha256 PDF. Один и тот же PDF не сохраняется дважды:
 * новые project/source/url дописываются в captures[] манифеста.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const ПОРОГ_СИМВОЛОВ_НА_СТРАНИЦУ = 50;
const ИМЯ_ПРОЕКТА = /^[A-Za-z0-9_-]{1,40}$/;
const ИМЯ_ИСТОЧНИКА = /^[a-z0-9_-]{1,32}$/;
const DOC_ID = /^[0-9a-f]{16}$/;
const ВИДЫ = new Set(['авто', 'страница', 'документ']);

function хэшБуфера(буфер) {
  return crypto.createHash('sha256').update(буфер).digest('hex');
}

function хэшСтроки(текст) {
  return crypto.createHash('sha256').update(Buffer.from(String(текст), 'utf8')).digest('hex');
}

function проверитьPdf(буфер, откуда = 'PDF') {
  if (!Buffer.isBuffer(буфер) || буфер.length < 5 || !буфер.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
    throw new Error(`${откуда}: файл не начинается с %PDF-`);
  }
  return буфер;
}

function docIdИзSha(ша) {
  const полный = String(ша || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(полный)) throw new Error(`ожидался sha256 из 64 hex: ${ша}`);
  return полный.slice(0, 16);
}

/** Число страниц из PDF без внешних библиотек; при отсутствии — null. */
function числоPdfСтраниц(буфер) {
  const текст = Buffer.from(буфер).toString('latin1');
  // /Count встречается и вне дерева страниц (например, в закладках) и может
  // быть больше фактического числа страниц. Сначала считаем листья Page.
  const страницы = (текст.match(/\/Type\s*\/Page(?!s)/g) || []).length;
  if (страницы) return страницы;
  const счётчики = [...текст.matchAll(/\/Count\s+(\d+)/g)].map((м) => Number(м[1]));
  if (счётчики.length) return Math.max(...счётчики);
  return null;
}

function проверитьИмена(проект, источник) {
  if (!ИМЯ_ПРОЕКТА.test(String(проект || ''))) {
    throw new Error('проект: буквы, цифры, «_» и «-», до 40 символов');
  }
  if (!ИМЯ_ИСТОЧНИКА.test(String(источник || ''))) {
    throw new Error('источник: латиница в нижнем регистре, цифры, «_» и «-», до 32 символов');
  }
}

function проверитьHttps(адрес, что = 'адрес') {
  let url;
  try {
    url = new URL(String(адрес));
  } catch {
    throw new Error(`${что}: не разбирается как URL: ${адрес}`);
  }
  if (url.protocol !== 'https:') throw new Error(`${что}: только https, получено ${url.protocol}`);
  return url;
}

/** Вид сохранения: явный или автоматический по расширению URL (.pdf → документ). */
function определитьВид(адрес, вид = 'авто') {
  const режим = String(вид || 'авто').toLowerCase();
  if (!ВИДЫ.has(режим)) throw new Error('вид должен быть авто, страница или документ');
  if (режим !== 'авто') return режим;
  const url = проверитьHttps(адрес);
  return /\.pdf$/i.test(url.pathname) ? 'документ' : 'страница';
}

function режимСовместимости(архив = null) {
  // Явный HUB_DATA/HUB_ARCHIVE или --архив — изолированный стенд/старая
  // однослойная раскладка. Продуктовая L0-раскладка разделяет оригиналы и
  // манифесты: hub/archive/{originals,manifests}/ и проекции в hub/collection.
  return Boolean(архив || process.env.HUB_ARCHIVE || process.env.HUB_DATA);
}

function папкаАрхива(корень, архив = null) {
  if (архив) return path.resolve(архив);
  if (process.env.HUB_ARCHIVE) return path.resolve(process.env.HUB_ARCHIVE);
  if (process.env.HUB_DATA) return path.join(path.resolve(корень), 'хранилище', 'первоисточники');
  const base = path.resolve(корень);
  // Продуктовый корень — hub; иногда инструмент вызывают с корнем репозитория.
  return path.basename(base) === 'hub' ? path.join(base, 'archive', 'manifests') : path.join(base, 'hub', 'archive', 'manifests');
}

function папкаПроекции(корень, проект, источник) {
  проверитьИмена(проект, источник);
  if (!режимСовместимости()) {
    const base = path.resolve(корень);
    if (path.basename(base) === 'hub') return path.join(пути.ПРОЕКТЫ, проект, 'стор', источник, 'первоисточники');
    return path.join(base, 'hub', 'collection', 'records', 'hub-projects', проект, 'стор', источник, 'первоисточники');
  }
  return path.join(path.resolve(корень), 'проекты', проект, 'стор', источник, 'первоисточники');
}

function записатьАтомарно(файл, данные) {
  fs.mkdirSync(path.dirname(файл), { recursive: true });
  const временный = `${файл}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  try {
    fs.writeFileSync(временный, данные);
    try {
      fs.renameSync(временный, файл);
    } catch (ошибка) {
      // На Windows переименование поверх существующего файла иногда упирается
      // в занятость: пробуем удалить цель и повторить, иначе сообщаем ошибку.
      if (fs.existsSync(файл)) {
        fs.rmSync(файл, { force: true });
        fs.renameSync(временный, файл);
      } else {
        throw ошибка;
      }
    }
  } catch (ошибка) {
    try { fs.rmSync(временный, { force: true }); } catch { /* */ }
    throw ошибка;
  }
}

function прочитатьJson(файл) {
  try {
    return JSON.parse(fs.readFileSync(файл, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function проверитьРасширениеPdf(тип, буфер, откуда) {
  проверитьPdf(буфер, откуда);
  const contentType = String(тип || '').toLowerCase();
  if (contentType && /^(text\/|application\/(json|xml|xhtml|javascript))/i.test(contentType)) {
    throw new Error(`${откуда}: сервер отдал ${contentType}, а не PDF`);
  }
  if (contentType && !/(pdf|octet-stream|binary|download)/i.test(contentType)) {
    throw new Error(`${откуда}: неожиданный content-type ${contentType} (ожидался PDF)`);
  }
}

/** Проверка и загрузка прилинкованного PDF; зависимости можно подменить в тестах. */
async function скачатьPdf(адрес, {
  получитьБуфер,
  доступ,
  etag = null,
  lastModified = null,
  максимумБайт = 100 * 1024 * 1024,
} = {}) {
  const url = проверитьHttps(адрес);
  if (!Number.isFinite(максимумБайт) || максимумБайт <= 0) throw new Error('максимумБайт: положительное число');
  if (typeof получитьБуфер !== 'function') throw new Error('не задана функция получитьБуфер');
  if (typeof доступ === 'function') {
    const решение = await доступ(url.toString());
    if (!решение || !решение.разрешено) {
      const ошибка = new Error(`robots.txt закрывает ${url.toString()}${решение?.шаблон ? ` (шаблон «${решение.шаблон}»)` : ''}`);
      ошибка.код = 'blocked';
      throw ошибка;
    }
  }
  const ответ = await получитьБуфер(url.toString(), {
    максимумБайт,
    etag,
    lastModified,
    заголовки: { accept: 'application/pdf,application/octet-stream;q=0.9,*/*;q=0.1' },
  });
  if (ответ?.статус === 304) {
    return {
      notModified: true, etag: ответ.etag || etag || null,
      lastModified: ответ.lastModified || lastModified || null,
      url: url.toString(), finalUrl: ответ.url || url.toString(), статус: 304,
    };
  }
  const буфер = ответ?.буфер;
  if (!Buffer.isBuffer(буфер)) throw new Error('загрузка PDF: сервер не вернул буфер');
  if (буфер.length > максимумБайт) throw new Error(`PDF больше лимита ${максимумБайт} байт`);
  проверитьРасширениеPdf(ответ.тип, буфер, url.toString());
  return {
    буфер,
    тип: ответ.тип || '',
    url: url.toString(),
    finalUrl: ответ.url || url.toString(),
    статус: ответ.статус ?? null,
    bytes: буфер.length,
    etag: ответ.etag || null,
    lastModified: ответ.lastModified || null,
  };
}

/** Результат извлечения → TXT с разделителями страниц и метаданные манифеста. */
function собратьТекстИзСтраниц(результат) {
  if (!результат || !Array.isArray(результат.pageTexts)) {
    throw new Error('экстрактор не вернул pageTexts');
  }
  const страницы = результат.pageTexts.map((текст) => String(текст ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .trim());
  const pages = Number.isFinite(Number(результат.pages)) && Number(результат.pages) > 0
    ? Number(результат.pages)
    : страницы.length;
  if (!pages) throw new Error('в PDF нет страниц');
  const всегоtrim = страницы.reduce((сумма, текст) => сумма + текст.trim().length, 0);
  const charsPerPage = Math.round((всегоtrim / pages) * 10) / 10;
  const method = результат.method || 'неизвестно';
  const version = результат.version || null;
  const metadata = результат.metadata || {};
  if (всегоtrim / pages < ПОРОГ_СИМВОЛОВ_НА_СТРАНИЦУ) {
    return {
      status: 'no-text',
      text: null,
      metadata,
      meta: {
        chars: всегоtrim,
        charsPerPage,
        sha256: null,
        method,
        version,
        pages,
        extractor: method,
      },
    };
  }
  const текст = `${страницы.map((текстСтраницы, индекс) => `=== стр. ${индекс + 1} ===\n${текстСтраницы}`).join('\n\n')}\n`;
  return {
    status: 'ok',
    text: текст,
    metadata,
    meta: {
      chars: текст.length,
      charsPerPage: Math.round((текст.length / pages) * 10) / 10,
      sha256: хэшСтроки(текст),
      method,
      version,
      pages,
      extractor: method,
    },
  };
}

/** PyMuPDF (основной) → pdftotext (запасной). Возвращает страницы и метод. */
function извлечьТекстPdf(pdfFile, { python, pdftotext, таймаутМс = 120000 } = {}) {
  const ошибки = [];
  const временная = fs.mkdtempSync(path.join(os.tmpdir(), 'watcher-pdf-'));
  try {
    const результатPy = path.join(временная, 'result.json');
    const скрипт = path.resolve(__dirname, '..', 'scripts', 'извлечь-pdf.py');
    const питон = python || process.env.PYTHON_PATH || 'python';
    if (fs.existsSync(скрипт)) {
      const запуск = spawnSync(питон, ['-X', 'utf8', скрипт, pdfFile, результатPy], {
        encoding: 'utf8',
        timeout: таймаутМс,
        windowsHide: true,
      });
      const данные = прочитатьJson(результатPy);
      if (!запуск.error && запуск.status === 0 && данные?.ok) {
        return {
          method: данные.method || 'pymupdf',
          version: данные.version || null,
          pages: Number(данные.pages) || (Array.isArray(данные.pageTexts) ? данные.pageTexts.length : 0),
          pageTexts: Array.isArray(данные.pageTexts) ? данные.pageTexts : [],
          metadata: данные.metadata || {},
        };
      }
      ошибки.push(`PyMuPDF: ${данные?.error || запуск.error?.message || (запуск.stderr || '').trim() || `код ${запуск.status}`}`);
    }
  } catch (ошибка) {
    ошибки.push(`PyMuPDF: ${ошибка.message}`);
  } finally {
    try { fs.rmSync(временная, { recursive: true, force: true }); } catch { /* */ }
  }

  const команда = pdftotext || process.env.PDFTOTEXT_PATH || 'pdftotext';
  const запуск = spawnSync(команда, ['-enc', 'UTF-8', pdfFile, '-'], {
    encoding: 'utf8',
    timeout: таймаутМс,
    windowsHide: true,
    maxBuffer: 256 * 1024 * 1024,
  });
  if (!запуск.error && запуск.status === 0 && typeof запуск.stdout === 'string') {
    const части = запуск.stdout.split('\f');
    if (части.length > 1 && части[части.length - 1] === '') части.pop();
    return {
      method: 'pdftotext',
      version: null,
      pages: части.length,
      pageTexts: части,
      metadata: {},
    };
  }
  ошибки.push(`pdftotext: ${запуск.error?.message || (запуск.stderr || '').trim() || `код ${запуск.status}`}`);
  throw new Error(`не удалось извлечь текст из PDF: ${ошибки.join('; ')}`);
}

function собратьСтрокуИндекса(манифест) {
  const первый = (манифест.captures || [])[0] || {};
  return {
    docId: манифест.docId,
    hubUri: `hub://первоисточники/${манифест.docId}`,
    kind: первый.kind || null,
    url: первый.url || null,
    title: первый.title || null,
    sha256Pdf: манифест.pdf?.sha256 || null,
    sha256Txt: манифест.text?.sha256 || null,
    status: манифест.status,
    reason: манифест.reason || null,
    pages: манифест.pdf?.pages ?? null,
    bytes: манифест.pdf?.bytes ?? null,
    chars: манифест.text?.chars ?? 0,
    createdAt: манифест.createdAt || null,
    updatedAt: манифест.updatedAt || манифест.createdAt || null,
  };
}

function пересобратьИндексАрхива(архив) {
  if (!fs.existsSync(архив)) return 0;
  const строки = [];
  for (const имя of fs.readdirSync(архив).filter((и) => /^[0-9a-f]{16}\.json$/.test(и)).sort()) {
    const манифест = прочитатьJson(path.join(архив, имя));
    if (!манифест?.docId || манифест.docId !== имя.slice(0, -5)) continue;
    строки.push(JSON.stringify(собратьСтрокуИндекса(манифест)));
  }
  fs.writeFileSync(path.join(архив, 'index.jsonl'), строки.length ? `${строки.join('\n')}\n` : '', 'utf8');
  return строки.length;
}

function собратьСтрокуУказателя(указатель) {
  return {
    docId: указатель.docId,
    hubUri: указатель.hubUri,
    sha256Pdf: указатель.sha256Pdf,
    sha256Txt: указатель.sha256Txt,
    status: указатель.status,
    ocrNeeded: Boolean(указатель.ocrNeeded),
    title: указатель.title || null,
    url: указатель.url || null,
    kind: указатель.kind || null,
    pages: указатель.pages ?? null,
    chars: указатель.chars ?? 0,
    capturedAt: указатель.capturedAt || null,
    extractedAt: указатель.extractedAt || null,
    file: указатель.txtFile || null,
    pointer: `${указатель.docId}.json`,
  };
}

function пересобратьИндексПроекта(папка) {
  if (!fs.existsSync(папка)) return 0;
  const строки = [];
  for (const имя of fs.readdirSync(папка).filter((и) => /^[0-9a-f]{16}\.json$/.test(и)).sort()) {
    const указатель = прочитатьJson(path.join(папка, имя));
    if (!указатель?.docId || указатель.docId !== имя.slice(0, -5)) continue;
    строки.push(JSON.stringify(собратьСтрокуУказателя(указатель)));
  }
  fs.writeFileSync(path.join(папка, 'index.jsonl'), строки.length ? `${строки.join('\n')}\n` : '', 'utf8');
  return строки.length;
}

function ключЗахвата(захват) {
  return [захват.project || '', захват.source || '', захват.recordId || '', захват.kind || '', захват.url || ''].join('\u0000');
}

/**
 * Принять готовый PDF (страница или документ): сохранить в архив, извлечь TXT,
 * обновить манифест, указатель и индексы.
 *
 * @param {object} параметры
 * @param {Buffer} параметры.буфер PDF
 * @param {string} параметры.url исходный URL (https)
 * @param {string} [параметры.finalUrl]
 * @param {string} [параметры.title]
 * @param {'page-pdf'|'linked-pdf'} параметры.kind
 * @param {string} параметры.проект
 * @param {string} параметры.источник
 * @param {string} [параметры.запись] recordId источника
 * @param {string} параметры.корень корень репозитория/данных
 * @param {string} [параметры.архив]
 * @param {string} [параметры.now]
 * @param {Function} [параметры.извлечьТекст]
 */
function сохранитьPdf(параметры) {
  const {
    буфер,
    url,
    finalUrl,
    title,
    titleSource = null,
    titleCandidates = null,
    kind,
    проект,
    источник,
    запись = null,
    корень,
    архив = null,
    etag = null,
    lastModified = null,
    now = new Date().toISOString(),
    извлечьТекст = извлечьТекстPdf,
  } = параметры || {};

  const urlПроверен = проверитьHttps(url, 'url');
  if (!['page-pdf', 'linked-pdf'].includes(kind)) {
    throw new Error('kind должен быть page-pdf или linked-pdf');
  }
  if (!['object', 'string'].includes(typeof корень) || !String(корень || '').trim()) {
    throw new Error('не задан корень');
  }
  проверитьИмена(проект, источник);
  проверитьPdf(буфер, 'сохранение PDF');

  const sha256 = хэшБуфера(буфер);
  const docId = docIdИзSha(sha256);
  const папкаХаба = папкаАрхива(корень, архив);
  const раздельно = !режимСовместимости(архив) && path.basename(папкаХаба) === 'manifests';
  const папкаОригиналов = раздельно ? path.join(path.dirname(папкаХаба), 'originals') : папкаХаба;
  const папкаПроекта = папкаПроекции(корень, проект, источник);
  fs.mkdirSync(папкаХаба, { recursive: true });
  fs.mkdirSync(папкаОригиналов, { recursive: true });
  fs.mkdirSync(папкаПроекта, { recursive: true });

  const pdfFile = path.join(папкаОригиналов, `${docId}.pdf`);
  const manifestFile = path.join(папкаХаба, `${docId}.json`);
  const txtFile = path.join(папкаПроекта, `${docId}.txt`);
  const pointerFile = path.join(папкаПроекта, `${docId}.json`);

  let созданPdf = false;
  if (fs.existsSync(pdfFile)) {
    const существующий = fs.readFileSync(pdfFile);
    const ужеSha = хэшБуфера(существующий);
    if (ужеSha !== sha256) {
      throw new Error(`PDF в архиве повреждён или не совпадает по sha256: ${pdfFile}`);
    }
  } else {
    записатьАтомарно(pdfFile, буфер);
    созданPdf = true;
  }

  let существующийМанифест = null;
  if (fs.existsSync(manifestFile)) {
    существующийМанифест = прочитатьJson(manifestFile);
    if (!существующийМанифест || существующийМанифест.docId !== docId) {
      throw new Error(`манифест архива повреждён: ${manifestFile}`);
    }
    if (существующийМанифест.pdf?.sha256 && существующийМанифест.pdf.sha256 !== sha256) {
      throw new Error(`манифест архива не совпадает по sha256 с PDF: ${manifestFile}`);
    }
  }

  const текстВПроектеВалиден = Boolean(
    существующийМанифест?.status === 'ok'
    && существующийМанифест?.text?.sha256
    && fs.existsSync(txtFile)
    && хэшБуфера(fs.readFileSync(txtFile)) === существующийМанифест.text.sha256,
  );
  const нужноИзвлечь = !существующийМанифест
    || !существующийМанифест.text
    || !['ok', 'no-text'].includes(существующийМанифест.status)
    || !текстВПроектеВалиден;

  let текст = null;
  let текстМета = null;
  let статус = null;
  let причина = null;
  let извлечённыеМетаданные = {};
  if (нужноИзвлечь) {
    try {
      const извлечено = извлечьТекст(pdfFile);
      const собранный = собратьТекстИзСтраниц(извлечено);
      извлечённыеМетаданные = собранный.metadata || {};
      текстМета = собранный.meta;
      текст = собранный.text;
      if (собранный.status === 'no-text') {
        статус = 'no-text';
        причина = `нужен OCR: меньше ${ПОРОГ_СИМВОЛОВ_НА_СТРАНИЦУ} символов на страницу`;
      } else {
        статус = 'ok';
        причина = null;
      }
    } catch (ошибка) {
      статус = 'failed';
      причина = `извлечение текста: ${ошибка.message}`;
      текстМета = существующийМанифест?.text || null;
      текст = null;
    }
  } else {
    текстМета = существующийМанифест.text;
    текст = null;
    статус = существующийМанифест.status;
    причина = существующийМанифест.reason || null;
  }

  // Экстрактор (PyMuPDF/pdftotext) знает фактическое число страниц. Грубый
  // подсчёт по байтам PDF — только запасной путь, а не источник истины.
  const страницPDF = (Number.isFinite(Number(текстМета?.pages)) && Number(текстМета.pages) > 0
    ? Number(текстМета.pages) : null)
    || (Number.isFinite(Number(существующийМанифест?.pdf?.pages)) ? Number(существующийМанифест.pdf.pages) : null)
    || числоPdfСтраниц(буфер);

  if (статус === 'ok' && текст) {
    const нужноПисать = !fs.existsSync(txtFile)
      || хэшБуфера(fs.readFileSync(txtFile)) !== текстМета.sha256;
    if (нужноПисать) записатьАтомарно(txtFile, Buffer.from(текст, 'utf8'));
    const после = хэшБуфера(fs.readFileSync(txtFile));
    if (после !== текстМета.sha256) {
      throw new Error(`TXT в проекте не совпал по sha256 после записи: ${txtFile}`);
    }
  }

  const существующиеЗахваты = Array.isArray(существующийМанифест?.captures) ? существующийМанифест.captures : [];
  const заголовок = title || извлечённыеМетаданные.title || существующийМанифест?.captures?.[0]?.title || null;
  const захват = {
    project: проект,
    source: источник,
    recordId: запись || null,
    kind,
    url: urlПроверен.toString(),
    finalUrl: finalUrl || urlПроверен.toString(),
    title: заголовок,
    titleSource: titleSource || null,
    titleCandidates: titleCandidates || null,
    capturedAt: now,
  };
  const захваты = [...существующиеЗахваты];
  let добавленЗахват = false;
  if (!захваты.some((з) => ключЗахвата(з) === ключЗахвата(захват))) {
    захваты.push(захват);
    добавленЗахват = true;
  }

  const манифест = {
    docId,
    captures: захваты,
    pdf: {
      file: `${docId}.pdf`,
      bytes: буфер.length,
      sha256,
      pages: страницPDF,
    },
    text: текстМета,
    status: статус,
    reason: причина,
    ...(etag || lastModified ? {
      http: {
        etag: etag || null,
        lastModified: lastModified || null,
      },
    } : {}),
    createdAt: существующийМанифест?.createdAt || now,
    updatedAt: now,
  };
  записатьАтомарно(manifestFile, `${JSON.stringify(манифест, null, 2)}\n`);
  пересобратьИндексАрхива(папкаХаба);

  const указатель = {
    docId,
    hubUri: `hub://первоисточники/${docId}`,
    sha256Pdf: sha256,
    sha256Txt: статус === 'ok' ? (текстМета?.sha256 || null) : null,
    status: статус,
    ocrNeeded: статус === 'no-text',
    textStatus: статус === 'no-text' ? 'нужен OCR' : (статус === 'failed' ? 'ошибка извлечения' : 'ok'),
    reason: причина,
    url: захват.url,
    finalUrl: захват.finalUrl,
    title: захват.title,
    titleSource: захват.titleSource || null,
    kind,
    project: проект,
    source: источник,
    capturedAt: now,
    extractedAt: now,
    extractor: текстМета ? {
      method: текстМета.method || null,
      version: текстМета.version || null,
    } : null,
    pages: страницPDF,
    bytes: буфер.length,
    chars: текстМета?.chars ?? 0,
    txtFile: статус === 'ok' ? `${docId}.txt` : null,
  };
  записатьАтомарно(pointerFile, `${JSON.stringify(указатель, null, 2)}\n`);
  пересобратьИндексПроекта(папкаПроекта);

  return {
    ok: статус !== 'failed',
    status: статус,
    reason: причина,
    ocrNeeded: статус === 'no-text',
    createdPdf: созданPdf,
    addedCapture: добавленЗахват,
    docId,
    sha256Pdf: sha256,
    sha256Txt: указатель.sha256Txt,
    pdfFile,
    manifestFile,
    txtFile: статус === 'ok' ? txtFile : null,
    pointerFile,
    projectIndex: path.join(папкаПроекта, 'index.jsonl'),
    hubIndex: path.join(папкаХаба, 'index.jsonl'),
    pages: страницPDF,
    bytes: буфер.length,
    chars: текстМета?.chars ?? 0,
    extractor: указатель.extractor,
    title: захват.title,
    titleSource: захват.titleSource || null,
    url: захват.url,
    kind,
    statusText: статус === 'no-text' ? 'нужен OCR' : статус,
  };
}

/**
 * Ссылки на PDF-документы в тексте/полях записи по шаблону из блока archives.
 * Относительные адреса разрешаются от URL записи; возвращаются только https,
 * без дублей, не больше maxFiles.
 */
function ссылкиИзЗаписи(запись, archives, базаПоУмолчанию = null) {
  const документы = archives?.documents;
  if (!запись || !документы) return [];
  const шаблон = String(документы.linkPattern || '\\.pdf(?:[?#]|$)');
  const максимум = Math.max(1, Math.min(50, Number(документы.maxFiles) || 5));
  let выражение;
  try {
    выражение = new RegExp(шаблон, 'i');
  } catch {
    return [];
  }
  const тексты = [];
  if (typeof запись.title === 'string') тексты.push(запись.title);
  if (typeof запись.text === 'string') тексты.push(запись.text);
  if (typeof запись.url === 'string') тексты.push(запись.url);
  const обойти = (значение) => {
    if (typeof значение === 'string') тексты.push(значение);
    else if (Array.isArray(значение)) for (const элемент of значение) обойти(элемент);
    else if (значение && typeof значение === 'object') {
      for (const значениеПоля of Object.values(значение)) обойти(значениеПоля);
    }
  };
  обойти(запись.fields || {});
  const база = typeof запись.url === 'string' && /^https:\/\//i.test(запись.url)
    ? запись.url
    : (typeof базаПоУмолчанию === 'string' && /^https:\/\//i.test(базаПоУмолчанию)
      ? базаПоУмолчанию
      : (typeof запись.locator === 'string' && /^https:\/\//i.test(запись.locator) ? запись.locator : null));
  const итог = [];
  const видели = new Set();
  // Берём кандидатов целиком (URL/путь/имя файла), а шаблон заявки — фильтр.
  const кандидаты = /https?:\/\/[^\s<>"'`)\]]+|\/[^\s<>"'`)\]]+|(?:[A-Za-z0-9._~%-]+\.pdf)(?:[?#][^\s<>"'`)\]]*)?/gi;
  for (const текст of тексты) {
    кандидаты.lastIndex = 0;
    let найдено;
    while ((найдено = кандидаты.exec(текст)) !== null) {
      let кусок = String(найдено[0] || '').trim().replace(/[.,;:)\]]+$/, '');
      if (!кусок) {
        if (кандидаты.lastIndex === найдено.index) кандидаты.lastIndex += 1;
        continue;
      }
      if (!выражение.test(кусок)) continue;
      // Шаблон проверяем по полному кандидату; для относительных путей без
      // ведущего «/» пробуем разрешить от базы как есть.
      let адрес;
      try {
        адрес = new URL(кусок, база || undefined);
      } catch {
        адрес = null;
      }
      if (!адрес || адрес.protocol !== 'https:') {
        if (кандидаты.lastIndex === найдено.index) кандидаты.lastIndex += 1;
        continue;
      }
      const абсолютный = адрес.toString();
      if (!видели.has(абсолютный)) {
        видели.add(абсолютный);
        итог.push(абсолютный);
        if (итог.length >= максимум) return итог;
      }
      if (кандидаты.lastIndex === найдено.index) кандидаты.lastIndex += 1;
    }
  }
  return итог;
}

function записатьОшибку(архив, данные) {
  try {
    const папка = path.resolve(архив);
    fs.mkdirSync(папка, { recursive: true });
    fs.appendFileSync(path.join(папка, 'ошибки.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), ...данные })}\n`, 'utf8');
  } catch {
    // журнал ошибок — не повод падать
  }
}

/** Канонический ключ URL только для поиска в архиве; исходный URL в манифесте не меняется. */
function нормализоватьUrl(адрес) {
  const u = new URL(String(адрес));
  if ((u.protocol === 'https:' && u.port === '443') || (u.protocol === 'http:' && u.port === '80')) u.port = '';
  u.hostname = u.hostname.toLowerCase();
  u.hash = '';
  for (const key of [...u.searchParams.keys()]) {
    if (/^utm_/i.test(key) || /^(fbclid|gclid|yclid|mc_cid|mc_eid|igshid|_ga)$/i.test(key)) u.searchParams.delete(key);
  }
  if (u.pathname.length > 1) {
    const путь = u.pathname.replace(/\/+$/, '');
    u.pathname = путь || '/';
  }
  return u.toString();
}

/** Последний успешный архивный документ по нормализованному URL; нужен для 304/повторного использования. */

function найтиСохранённый(папкаХаба, url) {
  try {
    const indexFile = path.join(папкаХаба, 'index.jsonl');
    if (!fs.existsSync(indexFile)) return null;
    const строки = fs.readFileSync(indexFile, 'utf8').split(/\r?\n/).filter(Boolean);
    for (let i = строки.length - 1; i >= 0; i -= 1) {
      let entry;
      try { entry = JSON.parse(строки[i]); } catch { continue; }
      if (!entry || entry.status !== 'ok') continue;
      let совпадает = entry.url === url;
      if (!совпадает) { try { совпадает = нормализоватьUrl(entry.url) === нормализоватьUrl(url); } catch { /* битый URL в старой записи */ } }
      if (!совпадает) continue;
      const manifestFile = path.join(папкаХаба, `${entry.docId}.json`);
      if (!fs.existsSync(manifestFile)) continue;
      let manifest;
      try { manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')); } catch { continue; }
      if (!manifest || manifest.status !== 'ok' || !manifest.pdf?.file || !manifest.text) continue;
      let pdfFile = path.join(папкаХаба, manifest.pdf.file);
      if (!fs.existsSync(pdfFile)) {
        const сосед = path.join(path.dirname(папкаХаба), 'originals', manifest.pdf.file);
        if (fs.existsSync(сосед)) pdfFile = сосед;
      }
      if (!fs.existsSync(pdfFile)) continue;
      return { entry, manifest, manifestFile, pdfFile };
    }
  } catch { /* архив нечитаем — просто качаем заново */ }
  return null;
}

module.exports = {
  ПОРОГ_СИМВОЛОВ_НА_СТРАНИЦУ,
  ИМЯ_ПРОЕКТА,
  ИМЯ_ИСТОЧНИКА,
  DOC_ID,
  ВИДЫ,
  хэшБуфера,
  хэшСтроки,
  проверитьPdf,
  проверитьHttps,
  проверитьИмена,
  docIdИзSha,
  числоPdfСтраниц,
  определитьВид,
  папкаАрхива,
  папкаПроекции,
  скачатьPdf,
  собратьТекстИзСтраниц,
  извлечьТекстPdf,
  сохранитьPdf,
  найтиСохранённый,
  нормализоватьUrl,
  пересобратьИндексАрхива,
  пересобратьИндексПроекта,
  ссылкиИзЗаписи,
  записатьОшибку,
};
