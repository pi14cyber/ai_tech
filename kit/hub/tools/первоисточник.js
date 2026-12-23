#!/usr/bin/env node
'use strict';

/**
 * Сохранение первоисточника по HTTPS-ссылке: страница → PDF (Chrome) или
 * прилинкованный PDF → скачивание, затем PDF → TXT, манифест, архив хаба и
 * проекция TXT/указателя в проект.
 *
 *   node kit/hub/tools/первоисточник.js <url> --проект=<проект> --источник=<имя>
 *   node kit/hub/tools/первоисточник.js --из=<источники.jsonl|папка> --проект=... --источник=...
 *
 * --вид=авто (по умолчанию) сам выбирает: URL с путём .pdf — документ
 * (linked-pdf), остальное — страница (page-pdf). Текст в консоль не печатается:
 * инструмент сохраняет PDF/TXT и сообщает пути, docId и sha256; модель читает
 * только нужный фрагмент извлечённого TXT.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const первоисточники = require('../src/archive/первоисточники');
const сеть = require('../src/collectors/сеть');
const планировщик = require('../src/collectors/планировщик');
const блокировка = require('../src/блокировка-загрузки');
const пути = require('../config/paths');

const КОРЕНЬ_КОДА = path.resolve(__dirname, '..', '..', '..');
const СКРИПТ_ПЕЧАТИ = path.join(КОРЕНЬ_КОДА, '.qwen', 'skills', 'site-parsing', 'scripts', 'сохранить-пдф.js');

const СПРАВКА = `Сохранение первоисточника по URL: PDF + манифест в архив, TXT + указатель в проект.

  node kit\\tools\\первоисточник.js <url> [url ...] --проект=<проект> --источник=<имя> [ключи]
  node kit\\tools\\первоисточник.js --из=<файл|папка> --проект=<проект> --источник=<имя> [ключи]

  --проект=<проект>          проект-получатель TXT (буквы, цифры, _ и -, до 40)
  --источник=<имя>           источник проекта (латиница в нижнем регистре, цифры, _ и -)
  --вид=<режим>              авто (по умолчанию: .pdf → документ, иначе страница),
                             страница или документ
  --заголовок=<строка>       заголовок для манифеста (иначе из PDF/страницы)
  --запись=<recordId>        идентификатор записи источника для captures[]
  --из=<файл|папка>          очередь URL: источники.jsonl, .json, .md/.txt или папка
                             с источники.jsonl (неразрешённые goto-ссылки пропускаются)
  --отчёт=<файл>             JSON-отчёт пакетной обработки
  --архив=<папка>            архив хаба (по умолчанию <корень>/хранилище/первоисточники
                             или HUB_ARCHIVE)
  --корень=<папка>           корень данных (по умолчанию HUB_DATA = workspace/n0001_ai_tech/n0001_workspace/artifacts/hub)
  --макс-байт=<N>            лимит PDF при --вид=документ (по умолчанию 104857600)
  --таймаут-печати=<мс>      предел печати страницы (по умолчанию 180000)
  --окно                     печатать страницу в видимом Chrome (сайты за Cloudflare)
  --а4                       печатать страницу на A4 (медленный путь Chrome)
  --без-колонтитулов         не печатать колонтитулы страницы
  --обновить                 перепроверить URL: для документа с ETag/Last-Modified — условный GET (304 переиспользует архив); для страницы — перепечатать, не брать готовый архив
  --сухо                     только показать, что будет сохранено, без сети и Chrome
  --справка                  эта справка

Автоматически по URL без модели: инструмент сам печатает/скачивает PDF, извлекает
TXT (PyMuPDF, запасной pdftotext) и пишет манифесты. В консоль выводится только
сводка и пути; текст первоисточника остаётся в TXT, чтобы не тратить токены.
Для сканов и пустых PDF статус no-text/«нужен OCR», TXT не создаётся.

Коды возврата: 0 — сохранено (ok или no-text); 1 — в пакете были ошибки/отказы;
2 — неверные ключи; 3 — отказ robots/защита сайта; 4 — не удалось сохранить/извлечь;
5 — часть URL отложена из-за backoff хоста (повторите позже по retryQueue);
6 — другой загрузчик первоисточников держит эксклюзивную очередь.`;

function аргументы(список) {
  const итог = {
    urls: [],
    проект: null,
    источник: null,
    вид: 'авто',
    заголовок: null,
    запись: null,
    из: null,
    отчёт: null,
    архив: null,
    корень: process.env.HUB_DATA || пути.ДАННЫЕ,
    максБайт: 100 * 1024 * 1024,
    таймаутПечати: 180000,
    окно: false,
    а4: false,
    безКолонтитулов: false,
    обновить: false,
    сухо: false,
    справка: false,
  };
  const списокАргументов = Array.isArray(список) ? список : [];
  for (let i = 0; i < списокАргументов.length; i += 1) {
    const а = списокАргументов[i];
    if (!а.startsWith('--')) {
      итог.urls.push(а);
      continue;
    }
    const равно = а.indexOf('=');
    const ключ = равно === -1 ? а.slice(2) : а.slice(2, равно);
    const значение = равно === -1 ? null : а.slice(равно + 1);
    const взять = () => {
      if (значение !== null) return значение;
      if (i + 1 < списокАргументов.length && !списокАргументов[i + 1].startsWith('--')) {
        i += 1;
        return списокАргументов[i];
      }
      throw new Error(`нужно значение для --${ключ}`);
    };
    switch (ключ) {
      case 'проект': итог.проект = взять(); break;
      case 'источник': итог.источник = взять(); break;
      case 'вид': итог.вид = взять(); break;
      case 'заголовок': итог.заголовок = взять(); break;
      case 'запись': итог.запись = взять(); break;
      case 'из': итог.из = взять(); break;
      case 'отчёт': итог.отчёт = path.resolve(взять()); break;
      case 'архив': итог.архив = path.resolve(взять()); break;
      case 'корень': итог.корень = path.resolve(взять()); break;
      case 'макс-байт': итог.максБайт = Number(взять()); break;
      case 'таймаут-печати': итог.таймаутПечати = Number(взять()); break;
      case 'окно': итог.окно = true; break;
      case 'а4': итог.а4 = true; break;
      case 'без-колонтитулов': итог.безКолонтитулов = true; break;
      case 'обновить': итог.обновить = true; break;
      case 'сухо': итог.сухо = true; break;
      case 'справка': case 'h': итог.справка = true; break;
      default: throw new Error(`неизвестный ключ: --${ключ}`);
    }
  }
  if (!итог.справка) {
    if (!первоисточники.ВИДЫ.has(итог.вид)) throw new Error('--вид должен быть авто, страница или документ');
    if (!Number.isFinite(итог.максБайт) || итог.максБайт <= 0) throw new Error('--макс-байт: положительное число');
    if (!Number.isFinite(итог.таймаутПечати) || итог.таймаутПечати < 1000) throw new Error('--таймаут-печати: не меньше 1000');
    if (!итог.сухо) {
      if (!итог.проект || !итог.источник) throw new Error('нужны --проект и --источник');
      первоисточники.проверитьИмена(итог.проект, итог.источник);
    }
  }
  return итог;
}

function добавитьUrl(итог, множество, значение) {
  if (typeof значение !== 'string') return;
  const url = значение.trim().replace(/[.,;:]+$/, '');
  if (!url || множество.has(url)) return;
  if (!/^https:\/\//i.test(url)) return;
  if (/\/goto\?url=/.test(url)) return;
  множество.add(url);
  итог.push(url);
}

function разобратьЭлементОчереди(итог, множество, элемент) {
  if (typeof элемент === 'string') {
    добавитьUrl(итог, множество, элемент);
    return;
  }
  if (!элемент || typeof элемент !== 'object') return;
  if (элемент.resolved === false || элемент.google === true) return;
  const адрес = элемент.url || элемент.href || элемент.link || элемент.ссылка;
  добавитьUrl(итог, множество, адрес);
}

/** Читает очередь URL из источники.jsonl, JSON, Markdown/текста или папки с ними. */
function собратьUrlsИзФайла(путь) {
  const абсолют = path.resolve(путь);
  if (!fs.existsSync(абсолют)) throw new Error(`очередь не найдена: ${абсолют}`);
  let файл = абсолют;
  if (fs.statSync(абсолют).isDirectory()) {
    const кандидат = path.join(абсолют, 'источники.jsonl');
    if (!fs.existsSync(кандидат)) throw new Error(`в папке нет источники.jsonl: ${абсолют}`);
    файл = кандидат;
  }
  const текст = fs.readFileSync(файл, 'utf8').replace(/^\uFEFF/, '');
  const расширение = path.extname(файл).toLowerCase();
  const итог = [];
  const множество = new Set();
  if (расширение === '.jsonl') {
    for (const строка of текст.split(/\r?\n/)) {
      const обрезано = строка.trim();
      if (!обрезано) continue;
      try {
        разобратьЭлементОчереди(итог, множество, JSON.parse(обрезано));
      } catch {
        добавитьUrl(итог, множество, обрезано);
      }
    }
    return итог;
  }
  if (расширение === '.json') {
    const данные = JSON.parse(текст);
    if (Array.isArray(данные)) {
      for (const элемент of данные) разобратьЭлементОчереди(итог, множество, элемент);
    } else if (данные && typeof данные === 'object') {
      const список = Array.isArray(данные.sources) ? данные.sources
        : Array.isArray(данные.links) ? данные.links
          : Array.isArray(данные.urls) ? данные.urls
            : Array.isArray(данные.источники) ? данные.источники : null;
      if (список) {
        // Разбор ответа хранит решение по каждой ссылке. В выкачку идут только
        // явно выбранные; reserve/rejected и пустое решение не скачиваются.
        const естьРешение = список.some((элемент) => элемент && typeof элемент === 'object'
          && Object.prototype.hasOwnProperty.call(элемент, 'decision'));
        const кВыкачке = естьРешение
          ? список.filter((элемент) => элемент && элемент.decision === 'selected')
          : список;
        for (const элемент of кВыкачке) разобратьЭлементОчереди(итог, множество, элемент);
      }
      else разобратьЭлементОчереди(итог, множество, данные);
    }
    return итог;
  }
  for (const совпадение of текст.matchAll(/https:\/\/[^\s<>"')\]]+/g)) {
    добавитьUrl(итог, множество, совпадение[0]);
  }
  return итог;
}

function заголовокПохожНаОшибку(значение) {
  const текст = String(значение || '').replace(/\s+/g, ' ').trim();
  if (!текст) return false;
  return /(?:^|[-–—|:]\s*)(?:error(?=\s*[:.\-–—]|\s*$)|ошибка(?=\s*(?:[:.\-–—]|\d)|\s*$)|403|404|500|502|503|access\s+denied|access\s+forbidden|forbidden|not\s+found|page\s+not\s+found|temporarily\s+unavailable|service\s+unavailable|too\s+many\s+requests|request\s+could\s+not\s+be\s+satisfied|just\s+a\s+moment|attention\s+required|verify\s+you\s+are\s+human|checking\s+your\s+browser|доступ\s+ограничен|подозрительная\s+активность|проверка\s+запроса|не\s+уда[её]тся\s+дать\s+ответ|не\s+уда[её]тся\s+получить\s+доступ\s+к\s+сайту|этот\s+сайт\s+не\s+работает|this\s+site\s+can(?:'|’)?t\s+be\s+reached|this\s+page\s+isn(?:'|’)?t\s+working)(?=$|[\s.:;!?—–|-])/iu.test(текст);
}

function напечататьСтраницу(url, арг) {
  if (!fs.existsSync(СКРИПТ_ПЕЧАТИ)) throw new Error(`не найден скрипт печати: ${СКРИПТ_ПЕЧАТИ}`);
  const временная = fs.mkdtempSync(path.join(os.tmpdir(), 'watcher-первоисточник-'));
  const выход = path.join(временная, 'page.pdf');
  const лимитСтраницы = Math.min(60000, Math.max(15000, Number(арг.таймаутПечати) || 60000));
  const общие = [СКРИПТ_ПЕЧАТИ, url, `--папка=${временная}`, `--выход=${выход}`, `--таймаут=${лимитСтраницы}`];
  if (арг.окно) общие.push('--окно');
  if (арг.а4) общие.push('--а4');
  if (арг.безКолонтитулов) общие.push('--без-колонтитулов');
  function запустить(дополнительные) {
    const запуск = spawnSync(process.execPath, [...общие, ...дополнительные], {
      encoding: 'utf8', timeout: арг.таймаутПечати, windowsHide: true, maxBuffer: 16 * 1024 * 1024,
    });
    const текстОшибки = `${запуск.stderr || ''}\n${запуск.stdout || ''}`.trim();
    if (запуск.error) { const ошибка = new Error(`печать страницы: ${запуск.error.message}`); ошибка.код = 'failed'; throw ошибка; }
    if (запуск.status !== 0) {
      const ошибка = new Error(текстОшибки || `печать страницы завершилась с кодом ${запуск.status}`);
      ошибка.код = запуск.status === 3 ? 'blocked' : 'failed'; throw ошибка;
    }
    if (!fs.existsSync(выход)) throw new Error('Chrome не записал PDF');
    const метаФайл = `${выход}.json`;
    return fs.existsSync(метаФайл) ? JSON.parse(fs.readFileSync(метаФайл, 'utf8')) : {};
  }
  try {
    // Быстрый print-to-pdf по умолчанию. Медленный CDP с DOM-заголовком —
    // только если PDF-метаданные не дали заголовок или он похож на ошибку.
    let мета = запустить([]);
    if (!String(мета.title || '').trim() || заголовокПохожНаОшибку(мета.title)) {
      мета = запустить(['--проверить-заголовок']);
    }
    if (!String(мета.title || '').trim()) {
      const ошибка = new Error('не получен заголовок страницы; успешность выкачки не подтверждена'); ошибка.код = 'failed'; throw ошибка;
    }
    return {
      буфер: fs.readFileSync(выход), finalUrl: мета.finalUrl || url, title: мета.title || null,
      titleSource: мета.titleSource || null, titleCandidates: мета.titleCandidates || null, meta: мета,
    };
  } finally {
    try { fs.rmSync(временная, { recursive: true, force: true }); } catch { /* */ }
  }
}

function классифицироватьОшибку(ошибка) {
  if (ошибка?.код === 'blocked') return 'blocked';
  if (/robots\.txt закрывает/i.test(String(ошибка?.message || ''))) return 'blocked';
  return 'failed';
}

function результатИзПрежнего(прежний, url, арг, kind) {
  if (!прежний || !прежний.manifest) return null;
  const manifest = прежний.manifest;
  const захват = (manifest.captures || []).find((x) => x.url === url) || (manifest.captures || [])[0] || {};
  const project = захват.project || арг.проект;
  const source = захват.source || арг.источник;
  let txtFile;
  try {
    txtFile = path.join(первоисточники.папкаПроекции(арг.корень, project, source), `${manifest.docId}.txt`);
  } catch { return null; }
  if (!fs.existsSync(txtFile)) return null;
  const папкаХаба = первоисточники.папкаАрхива(арг.корень, арг.архив);
  const папкаПроекта = path.dirname(txtFile);
  return {
    ok: true, status: 'ok', reason: null, ocrNeeded: false, createdPdf: false, addedCapture: false,
    docId: manifest.docId, sha256Pdf: manifest.pdf?.sha256 || null, sha256Txt: manifest.text?.sha256 || null,
    pdfFile: прежний.pdfFile, manifestFile: прежний.manifestFile, txtFile,
    pointerFile: path.join(папкаПроекта, `${manifest.docId}.json`),
    projectIndex: path.join(папкаПроекта, 'index.jsonl'), hubIndex: path.join(папкаХаба, 'index.jsonl'),
    pages: manifest.pdf?.pages ?? null, bytes: manifest.pdf?.bytes ?? 0, chars: manifest.text?.chars ?? 0,
    extractor: { method: manifest.text?.method || null, version: manifest.text?.version || null },
    title: захват.title || null, titleSource: захват.titleSource || null,
    url: захват.url || url, kind: захват.kind || kind, statusText: 'ok', reused: true,
  };
}

async function выполнитьЗадачу(url, вид, арг) {
  const папкаХаба = первоисточники.папкаАрхива(арг.корень, арг.архив);
  const прежний = первоисточники.найтиСохранённый(папкаХаба, url);
  if (вид === 'документ') {
    if (!арг.обновить) {
      const повтор = результатИзПрежнего(прежний, url, арг, 'linked-pdf');
      if (повтор) return повтор;
    }
    const etag = прежний?.manifest?.http?.etag || null;
    const lastModified = прежний?.manifest?.http?.lastModified || null;
    const загрузка = await первоисточники.скачатьPdf(url, {
      получитьБуфер: сеть.получитьБуфер,
      доступ: сеть.доступ,
      etag: арг.обновить ? etag : null,
      lastModified: арг.обновить ? lastModified : null,
      максимумБайт: арг.максБайт,
    });
    if (загрузка.notModified) {
      const повтор = результатИзПрежнего(прежний, url, арг, 'linked-pdf');
      if (повтор) return повтор;
      throw new Error('сервер ответил 304, но прежний архив недоступен для переиспользования');
    }
    return первоисточники.сохранитьPdf({
      буфер: загрузка.буфер,
      url,
      finalUrl: загрузка.finalUrl,
      title: арг.заголовок,
      kind: 'linked-pdf',
      проект: арг.проект,
      источник: арг.источник,
      запись: арг.запись,
      корень: арг.корень,
      архив: арг.архив,
      etag: загрузка.etag || null,
      lastModified: загрузка.lastModified || null,
    });
  }
  if (!арг.обновить) {
    const повтор = результатИзПрежнего(прежний, url, арг, 'page-pdf');
    if (повтор) return повтор;
  }
  const доступ = await сеть.доступ(url);
  if (!доступ || !доступ.разрешено) {
    const ошибка = new Error(`robots.txt закрывает ${url}${доступ?.шаблон ? ` (шаблон «${доступ.шаблон}»)` : ''}`);
    ошибка.код = 'blocked';
    throw ошибка;
  }
  await планировщик.ожидатьСлот(url);
  const печать = напечататьСтраницу(url, арг);
  const сохранено = первоисточники.сохранитьPdf({
    буфер: печать.буфер,
    url,
    finalUrl: печать.finalUrl,
    title: арг.заголовок || печать.title,
    titleSource: печать.titleSource || null,
    titleCandidates: печать.titleCandidates || null,
    kind: 'page-pdf',
    проект: арг.проект,
    источник: арг.источник,
    запись: арг.запись,
    корень: арг.корень,
    архив: арг.архив,
  });
  await планировщик.зафиксироватьИсход(url, { ok: true });
  return сохранено;
}

function записатьОтчёт(файл, данные) {
  fs.mkdirSync(path.dirname(файл), { recursive: true });
  const временный = `${файл}.tmp-${process.pid}`;
  fs.writeFileSync(временный, `${JSON.stringify(данные, null, 2)}\n`, 'utf8');
  fs.renameSync(временный, файл);
}

function вывестиРезультат(р) {
  if (р.status === 'ok') {
    console.log(`${р.reused ? 'из архива' : 'сохранено'}: ${р.docId} [${р.kind}] ${р.title || р.url}`);
    console.log(`  PDF: ${р.pdfFile} (${р.pages} стр., ${р.bytes} байт)`);
    console.log(`  TXT: ${р.txtFile} (${р.chars} символов, ${р.extractor?.method || '?'})`);
    console.log(`  манифест: ${р.manifestFile}; sha256 PDF: ${р.sha256Pdf}${р.reused ? '; повторная загрузка не выполнялась' : ''}`);
  } else if (р.status === 'no-text') {
    console.log(`нужен OCR: ${р.docId} [${р.kind}] ${р.title || р.url}`);
    console.log(`  PDF: ${р.pdfFile} (${р.pages} стр., ${р.bytes} байт); TXT не создан`);
    console.log(`  манифест: ${р.manifestFile}; sha256 PDF: ${р.sha256Pdf}`);
  } else {
    console.error(`не сохранено (${р.status}): ${р.url} — ${р.reason || 'причина не указана'}`);
  }
}

async function main() {
  let арг;
  try {
    арг = аргументы(process.argv.slice(2));
  } catch (ошибка) {
    console.error(`ошибка: ${ошибка.message}\n\n${СПРАВКА}`);
    process.exit(2);
  }
  if (арг.справка) {
    console.log(СПРАВКА);
    return;
  }

  const urls = [];
  const множество = new Set();
  for (const url of арг.urls) добавитьUrl(urls, множество, url);
  if (арг.из) {
    let изФайла;
    try {
      изФайла = собратьUrlsИзФайла(арг.из);
    } catch (ошибка) {
      console.error(`ошибка: ${ошибка.message}`);
      process.exit(2);
    }
    for (const url of изФайла) добавитьUrl(urls, множество, url);
  }
  if (!urls.length) {
    console.error(`ошибка: нет HTTPS-ссылок для сохранения\n\n${СПРАВКА}`);
    process.exit(2);
  }

  if (арг.сухо) {
    for (const url of urls) {
      try {
        const вид = первоисточники.определитьВид(url, арг.вид);
        console.log(`${url} → ${вид} (${вид === 'документ' ? 'linked-pdf' : 'page-pdf'})`);
      } catch (ошибка) {
        console.error(`${url} → ошибка: ${ошибка.message}`);
      }
    }
    return;
  }

  const пределОжидания = process.env.SOURCE_LOCK_WAIT_MS ? Number(process.env.SOURCE_LOCK_WAIT_MS) : 30 * 60 * 1000;
  let освободитьОчередь;
  try {
    освободитьОчередь = await блокировка.взятьБлокировку({
      владелец: `${арг.проект}/${арг.источник}`,
      ждатьМс: Number.isFinite(пределОжидания) ? пределОжидания : 30 * 60 * 1000,
    });
  } catch (ошибка) {
    console.error(`ошибка: ${ошибка.message}`);
    process.exitCode = ошибка.код === 'locked' ? 6 : 4;
    return;
  }
  process.on('exit', освободитьОчередь);

  const начало = new Date().toISOString();
  const результаты = [];
  const отложенные = [];
  let былиОшибки = false;
  let былиОтказы = false;
  const папкаАрхива = первоисточники.папкаАрхива(арг.корень, арг.архив);

  async function выполнитьОдин(url, вид, kind) {
    try {
      const результат = await выполнитьЗадачу(url, вид, арг);
      const запись = { url, kind, ...результат };
      результаты.push(запись);
      вывестиРезультат(запись);
      if (!результат.ok) {
        былиОшибки = true;
        первоисточники.записатьОшибку(папкаАрхива, {
          url, kind, status: результат.status, reason: результат.reason,
        });
      }
    } catch (ошибка) {
      const статус = классифицироватьОшибку(ошибка);
      if (kind === 'page-pdf') {
        const m = String(ошибка.message || '').match(/HTTP\s+(\d{3})/i);
        let httpStatus = m ? Number(m[1]) : 0;
        if (!httpStatus && (статус === 'blocked' || /защит|проверк|access denied|доступ огранич|403|429|503/i.test(String(ошибка.message || '')))) {
          httpStatus = 403;
        }
        if ([403, 413, 429, 502, 503, 504].includes(httpStatus)) {
          await планировщик.зафиксироватьИсход(url, { ok: false, status: httpStatus });
        }
      }
      if (статус === 'blocked') былиОтказы = true;
      else былиОшибки = true;
      const результат = { url, kind, status: статус, reason: ошибка.message };
      результаты.push(результат);
      вывестиРезультат(результат);
      первоисточники.записатьОшибку(папкаАрхива, {
        url, kind, status: статус, reason: ошибка.message,
      });
    }
  }

  const очередь = [];
  for (const url of urls) {
    let вид;
    try {
      вид = первоисточники.определитьВид(url, арг.вид);
    } catch (ошибка) {
      былиОшибки = true;
      const результат = { url, kind: null, status: 'failed', reason: ошибка.message };
      результаты.push(результат);
      вывестиРезультат(результат);
      continue;
    }
    очередь.push({ url, вид, kind: вид === 'документ' ? 'linked-pdf' : 'page-pdf' });
  }

  // Сначала обрабатываем доступные хосты. URL хоста с активным backoff не
  // спит в общем последовательном цикле, а откладывается в отдельный список;
  // после прохода отложенные проверяются ещё раз на случай истечения backoff.
  let кОбработке = очередь;
  while (кОбработке.length) {
    const отложить = [];
    let обработано = 0;
    for (const пункт of кОбработке) {
      let проверка;
      try {
        проверка = планировщик.проверитьBackoff(пункт.url);
      } catch (ошибка) {
        былиОшибки = true;
        const результат = { url: пункт.url, kind: пункт.kind, status: 'failed', reason: ошибка.message };
        результаты.push(результат);
        вывестиРезультат(результат);
        continue;
      }
      if (проверка.отложен) {
        отложить.push({ пункт, проверка });
        continue;
      }
      await выполнитьОдин(пункт.url, пункт.вид, пункт.kind);
      обработано += 1;
    }
    if (!отложить.length) break;
    if (обработано === 0) {
      for (const { пункт, проверка } of отложить) {
        const запись = {
          url: пункт.url, kind: пункт.kind, host: проверка.host,
          reason: проверка.reason, until: проверка.untilIso || null,
          untilMs: проверка.until || null, waitMs: проверка.waitMs ?? null,
        };
        отложенные.push(запись);
        const когда = проверка.blocked ? 'бессрочно (403; нужен ручной разбор)' : `до ${проверка.untilIso} (${Math.ceil(проверка.waitMs / 1000)} с)`;
        console.log(`отложено: ${пункт.url} [${пункт.kind}] — ${проверка.host} ${когда}; повторить позже`);
      }
      break;
    }
    кОбработке = отложить.map((x) => x.пункт);
  }
  let файлПовтора = null;
  if (отложенные.length && арг.отчёт) {
    файлПовтора = `${арг.отчёт}.отложенные.json`;
    try {
      записатьОтчёт(файлПовтора, отложенные);
    } catch (ошибка) {
      файлПовтора = null;
      console.error(`не записан список отложенных: ${ошибка.message}`);
    }
  }

  const отчёт = {
    startedAt: начало,
    finishedAt: new Date().toISOString(),
    project: арг.проект,
    source: арг.источник,
    archive: папкаАрхива,
    total: результаты.length,
    saved: результаты.filter((р) => р.status === 'ok').length,
    needOcr: результаты.filter((р) => р.status === 'no-text').length,
    blocked: результаты.filter((р) => р.status === 'blocked').length,
    failed: результаты.filter((р) => ['failed', 'ошибка'].includes(р.status) || !р.status).length,
    deferredCount: отложенные.length,
    deferred: отложенные,
    retryQueue: файлПовтора,
    results: результаты,
  };
  if (арг.отчёт) {
    try { записатьОтчёт(арг.отчёт, отчёт); } catch (ошибка) { console.error(`не записан отчёт: ${ошибка.message}`); }
  }
  if (результаты.length > 1 || отложенные.length) {
    console.log(`итог: обработано ${отчёт.total}, сохранено ${отчёт.saved}, нужен OCR ${отчёт.needOcr}, отказов ${отчёт.blocked}, ошибок ${отчёт.total - отчёт.saved - отчёт.needOcr - отчёт.blocked}, отложено ${отложенные.length}${арг.отчёт ? `; отчёт: ${арг.отчёт}` : ''}`);
  }
  if (былиОшибки) process.exitCode = результаты.length === 1 ? (былиОтказы ? 3 : 4) : 1;
  else if (былиОтказы) process.exitCode = результаты.length === 1 ? 3 : 1;
  else if (отложенные.length) process.exitCode = 5;
}

if (require.main === module) {
  main().catch((ошибка) => {
    console.error(`сбой: ${ошибка.message}`);
    process.exit(4);
  });
}

module.exports = {
  аргументы,
  собратьUrlsИзФайла,
  напечататьСтраницу,
  выполнитьЗадачу,
  вывестиРезультат,
  классифицироватьОшибку,
  main,
};
