'use strict';

/**
 * Эксклюзивная очередь загрузки первоисточников между процессами.
 * Пока один загрузчик (ручной или автосохранение hub) держит замок, второй
 * ждёт освобождения, а не запускает параллельную выгрузку. Замок с мёртвым
 * PID или старый битый файл считается протухшим и переиспользуется.
 */
const fs = require('node:fs');
const path = require('node:path');
const пути = require('../config/paths');

const ФАЙЛ_ПО_УМОЛЧАНИЮ = path.join(пути.СОСТОЯНИЕ, 'загрузка-источников.lock');

function живЛи(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error && error.code === 'EPERM';
  }
}

async function взятьБлокировку({
  файл = ФАЙЛ_ПО_УМОЛЧАНИЮ,
  владелец = String(process.pid),
  ждатьМс = 30 * 60 * 1000,
  опросМс = 200,
  сейчас = Date.now,
} = {}) {
  const начало = сейчас();
  let сообщил = false;
  for (;;) {
    try {
      fs.mkdirSync(path.dirname(файл), { recursive: true });
      const fd = fs.openSync(файл, 'wx');
      fs.writeFileSync(fd, JSON.stringify({
        pid: process.pid,
        owner: владелец,
        startedAt: new Date(сейчас()).toISOString(),
      }));
      fs.closeSync(fd);
      let освобождена = false;
      return () => {
        if (освобождена) return;
        освобождена = true;
        try {
          const данные = JSON.parse(fs.readFileSync(файл, 'utf8'));
          if (данные && данные.pid === process.pid) fs.rmSync(файл, { force: true });
        } catch { /* уже снят */ }
      };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let данные = null;
      try { данные = JSON.parse(fs.readFileSync(файл, 'utf8')); } catch { /* битый */ }
      let протух = false;
      if (!данные || !Number.isInteger(данные.pid)) {
        try { протух = сейчас() - fs.statSync(файл).mtimeMs > 60000; } catch { протух = true; }
      } else if (!живЛи(данные.pid)) {
        протух = true;
      }
      if (протух) {
        try { fs.rmSync(файл, { force: true }); } catch { /* */ }
        continue;
      }
      if (сейчас() - начало >= ждатьМс) {
        const ошибка = new Error(`загрузка первоисточников уже идёт (pid ${данные.pid}, владелец ${данные.owner || '?'})`);
        ошибка.код = 'locked';
        ошибка.владелец = данные.owner || '';
        throw ошибка;
      }
      if (!сообщил) {
        console.error(`загрузка первоисточников уже идёт (pid ${данные.pid}); ждём освобождения очереди...`);
        сообщил = true;
      }
      await new Promise((готово) => setTimeout(готово, опросМс));
    }
  }
}

module.exports = { ФАЙЛ_ПО_УМОЛЧАНИЮ, взятьБлокировку, живЛи };
