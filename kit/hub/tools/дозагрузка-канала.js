#!/usr/bin/env node
/**
 * Дозагрузка публичного Telegram-канала в уже существующую выгрузку Telegram Desktop.
 *
 * Читает `result.json`, берёт максимальный id записи и запрашивает у Telegram только то,
 * что новее, поэтому повторный прогон ничего не дублирует. Запись идёт в том же формате
 * Telegram Desktop (1 пробел отступа, без BOM и без перевода строки в конце), с резервной
 * копией и проверкой результата перед заменой файла.
 *
 * Доступ к Telegram — пользовательской сессией через локальный TgWsProxy (MTProto),
 * тем же способом, что в dsh: tg-bridge. Бот историю канала не читает (BOT_METHOD_INVALID).
 *
 * Запуск:
 *   node scripts\телеграм-дозагрузка.js --проверка   только посчитать новое
 *   node scripts\телеграм-дозагрузка.js              дозагрузить и записать
 *   node scripts\телеграм-дозагрузка.js --сверка     полная сверка id с каналом
 */

'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');

const КОРЕНЬ = path.resolve(__dirname, '..', '..', '..');
const пути = require('../config/paths');
const КАНАЛ_ПО_УМОЛЧАНИЮ = 'ivanov_NS_emotion';
const МОСТ_ПО_УМОЛЧАНИЮ = 'C:\\Users\\misha\\Documents\\deepseek-harness\\default-workspace\\tg-bridge';
const ПУСТАЯ_ССЫЛКА = '(File not included. Change data exporting settings to download.)';
const ЛОГИ = path.join(пути.СОСТОЯНИЕ, 'logs');

const аргументы = разобратьАргументы(process.argv.slice(2));

function разобратьАргументы(список) {
  const итог = { режим: 'дозагрузка', папка: null, канал: КАНАЛ_ПО_УМОЛЧАНИЮ };
  for (let i = 0; i < список.length; i += 1) {
    const а = список[i];
    if (а === '--проверка') итог.режим = 'проверка';
    else if (а === '--сверка') итог.режим = 'сверка';
    else if (а === '--экспорт') итог.папка = path.resolve(список[(i += 1)]);
    else if (а === '--канал') итог.канал = список[(i += 1)];
    else if (а === '--помощь' || а === '-h') итог.режим = 'помощь';
    else throw new Error(`неизвестный аргумент: ${а}`);
  }
  return итог;
}

function stripBom(текст) {
  return String(текст).replace(/^\uFEFF/, '');
}

function прочитатьJson(файл) {
  return JSON.parse(stripBom(fs.readFileSync(файл, 'utf8')));
}

function путьЭкспорта(папка) {
  return path.join(папка, 'result.json');
}

function загрузитьВыгрузку(файл) {
  const данные = прочитатьJson(файл);
  if (!данные || !Array.isArray(данные.messages)) {
    throw new Error(`${файл}: нет массива messages — это не выгрузка Telegram Desktop`);
  }
  return данные;
}

function ключиApi(мост) {
  const файл = path.join(мост, 'api-keys.json');
  if (fs.existsSync(файл)) {
    const д = прочитатьJson(файл);
    if (д.api_id && д.api_hash) return { apiId: Number(д.api_id), apiHash: String(д.api_hash) };
    if (д.apiId && д.apiHash) return { apiId: Number(д.apiId), apiHash: String(д.apiHash) };
  }
  const apiId = Number(process.env.TG_API_ID || process.env.TELEGRAM_API_ID);
  const apiHash = String(process.env.TG_API_HASH || process.env.TELEGRAM_API_HASH || '');
  if (apiId && apiHash) return { apiId, apiHash };
  throw new Error(`нужны api_id/api_hash: ${файл} или TG_API_ID/TG_API_HASH`);
}

function проксиTgws() {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const файл = path.join(appData, 'TgWsProxy', 'config.json');
  if (!fs.existsSync(файл)) throw new Error(`нет настроек TgWsProxy: ${файл}`);
  const д = прочитатьJson(файл);
  const сырой = String(д.secret || '').trim();
  if (!сырой) throw new Error(`${файл}: пустой secret`);
  return {
    ip: д.host || '127.0.0.1',
    port: Number(д.port || 1080),
    MTProxy: true,
    secret: /^(dd|ee)/.test(сырой) ? сырой : `dd${сырой}`,
  };
}

function файлСессии() {
  return process.env.TG_USER_SESSION
    || path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'tg-user.session');
}

async function открытьКлиент(мост) {
  const сессияФайл = файлСессии();
  if (!fs.existsSync(сессияФайл)) {
    const ошибка = new Error(
      `нет пользовательской сессии Telegram: ${сессияФайл}\n`
      + `Вход выполняется один раз в мосте dsh:\n`
      + `  cd /d "${мост}"\n`
      + `  node tg-login.cjs +7XXXXXXXXXX\n`
      + 'Бот для чтения истории канала не годится: Telegram отвечает BOT_METHOD_INVALID.',
    );
    ошибка.код = 2;
    throw ошибка;
  }

  const требовать = createRequire(path.join(мост, 'package.json'));
  const { TelegramClient } = требовать('telegram');
  const { StringSession } = требовать('telegram/sessions');
  const { ConnectionTCPFull } = требовать('telegram/network');

  const ключи = ключиApi(мост);
  const сессия = stripBom(fs.readFileSync(сессияФайл, 'utf8')).trim();
  const client = new TelegramClient(new StringSession(сессия), ключи.apiId, ключи.apiHash, {
    connection: ConnectionTCPFull,
    proxy: проксиTgws(),
    connectionRetries: 3,
    retryDelay: 1000,
    autoReconnect: true,
    useWSS: false,
  });
  client.setLogLevel?.('error');
  await client.connect();

  if (!(await client.checkAuthorization())) {
    const ошибка = new Error(
      `сессия ${сессияФайл} не авторизована. Вход:\n`
      + `  cd /d "${мост}"\n`
      + '  node tg-login.cjs +7XXXXXXXXXX',
    );
    ошибка.код = 2;
    await client.disconnect().catch(() => {});
    throw ошибка;
  }
  return { client, сессияФайл };
}

function описаниеОшибки(ошибка) {
  return String(ошибка?.errorMessage || ошибка?.message || ошибка).slice(0, 500);
}

function число(value) {
  if (typeof value === 'bigint') return Number(value);
  return Number(value);
}

function времяСтрокой(секунды) {
  // Telegram Desktop пишет в date местное время, а epoch — в date_unixtime.
  const d = new Date(Number(секунды) * 1000);
  const два = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${два(d.getMonth() + 1)}-${два(d.getDate())}`
    + `T${два(d.getHours())}:${два(d.getMinutes())}:${два(d.getSeconds())}`;
}

function типРазметки(entity) {
  const имя = String(entity?.className || entity?.constructor?.name || '');
  const карта = {
    MessageEntityBold: 'bold',
    MessageEntityItalic: 'italic',
    MessageEntityUnderline: 'underline',
    MessageEntityStrike: 'strikethrough',
    MessageEntitySpoiler: 'spoiler',
    MessageEntityCode: 'code',
    MessageEntityPre: 'pre',
    MessageEntityBlockquote: 'blockquote',
    MessageEntityTextUrl: 'text_link',
    MessageEntityUrl: 'link',
    MessageEntityEmail: 'email',
    MessageEntityPhone: 'phone',
    MessageEntityMention: 'mention',
    MessageEntityMentionName: 'mention_name',
    MessageEntityHashtag: 'hashtag',
    MessageEntityCashtag: 'cashtag',
    MessageEntityBotCommand: 'bot_command',
    MessageEntityCustomEmoji: 'custom_emoji',
  };
  return карта[имя] || null;
}

function узелРазметки(entity, текст) {
  const тип = типРазметки(entity);
  if (!тип) return null;
  if (тип === 'custom_emoji') return { type: тип, text: текст, document_id: String(entity.documentId ?? '') };
  if (тип === 'text_link') return { type: тип, text: текст, href: String(entity.url || '') };
  return { type: тип, text: текст };
}

function плоскийТекст(куски) {
  return куски
    .map((к) => (typeof к === 'string' ? к : плоскийТекст(Array.isArray(к.text) ? к.text : [к.text])))
    .join('');
}

function разметка(текст, entities) {
  const все = (entities || [])
    .map((e) => ({ entity: e, offset: Number(e.offset) || 0, length: Number(e.length) || 0 }))
    .filter((e) => e.length > 0 && типРазметки(e.entity))
    .sort((a, b) => a.offset - b.offset || b.length - a.length);

  const отрисовать = (от, до, кроме) => {
    const куски = [];
    let позиция = от;
    for (const e of все) {
      if (e === кроме) continue;
      if (e.offset < от || e.offset + e.length > до) continue;
      if (e.offset < позиция) continue;
      if (e.offset > позиция) куски.push(текст.slice(позиция, e.offset));
      const внутренний = отрисовать(e.offset, e.offset + e.length, e);
      const узел = узелРазметки(e.entity, плоскийТекст(внутренний));
      if (узел) куски.push({ ...узел, text: внутренний.length === 1 && typeof внутренний[0] === 'string' ? внутренний[0] : внутренний });
      позиция = e.offset + e.length;
    }
    if (позиция < до) куски.push(текст.slice(позиция, до));
    return куски.filter((x) => x !== '');
  };

  if (!все.length) return { text: текст, text_entities: [] };
  const text = отрисовать(0, текст.length, null);
  const textEntities = [];
  const собрать = (куски) => {
    for (const кусок of куски) {
      if (typeof кусок === 'string') {
        textEntities.push({ type: 'plain', text: кусок });
        continue;
      }
      if (Array.isArray(кусок.text)) {
        собрать(кусок.text);
        continue;
      }
      if (кусок.type === 'custom_emoji') textEntities.push({ type: кусок.type, text: кусок.text, document_id: кусок.document_id });
      else if (кусок.href) textEntities.push({ type: кусок.type, text: кусок.text, href: кусок.href });
      else textEntities.push({ type: кусок.type, text: кусок.text });
    }
  };
  собрать(text);
  return { text, text_entities: textEntities };
}

function вложения(message) {
  const итог = {};
  if (message.photo?.sizes?.length) {
    итог.photo = ПУСТАЯ_ССЫЛКА;
    const размеры = message.photo.sizes.filter((s) => s.w && s.h);
    if (размеры.length) {
      const самый = размеры.reduce((a, b) => (a.w * a.h >= b.w * b.h ? a : b));
      итог.width = самый.w;
      итог.height = самый.h;
    }
  }
  if (message.document) {
    const д = message.document;
    итог.file = ПУСТАЯ_ССЫЛКА;
    if (д.size) итог.file_size = число(д.size);
    if (д.mimeType) итог.mime_type = String(д.mimeType);
    if (Array.isArray(д.thumbs) && д.thumbs.length) итог.thumbnail = ПУСТАЯ_ССЫЛКА;

    const атрибуты = Array.isArray(д.attributes) ? д.attributes : [];
    const видео = атрибуты.find((a) => /DocumentAttributeVideo/.test(String(a.className || '')));
    const картинка = атрибуты.find((a) => /DocumentAttributeImageSize/.test(String(a.className || '')));
    const файл = атрибуты.find((a) => /DocumentAttributeFilename/.test(String(a.className || '')));
    const размер = видео || картинка;
    if (размер?.w && размер?.h) {
      итог.width = размер.w;
      итог.height = размер.h;
    }
    if (файл?.fileName) итог.file_name = String(файл.fileName);
    if (message.media?.duration) итог.duration_seconds = Number(message.media.duration);

    if (message.videoNote) итог.media_type = 'video_message';
    else if (message.gif) итог.media_type = 'animation';
    else if (message.sticker) итог.media_type = 'sticker';
    else if (message.voice) итог.media_type = 'voice_message';
    else if (message.audio) итог.media_type = 'audio_file';
    else if (message.video) итог.media_type = 'video_file';
  }
  return итог;
}

function реакции(message) {
  const результаты = message.reactions?.results;
  if (!Array.isArray(результаты) || !результаты.length) return null;
  return результаты
    .map((r) => {
      const реакция = r.reaction || r;
      const имя = String(реакция?.className || '');
      const count = Number(r.count) || 0;
      if (имя === 'ReactionCustomEmoji') {
        return { type: 'custom_emoji', count, document_id: String(реакция.documentId ?? '') };
      }
      return { type: 'emoji', count, emoji: String(реакция?.emoticon || '') };
    })
    .filter((r) => r.count > 0 && (r.emoji || r.type === 'custom_emoji'));
}

function служебноеДействие(message) {
  const действие = message.action;
  if (!действие) return null;
  const имя = String(действие.className || '');
  const карта = {
    MessageActionChannelCreate: 'create_channel',
    MessageActionChatCreate: 'create_group',
    MessageActionPinMessage: 'pin_message',
    MessageActionChatEditTitle: 'edit_group_title',
    MessageActionChatEditPhoto: 'edit_group_photo',
    MessageActionChatDeletePhoto: 'delete_group_photo',
    MessageActionChatAddUser: 'add_member',
    MessageActionChatDeleteUser: 'delete_member',
    MessageActionChatJoinedByLink: 'join_by_link',
    MessageActionChannelMigrateFrom: 'migrate_from',
    MessageActionChannelMigrateTo: 'migrate_to',
  };
  return { action: карта[имя] || имя || 'unknown_action', title: действие.title };
}

function вСообщение(message, канал) {
  const запись = {
    id: число(message.id),
    type: 'message',
    date: времяСтрокой(message.date),
    date_unixtime: String(число(message.date)),
  };

  if (message.editDate) {
    запись.edited = времяСтрокой(message.editDate);
    запись.edited_unixtime = String(число(message.editDate));
  }

  if (message.action) {
    const служба = служебноеДействие(message);
    запись.type = 'service';
    запись.actor = канал.title;
    запись.actor_id = `channel${канал.id}`;
    запись.action = служба.action;
    if (служба.title) запись.title = String(служба.title);
    if (message.action?.users?.length) запись.members = message.action.users.map(число);
  } else {
    запись.from = канал.title;
    запись.from_id = `channel${канал.id}`;
  }

  Object.assign(запись, вложения(message));

  if (message.replyTo?.replyToMsgId) запись.reply_to_message_id = число(message.replyTo.replyToMsgId);

  if (message.fwdFrom) {
    const откуда = message.fwdFrom;
    if (откуда.fromName) запись.forwarded_from = String(откуда.fromName);
    const peer = откуда.fromId;
    if (peer?.channelId) запись.forwarded_from_id = `channel${число(peer.channelId)}`;
    else if (peer?.userId) запись.forwarded_from_id = `user${число(peer.userId)}`;
  }

  const оценки = реакции(message);
  if (оценки) запись.reactions = оценки;

  const текст = разметка(String(message.message || ''), message.entities);
  запись.text = текст.text;
  запись.text_entities = текст.text_entities;
  return запись;
}

function последнийId(данные) {
  return данные.messages.reduce((макс, m) => Math.max(макс, число(m.id) || 0), 0);
}

function слить(данные, новые) {
  const есть = new Set(данные.messages.map((m) => число(m.id)));
  const добавить = новые
    .filter((m) => m && m.id > 0 && !есть.has(m.id))
    .sort((a, b) => a.id - b.id);
  for (const m of добавить) есть.add(m.id);
  данные.messages = данные.messages.concat(добавить).sort((a, b) => число(a.id) - число(b.id));
  return добавить.length;
}

function проверитьВыгрузку(данные) {
  const ids = данные.messages.map((m) => число(m.id));
  for (let i = 1; i < ids.length; i += 1) {
    if (ids[i] <= ids[i - 1]) throw new Error(`порядок id нарушен: ${ids[i - 1]} → ${ids[i]}`);
  }
  const набор = new Set(ids);
  if (набор.size !== ids.length) throw new Error('в выгрузке повторяются id');
  for (const m of данные.messages) {
    if (!m.id || !m.type || !m.date || !m.date_unixtime) {
      throw new Error(`запись ${m.id}: нет обязательных полей id/type/date/date_unixtime`);
    }
  }
  return ids.length;
}

function записатьВыгрузку(файл, данные) {
  проверитьВыгрузку(данные);
  const текст = JSON.stringify(данные, null, 1);
  const временный = `${файл}.tmp-${process.pid}`;
  fs.writeFileSync(временный, текст, 'utf8');
  const перечитано = JSON.parse(fs.readFileSync(временный, 'utf8'));
  if (перечитано.messages.length !== данные.messages.length) {
    fs.unlinkSync(временный);
    throw new Error('временный файл не совпал по числу записей — запись отменена');
  }
  const копия = `${файл}.bak`;
  fs.copyFileSync(файл, копия);
  fs.renameSync(временный, файл);
  return { копия, байт: Buffer.byteLength(текст, 'utf8') };
}

function журнал(строки) {
  fs.mkdirSync(ЛОГИ, { recursive: true });
  const метка = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
  const файл = path.join(ЛОГИ, `телеграм-дозагрузка-${метка}.log`);
  fs.writeFileSync(файл, `${строки.join('\n')}\n`, 'utf8');
  return файл;
}

async function новыеСообщения(client, entity, minId) {
  const найдено = [];
  for await (const m of client.iterMessages(entity, { minId, reverse: true, waitTime: 0 })) {
    if (m && m.id && число(m.id) > minId) найдено.push(m);
  }
  return найдено;
}

async function всеIdКанала(client, entity) {
  const ids = [];
  for await (const m of client.iterMessages(entity)) {
    if (m && m.id) ids.push(число(m.id));
  }
  return ids.sort((a, b) => a - b);
}

async function main() {
  if (аргументы.режим === 'помощь') {
    console.log('node kit\tools\\дозагрузка-канала.js --экспорт <папка> [--проверка|--сверка] [--канал <username>]');
    return 0;
  }
  if (!аргументы.папка) {
    throw new Error('нужна папка выгрузки: --экспорт <папка с result.json>');
  }

  const файл = путьЭкспорта(аргументы.папка);
  const мост = process.env.TG_BRIDGE || МОСТ_ПО_УМОЛЧАНИЮ;
  const строки = [];
  const сказать = (строка) => {
    строки.push(строка);
    console.log(строка);
  };

  const данные = загрузитьВыгрузку(файл);
  const было = данные.messages.length;
  const minId = последнийId(данные);
  const последняя = данные.messages.find((m) => число(m.id) === minId);
  сказать(`выгрузка: ${файл}`);
  сказать(`записей: ${было}, последняя id ${minId} от ${последняя?.date || '—'}`);

  const { client, сессияФайл } = await открытьКлиент(мост);
  try {
    const entity = await client.getEntity(аргументы.канал);
    const idКанала = число(entity.id);
    if (данные.id && idКанала !== число(данные.id)) {
      throw new Error(
        `канал @${аргументы.канал} имеет id ${idКанала}, а в выгрузке ${данные.id} — `
        + 'это разные каналы, запись отменена',
      );
    }
    сказать(`канал: ${entity.title || аргументы.канал} (id ${idКанала}, @${entity.username || аргументы.канал})`);
    сказать(`сессия: ${сессияФайл}`);

    if (аргументы.режим === 'сверка') {
      const вКанале = await всеIdКанала(client, entity);
      const вВыгрузке = new Set(данные.messages.map((m) => число(m.id)));
      const нетВВыгрузке = вКанале.filter((id) => !вВыгрузке.has(id));
      const нетВКанале = [...вВыгрузке].filter((id) => !вКанале.includes(id)).sort((a, b) => a - b);
      сказать(`в канале записей: ${вКанале.length}, в выгрузке: ${было}`);
      сказать(`нет в выгрузке (${нетВВыгрузке.length}): ${нетВВыгрузке.slice(0, 40).join(', ') || '—'}`);
      сказать(`нет в канале, есть в выгрузке (${нетВКанале.length}): ${нетВКанале.slice(0, 40).join(', ') || '—'}`);
      сказать('сверка ничего не записывает');
      console.log(`лог: ${журнал(строки)}`);
      return 0;
    }

    const свежие = await новыеСообщения(client, entity, minId);
    сказать(`новее id ${minId}: ${свежие.length}`);
    if (свежие.length) {
      const первые = свежие.slice(0, 5).map((m) => `${число(m.id)} (${времяСтрокой(m.date)})`);
      сказать(`первые: ${первые.join(', ')}`);
      const последний = свежие[свежие.length - 1];
      сказать(`последний: ${число(последний.id)} (${времяСтрокой(последний.date)})`);
    }

    if (аргументы.режим === 'проверка') {
      сказать('проверка: файл не изменялся');
      console.log(`лог: ${журнал(строки)}`);
      return 0;
    }

    const записи = свежие.map((m) => вСообщение(m, {
      title: данные.name,
      id: число(данные.id),
    }));
    const добавлено = слить(данные, записи);
    if (!добавлено) {
      сказать('добавлять нечего');
      console.log(`лог: ${журнал(строки)}`);
      return 0;
    }
    const итог = записатьВыгрузку(файл, данные);
    сказать(`добавлено: ${добавлено}, записей стало: ${данные.messages.length}`);
    сказать(`файл: ${итог.байт} Б, резервная копия: ${path.basename(итог.копия)}`);
    console.log(`лог: ${журнал(строки)}`);
    return 0;
  } finally {
    await client.disconnect().catch(() => {});
  }
}

module.exports = {
  разобратьАргументы,
  вСообщение,
  разметка,
  вложения,
  реакции,
  слить,
  последнийId,
  проверитьВыгрузку,
  записатьВыгрузку,
  времяСтрокой,
};

if (require.main === module) {
  main()
    .then((код) => process.exit(код))
    .catch((ошибка) => {
      console.error(`ошибка: ${описаниеОшибки(ошибка)}`);
      process.exit(ошибка?.код || 1);
    });
}
