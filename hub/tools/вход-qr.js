/**
 * Вход пользовательским аккаунтом по QR-коду (без кода и SMS).
 * Рисует QR в scripts\tmp\вход-qr.png и обновляет его, пока владелец не отсканирует
 * телефоном: Настройки → Устройства → Подключить устройство.
 * После входа сессия пишется в ~/.dsh/tg-user.session.
 *
 *   node scripts\tmp\вход-qr.js
 *
 * Пароль 2FA, если он есть, читается из scripts\tmp\вход-телеграм.пароль.txt.
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, spawn } = require('node:child_process');

const МОСТ = 'C:\\Users\\misha\\Documents\\deepseek-harness\\default-workspace\\tg-bridge';
const модули = path.join(МОСТ, 'node_modules');
const { TelegramClient } = require(path.join(модули, 'telegram'));
const { StringSession } = require(path.join(модули, 'telegram', 'sessions'));
const { ConnectionTCPFull } = require(path.join(модули, 'telegram', 'network'));

const пути = require('../config/paths');
const ПАПКА = пути.СОСТОЯНИЕ;
const КАРТИНКА = path.join(ПАПКА, 'вход-qr.png');
const ПАРОЛЬ = path.join(ПАПКА, 'вход-телеграм.пароль.txt');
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

function нарисоватьQr(url) {
  const скрипт = [
    'import sys, segno',
    'url = sys.stdin.read().strip()',
    'qr = segno.make(url, error="m")',
    'qr.save(sys.argv[1], scale=8, border=3)',
  ].join('\n');
  const итог = spawnSync('python', ['-c', скрипт, КАРТИНКА], { input: url, encoding: 'utf8' });
  if (итог.status !== 0) {
    throw new Error(`QR не нарисовался: ${String(итог.stderr || итог.error || '').slice(0, 300)}`);
  }
}

function сохранить(client) {
  const строка = client.session.save();
  if (!строка) throw new Error('сессия пустая');
  fs.mkdirSync(path.dirname(СЕССИЯ), { recursive: true });
  fs.writeFileSync(СЕССИЯ, строка, { mode: 0o600 });
  return строка.length;
}

(async () => {
  const { apiId, apiHash } = ключи();
  const client = new TelegramClient(new StringSession(''), apiId, apiHash, {
    connection: ConnectionTCPFull,
    proxy: прокси(),
    connectionRetries: 3,
    retryDelay: 1000,
    autoReconnect: true,
    useWSS: false,
  });
  client.setLogLevel?.('error');

  let открыт = false;
  try {
    await client.connect();
    if (await client.checkAuthorization()) {
      const длина = сохранить(client);
      console.log(`сессия уже авторизована, записана (${длина} символов): ${СЕССИЯ}`);
      return;
    }

    const user = await client.signInUserWithQrCode({ apiId, apiHash }, {
      onError: async (ошибка) => {
        console.error(`ошибка входа: ${String(ошибка.message || ошибка).slice(0, 200)}`);
        return false;
      },
      qrCode: async ({ token }) => {
        const url = `tg://login?token=${token.toString('base64url')}`;
        нарисоватьQr(url);
        const метка = new Date().toLocaleTimeString('ru-RU');
        console.log(`QR обновлён ${метка}: ${КАРТИНКА}`);
        if (!открыт) {
          открыт = true;
          spawn('cmd', ['/c', 'start', '', КАРТИНКА], { detached: true, stdio: 'ignore' }).unref();
        }
      },
      password: async (подсказка) => {
        const пароль = fs.existsSync(ПАРОЛЬ)
          ? очистить(fs.readFileSync(ПАРОЛЬ, 'utf8')).split(/\r?\n/).map((с) => с.trim()).filter(Boolean)[0]
          : '';
        if (!пароль) {
          throw new Error(`у аккаунта пароль 2FA${подсказка ? ` (${подсказка})` : ''}: положите его в ${ПАРОЛЬ} и запустите снова`);
        }
        return пароль;
      },
    });

    const длина = сохранить(client);
    console.log(`вход выполнен: @${user.username || '—'} (id ${user.id})`);
    console.log(`сессия записана (${длина} символов): ${СЕССИЯ}`);
    fs.rmSync(ПАРОЛЬ, { force: true });
  } catch (ошибка) {
    console.error(`ошибка: ${String(ошибка.errorMessage || ошибка.message || ошибка).slice(0, 300)}`);
    process.exitCode = 1;
  } finally {
    await client.disconnect().catch(() => {});
    process.exit(process.exitCode || 0);
  }
})();
