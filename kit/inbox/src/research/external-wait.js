'use strict';

/**
 * Наблюдение за внешним ожиданием без прогресса.
 *
 * Рабочий процесс пишет журнал в hub/knowledge/research/<id>/журнал.log.
 * Пока он ждёт ответ, последняя запись показывает ожидание; при появлении
 * прогресса журнал обновляется. Если журнал перестал меняться дольше
 * установленного предела, наблюдатель переводит запрос в терминальный
 * timeout/stuck, чтобы не оставлять владельца в вечном ожидании.
 */

const fs = require('node:fs');
const path = require('node:path');

const ПО_УМОЛЧАНИЮ = {
  progressTimeoutSec: 30 * 60,
};

const НАЧАЛО_ИЛИ_ПРОГРЕСС = /(?:ожидаю ответ|ожидание продолжается|есть прогресс)/i;
const КОНЕЦ_ОЖИДАНИЯ = /(?:ответ скопирован|ответ записан|запрос отложен|нужен человек|сбой:|не удалось получить оба ответа|терминальный статус|таймаут ожидания без прогресса|проход \d+: ошибка(?:\s|\())/i;

function читатьJson(файл, по_умолчанию = null) {
  try {
    return JSON.parse(fs.readFileSync(файл, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return по_умолчанию;
  }
}

function пределОжиданияСек() {
  let изКонфига = 0;
  try {
    const конфиг = читатьJson(path.resolve(__dirname, '..', '..', '..', 'hub', 'config', 'research.json'), {});
    изКонфига = Number(конфиг && конфиг.limits && конфиг.limits.externalProgressTimeoutSec) || 0;
  } catch { /* конфиг может отсутствовать в синтетическом корне */ }
  const изСреды = Number(process.env.HUB_EXTERNAL_PROGRESS_TIMEOUT_SEC) || 0;
  const значение = изСреды > 0 ? изСреды : (изКонфига > 0 ? изКонфига : ПО_УМОЛЧАНИЮ.progressTimeoutSec);
  return Math.max(1, значение);
}

function пределОжиданияМс() {
  return пределОжиданияСек() * 1000;
}

/**
 * Реальный прогресс ответа, а не дребезг анимированного индикатора:
 * учитываем появление/исчезновение кнопок копирования, изменение готовности
 * страницы или заметный прирост/убыль текста (по умолчанию 20 символов).
 */
function значимыйПрогресс(прошлое, текущее, минимальноеИзменение = 20) {
  if (!прошлое || !текущее) return false;
  if ((Number(текущее.копии) || 0) !== (Number(прошлое.копии) || 0)) return true;
  if ((Number(текущее.ошибокИИ) || 0) !== (Number(прошлое.ошибокИИ) || 0)) return true;
  if (String(текущее.ready || '') !== String(прошлое.ready || '')) return true;
  if (Boolean(текущее.естьПоле) !== Boolean(прошлое.естьПоле)) return true;
  const было = Number(прошлое.длина);
  const стало = Number(текущее.длина);
  if (!Number.isFinite(было) || !Number.isFinite(стало)) return false;
  return Math.abs(стало - было) >= Math.max(1, Number(минимальноеИзменение) || 20);
}

function прочитатьЖурнал(файл) {
  let текст = '';
  try {
    текст = fs.readFileSync(файл, 'utf8').replace(/^\uFEFF/, '');
  } catch {
    return [];
  }
  const записи = [];
  for (const строка of текст.split(/\r?\n/)) {
    const совпадение = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\s+(.*)$/.exec(строка.trim());
    if (!совпадение) continue;
    const atMs = Date.parse(совпадение[1]);
    if (!Number.isFinite(atMs)) continue;
    записи.push({ at: совпадение[1], atMs, text: совпадение[2] });
  }
  return записи;
}

function проанализироватьЖурнал(файл, { now = Date.now(), timeoutMs } = {}) {
  const записи = прочитатьЖурнал(файл);
  if (!записи.length) {
    return {
      ожидание: false,
      зависло: false,
      причина: 'журнал отсутствует или не содержит отметок времени',
      lastProgressAt: null,
      lastProgress: null,
      idleMs: null,
      thresholdMs: timeoutMs > 0 ? timeoutMs : пределОжиданияМс(),
    };
  }
  let ожидание = false;
  let последнийПрогресс = null;
  let начало = null;
  let терминальнаяЗапись = null;
  for (const запись of записи) {
    if (НАЧАЛО_ИЛИ_ПРОГРЕСС.test(запись.text) && !КОНЕЦ_ОЖИДАНИЯ.test(запись.text)) {
      if (!ожидание) начало = запись;
      ожидание = true;
      последнийПрогресс = запись;
      терминальнаяЗапись = null;
    } else if (ожидание && КОНЕЦ_ОЖИДАНИЯ.test(запись.text)) {
      ожидание = false;
      терминальнаяЗапись = запись;
    } else if (ожидание) {
      // Любая новая запись во время ожидания — свидетельство живого прогресса.
      последнийПрогресс = запись;
    }
  }
  const thresholdMs = timeoutMs > 0 ? timeoutMs : пределОжиданияМс();
  if (!ожидание) {
    return {
      ожидание: false,
      зависло: false,
      причина: терминальнаяЗапись ? 'ожидание уже завершено' : 'журнал не находится в ожидании',
      lastProgressAt: последнийПрогресс ? последнийПрогресс.at : null,
      lastProgress: последнийПрогресс ? последнийПрогресс.text : null,
      lastEntryAt: записи[записи.length - 1].at,
      lastEntry: записи[записи.length - 1].text,
      terminalAt: терминальнаяЗапись ? терминальнаяЗапись.at : null,
      idleMs: null,
      thresholdMs,
    };
  }
  const опорноеВремя = Number.isFinite(Number(последнийПрогресс.atMs)) ? Number(последнийПрогресс.atMs) : Number(now);
  const idleMs = Math.max(0, Number(now) - опорноеВремя);
  return {
    ожидание: true,
    зависло: idleMs >= thresholdMs,
    причина: idleMs >= thresholdMs ? 'нет прогресса дольше предела' : 'ожидание продолжается',
    startedAt: начало ? начало.at : null,
    startedText: начало ? начало.text : null,
    lastProgressAt: последнийПрогресс.at,
    lastProgress: последнийПрогресс.text,
    lastEntryAt: записи[записи.length - 1].at,
    lastEntry: записи[записи.length - 1].text,
    idleMs,
    thresholdMs,
    thresholdSec: Math.round(thresholdMs / 1000),
  };
}

function путьМанифеста(root, requestId) {
  return path.join(path.resolve(root), 'hub', 'knowledge', 'research', requestId, 'манифест.json');
}

function путьЖурнала(root, requestId) {
  return path.join(path.resolve(root), 'hub', 'knowledge', 'research', requestId, 'журнал.log');
}

/**
 * Вернуть состояние ожидания запроса и признак зависания.
 * Уже записанный worker/watchdog статус timeout/stuck тоже считается
 * зависанием: так эскалация переживает перезапуск наблюдателя.
 */
function проверитьЗависание(root, requestId, { now = Date.now(), timeoutMs } = {}) {
  const thresholdMs = timeoutMs > 0 ? Number(timeoutMs) : пределОжиданияМс();
  const манифестФайл = путьМанифеста(root, requestId);
  const журналФайл = путьЖурнала(root, requestId);
  const манифест = читатьJson(манифестФайл, null);
  const watchdog = манифест && манифест.watchdog && typeof манифест.watchdog === 'object' ? манифест.watchdog : null;
  const ужеТерминальный = Boolean(
    (манифест && ['timeout', 'stuck'].includes(String(манифест.статус || '').toLowerCase()))
    || (watchdog && ['timeout', 'stuck'].includes(String(watchdog.status || watchdog.статус || '').toLowerCase())),
  );
  const анализ = проанализироватьЖурнал(журналФайл, { now, timeoutMs: thresholdMs });
  if (ужеТерминальный) {
    const fromWatchdog = watchdog || {};
    const lastProgressAt = fromWatchdog.lastProgressAt || анализ.lastProgressAt || new Date(Number(now) - thresholdMs).toISOString();
    const idleMs = Number.isFinite(Number(fromWatchdog.idleMs))
      ? Math.max(0, Number(fromWatchdog.idleMs))
      : Math.max(0, Number(now) - Date.parse(lastProgressAt) || thresholdMs);
    return {
      ...анализ,
      ожидание: true,
      зависло: true,
      ужеТерминальный: true,
      причина: fromWatchdog.kind === 'stuck' ? 'ранее зафиксирован timeout/stuck' : 'ранее зафиксирован терминальный статус',
      lastProgressAt,
      lastProgress: fromWatchdog.lastProgress || fromWatchdog.последнийПрогресс || анализ.lastProgress || 'ожидание ответа',
      idleMs,
      thresholdMs,
      thresholdSec: Number(fromWatchdog.thresholdSec) || Math.round(thresholdMs / 1000),
      detectedAt: fromWatchdog.detectedAt || манифест.завершено || new Date(Number(now)).toISOString(),
      manifestPath: манифестФайл,
      journalPath: журналФайл,
      manifest: манифест,
    };
  }
  if (манифест && манифест.статус === 'ответ записан') {
    return {
      ...анализ,
      ожидание: false,
      зависло: false,
      причина: 'ответ уже записан',
      manifestPath: манифестФайл,
      journalPath: журналФайл,
      manifest: манифест,
    };
  }
  return {
    ...анализ,
    зависло: Boolean(анализ.ожидание && анализ.зависло),
    detectedAt: new Date(Number(now)).toISOString(),
    manifestPath: манифестФайл,
    journalPath: журналФайл,
    manifest: манифест,
  };
}

function найтиЗависшиеЗапросы(root, options = {}) {
  const папка = path.join(path.resolve(root), 'hub', 'knowledge', 'research');
  let имена = [];
  try {
    имена = fs.readdirSync(папка, { withFileTypes: true }).filter((x) => x.isDirectory()).map((x) => x.name).sort();
  } catch {
    return [];
  }
  const найдено = [];
  for (const requestId of имена) {
    const сведения = проверитьЗависание(root, requestId, options);
    if (сведения.зависло) найдено.push({ requestId, ...сведения });
  }
  return найдено;
}

module.exports = {
  ПО_УМОЛЧАНИЮ,
  пределОжиданияСек,
  пределОжиданияМс,
  значимыйПрогресс,
  прочитатьЖурнал,
  проанализироватьЖурнал,
  проверитьЗависание,
  найтиЗависшиеЗапросы,
  путьМанифеста,
  путьЖурнала,
};
