'use strict';

/**
 * Коллектор Telegram: одна пользовательская сессия, чтение истории через tg-bridge.
 * Бот историю не читает (BOT_METHOD_INVALID), поэтому только пользовательская сессия.
 * Числа бюджета — в docs/процедура.md.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const пути = require('../../config/paths');
const КОРЕНЬ = пути.КОРЕНЬ;
const МОСТ = process.env.TG_BRIDGE
  || 'C:\\Users\\misha\\Documents\\deepseek-harness\\default-workspace\\tg-bridge';
const СЕССИЯ = process.env.TG_USER_SESSION
  || path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'tg-user.session');
const КЛЮЧИ = path.join(МОСТ, 'api-keys.json');
const РАЗМЕР_СТРАНИЦЫ = 100;

const читать = (файл) => JSON.parse(fs.readFileSync(файл, 'utf8').replace(/^\uFEFF/, ''));

/** Готовность доступа: что есть, чего не хватает. Сеть не трогает. */
function готовность() {
  const причины = [];
  if (!fs.existsSync(КЛЮЧИ)) причины.push(`нет ключей: ${КЛЮЧИ}`);
  if (!fs.existsSync(path.join(МОСТ, 'node_modules', 'telegram'))) причины.push(`нет модуля telegram в ${МОСТ}`);
  if (!fs.existsSync(СЕССИЯ)) причины.push(`нет сессии: ${СЕССИЯ}`);
  return { ok: причины.length === 0, причины };
}

function прокси() {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const файл = process.env.TG_PROXY_CONFIG || path.join(appData, 'TgWsProxy', 'config.json');
  if (!fs.existsSync(файл)) return undefined;
  const д = читать(файл);
  const secret = String(д.secret || '').trim();
  if (!secret) return undefined;
  return {
    ip: д.host || '127.0.0.1',
    port: Number(д.port || 1080),
    MTProxy: true,
    secret: /^(dd|ee)/.test(secret) ? secret : `dd${secret}`,
  };
}

function модули() {
  const telegram = require(path.join(МОСТ, 'node_modules', 'telegram'));
  const sessions = require(path.join(МОСТ, 'node_modules', 'telegram', 'sessions'));
  const network = require(path.join(МОСТ, 'node_modules', 'telegram', 'network'));
  return { TelegramClient: telegram.TelegramClient, StringSession: sessions.StringSession, ConnectionTCPFull: network.ConnectionTCPFull };
}

function отфильтровать(текст, фильтр) {
  const хэштеги = фильтр?.hashtags || [];
  const слова = фильтр?.keywords || [];
  if (!хэштеги.length && !слова.length) return true;
  const т = String(текст || '');
  return [...хэштеги, ...слова].some((и) => т.includes(и));
}

function вЗапись(сообщение, источник, имяКанала) {
  const текст = String(сообщение.message || '');
  const первая = текст.split('\n').map((с) => с.trim()).find(Boolean) || `сообщение ${сообщение.id}`;
  return {
    recordId: `tg-${сообщение.id}`,
    url: `https://t.me/${имяКанала}/${сообщение.id}`,
    title: первая.slice(0, 160),
    text: текст || null,
    publishedAt: new Date(Number(сообщение.date) * 1000).toISOString(),
    fields: {
      views: сообщение.views ?? null,
      forwards: сообщение.forwards ?? null,
      media: Boolean(сообщение.media),
      groupedId: сообщение.groupedId ? String(сообщение.groupedId) : null,
    },
  };
}

/** Читает историю канала от последнего известного id вверх. */
async function собрать(источник, п) {
  const состояние = готовность();
  if (!состояние.ok) throw new Error(`Telegram недоступен: ${состояние.причины.join('; ')}`);

  const { TelegramClient, StringSession, ConnectionTCPFull } = модули();
  const { api_id: apiId, api_hash: apiHash } = читать(КЛЮЧИ);
  const строка = fs.readFileSync(СЕССИЯ, 'utf8').trim();
  const клиент = new TelegramClient(new StringSession(строка), Number(apiId), String(apiHash), {
    connection: ConnectionTCPFull,
    proxy: прокси(),
    connectionRetries: 2,
    retryDelay: 1000,
    autoReconnect: false,
    useWSS: false,
  });
  клиент.setLogLevel?.('error');

  const записи = [];
  let последнийId = п.сМомента ? Number(п.сМомента) : 0;
  let страниц = 0;
  try {
    await клиент.connect();
    if (!(await клиент.checkAuthorization())) throw new Error('сессия не авторизована: повторите вход по QR');
    const канал = await клиент.getEntity(источник.locator);

    for (let i = 0; i < п.пределы.страниц; i += 1) {
      const пачка = await клиент.getMessages(канал, {
        limit: РАЗМЕР_СТРАНИЦЫ,
        minId: последнийId || 0,
      });
      страниц += 1;
      if (!пачка.length) break;
      for (const сообщение of пачка) {
        if (!сообщение?.id || сообщение.id <= последнийId) continue;
        последнийId = сообщение.id;
        if (сообщение.action) continue;
        if (!отфильтровать(сообщение.message, источник.filter)) continue;
        записи.push(вЗапись(сообщение, источник, источник.locator));
      }
    }
  } finally {
    await клиент.disconnect().catch(() => {});
  }

  // новые записи пишутся в порядке возрастания id, чтобы курсор проекта шёл вперёд
  записи.sort((а, б) => Number(а.recordId.slice(3)) - Number(б.recordId.slice(3)));
  return { записи, страниц, последнийId };
}

module.exports = { готовность, собрать, отфильтровать, вЗапись, МОСТ, СЕССИЯ, КЛЮЧИ };
