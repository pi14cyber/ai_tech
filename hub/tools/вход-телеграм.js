/**
 * Вход пользовательским аккаунтом через мост dsh — двумя запусками, без ожидания в процессе.
 *
 *   node scripts\tmp\вход-телеграм.js --отправить +79958978948
 *       заказывает код по SMS, кладёт временную сессию и хеш кода в scripts\tmp,
 *       создаёт пустой файл вход-телеграм.код.txt и сразу выходит;
 *   (пользователь вставляет код в этот файл и говорит, когда готово)
 *   node scripts\tmp\вход-телеграм.js --войти
 *       читает код из файла, входит и пишет сессию в ~/.dsh/tg-user.session.
 *
 * Код и пароль 2FA в вывод не попадают.
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const МОСТ = 'C:\\Users\\misha\\Documents\\deepseek-harness\\default-workspace\\tg-bridge';
const модули = path.join(МОСТ, 'node_modules');
const { TelegramClient, Api } = require(path.join(модули, 'telegram'));
const { StringSession } = require(path.join(модули, 'telegram', 'sessions'));
const { ConnectionTCPFull } = require(path.join(модули, 'telegram', 'network'));
const { computeCheck } = require(path.join(модули, 'telegram', 'Password'));

const пути = require('../config/paths');
const ПАПКА = пути.СОСТОЯНИЕ;
const КОД = path.join(ПАПКА, 'вход-телеграм.код.txt');
const ПАРОЛЬ = path.join(ПАПКА, 'вход-телеграм.пароль.txt');
const ВРЕМЕННАЯ_СЕССИЯ = path.join(ПАПКА, 'вход-телеграм.сессия.txt');
const СОСТОЯНИЕ = path.join(ПАПКА, 'вход-телеграм.состояние.json');
const СЕССИЯ = process.env.TG_USER_SESSION
  || path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'tg-user.session');

const очистить = (т) => String(т).replace(/^\uFEFF/, '');
const прочитать = (ф) => JSON.parse(очистить(fs.readFileSync(ф, 'utf8')));

function ключи() {
  const д = прочитать(path.join(МОСТ, 'api-keys.json'));
  return { apiId: Number(д.api_id), apiHash: String(д.api_hash) };
}

function прокси() {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const д = прочитать(path.join(appData, 'TgWsProxy', 'config.json'));
  const secret = String(д.secret || '').trim();
  return {
    ip: д.host || '127.0.0.1',
    port: Number(д.port || 1080),
    MTProxy: true,
    secret: /^(dd|ee)/.test(secret) ? secret : `dd${secret}`,
  };
}

function клиент(строкаСессии) {
  const { apiId, apiHash } = ключи();
  const c = new TelegramClient(new StringSession(строкаСессии), apiId, apiHash, {
    connection: ConnectionTCPFull,
    proxy: прокси(),
    connectionRetries: 3,
    retryDelay: 1000,
    autoReconnect: true,
    useWSS: false,
  });
  c.setLogLevel?.('error');
  return c;
}

function сохранить(файл, клиентОбъект) {
  const строка = клиентОбъект.session.save();
  if (!строка) throw new Error('сессия пустая: ключ доступа не создался');
  fs.writeFileSync(файл, строка, { mode: 0o600 });
  return строка.length;
}

async function отправить(телефон) {
  const номер = String(телефон || '').replace(/[^\d+]/g, '');
  if (!/^\+?\d{7,15}$/.test(номер)) throw new Error('нужен номер в формате +79991234567');

  const c = клиент('');
  await c.connect();
  try {
    if (await c.checkAuthorization()) {
      сохранить(СЕССИЯ, c);
      console.log('сессия уже авторизована, вход не нужен');
      return 0;
    }

    const { apiId, apiHash } = ключи();
    const поСмс = process.argv.includes('--смс');
    let отправлено;
    for (let попытка = 1; попытка <= 3 && !отправлено; попытка += 1) {
      try {
        отправлено = await c.sendCode({ apiId, apiHash }, номер, поСмс);
      } catch (ошибка) {
        const текст = String(ошибка.errorMessage || ошибка.message || '');
        const лимит = /FLOOD_WAIT_(\d+)/.exec(текст);
        if (!лимит) throw ошибка;
        const секунд = Number(лимит[1]);
        console.log(`лимит Telegram: ждём ${секунд} с и пробуем снова`);
        await new Promise((готово) => setTimeout(готово, (секунд + 2) * 1000));
      }
    }
    if (!отправлено) throw new Error('код не отправлен: Telegram держит лимит');

    const вид = String(отправлено.type?.className || отправлено.type?.constructor?.name || '');
    const длина = сохранить(ВРЕМЕННАЯ_СЕССИЯ, c);
    fs.writeFileSync(СОСТОЯНИЕ, JSON.stringify({
      номер,
      phoneCodeHash: отправлено.phoneCodeHash,
      вид,
      время: new Date().toISOString(),
    }, null, 1), 'utf8');
    fs.writeFileSync(КОД, '', 'utf8');
    fs.rmSync(ПАРОЛЬ, { force: true });

    console.log(`код отправлен: ${вид === 'SentCodeTypeSms' ? 'SMS' : вид}`);
    console.log(`временная сессия: ${длина} символов`);
    console.log(`файл для кода: ${КОД}`);
    return 0;
  } finally {
    await c.disconnect().catch(() => {});
  }
}

async function войти() {
  if (!fs.existsSync(СОСТОЯНИЕ) || !fs.existsSync(ВРЕМЕННАЯ_СЕССИЯ)) {
    throw new Error('нет отправленного кода: сначала запустите --отправить <номер>');
  }
  const состояние = прочитать(СОСТОЯНИЕ);
  const код = очистить(fs.readFileSync(КОД, 'utf8')).split(/\r?\n/).map((с) => с.trim()).filter(Boolean)[0];
  if (!код) throw new Error(`файл с кодом пуст: ${КОД}`);

  const c = клиент(очистить(fs.readFileSync(ВРЕМЕННАЯ_СЕССИЯ, 'utf8')).trim());
  await c.connect();
  try {
    if (await c.checkAuthorization()) {
      сохранить(СЕССИЯ, c);
      console.log('сессия уже авторизована');
      return 0;
    }

    try {
      await c.invoke(new Api.auth.SignIn({
        phoneNumber: состояние.номер,
        phoneCodeHash: состояние.phoneCodeHash,
        phoneCode: код,
      }));
    } catch (ошибка) {
      const текст = String(ошибка.errorMessage || ошибка.message || '');
      if (текст === 'PHONE_NUMBER_UNOCCUPIED') {
        throw new Error('номер не дорегистрирован: Telegram предлагает регистрацию (auth.signUp), а не вход');
      }
      if (текст === 'PHONE_CODE_EXPIRED') throw new Error('код истёк: закажите новый через --отправить');
      if (текст === 'PHONE_CODE_INVALID') throw new Error('код неверный: поправьте файл и запустите --войти ещё раз');
      if (текст !== 'SESSION_PASSWORD_NEEDED') throw ошибка;

      const пароль = fs.existsSync(ПАРОЛЬ)
        ? очистить(fs.readFileSync(ПАРОЛЬ, 'utf8')).split(/\r?\n/).map((с) => с.trim()).filter(Boolean)[0]
        : '';
      if (!пароль) throw new Error(`у аккаунта пароль 2FA: положите его в ${ПАРОЛЬ} и повторите --войти`);
      const данные = await c.invoke(new Api.account.GetPassword());
      await c.invoke(new Api.auth.CheckPassword({ password: await computeCheck(данные, пароль) }));
    }

    сохранить(СЕССИЯ, c);
    const me = await c.getMe();
    console.log(`вход выполнен: @${me.username || '—'} (id ${me.id})`);
    console.log(`сессия: ${СЕССИЯ}`);

    for (const файл of [КОД, ПАРОЛЬ, ВРЕМЕННАЯ_СЕССИЯ, СОСТОЯНИЕ]) fs.rmSync(файл, { force: true });
    return 0;
  } finally {
    await c.disconnect().catch(() => {});
  }
}

const режим = process.argv[2];
const номер = process.argv[3];

(режим === '--отправить' ? отправить(номер) : режим === '--войти' ? войти() : Promise.reject(new Error('режим: --отправить <номер> или --войти')))
  .then((код) => process.exit(код || 0))
  .catch((ошибка) => {
    console.error(`ошибка: ${String(ошибка.errorMessage || ошибка.message || ошибка)}`);
    process.exit(1);
  });
