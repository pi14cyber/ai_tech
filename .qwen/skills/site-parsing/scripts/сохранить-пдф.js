'use strict';

/**
 * Печать страницы в PDF.
 * Быстрый путь — собственная печать Chrome (--print-to-pdf): колонтитулы с заголовком,
 * адресом, датой и номерами страниц ставит сам браузер.
 * Путь через CDP — только для опций, которых у CLI нет: стили экрана, масштаб,
 * размеры сайта, теги и закладки, видимое окно для сайтов за Cloudflare.
 * Печать — архив вёрстки: данные для хранилища берутся разбором, а не из PDF.
 */

const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const КОРЕНЬ = path.resolve(__dirname, '..', '..', '..', '..');
const ЖУРНАЛ_СЕТИ = path.join(КОРЕНЬ, 'workspace', 'hub', 'state', 'журнал-сети.json');
const ХРОМ = process.env.CHROME_PATH || [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  path.join(os.homedir(), 'AppData', 'Local', 'Google', 'Chrome', 'Application', 'chrome.exe'),
].find((путь) => fs.existsSync(путь));

const СПРАВКА = `Печать страницы в PDF через Chrome.

  node сохранить-пдф.js <адрес> [ключи]

  --папка=<путь>         куда положить файл (по умолчанию workspace\\hub\\state\\пдф)
  --выход=<файл>         точное имя файла вместо автоимени
  --без-колонтитулов     не печатать заголовок, адрес, дату и номера страниц
  --замер               только измерить страницу и выйти, без файла
  --а4                  лист A4 вместо листа Chrome (Letter): медленный путь
  --ждать=<мс>           дополнительная пауза перед печатью (медленный путь)

  Медленный путь, только если нужна одна из этих опций:
  --медиа=экран          стили экрана вместо стилей печати
  --масштаб=<0.5..2>     масштаб печати
  --свои-размеры         уважать @page сайта вместо A4
  --без-тегов            не строить размеченный PDF
  --без-закладок         не строить закладки из заголовков
  --окно                 видимый Chrome: нужен сайтам за Cloudflare
  --проверить-заголовок  прочитать DOM-заголовок/OG/h1 и отсеять страницы ошибок

  Коды возврата: 0 — файл записан, 2 — неверные ключи, 3 — защита сайта,
  4 — страница не загрузилась или не напечаталась.`;

const ждать = (мс) => new Promise((готово) => setTimeout(готово, мс));

function разобратьАргументы(аргументы) {
  const итог = {
    адрес: null,
    папка: path.join(КОРЕНЬ, 'workspace', 'hub', 'state', 'пдф'),
    медиа: 'печать',
    масштаб: 1,
    колонтитулы: true,
    своиРазмеры: false,
    теги: true,
    закладки: true,
    замер: false,
    а4: false,
    окно: false,
    ждать: 0,
    таймаут: 5000,
    проверитьЗаголовок: false,
  };

  for (const аргумент of аргументы) {
    if (!аргумент.startsWith('--')) {
      if (итог.адрес) throw new Error(`лишний аргумент: ${аргумент}`);
      итог.адрес = аргумент;
      continue;
    }
    const [ключ, ...остальное] = аргумент.slice(2).split('=');
    const значение = остальное.join('=');
    switch (ключ) {
      case 'папка': итог.папка = path.resolve(значение); break;
      case 'выход': итог.выход = path.resolve(значение); break;
      case 'медиа':
        if (!['печать', 'экран'].includes(значение)) throw new Error('--медиа: печать или экран');
        итог.медиа = значение;
        break;
      case 'масштаб': итог.масштаб = Number(значение); break;
      case 'без-колонтитулов': итог.колонтитулы = false; break;
      case 'свои-размеры': итог.своиРазмеры = true; break;
      case 'без-тегов': итог.теги = false; break;
      case 'без-закладок': итог.закладки = false; break;
      case 'замер': итог.замер = true; break;
      case 'а4': итог.а4 = true; break;
      case 'окно': итог.окно = true; break;
      case 'проверить-заголовок': итог.проверитьЗаголовок = true; break;
      case 'ждать': итог.ждать = Number(значение); break;
      case 'таймаут': итог.таймаут = Number(значение); break;
      case 'справка': case 'h': итог.справка = true; break;
      default: throw new Error(`неизвестный ключ: --${ключ}`);
    }
  }

  if (!итог.адрес && !итог.справка) throw new Error('нужен адрес страницы');
  if (итог.адрес && !/^https?:\/\//i.test(итог.адрес)) throw new Error(`адрес должен начинаться с http(s): ${итог.адрес}`);
  if (!Number.isFinite(итог.масштаб) || итог.масштаб < 0.5 || итог.масштаб > 2) throw new Error('--масштаб: от 0.5 до 2');
  if (!Number.isFinite(итог.таймаут) || итог.таймаут < 1000) throw new Error('--таймаут: не меньше 1000 мс');
  итог.медленный = итог.проверитьЗаголовок || итог.окно || итог.замер || итог.а4 || итог.медиа !== 'печать' || итог.масштаб !== 1
    || итог.своиРазмеры || !итог.теги || !итог.закладки || итог.ждать > 0;
  return итог;
}

function свободныйПорт() {
  return new Promise((готово, провал) => {
    const сервер = net.createServer();
    сервер.unref();
    сервер.on('error', провал);
    сервер.listen(0, '127.0.0.1', () => {
      const { port } = сервер.address();
      сервер.close(() => готово(port));
    });
  });
}

function прочитатьАдрес(адрес) {
  return new Promise((готово, провал) => {
    const запрос = http.get(адрес, { timeout: 1000 }, (ответ) => {
      let тело = '';
      ответ.setEncoding('utf8');
      ответ.on('data', (кусок) => { тело += кусок; });
      ответ.on('end', () => готово(тело));
    });
    запрос.on('timeout', () => { запрос.destroy(new Error('таймаут')); });
    запрос.on('error', провал);
  });
}

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.счётчик = 0;
    this.ожидания = new Map();
    this.слушатели = new Map();
    ws.addEventListener('message', (событие) => this.принять(событие.data));
  }

  static async подключиться(адрес) {
    const ws = new WebSocket(адрес);
    await new Promise((готово, провал) => {
      ws.addEventListener('open', готово, { once: true });
      ws.addEventListener('error', () => провал(new Error('WebSocket: не удалось подключиться к Chrome')), { once: true });
    });
    return new CDP(ws);
  }

  принять(сырые) {
    let сообщение;
    try {
      сообщение = JSON.parse(сырые);
    } catch {
      return;
    }
    if (сообщение.id) {
      const ожидание = this.ожидания.get(сообщение.id);
      if (process.env.WATCHER_ПДФ_ОТЛАДКА) {
        console.error(`CDP ← ${ожидание?.метод || сообщение.id}${сообщение.error ? ` ошибка: ${сообщение.error.message}` : ''}`);
      }
      if (!ожидание) return;
      this.ожидания.delete(сообщение.id);
      clearTimeout(ожидание.таймер);
      if (сообщение.error) ожидание.провал(new Error(`CDP ${ожидание.метод}: ${сообщение.error.message}`));
      else ожидание.готово(сообщение.result);
      return;
    }
    for (const обработчик of this.слушатели.get(сообщение.method) || []) {
      try {
        обработчик(сообщение.params || {}, сообщение.sessionId);
      } catch {
        // обработчик не должен ронять сессию
      }
    }
  }

  слушать(метод, обработчик) {
    if (!this.слушатели.has(метод)) this.слушатели.set(метод, new Set());
    this.слушатели.get(метод).add(обработчик);
    return () => this.слушатели.get(метод)?.delete(обработчик);
  }

  отправить(метод, параметры = {}, sessionId, пределМс = 8000) {
    if (process.env.WATCHER_ПДФ_ОТЛАДКА) console.error(`CDP → ${метод}${sessionId ? ' (страница)' : ''}`);
    const id = ++this.счётчик;
    const сообщение = { id, method: метод, params: параметры };
    if (sessionId) сообщение.sessionId = sessionId;
    return new Promise((готово, провал) => {
      const таймер = setTimeout(() => {
        this.ожидания.delete(id);
        провал(new Error(`CDP ${метод}: нет ответа за ${Math.round(пределМс / 1000)} с`));
      }, пределМс);
      this.ожидания.set(id, { готово, провал, таймер, метод });
      this.ws.send(JSON.stringify(сообщение));
    });
  }

  ждатьСобытие(метод, sessionId, пределМс) {
    return new Promise((готово, провал) => {
      const отписаться = this.слушать(метод, (параметры, сессия) => {
        if (sessionId && сессия !== sessionId) return;
        clearTimeout(таймер);
        отписаться();
        готово(параметры);
      });
      const таймер = setTimeout(() => {
        отписаться();
        провал(new Error(`${метод}: событие не пришло за ${Math.round(пределМс / 1000)} с`));
      }, пределМс);
    });
  }

  закрыть() {
    try {
      this.ws.close();
    } catch {
      // уже закрыт
    }
  }
}

function имяФайла(адрес) {
  const url = new URL(адрес);
  const хост = url.host.replace(/^www\./i, '').replace(/[^a-zA-Z0-9.-]+/g, '-');
  const когда = new Date();
  const дата = [
    когда.getFullYear(),
    String(когда.getMonth() + 1).padStart(2, '0'),
    String(когда.getDate()).padStart(2, '0'),
  ].join('-');
  const время = [
    String(когда.getHours()).padStart(2, '0'),
    String(когда.getMinutes()).padStart(2, '0'),
    String(когда.getSeconds()).padStart(2, '0'),
  ].join('');
  let слаг = 'index';
  try {
    слаг = decodeURIComponent(url.pathname).replace(/\/+$/, '').split('/').pop() || 'index';
  } catch {
    слаг = url.pathname.replace(/\/+$/, '').split('/').pop() || 'index';
  }
  слаг = слаг
    .replace(/\.[a-z0-9]{1,5}$/i, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_.]+|[-_.]+$/g, '')
    .slice(0, 60) || 'index';
  return `${дата}-${время}-${хост}-${слаг}.pdf`;
}

function страницВПдф(буфер) {
  const текст = буфер.toString('latin1');
  const счётчики = [...текст.matchAll(/\/Count\s+(\d+)/g)].map((м) => Number(м[1]));
  if (счётчики.length) return Math.max(...счётчики);
  return (текст.match(/\/Type\s*\/Page(?!s)/g) || []).length || null;
}

function заголовокИзПдф(буфер) {
  const текст = буфер.toString('latin1');
  const xmp = /<dc:title>[\s\S]{0,400}?<rdf:li[^>]*>([\s\S]*?)<\/rdf:li>/.exec(текст);
  if (xmp) {
    const заголовок = Buffer.from(xmp[1], 'latin1').toString('utf8').trim();
    if (заголовок) return заголовок;
  }
  const инфо = /\/Title\s*(?:\(((?:\\.|[^\\)])*)\)|<([0-9A-Fa-f]+)>)/.exec(текст);
  if (!инфо) return null;
  if (инфо[1] !== undefined) {
    const расшитая = инфо[1].replace(/\\([()\\])/g, '$1');
    return Buffer.from(расшитая, 'latin1').toString('utf8').trim() || null;
  }
  const байты = Buffer.from(инфо[2], 'hex');
  for (let i = 0; i + 1 < байты.length; i += 2) {
    const обмен = байты[i];
    байты[i] = байты[i + 1];
    байты[i + 1] = обмен;
  }
  return байты.toString('utf16le').replace(/^\uFEFF/, '').trim() || null;
}

function учестьЗапрос() {
  try {
    fs.mkdirSync(path.dirname(ЖУРНАЛ_СЕТИ), { recursive: true });
    let записи = [];
    if (fs.existsSync(ЖУРНАЛ_СЕТИ)) {
      const данные = JSON.parse(fs.readFileSync(ЖУРНАЛ_СЕТИ, 'utf8'));
      записи = Array.isArray(данные.запросы) ? данные.запросы : [];
    }
    записи.push(Date.now());
    const граница = Date.now() - 60 * 60 * 1000;
    fs.writeFileSync(ЖУРНАЛ_СЕТИ, JSON.stringify({ запросы: записи.filter((метка) => Number(метка) > граница) }, null, 1), 'utf8');
  } catch {
    // журнал — учёт, а не данные: сбой записи не отменяет печать
  }
}

function погасить(процесс) {
  if (процесс.exitCode !== null) return;
  try { процесс.kill(); } catch { /* уже завершился */ }
  if (process.platform === 'win32' && процесс.pid) {
    spawn('taskkill', ['/pid', String(процесс.pid), '/T', '/F'], { stdio: 'ignore' });
  }
}

function чистойЗаголовок(значение) {
  return String(значение ?? '').replace(/\s+/g, ' ').trim();
}

function заголовокПохожНаОшибку(значение) {
  const текст = чистойЗаголовок(значение);
  if (!текст) return false;
  return /(?:^|[-–—|:]\s*)(?:error(?=\s*[:.\-–—]|\s*$)|ошибка(?=\s*(?:[:.\-–—]|\d)|\s*$)|403|404|500|502|503|access\s+denied|access\s+forbidden|forbidden|not\s+found|page\s+not\s+found|temporarily\s+unavailable|service\s+unavailable|too\s+many\s+requests|request\s+could\s+not\s+be\s+satisfied|just\s+a\s+moment|attention\s+required|verify\s+you\s+are\s+human|checking\s+your\s+browser|доступ\s+ограничен|подозрительная\s+активность|проверка\s+запроса|не\s+уда[её]тся\s+дать\s+ответ|не\s+уда[её]тся\s+получить\s+доступ\s+к\s+сайту|этот\s+сайт\s+не\s+работает|this\s+site\s+can(?:'|’)?t\s+be\s+reached|this\s+page\s+isn(?:'|’)?t\s+working)(?=$|[\s.:;!?—–|-])/iu.test(текст);
}

function записатьМанифест({ файл, адрес, итоговыйАдрес, статус, путьПечати, медиа, масштаб, бумага, запуск,
  title, titleSource, titleCandidates }) {
  const буфер = fs.readFileSync(файл);
  if (!буфер.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
    throw new Error('Chrome записал не PDF');
  }
  const заголовокИзДом = чистойЗаголовок(title);
  const папка = path.dirname(файл);
  const манифест = {
    url: адрес,
    finalUrl: итоговыйАдрес || адрес,
    title: заголовокИзДом || заголовокИзПдф(буфер),
    titleSource: заголовокИзДом ? (titleSource || 'dom') : 'pdf-meta',
    ...(titleCandidates ? { titleCandidates } : {}),
    status: статус ?? null,
    printedAt: new Date().toISOString(),
    path: путьПечати,
    media: медиа,
    scale: масштаб,
    paper: бумага,
    pages: страницВПдф(буфер),
    bytes: буфер.length,
    sha256: crypto.createHash('sha256').update(буфер).digest('hex'),
    chrome: запуск || null,
  };
  fs.writeFileSync(`${файл}.json`, `${JSON.stringify(манифест, null, 2)}\n`, 'utf8');
  fs.appendFileSync(path.join(папка, 'манифест.jsonl'), `${JSON.stringify({ file: path.basename(файл), ...манифест })}\n`, 'utf8');
  return манифест;
}

function версияПрофиля(профиль) {
  try {
    return fs.readFileSync(path.join(профиль, 'Last Version'), 'utf8').trim().split('\n').pop() || null;
  } catch {
    return null;
  }
}

/** Профиль Chrome: постоянный экономит секунды на запуске, замок не даёт двум печатям столкнуться. */
function взятьПрофиль(имя) {
  const постоянный = path.join(КОРЕНЬ, 'workspace', 'hub', 'state', имя);
  const замок = `${постоянный}.lock`;
  try {
    fs.mkdirSync(постоянный, { recursive: true });
    fs.writeFileSync(замок, String(process.pid), { flag: 'wx' });
    return { профиль: постоянный, замок };
  } catch {
    // Замок уже кем-то занят. Не удаляем его по возрасту: осиротевший Chrome
    // продолжает держать user-data-dir, и новый процесс с тем же профилем
    // падает с «Chrome не поднялся за 8 с». Для параллельного/восстановленного
    // запуска всегда берём отдельный временный профиль.
    return { профиль: fs.mkdtempSync(path.join(os.tmpdir(), 'watcher-пдф-')), замок: null };
  }
}

/** Быстрый путь: Chrome сам печатает страницу и ставит колонтитулы. */
async function напечататьБыстро(настройки) {
  const base = настройки.выход || path.join(настройки.папка, имяФайла(настройки.адрес));
  let файл = base;
  if (!настройки.выход) {
    for (let номер = 2; fs.existsSync(файл); номер += 1) {
      файл = base.replace(/\.pdf$/i, `-${номер}.pdf`);
    }
  }
  fs.mkdirSync(path.dirname(файл), { recursive: true });
  const { профиль, замок } = взятьПрофиль('профиль-печати');
  const начало = Date.now();
  const процесс = spawn(ХРОМ, [
    '--headless=new',
    '--disable-extensions',
    '--disable-background-networking',
    '--no-first-run',
    '--no-default-browser-check',
    `--user-data-dir=${профиль}`,
    `--print-to-pdf=${файл}`,
    ...(настройки.колонтитулы ? [] : ['--no-pdf-header-footer']),
    настройки.адрес,
  ], { stdio: 'ignore' });

  let прошлый = -1;
  let стабильных = 0;
  const предел = Date.now() + 15000;
  let размер = 0;
  try {
    while (Date.now() < предел) {
      await ждать(100);
      if (fs.existsSync(файл) && fs.statSync(файл).mtimeMs >= начало - 500) {
        размер = fs.statSync(файл).size;
        стабильных = размер > 0 && размер === прошлый ? стабильных + 1 : 0;
        прошлый = размер;
        if (стабильных >= 2) break;
      }
      if (процесс.exitCode !== null && размер > 0) break;
    }
  } finally {
    погасить(процесс);
    if (замок) {
      try { fs.rmSync(замок, { force: true }); } catch { /* чужой замок не трогаем */ }
    } else {
      try { fs.rmSync(профиль, { recursive: true, force: true }); } catch { /* временная */ }
    }
  }
  if (!размер) {
    try { fs.rmSync(файл, { force: true }); } catch { /* нечего убирать */ }
    throw new Error(`страница не напечаталась за 15 с; если она за защитой — повторите с --окно`);
  }
  учестьЗапрос();
  const манифест = записатьМанифест({
    файл,
    адрес: настройки.адрес,
    итоговыйАдрес: настройки.адрес,
    статус: null,
    путьПечати: 'быстро',
    медиа: 'печать',
    масштаб: 1,
    бумага: 'Letter 612×792 (лист Chrome)',
    запуск: версияПрофиля(профиль),
  });
  return { файл, манифест, секунд: ((Date.now() - начало) / 1000).toFixed(1) };
}

const ВЫРАЖЕНИЕ_ОЖИДАНИЯ = `(async () => {
  await document.fonts.ready;
  const картинки = [...document.images].filter((к) => !к.complete);
  await Promise.race([
    Promise.all(картинки.map((к) => new Promise((готово) => {
      к.addEventListener('load', готово, { once: true });
      к.addEventListener('error', готово, { once: true });
    }))),
    new Promise((готово) => setTimeout(готово, 1200)),
  ]);
  return { высота: document.documentElement.scrollHeight, картинок: document.images.length };
})()`;

const ВЫРАЖЕНИЕ_СТИЛЯ = `(() => {
  const стиль = document.createElement('style');
  стиль.textContent = '*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;transition:none!important;scroll-behavior:auto!important}html{-webkit-print-color-adjust:exact;print-color-adjust:exact}';
  document.documentElement.appendChild(стиль);
  return true;
})()`;

const ШАПКА = `<div style="width:100%;padding:0 12mm;font-family:'Segoe UI',Arial,sans-serif;font-size:7.5px;color:#666;display:flex;justify-content:space-between;gap:8mm;">
  <span class="title" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:62%;"></span>
  <span class="url" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:38%;text-align:right;"></span>
</div>`;

const ПОДВАЛ = `<div style="width:100%;padding:0 12mm;font-family:'Segoe UI',Arial,sans-serif;font-size:7.5px;color:#666;display:flex;justify-content:space-between;">
  <span class="date"></span>
  <span>стр. <span class="pageNumber"></span> из <span class="totalPages"></span></span>
</div>`;

/** Медленный путь: CDP нужен для стилей экрана, масштаба, тегов, закладок и видимого окна. */
async function напечататьЧерезБраузер(настройки) {
  if (!ХРОМ) throw new Error('Chrome не найден; задайте CHROME_PATH');
  const порт = await свободныйПорт();
  const { профиль, замок } = взятьПрофиль(настройки.окно ? 'профиль-пдф' : 'профиль-браузер');

  const процесс = spawn(ХРОМ, [
    `--remote-debugging-port=${порт}`,
    `--user-data-dir=${профиль}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-sync',
    '--mute-audio',
    '--hide-scrollbars',
    '--force-color-profile=srgb',
    '--window-size=1440,900',
    ...(настройки.окно ? [] : ['--headless=new']),
    'about:blank',
  ], { stdio: 'ignore' });

  let браузер;
  const начало = Date.now();
  try {
    let версия;
    // Под параллельной нагрузкой (несколько печатей/autosave watcher) холодный
    // старт Chrome занимает больше 8 с. Ждём до 25 с, не считая это конфликтом.
    const пределЗапуска = Date.now() + 25000;
    while (Date.now() < пределЗапуска) {
      try {
        версия = JSON.parse(await прочитатьАдрес(`http://127.0.0.1:${порт}/json/version`));
        if (версия.webSocketDebuggerUrl) break;
      } catch {
        await ждать(150);
      }
    }
    if (!версия?.webSocketDebuggerUrl) throw new Error('Chrome не поднялся за 25 с');

    браузер = await CDP.подключиться(версия.webSocketDebuggerUrl);
    const { targetId } = await браузер.отправить('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await браузер.отправить('Target.attachToTarget', { targetId, flatten: true });
    const к = (метод, параметры, предел) => браузер.отправить(метод, параметры, sessionId, предел);

    await к('Page.enable');
    await к('Runtime.enable');

    let статус = null;
    await к('Network.enable');
    браузер.слушать('Network.responseReceived', (параметры, сессия) => {
      if (сессия === sessionId && параметры.type === 'Document') статус = параметры.response.status;
    });

    async function выполнить(выражение, предел = 5000) {
      const { result, exceptionDetails } = await к('Runtime.evaluate', {
        expression: выражение,
        awaitPromise: true,
        returnByValue: true,
      }, предел);
      if (exceptionDetails) throw new Error(`страница: ${exceptionDetails.text}`);
      return result.value;
    }

    const загрузка = браузер.ждатьСобытие('Page.loadEventFired', sessionId, настройки.таймаут).catch(() => null);
    await к('Page.navigate', { url: настройки.адрес }, Math.max(настройки.таймаут, 10000));
    await загрузка;
    учестьЗапрос();

    const страница = await выполнить(`(() => {
      const чисто = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
      const мета = (sel) => document.querySelector(sel)?.getAttribute('content') || '';
      const h1 = [...document.querySelectorAll('h1')].find((e) => чисто(e.innerText));
      return {
        finalUrl: location.href,
        documentTitle: чисто(document.title),
        ogTitle: чисто(мета('meta[property="og:title"]')),
        twitterTitle: чисто(мета('meta[name="twitter:title"]')),
        h1: чисто(h1?.innerText || ''),
        началоТекста: чисто(document.body?.innerText || '').slice(0, 600),
        ошибкаЗагрузки: Boolean(document.querySelector('#main-frame-error, #sub-frame-error, .error-code')),
      };
    })()`);
    const titleCandidates = {
      documentTitle: страница.documentTitle,
      ogTitle: страница.ogTitle,
      twitterTitle: страница.twitterTitle,
      h1: страница.h1,
    };
    const выбранныйЗаголовок = [
      ['og:title', страница.ogTitle],
      ['twitter:title', страница.twitterTitle],
      ['h1', страница.h1],
      ['document.title', страница.documentTitle],
    ].find(([, значение]) => значение && значение.length <= 500) || [null, ''];
    const заголовок = выбранныйЗаголовок[1];
    const titleSource = выбранныйЗаголовок[0];
    const ошибкаВЗаголовке = Object.values(titleCandidates).find(заголовокПохожНаОшибку);
    if (ошибкаВЗаголовке) return { код: 3, сообщение: `страница ошибки/заглушка: ${ошибкаВЗаголовке}` };
    if (страница.ошибкаЗагрузки) return { код: 4, сообщение: `браузер не загрузил страницу: ${заголовок || 'без заголовка'}` };
    if (настройки.проверитьЗаголовок && !заголовок) {
      return { код: 4, сообщение: 'не найден заголовок страницы (document.title, OG, twitter:title, h1)' };
    }
    if (/just a moment|один момент|attention required|verify you are human|checking your browser|доступ ограничен/i.test(`${заголовок}\n${страница.началоТекста}`)) {
      return { код: 3, сообщение: `сайт отдал проверку браузера (${заголовок || 'без заголовка'}); повторите с --окно` };
    }
    if (статус && статус >= 400) return { код: 3, сообщение: `страница ответила HTTP ${статус}` };

    await к('Emulation.setEmulatedMedia', { media: настройки.медиа === 'экран' ? 'screen' : 'print' });
    const размеры = await выполнить(ВЫРАЖЕНИЕ_ОЖИДАНИЯ, 6000);
    if (настройки.замер) {
      return { замер: { высота: размеры?.высота ?? null, картинок: размеры?.картинок ?? null } };
    }
    await выполнить(ВЫРАЖЕНИЕ_СТИЛЯ);
    if (настройки.ждать) await ждать(настройки.ждать);

    let данные;
    try {
      ({ data: данные } = await к('Page.printToPDF', {
        printBackground: true,
        preferCSSPageSize: настройки.своиРазмеры,
        landscape: false,
        displayHeaderFooter: настройки.колонтитулы,
        headerTemplate: настройки.колонтитулы ? ШАПКА : '<span></span>',
        footerTemplate: настройки.колонтитулы ? ПОДВАЛ : '<span></span>',
        marginTop: настройки.колонтитулы ? 0.6 : 0.4,
        marginBottom: настройки.колонтитулы ? 0.6 : 0.4,
        marginLeft: 0.4,
        marginRight: 0.4,
        paperWidth: 8.27,
        paperHeight: 11.69,
        scale: настройки.масштаб,
        generateTaggedPdf: настройки.теги,
        generateDocumentOutline: настройки.закладки,
        transferMode: 'ReturnAsBase64',
      }, Math.max(15000, настройки.таймаут)));
    } catch (ошибка) {
      if (/нет ответа за/.test(ошибка.message)) {
        throw new Error(`страница не напечаталась через браузер за ${Math.round(Math.max(15000, настройки.таймаут) / 1000)} с (${размеры?.высота ?? '?'} px); для длинных страниц вызывайте без --а4 и без смены стилей — быстрый путь печатает их за секунды`);
      }
      throw ошибка;
    }

    const буфер = Buffer.from(данные, 'base64');
    if (!буфер.subarray(0, 5).equals(Buffer.from('%PDF-'))) throw new Error('Chrome вернул не PDF');
    const файл = настройки.выход || path.join(настройки.папка, имяФайла(настройки.адрес));
    fs.mkdirSync(path.dirname(файл), { recursive: true });
    fs.writeFileSync(файл, буфер);
    const манифест = записатьМанифест({
      файл,
      адрес: настройки.адрес,
      итоговыйАдрес: страница.finalUrl || настройки.адрес,
      title: заголовок,
      titleSource,
      titleCandidates,
      статус,
      путьПечати: 'браузер',
      медиа: настройки.медиа,
      масштаб: настройки.масштаб,
      бумага: настройки.своиРазмеры ? 'как у сайта (@page)' : 'A4 595×842',
      запуск: версия.Browser || null,
    });
    return { файл, манифест, секунд: ((Date.now() - начало) / 1000).toFixed(1) };
  } finally {
    try { await браузер?.отправить('Browser.close', {}, undefined, 3000); } catch { /* уже */ }
    браузер?.закрыть();
    await ждать(200);
    погасить(процесс);
    if (замок) {
      try { fs.rmSync(замок, { force: true }); } catch { /* чужой замок не трогаем */ }
    } else {
      try { fs.rmSync(профиль, { recursive: true, force: true }); } catch { /* временная */ }
    }
  }
}

async function main() {
  let настройки;
  try {
    настройки = разобратьАргументы(process.argv.slice(2));
  } catch (ошибка) {
    console.error(`ошибка: ${ошибка.message}\n\n${СПРАВКА}`);
    process.exit(2);
  }
  if (настройки.справка) {
    console.log(СПРАВКА);
    return;
  }

  try {
    const итог = настройки.медленный
      ? await напечататьЧерезБраузер(настройки)
      : await напечататьБыстро(настройки);
    if (итог.замер) {
      console.log(`высота: ${итог.замер.высота} px; картинок: ${итог.замер.картинок}; оценка страниц A4: ${Math.ceil((итог.замер.высота ?? 3000) / 1000)}`);
      return;
    }
    if (итог.код) {
      console.error(`не напечатано: ${итог.сообщение}`);
      process.exit(итог.код);
    }
    console.log(`файл: ${итог.файл}`);
    console.log(`за ${итог.секунд} с; страниц: ${итог.манифест.pages}; байт: ${итог.манифест.bytes}; заголовок: ${итог.манифест.title || 'нет'}`);
  } catch (ошибка) {
    console.error(`не напечатано: ${ошибка.message}`);
    process.exit(4);
  }
}

if (require.main === module) main();

module.exports = { чистойЗаголовок, заголовокПохожНаОшибку, разобратьАргументы };
