'use strict';

/**
 * Общий persisted-планировщик запросов к первоисточникам (между процессами).
 *
 * Для каждого хоста: минимальная пауза + случайный джиттер, персональный
 * часовой лимит и экспоненциальный backoff на 403/429/503/5xx с поддержкой
 * Retry-After. По умолчанию — 180 запросов/час глобально и 40/час на хост
 * (переопределяются HUB_RATE_GLOBAL_PER_HOUR и HUB_RATE_HOST_PER_HOUR). Записи резервируются под
 * файловой блокировкой, поэтому watcher, ручной загрузчик и несколько печатей
 * видят один бюджет. Состояние переживает перезапуск процесса.
 */

const fs = require('node:fs');
const path = require('node:path');
const пути = require('../../config/paths');

const ЧАС = 60 * 60 * 1000;
const НАСТРОЙКИ = {
  интервалХостаМс: 1000,
  джиттерХостаМс: 600,
  максЗаЧас: Number(process.env.HUB_RATE_GLOBAL_PER_HOUR) > 0 ? Math.floor(Number(process.env.HUB_RATE_GLOBAL_PER_HOUR)) : 180,
  максНаХостЗаЧас: Number(process.env.HUB_RATE_HOST_PER_HOUR) > 0 ? Math.floor(Number(process.env.HUB_RATE_HOST_PER_HOUR)) : 40,
  базаBackoffМс: 30000,
  максBackoffМс: 15 * 60 * 1000,
  джиттерBackoffМс: 3000,
  максRetryAfterМс: 6 * 60 * 60 * 1000,
  максCrawlDelayМс: 24 * 60 * 60 * 1000,
  таймаутБлокировкиМс: 30000,
};
// 403 — терминальная блокировка (WAF/anti-bot), без автоматических повторов.
const BACKOFF_STATUSES = new Set([413, 429, 502, 503, 504]);
const пауза = (мс) => new Promise((готово) => setTimeout(готово, мс));

function разобратьRetryAfter(value, now = Date.now()) {
  if (value === null || value === undefined || value === '') return 0;
  const text = String(value).trim();
  if (/^\d+$/.test(text)) return Number(text) * 1000;
  const ts = Date.parse(text);
  if (!Number.isFinite(ts)) return 0;
  return Math.max(0, ts - now);
}

function создатьПланировщик({
  файл = path.join(пути.СОСТОЯНИЕ, 'планировщик-сети.json'),
  настройки = {},
  сейчас = () => Date.now(),
  ждать = пауза,
  случайного = () => Math.random(),
} = {}) {
  const опции = { ...НАСТРОЙКИ, ...настройки };
  const старыйЖурнал = path.join(path.dirname(файл), 'журнал-сети.json');
  const замок = `${файл}.lock`;

  function пустое() {
    return { version: 1, запросы: [], хосты: {} };
  }

  function прочитать() {
    try {
      if (fs.existsSync(файл)) {
        const data = JSON.parse(fs.readFileSync(файл, 'utf8'));
        const state = пустое();
        if (Array.isArray(data.запросы)) {
          state.запросы = data.запросы.filter((x) => x && Number.isFinite(Number(x.at))).map((x) => ({
            at: Number(x.at),
            host: String(x.host || '*'),
          }));
        }
        if (data.хосты && typeof data.хосты === 'object') {
          for (const [host, h] of Object.entries(data.хосты)) {
            if (!h || typeof h !== 'object') continue;
            state.хосты[host] = {
              lastAt: Number(h.lastAt) || 0,
              failures: Number(h.failures) || 0,
              backoffUntil: Number(h.backoffUntil) || 0,
              blocked: Boolean(h.blocked),
              crawlDelayMs: Math.max(0, Number(h.crawlDelayMs) || 0),
            };
          }
        }
        return state;
      }
      // Одноразовая миграция старого журнала: глобальный лимит не сбрасываем.
      if (fs.existsSync(старыйЖурнал)) {
        const old = JSON.parse(fs.readFileSync(старыйЖурнал, 'utf8'));
        const arr = Array.isArray(old.запросы) ? old.запросы : [];
        const state = пустое();
        state.запросы = arr.map((x) => ({ at: Number(x), host: '*' })).filter((x) => Number.isFinite(x.at));
        return state;
      }
    } catch {
      // Битый файл состояния не должен блокировать загрузку: начинаем с пустого.
    }
    return пустое();
  }

  function записать(state) {
    fs.mkdirSync(path.dirname(файл), { recursive: true });
    const tmp = `${файл}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, файл);
  }

  function почистить(state, now) {
    const граница = now - ЧАС;
    state.запросы = state.запросы.filter((x) => x.at > граница);
    for (const [host, h] of Object.entries(state.хосты)) {
      if ((Number(h.lastAt) || 0) < граница
        && (Number(h.backoffUntil) || 0) <= now
        && (Number(h.failures) || 0) === 0
        && !h.blocked
        && !(Number(h.crawlDelayMs) || 0)) {
        delete state.хосты[host];
      }
    }
  }

  async function сБлокировкой(fn) {
    const start = Date.now();
    let fd = null;
    while (fd === null) {
      try {
        fs.mkdirSync(path.dirname(замок), { recursive: true });
        fd = fs.openSync(замок, 'wx');
        fs.writeFileSync(fd, String(process.pid));
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        try {
          if (Date.now() - fs.statSync(замок).mtimeMs > опции.таймаутБлокировкиМс) {
            fs.rmSync(замок, { force: true });
            continue;
          }
        } catch { /* замок уже освобождён */ }
        if (Date.now() - start > опции.таймаутБлокировкиМс) {
          throw new Error('планировщик сети: не удалось взять файловую блокировку');
        }
        await пауза(20);
      }
    }
    try {
      return await fn();
    } finally {
      try { fs.closeSync(fd); } catch { /* уже закрыт */ }
      try { fs.rmSync(замок, { force: true }); } catch { /* уже снят */ }
    }
  }

  async function ожидатьСлот(адрес) {
    const url = new URL(адрес);
    if (url.protocol !== 'https:') throw new Error(`только https: ${адрес}`);
    const host = url.host;
    let reserved;
    await сБлокировкой(() => {
      const now = сейчас();
      const state = прочитать();
      почистить(state, now);
      if (state.запросы.length >= опции.максЗаЧас) {
        const error = new Error(`часовой бюджет сети исчерпан (${опции.максЗаЧас} запросов)`);
        error.код = 'budget';
        throw error;
      }
      const наХост = state.запросы.filter((x) => x.host === host).length;
      if (наХост >= опции.максНаХостЗаЧас) {
        const error = new Error(`часовой бюджет хоста ${host} исчерпан (${опции.максНаХостЗаЧас} запросов)`);
        error.код = 'budget_host';
        throw error;
      }
      const h = state.хосты[host] || { lastAt: 0, failures: 0, backoffUntil: 0 };
      if (h.blocked) {
        const error = new Error(`хост ${host} заблокирован по 403; автоматический повтор запрещён (нужен ручной разбор)`);
        error.код = 'blocked_host';
        throw error;
      }
      const джиттер = Math.max(0, Math.floor(случайного() * опции.джиттерХостаМс));
      const интервал = Math.max(опции.интервалХостаМс, Number(h.crawlDelayMs) || 0);
      const earliest = (Number(h.lastAt) || 0) + интервал + джиттер;
      const slot = Math.max(now, earliest, Number(h.backoffUntil) || 0);
      state.запросы.push({ at: slot, host });
      h.lastAt = slot;
      state.хосты[host] = h;
      записать(state);
      reserved = { host, at: slot, waitMs: Math.max(0, slot - now) };
    });
    if (reserved.waitMs > 0) await ждать(reserved.waitMs);
    return reserved;
  }

  async function зафиксироватьИсход(адрес, исход = {}) {
    const url = new URL(адрес);
    const host = url.host;
    let результат;
    await сБлокировкой(() => {
      const now = сейчас();
      const state = прочитать();
      почистить(state, now);
      const h = state.хосты[host] || { lastAt: 0, failures: 0, backoffUntil: 0 };
      const status = Number(исход.status) || 0;
      const retryMs = Math.min(опции.максRetryAfterМс, разобратьRetryAfter(исход.retryAfter ?? исход.retryAfterSec, now));
      if (исход.ok) {
        h.failures = 0;
        h.backoffUntil = 0;
        h.blocked = false;
      } else if (status === 403) {
        // WAF/anti-bot: повтор идентичного запроса только эскалирует блокировку.
        h.blocked = true;
        h.failures = (Number(h.failures) || 0) + 1;
        h.backoffUntil = 0;
      } else if (BACKOFF_STATUSES.has(status) || retryMs > 0) {
        h.failures = (Number(h.failures) || 0) + 1;
        const множитель = Math.pow(2, Math.min(h.failures - 1, 6));
        const джиттер = Math.max(0, Math.floor(случайного() * опции.джиттерBackoffМс));
        const задержка = Math.min(опции.максBackoffМс, опции.базаBackoffМс * множитель + джиттер);
        h.backoffUntil = Math.max(now + задержка, now + retryMs);
      }
      state.хосты[host] = h;
      записать(state);
      результат = { ...h };
    });
    return результат;
  }

  /** Неблокирующая проверка: хост ещё в backoff — URL откладывается, слот не тратится. */
  function проверитьBackoff(адрес) {
    const url = new URL(адрес);
    if (url.protocol !== 'https:') throw new Error(`только https: ${адрес}`);
    const now = сейчас();
    const state = прочитать();
    const h = state.хосты[url.host];
    if (h && h.blocked) {
      return { отложен: true, host: url.host, reason: 'blocked', waitMs: 0, until: 0, untilIso: null, blocked: true };
    }
    const until = Number(h?.backoffUntil) || 0;
    if (until > now) {
      return {
        отложен: true,
        host: url.host,
        reason: 'backoff',
        until,
        untilIso: new Date(until).toISOString(),
        waitMs: until - now,
      };
    }
    return { отложен: false, host: url.host };
  }

  async function установитьCrawlDelay(хост, секунды) {
    const host = String(хост || '').trim();
    if (!host) return;
    const значение = Number(секунды);
    const crawlDelayMs = Number.isFinite(значение) && значение > 0
      ? Math.min(опции.максCrawlDelayМс, Math.round(значение * 1000))
      : 0;
    await сБлокировкой(() => {
      const state = прочитать();
      const h = state.хосты[host] || { lastAt: 0, failures: 0, backoffUntil: 0 };
      if (Number(h.crawlDelayMs) !== crawlDelayMs) {
        h.crawlDelayMs = crawlDelayMs;
        state.хосты[host] = h;
        записать(state);
      }
    });
  }

  function сколькоЗаЧас() {
    const now = сейчас();
    const state = прочитать();
    почистить(state, now);
    return state.запросы.length;
  }

  function сброситьСчётчики() {
    записать(пустое());
  }

  return {
    файл,
    настройки: опции,
    ожидатьСлот,
    установитьCrawlDelay,
    зафиксироватьИсход,
    проверитьBackoff,
    сколькоЗаЧас,
    сброситьСчётчики,
    состояние: () => прочитать(),
  };
}

const поУмолчанию = создатьПланировщик();

module.exports = {
  создатьПланировщик,
  разобратьRetryAfter,
  файл: поУмолчанию.файл,
  настройки: поУмолчанию.настройки,
  ожидатьСлот: поУмолчанию.ожидатьСлот,
  установитьCrawlDelay: поУмолчанию.установитьCrawlDelay,
  зафиксироватьИсход: поУмолчанию.зафиксироватьИсход,
  проверитьBackoff: поУмолчанию.проверитьBackoff,
  сколькоЗаЧас: поУмолчанию.сколькоЗаЧас,
  сброситьСчётчики: поУмолчанию.сброситьСчётчики,
};
