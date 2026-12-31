#!/usr/bin/env node
'use strict';

/**
 * Автоматическая отработка основного инбокса ai_tech: запрос из
 * inbox/requests/<id>.md прогоняется в Google Режиме ИИ в два прохода —
 * Hydrogen и Carbon (Pro); валидные ответы сохраняются в
 * inbox/answers/<id>.answer.md.
 *
 *   node kit/hub/tools/отработать-инбокс.js [--корень=<путь>] [--id=<id>] [--сухо]
 *
 * Без --сухо запускает/подключает Chrome с профилем hub/.state/cache/hub-profile.
 * Chrome — постоянный отладочный контур: инструмент его не закрывает никогда,
 * даже если сам запустил и завершает процесс. Один запуск обрабатывает один
 * ожидающий запрос. Файл запроса не меняется.
 * Ответ ИИ — наводка: статус .answer.md «получен — на проверке», пара не закрывается.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const http = require('node:http');
const os = require('node:os');
const { spawn, spawnSync, execFileSync } = require('node:child_process');
const логика = require('../../inbox/src/research/inbox-research');
const уведомления = require('../../inbox/src/research/inbox-notify');
const внешнееОжидание = require('../../inbox/src/research/external-wait');

const КОРЕНЬ_ХАБА = path.resolve(__dirname, '..', '..', '..');
const ХРОМ = process.env.CHROME_PATH || [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  path.join(os.homedir(), 'AppData', 'Local', 'Google', 'Chrome', 'Application', 'chrome.exe'),
].find((путь) => fs.existsSync(путь));

const КОНФИГ = читатьJson(path.join(__dirname, '..', 'config', 'research.json'), {});
const ОШИБКИ = читатьJson(path.join(__dirname, '..', 'config', 'research-errors.json'), {});
const ПРЕДЕЛЫ = { ...{ maxPerSession: 3, maxSessions: 2, answerTimeoutSec: 180, answerTimeoutSecFirst: 75, answerTimeoutSecSecond: 210, externalProgressTimeoutSec: 1800, attachTimeoutSec: 30, stablePolls: 3, pollMs: 500, linkDelayMs: 800, cooldownSec: 1800, copyAttempts: 5, manualCopyTimeoutSec: 300, manualCopyPollMs: 1000 }, ...(КОНФИГ.limits || {}) };
const ПОРТ_ПРОКСИ = Number(process.env.AGENT_TAB_GROUP_PROXY_PORT || 9223);

const СПРАВКА = `Отработка инбокса через Google Режим ИИ.

  node kit\\tools\\отработать-инбокс.js [ключи]

  --корень=<путь>       корень проекта с инбоксом (по умолчанию наш репозиторий с inbox/)
  --id=<req_...>        конкретный запрос; без него берётся первый ожидающий
  --сухо                только показать очередь, Chrome не запускать
  --порт=<порт>         подключаться к уже открытому Chrome (по умолчанию ${КОНФИГ.cdpPort || 9222})
    --профиль=<путь>      профиль Chrome (по умолчанию hub/.state/cache/hub-profile)
    --вид=<режим>         авто (по умолчанию), инбокс или сплит: показывать инбокс отдельно
                        или в сдвоенном окне с вкладкой агента слева
    --папка=<путь>        куда класть сырьё (по умолчанию hub/knowledge/research/<id>)
  --макс-попыток=<N>    попыток на проход в одной сессии (по умолчанию ${ПРЕДЕЛЫ.maxPerSession})
  --макс-сессий=<N>     сессий с новой сессией после исчерпания попыток (по умолчанию ${ПРЕДЕЛЫ.maxSessions})
  --таймаут=<сек>       предел ожидания без прогресса для всех проходов; по умолчанию ${ПРЕДЕЛЫ.externalProgressTimeoutSec} с
  --кулдаун-сек=<сек>   пауза перед повтором в неудачных чатах (по умолчанию ${ПРЕДЕЛЫ.cooldownSec})
  --перезапуск          начать цикл заново: сохранить прежнее состояние в .bak и игнорировать его (нужно, если чат потерян или модели вышли из логина)
  --не-разрешать-ссылки оставить /goto?url=… как есть
  --проект-первоисточников=<проект>   куда сохранять первоисточники по ссылкам
  --источник-первоисточников=<имя>    источник проекта для первоисточников
  --не-сохранять-первоисточники       только записать очередь ссылок, не запускать
                                      автосохранение PDF/TXT
  --справка             эта справка

Коды возврата: 0 — ответ записан; 2 — неверные ключи/нет заготовки;
3 — нет ожидающих запросов; 4 — нужен человек; 5 — запрос отложен после ошибок ИИ;
6 — сбой Chrome/страницы; 8 — таймаут ожидания без прогресса (timeout/stuck);
9 — запрос не закреплён за сессией-заказчиком (ответ не запускается).`;

function читатьJson(файл, умолчание) {
  try { return JSON.parse(fs.readFileSync(файл, 'utf8').replace(/^\uFEFF/, '')); } catch { return умолчание; }
}

function аргументы(список) {
  const итог = {
    корень: process.env.HUB_INBOX_ROOT || null,
    id: null,
    сухо: false,
    порт: Number(КОНФИГ.cdpPort || 9222),
    профиль: path.join(КОРЕНЬ_ХАБА, КОНФИГ.profile || 'hub/.state/cache/hub-profile'),
    папка: null,
    максПопыток: ПРЕДЕЛЫ.maxPerSession,
    максСессий: ПРЕДЕЛЫ.maxSessions,
    таймаут: null,
    кулдаунСек: ПРЕДЕЛЫ.cooldownSec,
    перезапуск: false,
    разрешатьСсылки: true,
    справка: false,
    вид: КОНФИГ.view || 'авто',
    проектПервоисточников: КОНФИГ.primarySources?.project || null,
    источникПервоисточников: КОНФИГ.primarySources?.source || null,
    // По умолчанию только очередь кандидатов: массовое сохранение всех ссылок
    // включается явно (--сохранять-первоисточники) или конфигом auto: true.
    автоПервоисточники: КОНФИГ.primarySources?.auto === true,
  };
  for (const а of список) {
    if (а === '--справка' || а === '-h') итог.справка = true;
    else if (а === '--сухо') итог.сухо = true;
    else if (а === '--не-разрешать-ссылки') итог.разрешатьСсылки = false;
    else if (а === '--не-сохранять-первоисточники') итог.автоПервоисточники = false;
    else if (а === '--сохранять-первоисточники') итог.автоПервоисточники = true;
    else if (а === '--перезапуск') итог.перезапуск = true;
    else if (а.startsWith('--корень=')) итог.корень = path.resolve(а.slice('--корень='.length));
    else if (а.startsWith('--id=')) итог.id = а.slice('--id='.length);
    else if (а.startsWith('--порт=')) итог.порт = Number(а.slice('--порт='.length));
    else if (а.startsWith('--профиль=')) итог.профиль = path.resolve(а.slice('--профиль='.length));
    else if (а.startsWith('--вид=')) итог.вид = а.slice('--вид='.length);
    else if (а.startsWith('--проект-первоисточников=')) итог.проектПервоисточников = а.slice('--проект-первоисточников='.length);
    else if (а.startsWith('--источник-первоисточников=')) итог.источникПервоисточников = а.slice('--источник-первоисточников='.length);
    else if (а.startsWith('--папка=')) итог.папка = path.resolve(а.slice('--папка='.length));
    else if (а.startsWith('--макс-попыток=')) итог.максПопыток = Number(а.slice('--макс-попыток='.length));
    else if (а.startsWith('--макс-сессий=')) итог.максСессий = Number(а.slice('--макс-сессий='.length));
    else if (а.startsWith('--таймаут=')) итог.таймаут = Number(а.slice('--таймаут='.length));
    else if (а.startsWith('--кулдаун-сек=')) итог.кулдаунСек = Number(а.slice('--кулдаун-сек='.length));
    else throw new Error(`неизвестный ключ: ${а}`);
  }
  if (!итог.корень) итог.корень = КОРЕНЬ_ХАБА;
  if (!['авто', 'инбокс', 'сплит'].includes(итог.вид)) throw new Error('--вид должен быть авто, инбокс или сплит');
  if (Boolean(итог.проектПервоисточников) !== Boolean(итог.источникПервоисточников)) {
    throw new Error('для первоисточников нужны оба ключа: --проект-первоисточников и --источник-первоисточников');
  }
  return итог;
}

const ждать = (мс) => new Promise((готово) => setTimeout(готово, мс));
const сейчас = () => new Date().toISOString();

function свободныйПорт() {
  return new Promise((готово, провал) => {
    const сервер = net.createServer();
    сервер.unref();
    сервер.on('error', провал);
    сервер.listen(0, '127.0.0.1', () => { const { port } = сервер.address(); сервер.close(() => готово(port)); });
  });
}

function прочитатьАдрес(адрес) {
  return new Promise((готово, провал) => {
    const запрос = http.get(адрес, { timeout: 2000 }, (ответ) => {
      let тело = '';
      ответ.setEncoding('utf8');
      ответ.on('data', (кусок) => { тело += кусок; });
      ответ.on('end', () => готово(тело));
    });
    запрос.on('timeout', () => запрос.destroy(new Error('таймаут')));
    запрос.on('error', провал);
  });
}

function запросПрокси(путь, метод = 'GET', тело = null, пределМс = 3000) {
  return new Promise((готово) => {
    const данные = тело ? JSON.stringify(тело) : null;
    const запрос = http.request({
      host: '127.0.0.1',
      port: ПОРТ_ПРОКСИ,
      path: путь,
      method: метод,
      timeout: пределМс,
      headers: данные ? { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(данные) } : {},
    }, (ответ) => {
      let текст = '';
      ответ.setEncoding('utf8');
      ответ.on('data', (кусок) => { текст += кусок; });
      ответ.on('end', () => { try { готово(JSON.parse(текст)); } catch { готово(null); } });
    });
    запрос.on('timeout', () => { запрос.destroy(); готово(null); });
    запрос.on('error', () => { готово(null); });
    if (данные) запрос.write(данные);
    запрос.end();
  });
}

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.счётчик = 0;
    this.ожидания = new Map();
    this.слушатели = new Map();
    ws.addEventListener('message', (событие) => {
      let сообщение;
      try { сообщение = JSON.parse(событие.data); } catch { return; }
      if (сообщение.id) {
        const ожидание = this.ожидания.get(сообщение.id);
        if (!ожидание) return;
        this.ожидания.delete(сообщение.id);
        clearTimeout(ожидание.таймер);
        if (сообщение.error) ожидание.провал(new Error(`CDP ${ожидание.метод}: ${сообщение.error.message}`));
        else ожидание.готово(сообщение.result);
        return;
      }
      for (const обработчик of this.слушатели.get(сообщение.method) || []) {
        try { обработчик(сообщение.params || {}, сообщение.sessionId); } catch { /* слушатель не валит сессию */ }
      }
    });
  }
  слушать(метод, обработчик) {
    if (!this.слушатели.has(метод)) this.слушатели.set(метод, new Set());
    this.слушатели.get(метод).add(обработчик);
    return () => this.слушатели.get(метод)?.delete(обработчик);
  }
  отправить(метод, параметры = {}, sessionId, пределМс = 10000) {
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
  закрыть() { try { this.ws.close(); } catch { /* уже закрыт */ } }
}

async function открытьБраузер(арг, журнал) {
  let версия;
  try {
    версия = JSON.parse(await прочитатьАдрес(`http://127.0.0.1:${арг.порт}/json/version`));
  } catch {
    if (!ХРОМ) throw new Error('Chrome не найден; задайте CHROME_PATH');
    fs.mkdirSync(арг.профиль, { recursive: true });
    журнал(`запускаю Chrome с профилем ${арг.профиль}`);
    const процесс = spawn(ХРОМ, [
      `--remote-debugging-port=${арг.порт}`,
      `--user-data-dir=${арг.профиль}`,
      '--no-first-run', '--no-default-browser-check', '--mute-audio',
      '--window-size=1440,1000', 'about:blank',
    ], { stdio: 'ignore' });
    const предел = Date.now() + 12000;
    while (Date.now() < предел) {
      try {
        версия = JSON.parse(await прочитатьАдрес(`http://127.0.0.1:${арг.порт}/json/version`));
        if (версия?.webSocketDebuggerUrl) break;
      } catch { /* ещё поднимается */ }
      await ждать(200);
    }
    if (!версия?.webSocketDebuggerUrl) throw new Error('Chrome не поднялся за 12 с; процесс оставлен открытым');
    const ws = new WebSocket(версия.webSocketDebuggerUrl);
    await new Promise((готово, провал) => { ws.addEventListener('open', готово, { once: true }); ws.addEventListener('error', () => провал(new Error('WebSocket Chrome не открылся')), { once: true }); });
    return { cdp: new CDP(ws), процесс, свой: true, версия };
  }
  const ws = new WebSocket(версия.webSocketDebuggerUrl);
  await new Promise((готово, провал) => { ws.addEventListener('open', готово, { once: true }); ws.addEventListener('error', () => провал(new Error('WebSocket Chrome не открылся')), { once: true }); });
  журнал(`подключаюсь к уже открытому Chrome на порту ${арг.порт}`);
  return { cdp: new CDP(ws), процесс: null, свой: false, версия };
}

async function подключитьСтраницу(браузер, арг, журнал, подсказка = {}) {
  const { cdp } = браузер;
  const цели = await cdp.отправить('Target.getTargets');
  const защищённые = new Set();
  try {
    const инфо = await запросПрокси('/group-targets', 'GET', null, 1200);
    if (инфо && Array.isArray(инфо.targetIds)) for (const id of инфо.targetIds) защищённые.add(id);
  } catch { /* прокси не обязателен */ }
  const страницыGoogle = (цели.targetInfos || []).filter((т) => т.type === 'page' && /google\./i.test(т.url));
  let страница = null;
  if (подсказка.адресЧата) {
    let лучшая = null;
    let лучшееСходство = 0;
    for (const т of страницыGoogle) {
      let общий = 0;
      const предел = Math.min(т.url.length, подсказка.адресЧата.length);
      while (общий < предел && т.url[общий] === подсказка.адресЧата[общий]) общий += 1;
      const сходство = общий / Math.max(т.url.length, подсказка.адресЧата.length);
      if (сходство > лучшееСходство) {
        лучшееСходство = сходство;
        лучшая = т;
      }
    }
    // Google после перезагрузки меняет часть параметров адреса. Совпадение
    // только по пути недостаточно: подходят несколько чатов с тем же промптом,
    // поэтому берём вкладку с наибольшим общим префиксом адреса.
    if (лучшая && лучшееСходство >= 0.5) {
      страница = лучшая;
      журнал(`выбираю сохранённую вкладку с нашим запросом по ближайшему адресу (совпадение ${Math.round(лучшееСходство * 100)}%)`);
    }
  }
  if (!страница) страница = страницыGoogle.find((т) => !защищённые.has(т.targetId));
  if (!страница) {
    const создано = await cdp.отправить('Target.createTarget', { url: 'about:blank' });
    страница = { targetId: создано.targetId };
  }
  let sessionId = (await cdp.отправить('Target.attachToTarget', { targetId: страница.targetId, flatten: true })).sessionId;
  let reattach = null;
  async function переподключить() {
    if (!reattach) reattach = (async () => {
      try {
        const attached = await cdp.отправить('Target.attachToTarget', { targetId: страница.targetId, flatten: true }, undefined, 5000);
        sessionId = attached.sessionId;
        for (const метод of ['Page.enable', 'Runtime.enable', 'DOM.enable']) {
          await cdp.отправить(метод, {}, sessionId, 3000).catch(() => null);
        }
      } finally { reattach = null; }
    })();
    return reattach;
  }
  const к = async (метод, параметры, предел) => {
    try { return await cdp.отправить(метод, параметры, sessionId, предел); }
    catch (error) {
      // Chrome сбрасывает flattened CDP-сессию при перезагрузке/смене target.
      // Раньше это навсегда ломало страницу («Session with given id not found»):
      // переподключаемся к тому же target и один раз повторяем команду.
      if (/Session with given id not found|No target with given id|Target closed/i.test(String(error?.message || error))) {
        await переподключить();
        return cdp.отправить(метод, параметры, sessionId, предел);
      }
      throw error;
    }
  };
  await к('Page.enable');
  await к('Runtime.enable');
  await к('DOM.enable');
  await к('Page.bringToFront').catch(() => null);
  await cdp.отправить('Page.setInterceptFileChooserDialog', { enabled: false }, sessionId, 3000).catch(() => {});
  await cdp.отправить('Browser.grantPermissions', {
    origin: 'https://www.google.com',
    permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'],
  }).catch(() => {});

  async function выполнить(выражение, { ожидается = true, предел = 10000 } = {}) {
    const { result, exceptionDetails } = await к('Runtime.evaluate', {
      expression: выражение,
      awaitPromise: ожидается,
      returnByValue: ожидается,
    }, предел);
    if (exceptionDetails) throw new Error(`страница: ${exceptionDetails.text}`);
    return ожидается ? result.value : result;
  }
  async function состояние() {
    return выполнить(`(() => {
      const видим = (e) => !!e && e.offsetParent !== null;
      const text = document.body?.innerText || '';
      const нижний = text.toLowerCase();
      let ошибокИИ = 0;
      for (const фраза of ${JSON.stringify((ОШИБКИ.aiErrors || []).map((ш) => String(ш).toLowerCase()))}) {
        if (!фраза) continue;
        let позиция = 0;
        while ((позиция = нижний.indexOf(фраза, позиция)) !== -1) {
          ошибокИИ += 1;
          позиция += фраза.length;
        }
      }
      let заглушек = 0;
      for (const фраза of ${JSON.stringify((ОШИБКИ.retryPlaceholders || []).map((ш) => String(ш).toLowerCase()))}) {
        if (!фраза) continue;
        let позиция = 0;
        while ((позиция = нижний.indexOf(фраза, позиция)) !== -1) {
          заглушек += 1;
          позиция += фраза.length;
        }
      }
      const поле = [...document.querySelectorAll('textarea')].find((t) => видим(t) && /Задайте вопрос|Спросите/i.test(t.placeholder || ''))
        || [...document.querySelectorAll('textarea')].find((t) => видим(t) && /Найти/i.test(t.getAttribute('aria-label') || ''));
      const копии = [...document.querySelectorAll('button,[role=button]')].filter((e) => видим(e) && /Скопировать текст|Copy response|Copy text/i.test(e.getAttribute('aria-label') || ''));
      return {
        url: location.href, title: document.title, ready: document.readyState,
        текст: text.slice(-12000), длина: text.length, ошибокИИ, заглушек,
        естьПоле: Boolean(поле),
        значениеПоля: поле ? поле.value : null,
        копии: копии.length,
        скролл: window.scrollY,
        максСкролл: Math.max(0, document.documentElement.scrollHeight - window.innerHeight),
      };
    })()`);
  }
  async function естьТекст(фрагменты) {
    const список = (Array.isArray(фрагменты) ? фрагменты : [фрагменты]).filter(Boolean);
    if (!список.length) return false;
    return выполнить(`(() => {
      const текст = (document.body?.innerText || '').replace(/\\s+/g, ' ');
      return ${JSON.stringify(список)}.some((фрагмент) => текст.includes(фрагмент));
    })()`);
  }

  const случайное = (мин, макс) => мин + Math.random() * (макс - мин);
  const человеческаяПауза = (мин = 200, макс = 500) => ждать(случайное(мин, макс));
  async function пауза(имя, мин = 200, макс = 500) {
    const задано = КОНФИГ.delays?.[имя];
    const пара = Array.isArray(задано) && задано.length >= 2 ? задано : [мин, макс];
    await ждать(случайное(Number(пара[0]), Number(пара[1])));
  }

  async function инфоЭлемента(выражениеЭлемента) {
    return выполнить(`(() => {
      const el = ${выражениеЭлемента};
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        x: r.left + r.width / 2, y: r.top + r.height / 2,
        top: r.top, bottom: r.bottom, left: r.left, width: r.width, height: r.height,
        innerWidth: window.innerWidth, innerHeight: window.innerHeight,
        scrollY: window.scrollY,
        видим: r.width > 0 && r.height > 0 && el.offsetParent !== null,
      };
    })()`);
  }

  /** Находит элемент, доводит его до видимой зоны колесом мыши, ведёт мышь и кликает. */
  async function кликнуть(выражениеЭлемента, описание, таймаутМс = 7000) {
    let инфо = null;
    const предел = Date.now() + таймаутМс;
    while (Date.now() < предел) {
      инфо = await инфоЭлемента(выражениеЭлемента);
      if (инфо?.видим) break;
      await ждать(250);
    }
    if (!инфо?.видим) throw new Error(`не нашёл элемент для клика: ${описание}`);
    for (let попытка = 0; попытка < 24; попытка += 1) {
      if (инфо.top >= 90 && инфо.bottom <= инфо.innerHeight - 100) break;
      const цель = инфо.top - инфо.innerHeight / 2;
      const шаг = Math.max(-380, Math.min(380, Math.round(цель * 0.55) || (цель < 0 ? -180 : 180)));
      const доСкролла = инфо.scrollY;
      await к('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: Math.round(инфо.innerWidth / 2 + случайное(-60, 60)),
        y: Math.round(инфо.innerHeight / 2 + случайное(-40, 40)),
        deltaX: 0, deltaY: шаг,
      }, 5000).catch(() => null);
      await пауза('betweenScrollsMs', 120, 280);
      инфо = await инфоЭлемента(выражениеЭлемента);
      if (!инфо) throw new Error(`элемент пропал при прокрутке: ${описание}`);
      if (инфо.scrollY === доСкролла) {
        await выполнить(`window.scrollBy(0, ${шаг})`).catch(() => null);
        await человеческаяПауза(90, 180);
        инфо = await инфоЭлемента(выражениеЭлемента);
        if (!инфо) throw new Error(`элемент пропал при прокрутке: ${описание}`);
      }
    }
    // Мышь не двигаем (не трогаем рабочий стол); после прокрутки к кнопке — пауза и клик.
    await пауза('beforeClickMs', 90, 220);
    const нажато = await выполнить(`(() => {
      const el = ${выражениеЭлемента};
      if (!el) return false;
      el.click();
      return true;
    })()`);
    if (!нажато) throw new Error(`не удалось кликнуть: ${описание}`);
    await пауза('afterClickMs', 260, 620);
    return инфо;
  }

  async function прокрутитьВниз() {
    await к('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x: Math.round(700 + случайное(-70, 70)),
      y: Math.round(450 + случайное(-50, 50)),
      deltaX: 0, deltaY: Math.round(случайное(220, 360)),
    }, 4000).catch(() => null);
    await человеческаяПауза(120, 260);
  }
  async function проверитьСтраницу(журналЗапуска) {
    let последнее = null;
    for (let попытка = 0; попытка < 2; попытка += 1) {
      const ст = await состояние();
      последнее = ст;
      const проверка = логика.состояниеСтраницы({ ...ст, text: ст.текст }, ОШИБКИ);
      if (проверка.ок) return ст;
      журналЗапуска(`страница не готова (${проверка.код}): ${проверка.причина}`);
      if (попытка === 0) {
        await к('Page.navigate', { url: КОНФИГ.pageUrl || 'https://www.google.com/search?udm=50&zs=1&hl=ru' }, 15000).catch(() => null);
        await ждать(2500);
      }
    }
    const проверка = логика.состояниеСтраницы({ ...(последнее || {}), text: последнее?.текст || '' }, ОШИБКИ);
    if (!проверка.ок && (проверка.код === 'нужен_человек' || проверка.код === 'ошибка_ии')) {
      const ошибка = new Error(проверка.причина);
      ошибка.код = проверка.код === 'нужен_человек' ? 'нужен_человек' : 'ошибка_ии';
      throw ошибка;
    }
    throw new Error(`страница режима ИИ не готова: ${проверка.причина}`);
  }
  return {
    к, выполнить, состояние, естьТекст, проверитьСтраницу, get sessionId() { return sessionId; }, targetId: страница.targetId,
    кликнуть, инфоЭлемента, прокрутитьВниз, человеческаяПауза, пауза, случайное,
    слушать: (метод, обработчик) => cdp.слушать(метод, обработчик),
  };
}

async function сделатьСкриншот(страница, файл) {
  try {
    const данные = await страница.к('Page.captureScreenshot', { format: 'png' });
    fs.mkdirSync(path.dirname(файл), { recursive: true });
    fs.writeFileSync(файл, Buffer.from(данные.data, 'base64'));
  } catch { /* скриншот не обязателен */ }
}

async function новыйЧат(страница, журнал) {
  try {
    await страница.кликнуть(`(() => {
      const видим = (e) => !!e && e.offsetParent !== null;
      const кнопки = [...document.querySelectorAll('button,[role=button]')].filter(видим)
        .filter((e) => /Новый чат/i.test((e.innerText || '') + ' ' + (e.getAttribute('aria-label') || '')));
      return кнопки[кнопки.length - 1] || null;
    })()`, 'кнопка «Новый чат»', 4000);
  } catch {
    журнал('не нашёл кнопку «Новый чат» — открываю стартовую страницу Google');
    await страница.к('Page.navigate', {
      url: КОНФИГ.pageUrl || 'https://www.google.com/search?udm=50&zs=1&hl=ru',
    }, 15000).catch(() => null);
    await ждать(2500);
  }
  await страница.пауза('afterNewChatMs', 900, 1600);
  for (let i = 0; i < 45; i += 1) {
    const ст = await страница.состояние();
    if (ст.естьПоле && ст.копии === 0) return;
    await ждать(400);
  }
  const ст = await страница.состояние();
  if (!ст.естьПоле) throw new Error('после «Новый чат» нет поля ввода');
  if (ст.копии > 0) throw new Error('после «Новый чат» на странице остались старые ответы');
}

const ВЫРАЖЕНИЕ_КНОПКИ_ПЛЮС = `(() => {
  const видим = (e) => !!e && e.offsetParent !== null;
  return [...document.querySelectorAll('button,[role=button]')].filter(видим)
    .find((e) => /Добавьте файлы|выберите модель/i.test(e.getAttribute('aria-label') || '')) || null;
})()`;

async function нажатьEscape(страница) {
  await страница.к('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }).catch(() => null);
  await страница.к('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }).catch(() => null);
}

async function выбратьМодель(страница, имя, журнал) {
  // Меню «+» позиционировано fixed у нижней кромки: обычный клик с прокруткой
  // колесом уводит страницу под меню и может его закрыть. Здесь кликаем пункты
  // напрямую через DOM, без прокрутки. Если нужная модель уже выбрана — не
  // переключаем, только подтверждаем выбор.
  const имяJson = JSON.stringify(имя.toLowerCase());
  let результат = null;
  for (let попытка = 0; попытка < 4 && !результат; попытка += 1) {
    const открыто = await страница.выполнить(`(() => {
      const el = ${ВЫРАЖЕНИЕ_КНОПКИ_ПЛЮС};
      if (!el) return false;
      el.click();
      return true;
    })()`);
    if (!открыто) throw new Error('не нашёл кнопку «+»');
    await страница.пауза('afterMenuOpenMs', 450, 800);
    for (let i = 0; i < 10 && !результат; i += 1) {
      результат = await страница.выполнить(`(() => {
        const видим = (e) => !!e && e.offsetParent !== null;
        const имя = ${имяJson};
        const пункты = [...document.querySelectorAll('button[role="menuitemradio"], [role="menuitemradio"], [role="checkbox"]')].filter(видим);
        const выбранный = пункты.find((e) => e.getAttribute('aria-checked') === 'true');
        const подписьВыбранного = выбранный ? ((выбранный.innerText || выбранный.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim()) : '';
        if (подписьВыбранного.toLowerCase().includes(имя)) return { подпись: подписьВыбранного, ужеДа: true };
        const текстПункта = (e) => ((e.innerText || e.getAttribute('aria-label') || '')).toLowerCase();
        const пункт = пункты.find((e) => текстПункта(e).includes(имя));
        if (!пункт) return null;
        const подпись = (пункт.innerText || пункт.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim() || имя;
        пункт.click();
        return { подпись, ужеДа: false };
      })()`);
      if (!результат) await ждать(250);
    }
    if (!результат) {
      await нажатьEscape(страница);
      await ждать(300);
    }
  }
  if (!результат) throw new Error(`в меню «+» нет модели ${имя}`);
  await страница.пауза('afterModelSelectMs', 500, 900);
  await нажатьEscape(страница);
  await страница.пауза('beforeTypingMs', 250, 500);
  журнал(результат.ужеДа ? `модель подтверждена: ${результат.подпись}` : `выбрана модель: ${результат.подпись}`);
  return результат.подпись;
}

async function перезагрузитьИДождаться(страница, журнал) {
  await страница.пауза('beforeReloadMs', 2200, 5200);
  журнал('перезагружаю страницу');
  try {
    await страница.к('Page.reload', { ignoreCache: false }, 15000);
  } catch {
    await страница.к('Page.navigate', {
      url: КОНФИГ.pageUrl || 'https://www.google.com/search?udm=50&zs=1&hl=ru',
    }, 15000).catch(() => null);
  }
  const предел = Date.now() + 60000;
  let последнее = null;
  while (Date.now() < предел) {
    await ждать(500);
    try { последнее = await страница.состояние(); } catch { continue; }
    const человек = логика.найтиВТексте(`${последнее.title}\n${последнее.текст}`, ОШИБКИ.humanNeeded || []);
    if (человек.length || /accounts\.google\.com|\/sorry\/|consent\.google\./i.test(последнее.url)) {
      const ошибка = new Error(человек[0] || последнее.url);
      ошибка.код = 'нужен_человек';
      throw ошибка;
    }
    if (последнее.ready === 'complete' && последнее.естьПоле) {
      await страница.пауза('afterReloadMs', 1200, 2600);
      try {
        const послеПаузы = await страница.состояние();
        if (послеПаузы.ready === 'complete' && послеПаузы.естьПоле) return послеПаузы;
      } catch { return последнее; }
    }
  }
  throw new Error('страница не восстановилась после перезагрузки (60 с)');
}

function фрагментыОтвета(текст) {
  // Копия ответа может содержать markdown-ссылку [1](https://...), а на странице
  // виден только номер источника; чистим разметку и берём несколько фрагментов,
  // чтобы контекст чата определялся надёжно.
  const н = String(текст || '')
    .replace(/\[(\d+)\]\s*\([^)]*\)/g, '[$1]')
    .replace(/[*_`#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!н) return [];
  if (н.length <= 60) return [н];
  const итог = [];
  for (const доля of [0.04, 0.12, 0.2, 0.28, 0.36, 0.44, 0.52, 0.6, 0.68, 0.76]) {
    const старт = Math.max(0, Math.min(н.length - 60, Math.floor(н.length * доля)));
    const фрагмент = н.slice(старт, старт + 60).trim();
    if (фрагмент.length >= 35) итог.push(фрагмент);
  }
  return [...new Set(итог)];
}

async function контекстОтветаНаСтранице(страница, ответ, пределСек = 45) {
  const фрагменты = фрагментыОтвета(ответ?.plain || '');
  if (!фрагменты.length) return false;
  const предел = Date.now() + пределСек * 1000;
  let подтверждений = 0;
  while (Date.now() < предел) {
    try {
      const ст = await страница.состояние();
      if (ст.ready === 'complete' && ст.копии >= 1 && await страница.естьТекст(фрагменты)) {
        подтверждений += 1;
        // Ответ мог ещё дорисовываться: подтверждаем двумя замерами подряд.
        if (подтверждений >= 2) return true;
      } else {
        подтверждений = 0;
      }
    } catch { подтверждений = 0; /* страница ещё перерисовывается */ }
    await ждать(750);
  }
  return false;
}

async function выдержатьПаузуДо(повторПосле, журнал) {
  const цель = Date.parse(повторПосле || '');
  if (!Number.isFinite(цель)) return;
  let осталось = цель - Date.now();
  if (осталось <= 0) return;
  журнал(`таймаут ${Math.ceil(осталось / 60000)} мин до повтора в неудачных чатах`);
  while (осталось > 0) {
    await ждать(Math.min(осталось, 30000));
    осталось = цель - Date.now();
  }
  журнал('таймаут завершён — начинаю повтор по 1 разу в неудачных чатах');
}

async function открытьЧатПоUrl(страница, url, журнал) {
  if (!url) throw new Error('не сохранён адрес неудачного чата');
  await страница.пауза('beforeReloadMs', 2200, 5200);
  журнал('открываю неудачный чат по сохранённому адресу');
  await страница.к('Page.navigate', { url }, 30000);
  const предел = Date.now() + 60000;
  while (Date.now() < предел) {
    await ждать(500);
    let ст;
    try { ст = await страница.состояние(); } catch { continue; }
    const человек = логика.найтиВТексте(`${ст.title}\n${ст.текст}`, ОШИБКИ.humanNeeded || []);
    if (человек.length || /accounts\.google\.com|\/sorry\/|consent\.google\./i.test(ст.url)) {
      const ошибка = new Error(человек[0] || ст.url);
      ошибка.код = 'нужен_человек';
      throw ошибка;
    }
    if (ст.ready === 'complete' && ст.естьПоле) {
      await страница.пауза('afterReloadMs', 1200, 2600);
      try {
        const послеПаузы = await страница.состояние();
        if (послеПаузы.ready === 'complete' && послеПаузы.естьПоле) return послеПаузы;
      } catch { return ст; }
    }
  }
  throw new Error('не удалось открыть неудачный чат за 60 с');
}

async function ввестиПромт(страница, текст) {
  await страница.кликнуть(`(() => {
    const видим = (e) => !!e && e.offsetParent !== null;
    return [...document.querySelectorAll('textarea')].filter(видим)
      .find((t) => /Задайте вопрос|Спросите/i.test(t.placeholder || '')) || null;
  })()`, 'поле «Задайте вопрос»');
  const подготовлено = await страница.выполнить(`(() => {
    const видим = (e) => !!e && e.offsetParent !== null;
    const поле = [...document.querySelectorAll('textarea')].filter(видим)
      .find((t) => /Задайте вопрос|Спросите/i.test(t.placeholder || ''));
    if (!поле) return false;
    поле.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(поле, '');
    поле.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  if (!подготовлено) throw new Error('не нашёл поле «Задайте вопрос»');
  await страница.пауза('beforeTypingMs', 250, 500);
  await страница.к('Input.insertText', { text: текст }, 5000).catch(() => null);
  await страница.пауза('afterTypingMs', 400, 800);
  let значение = await страница.выполнить(`(() => {
    const видим = (e) => !!e && e.offsetParent !== null;
    const поле = [...document.querySelectorAll('textarea')].filter(видим)
      .find((t) => /Задайте вопрос|Спросите/i.test(t.placeholder || ''));
    return поле ? поле.value : null;
  })()`);
  if (!значение || !значение.includes(текст.slice(0, 20))) {
    await страница.выполнить(`(() => {
      const видим = (e) => !!e && e.offsetParent !== null;
      const поле = [...document.querySelectorAll('textarea')].filter(видим)
        .find((t) => /Задайте вопрос|Спросите/i.test(t.placeholder || ''));
      if (!поле) return false;
      поле.focus();
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(поле, ${JSON.stringify(текст)});
      поле.dispatchEvent(new Event('input', { bubbles: true }));
      поле.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    await ждать(300);
    значение = await страница.выполнить(`(() => {
      const видим = (e) => !!e && e.offsetParent !== null;
      const поле = [...document.querySelectorAll('textarea')].filter(видим)
        .find((t) => /Задайте вопрос|Спросите/i.test(t.placeholder || ''));
      return поле ? поле.value : null;
    })()`);
  }
  if (!значение || !значение.includes(текст.slice(0, 20))) throw new Error('промт не вставился в поле ввода');
  await ждать(300);
}

async function прикрепитьФайл(страница, файл, журнал, пределСек) {
  const абс = path.resolve(файл);
  if (!fs.existsSync(абс)) throw new Error(`файл запроса не найден: ${абс}`);
  const имя = path.basename(абс);
  await страница.к('Page.setInterceptFileChooserDialog', { enabled: true }).catch(() => null);
  let событиеФайла = null;
  const отписаться = страница.слушать('Page.fileChooserOpened', (параметры, сессия) => {
    if (сессия === страница.sessionId) событиеФайла = параметры;
  });
  await страница.пауза('beforeAttachMs', 300, 600);
  await страница.кликнуть(`(() => {
    const видим = (e) => !!e && e.offsetParent !== null;
    return [...document.querySelectorAll('button,[role=button]')].filter(видим)
      .find((e) => /Добавьте файлы|выберите модель/i.test(e.getAttribute('aria-label') || '')) || null;
  })()`, 'кнопка «+» для файла');
  await страница.пауза('afterMenuOpenMs', 450, 800);
  try {
    await страница.кликнуть(`(() => {
      const видим = (e) => !!e && e.offsetParent !== null;
      return [...document.querySelectorAll('button,[role=button],[role=menuitem]')].filter(видим)
        .find((e) => /^\\s*Добавить файлы\\s*$/i.test(e.innerText || '') || /Добавить файлы/i.test(e.getAttribute('aria-label') || '')) || null;
    })()`, 'пункт «Добавить файлы»');
  } catch (ошибка) {
    try { отписаться?.(); } catch { /* */ }
    throw new Error(`в меню «+» нет пункта «Добавить файлы»: ${ошибка.message}`);
  }
  for (let i = 0; i < 20 && !событиеФайла; i += 1) await ждать(100);
  try {
    await страница.пауза('beforeFileSetMs', 300, 600);
    if (событиеФайла?.backendNodeId) {
      await страница.к('DOM.setFileInputFiles', { files: [абс], backendNodeId: событиеФайла.backendNodeId });
    } else {
      const объект = await страница.выполнить(`(() => {
        const inputs = [...document.querySelectorAll('input[type=file]')].filter((i) => !i.accept);
        return inputs[inputs.length - 1] || inputs[0] || null;
      })()`, { ожидается: false });
      if (!объект?.objectId) throw new Error('не нашёл input[type=file] для файла запроса');
      await страница.к('DOM.setFileInputFiles', { files: [абс], objectId: объект.objectId });
      await страница.выполнить(`(() => { const inputs=[...document.querySelectorAll('input[type=file]')].filter(i=>!i.accept); for (const i of inputs) i.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`).catch(() => null);
    }
  } finally {
    try { отписаться?.(); } catch { /* */ }
  }
  await страница.к('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => null);
  let прикреплён = false;
  const предел = Date.now() + пределСек * 1000;
  while (Date.now() < предел) {
    await ждать(400);
    const ст = await страница.состояние();
    if (ст.текст.includes(имя) || ст.текст.includes(имя.slice(0, 13))) { прикреплён = true; break; }
  }
  if (!прикреплён) throw new Error(`файл ${имя} не появился в поле ввода после прикрепления`);
  журнал(`файл прикреплён: ${имя}`);
  // даём странице время обработать загрузку и не отправляем сразу
  await страница.пауза('afterAttachSettleMs', 1400, 2400);
}

async function отправить(страница) {
  // После прикрепления файла на странице одновременно есть кнопка «Отправить»
  // (input-plate-send-button) и кнопка «Спросить»; кнопка может появляться/
  // становиться активной не мгновенно, пока файл обрабатывается.
  for (let i = 0; i < 40; i += 1) {
    const clicked = await страница.выполнить(`(() => {
      const видим = (e) => !!e && e.offsetParent !== null;
      const все = [...document.querySelectorAll('button,[role=button]')].filter(видим)
        .filter((e) => !e.disabled && e.getAttribute('aria-disabled') !== 'true');
      const подпись = (e) => (e.getAttribute('aria-label') || e.innerText || '').replace(/\\s+/g, ' ').trim();
      const поИмени = все.find((e) => /^(Отправить|Спросить|Send)(\\s|$)/i.test(подпись(e)));
      const поXid = все.find((e) => e.getAttribute('data-xid') === 'input-plate-send-button' || e.id === 'input-plate-send-button');
      const кнопка = поXid || поИмени || null;
      if (!кнопка) return false;
      кнопка.click();
      return true;
    })()`);
    if (clicked) return;
    await ждать(400);
  }
  throw new Error('не нашёл активную кнопку отправки');
}

async function ждатьОтвет(страница, копийДо, пределСек, журнал, ошибокДо = 0, опции = {}) {
  let прошлаяДлина = -1;
  let стабильных = 0;
  let подрядОшибок = 0;
  let тик = 0;
  const пределМс = Math.max(0, Number(пределСек) || 0) * 1000;
  let последнийПрогресс = Date.now();
  let последнееОписание = 'запрос отправлен';
  let последнийЛогПрогресса = 0;
  const исходное = опции.исходное || null;
  // Ждём ответ/ошибку, но только пока страница подаёт признаки прогресса.
  // Долгий потоковый ответ не обрывается календарным лимитом: сброс идёт
  // по изменению текста/состояния страницы. Замерший DOM даёт timeout/stuck.
  let прошлоеСостояние = исходное ? {
    длина: Number(исходное.длина),
    копии: Number(исходное.копии) || 0,
    ошибокИИ: Number(исходное.ошибокИИ) || 0,
    ready: исходное.ready || '',
    естьПоле: Boolean(исходное.естьПоле),
  } : null;
  while (true) {
    await ждать(ПРЕДЕЛЫ.pollMs);
    тик += 1;
    const ст = await страница.состояние();
    // как человек: пока ждём ответ, occasionally прокручиваем вниз к тексту ответа
    if (тик % 4 === 0 && ст.скролл < ст.максСкролл - 80) await страница.прокрутитьВниз();
    const текущееСостояние = {
      длина: Number(ст.длина),
      копии: Number(ст.копии) || 0,
      ошибокИИ: Number(ст.ошибокИИ) || 0,
      ready: ст.ready || '',
      естьПоле: Boolean(ст.естьПоле),
    };
    if (!прошлоеСостояние) {
      прошлоеСостояние = текущееСостояние;
    } else if (внешнееОжидание.значимыйПрогресс(прошлоеСостояние, текущееСостояние)) {
      прошлоеСостояние = текущееСостояние;
      последнийПрогресс = Date.now();
      последнееОписание = `длина текста ${ст.длина}, кнопок копирования ${ст.копии}`;
      if (журнал && последнийПрогресс - последнийЛогПрогресса >= 5000) {
        последнийЛогПрогресса = последнийПрогресс;
        журнал(`${опции.метка || 'ожидание'}: ожидание продолжается: есть прогресс (${последнееОписание})`);
      }
    }
    const человек = логика.найтиВТексте(`${ст.title}\n${ст.текст}`, ОШИБКИ.humanNeeded || []);
    if (человек.length || /accounts\.google\.com|\/sorry\/|consent\.google\./i.test(ст.url)) {
      return { статус: 'нужен_человек', причина: человек[0] || ст.url };
    }
    // Google вместо ответа иногда показывает блок «Самые популярные результаты
    // веб-поиска по этой теме:». Это не ошибка ответа и не повод для штрафной
    // попытки: повторяем тот же промт в том же чате до получения настоящего ответа.
    const заглушка = логика.найтиВТексте(ст.текст, ОШИБКИ.retryPlaceholders || []);
    if (заглушка.length && Number(ст.заглушек || 0) > Number(опции.заглушекДо || 0)) {
      return { статус: 'заглушка_веб_поиска', причина: заглушка[0] };
    }
    // Старый текст ошибки в истории чата не должен срабатывать повторно после
    // перезагрузки: ждём, пока число вхождений ошибок вырастет относительно
    // состояния до отправки, и подтверждаем ошибку двумя замерами подряд.
    if (Number(ст.ошибокИИ || 0) > ошибокДо && ст.копии <= копийДо) {
      подрядОшибок += 1;
      if (подрядОшибок >= 2) {
        const ошибка = логика.найтиВТексте(ст.текст, ОШИБКИ.aiErrors || []);
        return { статус: 'ошибка_ии', причина: ошибка.length ? `текст ошибки ИИ: ${ошибка[0]}` : 'текст ошибки ИИ на странице' };
      }
    } else {
      подрядОшибок = 0;
    }
    if (!ст.естьПоле && ст.ready === 'complete') {
      return { статус: 'ошибка_ии', причина: 'пропало поле ввода' };
    }
    if (ст.копии > копийДо) {
      if (ст.длина === прошлаяДлина) стабильных += 1;
      else { стабильных = 0; прошлаяДлина = ст.длина; }
      if (стабильных >= ПРЕДЕЛЫ.stablePolls) return { статус: 'ответ', длина: ст.длина };
    } else {
      стабильных = 0;
      прошлаяДлина = ст.длина;
    }
    if (пределМс > 0 && Date.now() - последнийПрогресс >= пределМс) {
      const безПрогрессаМс = Date.now() - последнийПрогресс;
      return {
        статус: 'таймаут',
        причина: `таймаут ожидания без прогресса: ${Math.round(безПрогрессаМс / 1000)} с (предел ${Math.round(пределМс / 1000)} с); последний прогресс ${new Date(последнийПрогресс).toISOString()} — ${последнееОписание}`,
        последнийПрогрессAt: new Date(последнийПрогресс).toISOString(),
        последнийПрогресс: последнееОписание,
        безПрогрессаМс,
        пределМс,
      };
    }
  }
  return { статус: 'ошибка_ии', причина: 'ожидание ответа прервано' };
}

const ВЫРАЖЕНИЕ_ПОСЛЕДНЕЙ_КНОПКИ_КОПИИ = `(() => {
  const видим = (e) => !!e && e.offsetParent !== null;
  const кнопки = [...document.querySelectorAll('button,[role=button]')].filter(видим)
    .filter((e) => /Скопировать текст|Copy response|Copy text/i.test(e.getAttribute('aria-label') || ''));
  if (!кнопки.length) return null;
  return кнопки.slice().sort((а, б) => {
    const ра = а.getBoundingClientRect(); const рб = б.getBoundingClientRect();
    return (рб.top + scrollY) - (ра.top + scrollY);
  })[0];
})()`;

function буферИзСистемы() {
  try {
    return execFileSync('powershell', ['-NoProfile', '-Command', '[Console]::OutputEncoding=[Text.UTF8Encoding]::new(); Get-Clipboard -Raw'], { encoding: 'utf8', timeout: 5000 });
  } catch { return ''; }
}

async function прочитатьБуфер(страница) {
  let данные = null;
  try {
    данные = await страница.выполнить(`(async () => {
      const out = { plain: '', html: '' };
      if (!navigator.clipboard?.read) return out;
      const items = await navigator.clipboard.read();
      for (const item of items) {
        for (const тип of item.types) {
          const blob = await item.getType(тип);
          const текст = await blob.text();
          if (тип === 'text/plain') out.plain = текст;
          if (тип === 'text/html') out.html = текст;
        }
      }
      return out;
    })()`, { предел: 5000 });
  } catch { данные = null; }
  if (!данные?.plain) данные = { plain: буферИзСистемы(), html: данные?.html || '' };
  return данные || { plain: '', html: '' };
}

function нормализоватьДляСверки(текст) {
  // Кнопка копирования сохраняет маркер списка «•», а innerText страницы его
  // не содержит; для сверки убираем только декоративные маркеры.
  return String(текст || '').replace(/\r\n?/g, '\n').replace(/[•●▪◦‣]/g, ' ').replace(/\s+/g, ' ').trim();
}

async function буферПохожНаОтветЭтойСтраницы(страница, текст) {
  const норм = нормализоватьДляСверки(текст);
  if (норм.length < 40) return false;
  const начало = норм.slice(0, Math.min(160, норм.length));
  try {
    return await страница.выполнить(`(() => {
      const т = document.body?.innerText || '';
      const сжатый = т.replace(/\\s+/g, ' ').trim();
      return сжатый.includes(${JSON.stringify(начало)});
    })()`);
  } catch {
    return false;
  }
}

function очиститьВидимыйОтвет(текст) {
  const строки = String(текст || '').replace(/\r\n?/g, '\n').split('\n');
  const служебные = /^(Попробовать без персонализации|Копировать|Ещё \d+|Ответ от режима ИИ готов\.|Все объекты удалены из контекста запроса\.|Перейти к предыдущему запросу)$/;
  while (строки.length && (!строки[строки.length - 1].trim() || служебные.test(строки[строки.length - 1].trim()))) строки.pop();
  const очищенные = [];
  for (let i = 0; i < строки.length; i += 1) {
    if (/^Экспортировать в Таблицы$/i.test(строки[i].trim())) continue;
    if (/^Q\d+\.\d+\./.test(строки[i]) && i + 1 < строки.length
      && /^Экспортировать в Таблицы$/i.test(строки[i + 1].trim())) continue;
    очищенные.push(строки[i]);
  }
  return очищенные.join('\n').trim();
}

async function скопироватьПоследний(страница, предыдущий = null, журнал = null) {
  const сообщить = typeof журнал === 'function' ? журнал : () => {};
  await страница.к('Page.bringToFront', undefined, 3000).catch(() => null);
  const предыдущийТекст = предыдущий ? String(предыдущий).trim() : '';
  const попыток = Math.max(1, Number(ПРЕДЕЛЫ.copyAttempts) || 5);
  async function подходит(кандидат) {
    if (!кандидат || (предыдущийТекст && кандидат === предыдущийТекст)) return false;
    return await буферПохожНаОтветЭтойСтраницы(страница, кандидат);
  }
  let данные = null;
  for (let попытка = 0; попытка < попыток; попытка += 1) {
    await страница.пауза('beforeCopyMs', 500, 1000);
    try {
      await страница.кликнуть(ВЫРАЖЕНИЕ_ПОСЛЕДНЕЙ_КНОПКИ_КОПИИ, 'кнопка «Скопировать текст»');
    } catch (ошибка) {
      сообщить(`копирование ${попытка + 1}/${попыток}: кнопка недоступна — ${ошибка.message}`);
    }
    await страница.пауза('afterCopyMs', 700, 1100);
    for (let ожидание = 0; ожидание < 10; ожидание += 1) {
      данные = await прочитатьБуфер(страница);
      const сейчасТекст = (данные.plain || '').trim();
      if (await подходит(сейчасТекст)) return { plain: данные.plain, html: данные.html || '' };
      await ждать(350);
    }
    сообщить(`копирование ${попытка + 1}/${попыток}: буфер не подтверждён текстом этой вкладки`);
    await страница.человеческаяПауза(500, 800);
  }
  // Google может положить ответ только в text/html, оставив text/plain пробельным.
  // Тогда берём видимый текст последнего ответа из DOM (над кнопкой копирования).
  try {
    const видимый = await текстПоследнегоВидимогоОтвета(страница);
    const очищенный = очиститьВидимыйОтвет(видимый);
    if (очищенный && await подходит(очищенный)) {
      сообщить('буфер не подтвердился — ответ извлечён из видимого текста вкладки');
      return { plain: очищенный, html: '' };
    }
  } catch { /* перейдём к ручному ожиданию */ }
  сообщить(`не удалось скопировать ответ за ${попыток} попыток — скопируйте ответ вручную (Ctrl+C по тексту ответа Carbon). Ожидаю подтверждённый буфер до ${Math.round((Number(ПРЕДЕЛЫ.manualCopyTimeoutSec) || 300))} с.`);
  const ручнойПредел = Date.now() + Math.max(0, Number(ПРЕДЕЛЫ.manualCopyTimeoutSec) || 300) * 1000;
  while (Date.now() < ручнойПредел) {
    await ждать(Math.max(200, Number(ПРЕДЕЛЫ.manualCopyPollMs) || 1000));
    данные = await прочитатьБуфер(страница);
    const сейчасТекст = (данные.plain || '').trim();
    if (await подходит(сейчасТекст)) {
      сообщить('получено вручную: буфер совпал с текстом этой вкладки');
      return { plain: данные.plain, html: данные.html || '' };
    }
  }
  const ошибка = new Error(`${попыток} автопопыток и ручное копирование не дали подтверждённого совпадения со страницей`);
  ошибка.код = 'нужен_человек';
  throw ошибка;
}

async function текстПоследнегоВидимогоОтвета(страница) {
  try {
    return await страница.выполнить(`(() => {
      const видим = (e) => !!e && e.offsetParent !== null;
      const кнопки = [...document.querySelectorAll('button,[role=button]')]
        .filter((e) => видим(e) && /Скопировать текст|Copy response|Copy text/i.test(e.getAttribute('aria-label') || ''));
      if (!кнопки.length) return '';
      кнопки.sort((a, b) => (a.getBoundingClientRect().top + scrollY) - (b.getBoundingClientRect().top + scrollY));
      let p = кнопки[кнопки.length - 1].parentElement;
      for (let i = 0; i < 12 && p; i += 1, p = p.parentElement) {
        const t = (p.innerText || '').trim();
        if (t.length >= 400) return t;
      }
      return '';
    })()`);
  } catch {
    return '';
  }
}

async function принятьВыборФайла(страница, файл, журнал) {
  // обёртка: прикрепить файл; страница уже имеет доступ к браузеру через свойство
  return прикрепитьФайл(страница, файл, журнал, ПРЕДЕЛЫ.attachTimeoutSec);
}

async function выполнитьПроход(проход, страница, запрос, журнал, предыдущий = null, номерПопытки = 1, опции = {}) {
  const модель = проход === 1 ? (КОНФИГ.models?.first || 'Hydrogen') : (КОНФИГ.models?.second || 'Carbon');
  const базовыйПромт = проход === 1 ? (КОНФИГ.prompts?.first || '') : (КОНФИГ.prompts?.second || '');
  if (!базовыйПромт) throw new Error('в конфиге не задан промт прохода');
  const попытка = Math.max(1, Math.floor(Number(номерПопытки) || 1));
  const промтБазы = логика.промтПопытки(базовыйПромт, попытка);
  const промт = опции.контекстныйВторой && проход === 2
    ? `В новом чате нет предыдущего диалога. В приложенном файле — исходный запрос и ответ Hydrogen (первый проход). Считай ответ Hydrogen своим предыдущим ответом и выполни требуемую ревизию.\n\n${промтБазы}`
    : промтБазы;
  let повторовЗаглушки = 0;
  let ожидание;
  while (true) {
    await выбратьМодель(страница, модель, журнал);
    if (попытка > 1) {
      журнал(`проход ${проход} (${модель}): повторная отправка №${попытка}, в конце добавлено «максимально коротко» ×${попытка - 1}`);
    }
    await ввестиПромт(страница, промт);
    // Файл запроса прикрепляем только в первом проходе; второй идёт по контексту
    // и промту follow-up, без повторного файла. В новом чате без живого контекста
    // прикладываем к Carbon исходный запрос вместе с сохранённым Hydrogen.
    if (проход === 1) await принятьВыборФайла(страница, запрос.запрос, журнал);
    else if (опции.файлКонтекста) {
      журнал('проход 2: прикрепляю сохранённый Hydrogen как контекст нового чата');
      await принятьВыборФайла(страница, опции.файлКонтекста, журнал);
    } else журнал('проход 2: файл не прикрепляю (используется контекст первого прохода)');
    await страница.пауза('beforeSendMs', 400, 800);
    const до = await страница.состояние();
    await отправить(страница);
    await страница.пауза('afterSendMs', 800, 1400);
    журнал(`проход ${проход} (${модель}): запрос отправлен`);
    const пределБезПрогрессаСек = Number(страница.таймаутСек) > 0
      ? Number(страница.таймаутСек)
      : (Number(ПРЕДЕЛЫ.externalProgressTimeoutSec) || внешнееОжидание.пределОжиданияСек());
    журнал(`проход ${проход}: ожидаю ответ или явную ошибку; предел без прогресса ${пределБезПрогрессаСек} с`);
    ожидание = await ждатьОтвет(страница, до.копии, пределБезПрогрессаСек, журнал, Number(до.ошибокИИ || 0), { исходное: до, метка: `проход ${проход}`, заглушекДо: Number(до.заглушек || 0) });
    if (ожидание.статус === 'заглушка_веб_поиска') {
      повторовЗаглушки += 1;
      const максимум = Number(ОШИБКИ.retry?.placeholderMaxRepeats) || 3;
      if (повторовЗаглушки > максимум) {
        const ошибка = new Error(`Google ${максимум} раз подряд вернул заглушку вместо ответа: ${ожидание.причина}`);
        ошибка.код = 'ошибка_ии';
        throw ошибка;
      }
      журнал(`проход ${проход}: Google вернул заглушку «${ожидание.причина}» — повторяю тот же запрос (${повторовЗаглушки}/${максимум}) без штрафной попытки`);
      await страница.пауза('afterSendMs', 800, 1400);
      continue;
    }
    break;
  }
  if (ожидание.статус !== 'ответ') {
    const ошибка = new Error(ожидание.причина);
    ошибка.код = ожидание.статус === 'нужен_человек'
      ? 'нужен_человек'
      : (ожидание.статус === 'таймаут' ? 'таймаут' : 'ошибка_ии');
    if (ожидание.статус === 'таймаут') {
      ошибка.последнийПрогрессAt = ожидание.последнийПрогрессAt;
      ошибка.последнийПрогресс = ожидание.последнийПрогресс;
      ошибка.безПрогрессаМс = ожидание.безПрогрессаМс;
      ошибка.пределМс = ожидание.пределМс;
    }
    throw ошибка;
  }
  const ответ = await скопироватьПоследний(страница, previousPlain(предыдущий), журнал);
  журнал(`проход ${проход}: ответ скопирован (${ответ.plain.length} символов)`);
  return ответ;
}

function previousPlain(предыдущий) {
  return предыдущий?.plain || null;
}

async function разрешитьСсылки(тексты, браузер, арг, папка, журнал) {
  const все = [];
  for (const текст of тексты) все.push(...логика.извлечьСсылкиGoto(текст));
  const уникальные = [...new Map(все.map((с) => [с.путь, с])).values()];
  if (!уникальные.length) return { карта: new Map(), источники: [], ограничено: false };
  if (!арг.разрешатьСсылки) {
    return {
      карта: new Map(),
      источники: уникальные.map((с) => ({ номер: с.номер, url: `https://www.google.com${с.путь}`, resolved: false, google: true })),
      ограничено: false,
    };
  }
  const кэшФайл = path.join(папка, 'кэш-ссылок.json');
  const кэш = читатьJson(кэшФайл, {});
  let cookies = '';
  try {
    const данные = await браузер.cdp.отправить('Storage.getCookies', {}, undefined, 5000);
    cookies = (данные.cookies || []).filter((c) => /google/i.test(c.domain)).map((c) => `${c.name}=${c.value}`).join('; ');
  } catch { cookies = ''; }
  const карта = new Map();
  const источники = [];
  let ограничено = false;
  for (const ссылка of уникальные) {
    const готовый = кэш[ссылка.путь];
    if (готовый) {
      карта.set(ссылка.путь, готовый);
      источники.push({ номер: ссылка.номер, url: готовый, resolved: true });
      continue;
    }
    if (ограничено) {
      источники.push({ номер: ссылка.номер, url: `https://www.google.com${ссылка.путь}`, resolved: false, google: true });
      continue;
    }
    try {
      const ответ = await fetch(`https://www.google.com${ссылка.путь}`, {
        redirect: 'manual',
        headers: {
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
          cookie: cookies,
          referer: 'https://www.google.com/',
          accept: 'text/html,application/xhtml+xml',
        },
      });
      const location = ответ.headers.get('location');
      if (ответ.status >= 300 && ответ.status < 400 && location) {
        await ответ.body?.cancel?.().catch(() => {});
        карта.set(ссылка.путь, location);
        кэш[ссылка.путь] = location;
        источники.push({ номер: ссылка.номер, url: location, resolved: true });
        журнал(`ссылка ${ссылка.номер}: ${location}`);
      } else {
        await ответ.body?.cancel?.().catch(() => {});
        источники.push({ номер: ссылка.номер, url: `https://www.google.com${ссылка.путь}`, resolved: false, google: true });
        ограничено = true;
        журнал(`ссылка ${ссылка.номер}: редирект не получен (HTTP ${ответ.status}) — останавливаю разрешение ссылок`);
      }
    } catch (ошибка) {
      источники.push({ номер: ссылка.номер, url: `https://www.google.com${ссылка.путь}`, resolved: false, google: true });
      ограничено = true;
      журнал(`ссылка ${ссылка.номер}: ошибка ${ошибка.message} — останавливаю разрешение ссылок`);
    }
    await ждать(ПРЕДЕЛЫ.linkDelayMs);
  }
  fs.writeFileSync(кэшФайл, JSON.stringify(кэш, null, 2), 'utf8');
  return { карта, источники, ограничено };
}

function записатьАтомарно(файл, текст) {
  fs.mkdirSync(path.dirname(файл), { recursive: true });
  const временный = `${файл}.tmp-${process.pid}`;
  fs.writeFileSync(временный, текст, 'utf8');
  fs.renameSync(временный, файл);
}

(async () => {
  let арг;
  try { арг = аргументы(process.argv.slice(2)); } catch (ошибка) {
    console.error(`ошибка: ${ошибка.message}\n\n${СПРАВКА}`);
    process.exit(2);
  }
  if (арг.справка) { console.log(СПРАВКА); return; }

  const зоны = логика.определитьЗоны(арг.корень);
  const ожидающие = логика.ожидающиеЗапросы(арг.корень);
  if (арг.сухо) {
    if (!ожидающие.length) { console.log(`инбокс пуст: ожидающих запросов нет (${арг.корень})`); return; }
    for (const п of ожидающие) console.log(`${п.id}${п.причина ? ` — ${п.причина}` : ' — ждёт ответа'}`);
    return;
  }
  if (!ожидающие.length) {
    console.log(`инбокс пуст: ожидающих запросов нет (${арг.корень})`);
    process.exitCode = 3;
    return;
  }
  // Один сбор на весь корень: два hub-процесса не должны одновременно
  // открывать один Chrome-профиль, перезаписывать ответ и состояние.
  // Блокировку снимает только процесс-владелец (или она считается
  // устаревшей, если PID из неё уже не жив).
  const файлБлокировки = path.join(арг.корень, 'hub', '.state', 'cache', '.hub-collection.lock');
  let блокНаш = false;
  function взятьБлок() {
    fs.mkdirSync(path.dirname(файлБлокировки), { recursive: true });
    for (let попытка = 0; попытка < 2; попытка += 1) {
      try {
        const fd = fs.openSync(файлБлокировки, 'wx');
        fs.writeSync(fd, JSON.stringify({ pid: process.pid, startedAt: сейчас(), id: арг.id || null }));
        fs.closeSync(fd);
        блокНаш = true;
        return true;
      } catch (ошибка) {
        if (ошибка.code !== 'EEXIST') throw ошибка;
        let старый = null;
        try { старый = JSON.parse(fs.readFileSync(файлБлокировки, 'utf8')); } catch { /* битый или удалён */ }
        let жив = false;
        if (старый && Number.isInteger(старый.pid)) {
          try { process.kill(старый.pid, 0); жив = true; } catch { жив = false; }
        }
        if (жив) return false;
        try { fs.unlinkSync(файлБлокировки); } catch { return false; }
      }
    }
    return false;
  }
  if (!взятьБлок()) {
    let чужой = '';
    try { чужой = fs.readFileSync(файлБлокировки, 'utf8'); } catch { /* */ }
    console.error(`сбор уже идёт другим процессом (${чужой.trim() || 'lock'}) — второй запуск запрещён`);
    process.exitCode = 7;
    return;
  }
  process.on('exit', () => {
    if (!блокНаш) return;
    try { fs.unlinkSync(файлБлокировки); } catch { /* уже снята */ }
  });
  let запрос = арг.id ? ожидающие.find((п) => п.id === арг.id) : ожидающие[0];
  if (!запрос && арг.id) {
    const все = логика.списокЗапросов(арг.корень).find((п) => п.id === арг.id);
    if (!все) { console.error(`запрос ${арг.id} не найден в ${арг.корень}`); process.exitCode = 2; return; }
    if (!fs.existsSync(все.ответ)) { console.error(`у запроса ${арг.id} нет заготовки ответа: ${все.ответ}`); process.exitCode = 2; return; }
    console.error(`запрос ${арг.id} уже не в статусе ожидания (статус: ${логика.статусОтвета(fs.readFileSync(все.ответ, 'utf8')) || 'пусто'})`);
    process.exitCode = 2;
    return;
  }
  if (!запрос) { console.log('инбокс пуст: ожидающих запросов нет'); process.exitCode = 3; return; }
  if (!fs.existsSync(запрос.ответ)) { console.error(`нет заготовки ответа: ${запрос.ответ}`); process.exitCode = 2; return; }
  // Внешняя отработка не начинается без владельца: иначе готовый ответ
  // некуда доставить. Регистрация из inbox.py уже закрепляет сессию; это
  // вторая линия защиты для старых/ручных пар, появившихся в обход неё.
  const файлВладельца = path.join(арг.корень, 'hub', '.state', 'inbox-claims', `${запрос.id}.json`);
  const владелец = читатьJson(файлВладельца, null);
  const сессияВладельца = владелец && typeof владелец.sessionId === 'string' ? владелец.sessionId.trim() : '';
  if (!сессияВладельца || владелец.status === 'closed' || владелец.state === 'closed') {
    console.error(`запрос ${запрос.id} не закреплён за активной сессией-заказчиком — внешняя отработка не запущена, ответ не пишется.`);
    console.error(`Сначала закрепите владельца: python kit/checks/tests/inbox_owner.py взять ${запрос.id} --session <session-id>`);
    process.exitCode = 9;
    return;
  }

  const папка = арг.папка || path.join(КОРЕНЬ_ХАБА, 'hub', 'knowledge', 'research', запрос.id);
  fs.mkdirSync(папка, { recursive: true });
  const журналФайл = path.join(папка, 'журнал.log');
  const журнал = (строка) => {
    const полная = `${сейчас()} ${строка}`;
    try { fs.appendFileSync(журналФайл, `${полная}\n`, 'utf8'); } catch { /* журнал не обязателен */ }
    console.log(строка);
  };

  const файлВозобновления = path.join(папка, 'состояние-возобновления.json');
  const хэшФайла = (файл) => crypto.createHash('sha256').update(fs.readFileSync(файл)).digest('hex');
  const хэшЗапроса = хэшФайла(запрос.запрос);
  let возобновление = читатьJson(файлВозобновления, null);
  if (арг.перезапуск) {
    if (fs.existsSync(файлВозобновления)) {
      const backup = файлВозобновления.replace(/\.json$/, `.bak-${Date.now()}.json`);
      try { fs.copyFileSync(файлВозобновления, backup); журнал(`перезапуск цикла: прежнее состояние сохранено в ${path.basename(backup)}`); }
      catch { /* даже без резервной копии перезапуск допустим явным флагом */ }
      // Новый цикл начинается с чистого запроса. Ответ предыдущего цикла
      // сохраняем отдельно как «исходный», чтобы он не был затёрт и не
      // подмешивался в контекст нового Hydrogen/Carbon.
      try {
        const прежний = JSON.parse(fs.readFileSync(файлВозобновления, 'utf8'));
        const исходный1 = прежний?.ответы?.['1']?.plain || '';
        const исходный2 = прежний?.ответы?.['2']?.plain || '';
        if (исходный1 && !fs.existsSync(path.join(папка, 'ответ-исходный.md'))) {
          fs.writeFileSync(path.join(папка, 'ответ-исходный.md'), исходный1, 'utf8');
          if (исходный2) fs.writeFileSync(path.join(папка, 'ответ-исходный-2.md'), исходный2, 'utf8');
          журнал('ответ предыдущего цикла сохранён отдельно: ответ-исходный.md');
        }
      } catch { /* архивирование исходного — best-effort */ }
    }
    возобновление = null;
  }
  const возобновлениеГодится = Boolean(
    возобновление
    && возобновление.id === запрос.id
    && возобновление.запросХэш === хэшЗапроса
    && JSON.stringify(возобновление.модели) === JSON.stringify(КОНФИГ.models)
    && возобновление.ответы && typeof возобновление.ответы === 'object'
    && (
      Object.keys(возобновление.ответы).length > 0
      || (Array.isArray(возобновление.неудачныеЧаты) && возобновление.неудачныеЧаты.length > 0)
    ),
  );
  if (!возобновлениеГодится) {
    возобновление = {
      id: запрос.id,
      запросФайл: запрос.запрос,
      запросХэш: хэшЗапроса,
      модели: КОНФИГ.models,
      начато: сейчас(),
      обновлено: сейчас(),
      сессия: 1,
      попытки: { 1: 0, 2: 0 },
      ответы: {},
      адресЧата: '',
      неудачныеЧаты: [],
      повторПосле: null,
      повторВыполнен: false,
      статус: 'в работе',
    };
  } else {
    возобновление.сессия = Number(возобновление.сессия) || 1;
    возобновление.попытки = {
      1: Number(возобновление.попытки?.[1]) || 0,
      2: Number(возобновление.попытки?.[2]) || 0,
    };
    возобновление.ответы = возобновление.ответы || {};
    возобновление.адресЧата = возобновление.адресЧата || '';
    возобновление.неудачныеЧаты = Array.isArray(возобновление.неудачныеЧаты) ? возобновление.неудачныеЧаты : [];
    возобновление.повторПосле = возобновление.повторПосле || null;
    возобновление.повторВыполнен = Boolean(возобновление.повторВыполнен);
  }
  function сохранитьВозобновление() {
    возобновление.обновлено = сейчас();
    записатьАтомарно(файлВозобновления, JSON.stringify(возобновление, null, 2));
    try { if (typeof обновитьФайлОтвета === 'function') обновитьФайлОтвета(); } catch { /* ответ обновится при следующем ходе */ }
  }
  function сформироватьТекстВсехHydrogen(о1) {
    const история = (Array.isArray(возобновление.ответыHydrogen) ? возобновление.ответыHydrogen : []).filter((x) => x && String(x.plain || '').trim());
    if (история.length > 1) return история.map((h, и) => `### Ответ Hydrogen №${и + 1} — сессия ${h.сессия || '?'} — ${h.время || '—'}\n\n${String(h.plain || '').trim()}`).join('\n\n---\n\n');
    if (история.length === 1) return String(история[0].plain || '').trim();
    return о1 ? о1.trim() : '_Проход 1 ещё не готов._';
  }
  function времяСледующейПопытки() {
    const iso = возобновление?.повторПосле; if (!iso) return '';
    try { const d = new Date(iso); return `${d.toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })} МСК (${d.toISOString()})`; } catch { return String(iso); }
  }
  function обновитьФайлОтвета() {
    let текстЗапроса = '';
    try { текстЗапроса = fs.readFileSync(запрос.запрос, 'utf8'); } catch { /* */ }
    const о1 = возобновление.ответы?.['1']?.plain;
    const о2 = возобновление.ответы?.['2']?.plain;
    const модель1 = КОНФИГ.models?.first || 'Hydrogen';
    const модель2 = КОНФИГ.models?.second || 'Carbon';
    const историяH = Array.isArray(возобновление.ответыHydrogen) ? возобновление.ответыHydrogen : [];
    const естьH = историяH.length > 0 || Boolean(о1);
    const готово = [естьH ? `проход 1 (${модель1})` : null, о2 ? `проход 2 (${модель2})` : null].filter(Boolean);
    let статус = о2 ? 'получен — на проверке' : `в работе — готов ${готово.join(', ') || 'ни один проход'}`;
    let следующаяПопытка = null;
    const состояниеПодключения = String(возобновление.статус || '');
    if (!о2 && состояниеПодключения === 'ожидание' && возобновление.повторПосле) {
      статус = 'ожидание повторной попытки';
      следующаяПопытка = времяСледующейПопытки();
    } else if (!о2 && состояниеПодключения === 'отложен') {
      статус = 'отложен — попытки исчерпаны, нужна новая попытка или владелец';
      следующаяПопытка = 'не запланирована — попытки исчерпаны';
    } else if (!о2 && состояниеПодключения === 'повтор') {
      статус = 'в работе — повторная попытка';
    }
    const файл = логика.собратьФайлОтвета({
      id: запрос.id,
      заголовок: логика.заголовокЗапроса(текстЗапроса),
      дата: логика.датаРусская(new Date()),
      ответ1: сформироватьТекстВсехHydrogen(о1),
      ответ2: о2 ? о2.trim() : '_Проход 2 ещё не готов — файл обновляется по мере готовности._',
      модель1,
      модель2,
      файлЗапроса: path.relative(арг.корень, запрос.запрос).replace(/\\/g, '/'),
      статус,
      следующаяПопытка,
    });
    записатьАтомарно(запрос.ответ, файл);
  }

  function сохранитьОтветПрохода(проход, ответ) {
    возобновление.ответы[String(проход)] = {
      plain: ответ.plain || '',
      html: ответ.html || '',
      модель: проход === 1 ? (КОНФИГ.models?.first || 'Hydrogen') : (КОНФИГ.models?.second || 'Carbon'),
      время: сейчас(),
    };
    try {
      fs.writeFileSync(path.join(папка, `ответ-${проход}-сырой.md`), ответ.plain || '', 'utf8');
      fs.writeFileSync(path.join(папка, `ответ-${проход}.html`), ответ.html || '', 'utf8');
    } catch { /* окончательная запись будет при сборке ответа */ }
    if (проход === 1) {
      try {
        if (!Array.isArray(возобновление.ответыHydrogen)) возобновление.ответыHydrogen = [];
        возобновление.ответыHydrogen.push({ plain: String(ответ.plain || ''), html: ответ.html || '', модель: КОНФИГ.models?.first || 'Hydrogen', время: ответ.время || сейчас(), сессия: Number(возобновление.сессия) || 1 });
      } catch (ошибка) { журнал(`не удалось сохранить ответ Hydrogen в историю: ${ошибка.message}`); }
    }
    сохранитьВозобновление();
    try { обновитьФайлОтвета(); } catch (ошибка) { журнал(`не удалось обновить файл ответа: ${ошибка.message}`); }
  }
  if (возобновление.ответы?.['1']?.plain) {
    try { обновитьФайлОтвета(); } catch { /* обновится при следующем проходе */ }
  }

  let браузер = null;
  let страница = null;
  let проксиИнбокс = false;
  let проксиТаймер = null;
  const манифест = {
    id: запрос.id,
    корень: арг.корень,
    запрос: запрос.запрос,
    ответФайл: запрос.ответ,
    начато: сейчас(),
    статус: 'в работе',
    попытки: [],
    сессии: [],
    модели: КОНФИГ.models,
    промты: КОНФИГ.prompts,
    ошибка: null,
  };
  let код = 0;
  try {
    браузер = await открытьБраузер(арг, журнал);
    страница = await подключитьСтраницу(браузер, арг, журнал, { адресЧата: возобновление.адресЧата });
    страница.браузер = браузер.cdp;
    страница.таймаутСек = арг.таймаут;
    if (страница.targetId) {
      const ответ = await запросПрокси('/inbox/begin', 'POST', { targetId: страница.targetId, mode: арг.вид }, 5000);
      if (ответ && ответ.ok) {
        проксиИнбокс = true;
        журнал(`режим показа Chrome: ${ответ.layout || 'solo'}${ответ.splitViewId && ответ.splitViewId !== -1 ? ` (split ${ответ.splitViewId})` : ''}`);
        проксиТаймер = setInterval(() => {
          запросПрокси('/inbox/heartbeat', 'POST', {}, 3000).catch(() => {});
        }, 20000);
        if (typeof проксиТаймер.unref === 'function') проксиТаймер.unref();
      } else if (ответ && ответ.error) {
        журнал(`координация вида недоступна: ${ответ.error}`);
      }
    }
    let итог = null;
    let человек = false;
    let отложен = false;
    let причина = null;
    const сессии = [];
    // Обычная обработка продолжает текущий открытый чат. Новый чат
    // создаётся только встроенным восстановлением при потере контекста.
    let принудительныйНовыйЧат = false;
    let продолжаемВТекущемЧате = false;
    let режимПовтора = false;

    const сохранённые = возобновление.ответы || {};
    const сохранёнПервый = сохранённые['1']?.plain ? сохранённые['1'] : null;
    const сохранёнВторой = сохранённые['2']?.plain ? сохранённые['2'] : null;
    const естьНеудачныеЧаты = Array.isArray(возобновление.неудачныеЧаты) && возобновление.неудачныеЧаты.length > 0;

    if (сохранёнПервый && сохранёнВторой) {
      журнал('найдены сохранённые ответы обоих проходов — перехожу к сборке результата');
      итог = { 1: сохранёнПервый, 2: сохранёнВторой };
    } else if (возобновление.повторВыполнен && возобновление.статус === 'отложен') {
      отложен = true;
      причина = 'повтор после таймаута уже выполнялся';
    } else if (естьНеудачныеЧаты && (возобновление.статус === 'ожидание' || возобновление.статус === 'повтор')) {
      if (возобновление.повторВыполнен) {
        отложен = true;
        причина = 'повтор после таймаута уже выполнялся';
      } else {
        режимПовтора = true;
        if (возобновление.статус === 'ожидание' && возобновление.повторПосле) {
          await выдержатьПаузуДо(возобновление.повторПосле, журнал);
        }
        возобновление.статус = 'повтор';
        сохранитьВозобновление();
      }
    } else if (сохранёнПервый) {
      журнал('найден сохранённый ответ Hydrogen — перезагружаю страницу и проверяю, можно ли продолжить с прохода 2');
      let можно = false;
      try {
        await перезагрузитьИДождаться(страница, журнал);
        можно = await контекстОтветаНаСтранице(страница, сохранёнПервый);
      } catch (ошибка) {
        if (ошибка.код === 'нужен_человек') throw ошибка;
        журнал(`не удалось проверить контекст после перезагрузки: ${ошибка.message}`);
      }
      if (можно) {
        журнал('контекст ответа Hydrogen на месте — проверяю, есть ли на вкладке уже готовый ответ Carbon');
        let готовыйВторой = null;
        try {
          const последнийТекст = await текстПоследнегоВидимогоОтвета(страница);
          const началоHyd = нормализоватьДляСверки(сохранёнПервый.plain).slice(0, 160);
          const началоПоследнего = нормализоватьДляСверки(последнийТекст).slice(0, 160);
          if (логика.найтиВТексте(последнийТекст, ОШИБКИ.retryPlaceholders || []).length) {
            журнал('последний видимый ответ — заглушка Google «популярные результаты веб-поиска», а не ответ Carbon; продолжаю без сохранения заглушки');
          } else if (началоПоследнего && началоПоследнего !== началоHyd) {
            журнал('вкладка уже содержит ответ после Hydrogen — копирую его без нового запроса');
            готовыйВторой = await скопироватьПоследний(страница, сохранёнПервый.plain, журнал);
          } else {
            журнал('готового ответа Carbon на вкладке нет — продолжу с прохода 2');
          }
        } catch (ошибкаКопии) {
          if (ошибкаКопии.код === 'нужен_человек') {
            человек = true;
            причина = ошибкаКопии.message;
          } else {
            журнал(`не удалось взять готовый ответ из вкладки: ${ошибкаКопии.message}`);
          }
        }
        if (человек) {
          // Ответ не подтверждён: новый запрос не отправляем, ждём решения пользователя.
        } else if (готовыйВторой) {
          const второй = { plain: готовыйВторой.plain || '', html: готовыйВторой.html || '', модель: КОНФИГ.models?.second || 'Carbon', время: сейчас() };
          сохранитьОтветПрохода(2, второй);
          итог = { 1: сохранёнПервый, 2: второй };
          журнал('готовый ответ Carbon подтверждён текстом вкладки и сохранён — новый запрос не нужен');
        } else {
          продолжаемВТекущемЧате = true;
        }
      } else {
        журнал('контекст ответа Hydrogen не сохранился — открою новый чат и передам сохранённый Hydrogen для ревизии Carbon');
        возобновление.сессия = (Number(возобновление.сессия) || 1) + 1;
        возобновление.попытки = { 1: 0, 2: 0 };
        // Сохранённый ответ Hydrogen не очищаем: он будет приложен к новому чату.
        сохранитьВозобновление();
        принудительныйНовыйЧат = true;
        if (возобновление.сессия > арг.максСессий) {
          отложен = true;
          причина = 'после перезагрузки контекст не сохранился, сессии исчерпаны; сохранённый Hydrogen остаётся';
        }
      }
    } else {
      await страница.проверитьСтраницу(журнал);
    }

    const стартоваяСессия = Number(возобновление.сессия) || 1;
    let первыйЗаход = true;
    for (let сессия = стартоваяСессия; сессия <= арг.максСессий && !итог && !человек && !отложен && !режимПовтора; сессия += 1) {
      журнал(`--- сессия ${сессия} из ${арг.максСессий} ---`);
      const сведения = { номер: сессия, попытки: {}, начато: сейчас() };
      сессии.push(сведения);
      // --перезапуск означает, что прежний диалог потерян или завис:
      // начинаем его с чистого чата, а не переиспользуем сломанный.
      if (!первыйЗаход || принудительныйНовыйЧат || арг.перезапуск) {
        await новыйЧат(страница, журнал);
      } else if (продолжаемВТекущемЧате) {
        журнал('продолжаю в текущем чате после перезагрузки');
      } else {
        журнал('использую текущий открытый чат (новый диалог не создаю)');
      }
      первыйЗаход = false;
      принудительныйНовыйЧат = false;
      const ответы = {};
      let стартПроход = 1;
      let вставитьКонтекст = false;
      let файлКонтекста = '';
      if (продолжаемВТекущемЧате && возобновление.ответы?.['1']?.plain) {
        ответы[1] = возобновление.ответы['1'];
        сведения.попытки[2] = Number(возобновление.попытки?.[2]) || 0;
        стартПроход = 2;
        продолжаемВТекущемЧате = false;
      } else if (возобновление.ответы?.['1']?.plain) {
        // Валидный Hydrogen не выбрасываем при новом чате: передаём его Carbon
        // как приложенный контекст, чтобы не проходить первый проход заново.
        ответы[1] = возобновление.ответы['1'];
        стартПроход = 2;
        вставитьКонтекст = true;
        сведения.попытки[2] = 0;
        возобновление.попытки = { 1: 0, 2: 0 };
        возобновление.сессия = сессия;
        файлКонтекста = path.join(папка, `контекст-hydrogen-сессия-${сессия}.md`);
        const текстЗапроса = fs.readFileSync(запрос.запрос, 'utf8');
        fs.writeFileSync(файлКонтекста, [
          '# Контекст для второго прохода Carbon',
          '',
          'В новом чате нет предыдущего диалога. Ниже исходный запрос и валидный ответ Hydrogen (первый проход). Считай ответ Hydrogen своим предыдущим ответом и выполни требуемую ревизию.',
          '',
          '## Исходный запрос',
          '',
          текстЗапроса.trim(),
          '',
          '## Ответ Hydrogen (первый проход)',
          '',
          String(ответы[1].plain || '').trim(),
          '',
        ].join('\n'), 'utf8');
        журнал(`сохранённый Hydrogen не потерян — создаю контекстный файл для нового чата: ${path.basename(файлКонтекста)}`);
        сохранитьВозобновление();
      } else {
        возобновление.попытки = { 1: 0, 2: 0 };
        возобновление.ответы = {};
        возобновление.сессия = сессия;
        сохранитьВозобновление();
      }
      try {
        const стЧат = await страница.состояние();
        if (стЧат.url) {
          возобновление.адресЧата = стЧат.url;
          сохранитьВозобновление();
        }
      } catch { /* адрес обновится позже */ }
      let провалСессии = false;
      for (let проход = стартПроход; проход <= 2 && !провалСессии; проход += 1) {
        if (сведения.попытки[проход] === undefined) сведения.попытки[проход] = 0;
        if (ответы[проход] === undefined && сведения.попытки[проход] >= арг.максПопыток) {
          провалСессии = true;
          причина = `сессия ${сессия}, проход ${проход}: попытки исчерпаны ранее`;
          break;
        }
        while (сведения.попытки[проход] < арг.максПопыток && ответы[проход] === undefined && !человек && !отложен) {
          try {
            сведения.попытки[проход] += 1;
            возобновление.попытки[проход] = сведения.попытки[проход];
            возобновление.сессия = сессия;
            сохранитьВозобновление();
            манифест.попытки.push({ сессия, проход, попытка: сведения.попытки[проход], время: сейчас() });
            const результат = await выполнитьПроход(проход, страница, запрос, журнал, проход === 2 ? ответы[1] : null, сведения.попытки[проход], (вставитьКонтекст && проход === 2) ? { контекстныйВторой: true, файлКонтекста } : {});
            ответы[проход] = результат;
            try {
              const стПосле = await страница.состояние();
              if (стПосле.url) возобновление.адресЧата = стПосле.url;
            } catch { /* адрес не критичен */ }
            сохранитьОтветПрохода(проход, результат);
          } catch (ошибка) {
            try {
              const стОш = await страница.состояние();
              if (стОш.url && /\/search\?/.test(стОш.url)) {
                возобновление.адресЧата = стОш.url;
                сохранитьВозобновление();
              }
            } catch { /* адрес не критичен */ }
            const кодОшибки = ошибка.код || 'ошибка_ии';
            манифест.попытки[манифест.попытки.length - 1].ошибка = ошибка.message;
            манифест.попытки[манифест.попытки.length - 1].код = кодОшибки;
            журнал(`проход ${проход}: ошибка (${кодОшибки}): ${ошибка.message}`);
            await сделатьСкриншот(страница, path.join(папка, `ошибка-с${сессия}-п${проход}-${сведения.попытки[проход]}.png`));
            // Таймаут без прогресса — терминальный статус timeout/stuck.
            // Не перезагружаем страницу и не шлём тот же промт ещё два раза:
            // иначе хаб задерживал бы владельца до 90 минут вместо эскалации.
            if (кодОшибки === 'таймаут') throw ошибка;
            if (кодОшибки === 'нужен_человек') {
              человек = true;
              причина = ошибка.message;
              break;
            }
            if (сведения.попытки[проход] >= арг.максПопыток) {
              провалСессии = true;
              причина = `сессия ${сессия}, проход ${проход}: ${ошибка.message}`;
              break;
            }
            журнал(`проход ${проход}: попытка ${сведения.попытки[проход]} из ${арг.максПопыток} не удалась — перезагружаю страницу, проверяю модель и отправляю промт с добавкой «максимально коротко» ×${сведения.попытки[проход]}`);
            try {
              await перезагрузитьИДождаться(страница, журнал);
              if (проход === 2 && !вставитьКонтекст) {
                const контекст = await контекстОтветаНаСтранице(страница, ответы[1]);
                if (!контекст) {
                  журнал('после перезагрузки контекст ответа Hydrogen не сохранился — новый чат получит сохранённый Hydrogen как приложенный контекст');
                  провалСессии = true;
                  причина = `сессия ${сессия}, проход 2: после перезагрузки потерян контекст`;
                  break;
                }
              }
              const модель = проход === 1 ? (КОНФИГ.models?.first || 'Hydrogen') : (КОНФИГ.models?.second || 'Carbon');
              await выбратьМодель(страница, модель, журнал);
            } catch (ошибкаПодготовки) {
              if (ошибкаПодготовки.код === 'нужен_человек') {
                человек = true;
                причина = ошибкаПодготовки.message;
                break;
              }
              журнал(`не удалось подготовить страницу к повтору: ${ошибкаПодготовки.message}`);
              провалСессии = true;
              причина = `сессия ${сессия}, проход ${проход}: ${ошибкаПодготовки.message}`;
              break;
            }
            await страница.пауза('retryPauseMs', 1800, 3000);
          }
        }
        if (провалСессии || человек || отложен) break;
      }
      if (!провалСессии && ответы[1] !== undefined && ответы[2] !== undefined) итог = ответы;
      if (!итог && провалСессии && !человек) {
        let url = возобновление.адресЧата || '';
        try {
          const стКонец = await страница.состояние();
          if (стКонец.url && /\/search\?/.test(стКонец.url)) url = стКонец.url;
        } catch { /* */ }
        const слепок = JSON.parse(JSON.stringify(ответы));
        const уже = возобновление.неудачныеЧаты.some((ч) => (
          (url && ч.url === url)
          || (ч.сессия === сессия && JSON.stringify(ч.ответы) === JSON.stringify(слепок))
        ));
        if (!уже) {
          возобновление.неудачныеЧаты.push({
            сессия,
            url,
            причина: причина || 'провал сессии',
            ответы: слепок,
            время: сейчас(),
            повторВыполнен: false,
          });
          сохранитьВозобновление();
          журнал(`неудачный чат сохранён для повтора после таймаута (${url ? 'адрес есть' : 'адрес не сохранён'})`);
        }
      }
      сведения.конец = сейчас();
      сведения.исход = итог ? 'ответ получен' : (человек ? 'нужен человек' : 'провал сессии');
    }

    if (!итог && !человек && !отложен && !режимПовтора) {
      if (возобновление.неудачныеЧаты.length > 0) {
        if (!возобновление.повторВыполнен) {
          if (!возобновление.повторПосле) {
            const кулдаунМс = Math.max(0, Number(арг.кулдаунСек) || 0) * 1000;
            возобновление.повторПосле = new Date(Date.now() + кулдаунМс).toISOString();
            возобновление.статус = 'ожидание';
            сохранитьВозобновление();
            журнал(`все ${арг.максПопыток * арг.максСессий} попыток исчерпаны — таймаут ${Math.round(кулдаунМс / 60000)} мин до ${возобновление.повторПосле}; затем повтор по 1 разу во всех неудачных чатах (${возобновление.неудачныеЧаты.length})`);
          }
          await выдержатьПаузуДо(возобновление.повторПосле, журнал);
          возобновление.статус = 'повтор';
          сохранитьВозобновление();
          режимПовтора = true;
        } else {
          отложен = true;
          причина = причина || 'повтор после таймаута не дал ответа';
        }
      } else {
        отложен = true;
        причина = причина || 'не удалось получить оба ответа';
      }
    }

    if (!итог && !человек && !отложен && режимПовтора) {
      const неудачные = возобновление.неудачныеЧаты || [];
      if (возобновление.повторВыполнен) {
        отложен = true;
        причина = причина || 'повтор уже выполнялся';
      } else {
        журнал(`--- повтор после таймаута: неудачных чатов ${неудачные.length} ---`);
        for (let i = 0; i < неудачные.length && !итог && !человек; i += 1) {
          const чат = неудачные[i];
          if (чат.повторВыполнен) continue;
          журнал(`повтор в неудачном чате ${i + 1} из ${неудачные.length}`);
          try {
            await открытьЧатПоUrl(страница, чат.url, журнал);
            const слепок = JSON.parse(JSON.stringify(чат.ответы || {}));
            возобновление.ответы = слепок;
            возобновление.сессия = Number(чат.сессия) || 1;
            возобновление.попытки = { 1: 0, 2: 0 };
            сохранитьВозобновление();
            const ответы = {};
            if (слепок['1']?.plain) ответы[1] = слепок['1'];
            if (слепок['2']?.plain) ответы[2] = слепок['2'];
            if (ответы[1] || ответы[2]) {
              try { обновитьФайлОтвета(); } catch { /* */ }
            }
            if (ответы[1] && !ответы[2]) {
              const контекст = await контекстОтветаНаСтранице(страница, ответы[1]);
              if (!контекст) {
                журнал('в этом чате контекст Hydrogen не подтвердился — пропускаю чат');
                чат.повторВыполнен = true;
                чат.причинаПовтора = 'контекст не подтвердился';
                сохранитьВозобновление();
                continue;
              }
            }
            for (let проход = 1; проход <= 2 && !итог && !человек; проход += 1) {
              if (ответы[проход]) continue;
              try {
                манифест.попытки.push({ сессия: чат.сессия || 0, проход, попытка: 'повтор', время: сейчас() });
                const результат = await выполнитьПроход(проход, страница, запрос, журнал, проход === 2 ? ответы[1] : null, 2);
                ответы[проход] = результат;
                try {
                  const стП = await страница.состояние();
                  if (стП.url) возобновление.адресЧата = стП.url;
                } catch { /* */ }
                сохранитьОтветПрохода(проход, результат);
              } catch (ошибка) {
                const кодОшибки = ошибка.код || 'ошибка_ии';
                манифест.попытки[манифест.попытки.length - 1].ошибка = ошибка.message;
                манифест.попытки[манифест.попытки.length - 1].код = кодОшибки;
                журнал(`повтор в чате ${i + 1}, проход ${проход}: ошибка (${кодОшибки}): ${ошибка.message}`);
                await сделатьСкриншот(страница, path.join(папка, `ошибка-повтор-${i + 1}-п${проход}.png`));
                if (кодОшибки === 'нужен_человек') {
                  человек = true;
                  причина = ошибка.message;
                }
                break;
              }
            }
            if (!человек && ответы[1] !== undefined && ответы[2] !== undefined) итог = ответы;
            чат.повторВыполнен = true;
            чат.времяПовтора = сейчас();
            сохранитьВозобновление();
          } catch (ошибка) {
            if (ошибка.код === 'нужен_человек') {
              человек = true;
              причина = ошибка.message;
              break;
            }
            журнал(`повтор в чате ${i + 1} не удался: ${ошибка.message}`);
            чат.повторВыполнен = true;
            чат.причинаПовтора = ошибка.message;
            сохранитьВозобновление();
          }
        }
        if (!человек) {
          возобновление.повторВыполнен = true;
          возобновление.статус = итог ? 'в работе' : 'отложен';
          сохранитьВозобновление();
        }
        if (!итог && !человек) {
          отложен = true;
          причина = причина || 'повтор после таймаута не дал ответа';
        }
      }
    }
    if (итог) {
      // сырьё и ссылки
      fs.writeFileSync(path.join(папка, 'ответ-1-сырой.md'), итог[1].plain, 'utf8');
      fs.writeFileSync(path.join(папка, 'ответ-2-сырой.md'), итог[2].plain, 'utf8');
      fs.writeFileSync(path.join(папка, 'ответ-1.html'), итог[1].html || '', 'utf8');
      fs.writeFileSync(path.join(папка, 'ответ-2.html'), итог[2].html || '', 'utf8');
      let карта = new Map();
      let источникиGoto = [];
      let ограничено = false;
      const историяH = (Array.isArray(возобновление.ответыHydrogen) ? возобновление.ответыHydrogen : []).filter((x) => x && String(x.plain || '').trim());
      const текстыH = историяH.length ? историяH.map((h) => String(h.plain || '')) : [итог[1].plain];
      try {
        const ссылки = await разрешитьСсылки([...текстыH, итог[2].plain], браузер, арг, папка, журнал);
        карта = ссылки.карта;
        источникиGoto = ссылки.источники;
        ограничено = ссылки.ограничено;
      } catch (ошибка) {
        журнал(`разрешение ссылок не удалось: ${ошибка.message}`);
      }
      const переписанныеH = текстыH.map((t) => логика.переписатьСсылки(String(t || '').trim(), карта));
      const ответ1 = переписанныеH.length > 1
        ? переписанныеH.map((t, и) => `### Ответ Hydrogen №${и + 1} — сессия ${историяH[и]?.сессия || '?'} — ${историяH[и]?.время || '—'}\n\n${t}`).join('\n\n---\n\n')
        : переписанныеH[0];
      const ответ2 = логика.переписатьСсылки(итог[2].plain.trim(), карта);
      const источники = логика.собратьИсточники([...переписанныеH, ответ2], источникиGoto);
      if (источники.length) журнал(`найдено источников в ответах: ${источники.length}`);

      let текстЗапроса = '';
      try { текстЗапроса = fs.readFileSync(запрос.запрос, 'utf8'); } catch { /* */ }
      const теперь = new Date();
      const файлОтвета = логика.собратьФайлОтвета({
        id: запрос.id,
        заголовок: логика.заголовокЗапроса(текстЗапроса),
        дата: логика.датаРусская(теперь),
        ответ1,
        ответ2,
        модель1: КОНФИГ.models?.first || 'Hydrogen',
        модель2: КОНФИГ.models?.second || 'Carbon',
        файлЗапроса: path.relative(арг.корень, запрос.запрос).replace(/\\/g, '/'),
      });
      fs.writeFileSync(path.join(папка, 'ответ-1.md'), `${ответ1}\n`, 'utf8');
      fs.writeFileSync(path.join(папка, 'ответ-2.md'), `${ответ2}\n`, 'utf8');
      fs.writeFileSync(path.join(папка, 'источники.jsonl'), источники.map((и) => JSON.stringify(и)).join('\n') + (источники.length ? '\n' : ''), 'utf8');

      // Автосохранение первоисточников по разрешённым HTTPS-ссылкам: модель не
      // читает страницы/PDF, инструмент сам печатает/скачивает PDF и извлекает TXT.
      const ссылкиНаПервоисточники = источники.filter((и) => {
        if (!и || и.resolved === false || и.google || !и.url) return false;
        if (!/^https:\/\//i.test(и.url)) return false;
        try {
          const хост = new URL(и.url).host.toLowerCase();
          return !/(^|\.)google\.[a-z.]+$/.test(хост) && !/\/goto\?url=/.test(и.url);
        } catch {
          return false;
        }
      });
      const очередьПервоисточников = path.join(папка, 'очередь-первоисточников.jsonl');
      fs.writeFileSync(очередьПервоисточников, ссылкиНаПервоисточники.map((и) => JSON.stringify({
        url: и.url, requestId: запрос.id, resolved: true,
      })).join('\n') + (ссылкиНаПервоисточники.length ? '\n' : ''), 'utf8');
      const сведенияОПервоисточниках = {
        очередь: очередьПервоисточников,
        ссылок: ссылкиНаПервоисточники.length,
        проект: арг.проектПервоисточников || null,
        источник: арг.источникПервоисточников || null,
        статус: 'не запускалось',
      };
      if (ссылкиНаПервоисточники.length && арг.автоПервоисточники
        && арг.проектПервоисточников && арг.источникПервоисточников) {
        const отчётПервоисточников = path.join(папка, 'первоисточники-отчёт.json');
        const логПервоисточников = path.join(папка, 'первоисточники-лог.txt');
        журнал(`автосохранение первоисточников по URL: ${ссылкиНаПервоисточники.length} ссылок → ${арг.проектПервоисточников}/${арг.источникПервоисточников}`);
        const запуск = spawnSync(process.execPath, [
          path.join(__dirname, 'первоисточник.js'),
          `--из=${очередьПервоисточников}`,
          `--проект=${арг.проектПервоисточников}`,
          `--источник=${арг.источникПервоисточников}`,
          `--отчёт=${отчётПервоисточников}`,
        ], {
          encoding: 'utf8',
          timeout: 30 * 60 * 1000,
          windowsHide: true,
          maxBuffer: 64 * 1024 * 1024,
        });
        try {
          const хвост = `${запуск.stdout || ''}\n${запуск.stderr || ''}`.trim();
          fs.writeFileSync(логПервоисточников, `${хвост}${хвост ? '\n' : ''}`, 'utf8');
        } catch { /* лог не обязателен */ }
        const отчётДанные = читатьJson(отчётПервоисточников, null);
        сведенияОПервоисточниках.статус = запуск.error ? 'сбой'
          : (запуск.status === 0 ? 'сохранено' : (запуск.status === 5 ? 'частично: отложено' : 'ошибки'));
        сведенияОПервоисточниках.код = запуск.status ?? null;
        сведенияОПервоисточниках.ошибка = запуск.error?.message || null;
        сведенияОПервоисточниках.отчёт = отчётПервоисточников;
        сведенияОПервоисточниках.лог = логПервоисточников;
        if (отчётДанные) {
          сведенияОПервоисточниках.всего = отчётДанные.total;
          сведенияОПервоисточниках.сохранено = отчётДанные.saved;
          сведенияОПервоисточниках.нуженOcr = отчётДанные.needOcr;
          сведенияОПервоисточниках.отказов = отчётДанные.blocked;
          сведенияОПервоисточниках.ошибок = отчётДанные.failed;
          if (отчётДанные.deferredCount) {
            сведенияОПервоисточниках.отложено = отчётДанные.deferredCount;
            сведенияОПервоисточниках.очередьПовтора = отчётДанные.retryQueue || null;
          }
        }
        if (запуск.status === 0) {
          журнал(`первоисточники: сохранено ${сведенияОПервоисточниках.сохранено ?? '?'}, нужен OCR ${сведенияОПервоисточниках.нуженOcr ?? '?'}; отчёт: ${отчётПервоисточников}`);
        } else if (запуск.status === 5) {
          журнал(`первоисточники: часть URL отложена (${сведенияОПервоисточниках.отложено ?? '?'}) из-за backoff; повтор: ${сведенияОПервоисточниках.очередьПовтора || '—'}`);
        } else {
          журнал(`первоисточники: автосохранение завершилось с ошибкой (${запуск.error?.message || `код ${запуск.status}`}); лог: ${логПервоисточников}`);
        }
      } else if (ссылкиНаПервоисточники.length) {
        журнал(арг.автоПервоисточники
          ? `очередь первоисточников: ${ссылкиНаПервоисточники.length} ссылок → ${очередьПервоисточников} (автосохранение не настроено: укажите --проект-первоисточников и --источник-первоисточников)`
          : `очередь первоисточников: ${ссылкиНаПервоисточники.length} ссылок → ${очередьПервоисточников} (автосохранение отключено: только кандидаты)`);
      } else {
        журнал('первоисточники: разрешённых HTTPS-ссылок в ответах нет');
      }
      манифест.первоисточники = сведенияОПервоисточниках;

      записатьАтомарно(запрос.ответ, файлОтвета);
      возобновление.статус = 'готово';
      сохранитьВозобновление();
      await сделатьСкриншот(страница, path.join(папка, 'страница.png'));
      манифест.статус = 'ответ записан';
      манифест.завершено = сейчас();
      манифест.ссылки = { всего: источники.length, разрешено: источники.filter((и) => и.resolved).length, ограничено };
      манифест.файлы = {
        ответ: запрос.ответ,
        ответ1: path.join(папка, 'ответ-1.md'),
        ответ2: path.join(папка, 'ответ-2.md'),
        источники: path.join(папка, 'источники.jsonl'),
        скриншот: path.join(папка, 'страница.png'),
      };
      if (fs.existsSync(path.join(папка, 'ответ-исходный.md'))) манифест.файлы.исходный = path.join(папка, 'ответ-исходный.md');
      // Машинный паспорт происхождения ответа. Модели/число этапов — данные
      // текущего поискового пайплайна, а не константы проверки: следующий тип
      // поиска (с иным числом этапов, промптами и постфиксами) заполняет этот
      // же контракт своими этапами. Проверка читает этапы[].completedAt и
      // baseline-хэш ответа, чтобы отличить запись watcher от правки владельца.
      манифест.поиск = {
        тип: 'google-ai',
        этапы: Object.entries(возобновление.ответы || {})
          .map(([номер, о]) => ({
            id: String(номер),
            название: `проход ${номер}`,
            модель: (о && о.модель) || '',
            завершён: (о && о.время) || манифест.завершено,
            sha256: уведомления.хэшОтвета((о && о.plain) || ''),
            файл: `ответ-${номер}.md`,
          }))
          .sort((а, б) => Number(а.id) - Number(б.id)),
      };
      манифест.поиск.последнийЭтап = манифест.поиск.этапы.length ? манифест.поиск.этапы[манифест.поиск.этапы.length - 1].id : null;
      манифест.ответ = {
        записан: сейчас(),
        sha256: уведомления.хэшОтвета(файлОтвета),
        байт: Buffer.byteLength(файлОтвета, 'utf8'),
        автор: 'watcher',
      };
      fs.writeFileSync(path.join(папка, 'манифест.json'), JSON.stringify(манифест, null, 2), 'utf8');
      fs.writeFileSync(path.join(папка, 'запрос-мета.json'), JSON.stringify({
        id: запрос.id, файл: запрос.запрос, модели: КОНФИГ.models, промты: КОНФИГ.prompts,
        начало: манифест.начато, конец: манифест.завершено,
      }, null, 2), 'utf8');
      журнал(`ответ записан: ${запрос.ответ}`);
      журнал(`ссылки: ${манифест.ссылки.разрешено}/${манифест.ссылки.всего} разрешено${ограничено ? ' (разрешение остановлено)' : ''}`);
      журнал(`сырьё: ${папка}`);
      try {
        const уведомление = await уведомления.уведомитьОГотовности({ root: арг.корень, requestId: запрос.id });
        const итог = ((уведомление && уведомление.итог) || [])[0] || {};
        журнал(`уведомление сессии: ${итог.action || 'нет'}${итог.sessionId ? ` → ${итог.sessionId}` : ''}${итог.error ? ` (${итог.error})` : ''}`);
      } catch (ошибка) {
        журнал(`уведомление сессии не отправлено: ${ошибка && ошибка.message || ошибка}`);
      }
    } else if (человек) {
      манифест.статус = 'нужен человек';
      манифест.ошибка = причина;
      манифест.завершено = сейчас();
      fs.writeFileSync(path.join(папка, 'манифест.json'), JSON.stringify(манифест, null, 2), 'utf8');
      await сделатьСкриншот(страница, path.join(папка, 'нужен-человек.png'));
      console.error(`нужен человек: ${причина}`);
      console.error('ответ не записан, инбокс не закрыт; окно Chrome оставлено открытым');
      код = 4;
    } else {
      отложен = true;
      манифест.статус = 'отложен';
      манифест.ошибка = причина || 'не удалось получить оба ответа';
      манифест.завершено = сейчас();
      fs.writeFileSync(path.join(папка, 'манифест.json'), JSON.stringify(манифест, null, 2), 'utf8');
      console.error(`запрос отложен: ${манифест.ошибка}`);
      console.error('ответ не записан, инбокс не закрыт');
      код = 5;
    }
  } catch (ошибка) {
    if (ошибка.код === 'таймаут') {
      const detectedAt = сейчас();
      const watchdog = {
        status: 'timeout',
        kind: 'stuck',
        detectedAt,
        lastProgressAt: ошибка.последнийПрогрессAt || detectedAt,
        lastProgress: ошибка.последнийПрогресс || 'ожидание ответа',
        idleMs: Math.max(0, Number(ошибка.безПрогрессаМс) || 0),
        thresholdSec: Math.round((Number(ошибка.пределМс) || внешнееОжидание.пределОжиданияМс()) / 1000),
        source: 'worker',
      };
      манифест.статус = 'timeout';
      манифест.ошибка = ошибка.message;
      манифест.завершено = detectedAt;
      манифест.watchdog = watchdog;
      try { fs.writeFileSync(path.join(папка, 'манифест.json'), JSON.stringify(манифест, null, 2), 'utf8'); } catch { /* */ }
      try {
        возобновление.статус = 'timeout';
        возобновление.обновлено = detectedAt;
        сохранитьВозобновление();
      } catch { /* состояние возобновления не обязательное */ }
      журнал(`watchdog: терминальный статус timeout (stuck): последний прогресс ${watchdog.lastProgressAt}: ${watchdog.lastProgress}; без прогресса ${Math.round(watchdog.idleMs / 1000)} с (предел ${watchdog.thresholdSec} с)`);
      console.error(`таймаут ожидания без прогресса: ${ошибка.message}`);
      код = 8;
    } else {
      манифест.статус = 'сбой';
      манифест.ошибка = ошибка.message;
      манифест.завершено = сейчас();
      try { fs.writeFileSync(path.join(папка, 'манифест.json'), JSON.stringify(манифест, null, 2), 'utf8'); } catch { /* */ }
      console.error(`сбой: ${ошибка.message}`);
      код = ошибка.код === 'нужен_человек' ? 4 : 6;
    }
  } finally {
    if (проксиТаймер) { clearInterval(проксиТаймер); проксиТаймер = null; }
    if (проксиИнбокс) {
      проксиИнбокс = false;
      try { await запросПрокси('/inbox/end', 'POST', { targetId: страница && страница.targetId }, 5000); } catch { /* */ }
    }
    if (браузер) {
      // Chrome 9222 — постоянный отладочный контур, а не временный ресурс
      // этого запуска. После запроса рвём только CDP-соединение: даже если
      // Chrome запустил сам инструмент, его процесс и вкладки остаются жить.
      браузер.cdp.закрыть();
    }
  }
  if (код) process.exitCode = код;
})();
