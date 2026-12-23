'use strict';

/**
 * Разведка источника перед заявкой: robots → sitemap → лента → встроенный JSON.
 * Ходит через src/collectors/сеть.js: один GET за раз, часовой бюджет, разбор robots по RFC 9309.
 * Результат — файл на диске; в ответ ассистент берёт только сводку.
 */

const fs = require('node:fs');
const path = require('node:path');
const { получить, доступ } = require(path.join(__dirname, '..', '..', '..', '..', 'kit', 'hub', 'src', 'сеть'));

const КОРЕНЬ = path.resolve(__dirname, '..', '..', '..', '..');
const СПРАВКА = `Разведка публичного источника.

  node разведать.js <адрес> [ключи]

  --выход=<файл>        куда положить отчёт (по умолчанию .qwen\\tmp\\разведка-<хост>.json)
  --не-ленты            не запрашивать страницу ради лент и встроенного JSON
  --справка             эта справка`;

function разобратьАргументы(аргументы) {
  const итог = { адрес: null, ленты: true };
  for (const аргумент of аргументы) {
    if (!аргумент.startsWith('--')) {
      if (итог.адрес) throw new Error(`лишний аргумент: ${аргумент}`);
      итог.адрес = аргумент;
    } else if (аргумент === '--не-ленты') итог.ленты = false;
    else if (аргумент === '--справка') итог.справка = true;
    else if (аргумент.startsWith('--выход=')) итог.выход = path.resolve(аргумент.slice(8));
    else throw new Error(`неизвестный ключ: ${аргумент}`);
  }
  if (!итог.адрес && !итог.справка) throw new Error('нужен адрес страницы');
  if (итог.адрес && !/^https?:\/\//i.test(итог.адрес)) throw new Error('адрес должен начинаться с http(s)');
  return итог;
}

function адресаИзКарты(xml) {
  return [...String(xml).matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((м) => м[1].trim());
}

function директивыКарты(robots) {
  return [...String(robots).matchAll(/^\s*sitemap:\s*(\S+)/gim)].map((м) => м[1].trim());
}

async function карта(источник) {
  const карты = new Set();
  let robotsТекст = '';
  let роботс = null;
  try {
    роботс = await получить(`${источник.origin}/robots.txt`);
    robotsТекст = роботс.тело;
    for (const адрес of директивыКарты(robotsТекст)) карты.add(адрес);
  } catch (ошибка) {
    if (!/HTTP 404|HTTP 4/.test(String(ошибка.message))) throw ошибка;
  }
  if (!карты.size) карты.add(`${источник.origin}/sitemap.xml`);

  const итог = { карт: 0, адресов: [], вложенных: 0, ошибки: [] };
  const очередь = [...карты].slice(0, 3);
  const обработано = new Set();
  while (очередь.length && итог.карт < 6) {
    const адрес = очередь.shift();
    if (обработано.has(адрес)) continue;
    обработано.add(адрес);
    try {
      const ответ = await получить(адрес);
      итог.карт += 1;
      const адреса = адресаИзКарты(ответ.тело);
      if (/<sitemapindex/i.test(ответ.тело)) {
        итог.вложенных += 1;
        for (const вложенная of адреса.slice(0, 5)) очередь.push(вложенная);
      } else {
        итог.адресов.push(...адреса);
      }
    } catch (ошибка) {
      итог.ошибки.push(`${адрес}: ${ошибка.message}`);
    }
  }
  итог.адресов = [...new Set(итог.адресов)];
  return итог;
}

function ленты(html, база) {
  const найдено = [];
  for (const тег of html.match(/<link\b[^>]*>/gi) || []) {
    const rel = /rel=["']([^"']+)["']/i.exec(тег)?.[1] || '';
    const type = /type=["']([^"']+)["']/i.exec(тег)?.[1] || '';
    if (!/alternate/i.test(rel) || !/rss|atom|feed\+json/i.test(type)) continue;
    const href = /href=["']([^"']+)["']/i.exec(тег)?.[1];
    if (!href) continue;
    найдено.push({ адрес: new URL(href, база).toString(), тип: type });
  }
  return [...new Map(найдено.map((л) => [л.адрес, л])).values()];
}

function встроенныйJson(html) {
  const ключи = ['__NEXT_DATA__', '__INITIAL_STATE__', '__NUXT__', 'window.__APOLLO_STATE__'];
  const найденные = ключи.filter((ключ) => html.includes(ключ));
  const ldjson = (html.match(/application\/ld\+json/gi) || []).length;
  const itemlist = /"@type"\s*:\s*"ItemList"/i.test(html);
  return { ключи: найденные, ldjson, itemlist };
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

  const источник = new URL(настройки.адрес);
  const отчёт = {
    адрес: настройки.адрес,
    origin: источник.origin,
    когда: new Date().toISOString(),
    robots: null,
    карта: null,
    ленты: [],
    встроенный: null,
    ошибки: [],
  };

  try {
    отчёт.robots = await доступ(настройки.адрес);
  } catch (ошибка) {
    отчёт.ошибки.push(`robots: ${ошибка.message}`);
  }

  try {
    отчёт.карта = await карта(источник);
  } catch (ошибка) {
    отчёт.ошибки.push(`карта: ${ошибка.message}`);
  }

  if (настройки.ленты) {
    try {
      const страница = await получить(настройки.адрес);
      отчёт.ленты = ленты(страница.тело, страница.url || настройки.адрес);
      отчёт.встроенный = встроенныйJson(страница.тело);
    } catch (ошибка) {
      отчёт.ошибки.push(`страница: ${ошибка.message}`);
    }
  }

  const префикс = источник.pathname.replace(/[^/]*$/, '');
  if (отчёт.карта?.адресов?.length) {
    const подраздел = отчёт.карта.адресов.filter((адрес) => {
      try {
        return new URL(адрес).pathname.startsWith(префикс);
      } catch {
        return false;
      }
    });
    отчёт.карта.образцы = подраздел.slice(0, 20);
    отчёт.карта.подАдресом = подраздел.length;
  }

  const выход = настройки.выход || path.join(КОРЕНЬ, '.qwen', 'tmp', `разведка-${источник.host.replace(/[^a-z0-9.-]+/gi, '-')}.json`);
  fs.mkdirSync(path.dirname(выход), { recursive: true });
  fs.writeFileSync(выход, `${JSON.stringify(отчёт, null, 2)}\n`, 'utf8');

  console.log(`доступ по robots: ${отчёт.robots ? (отчёт.robots.разрешено === false ? 'запрещён' : 'разрешён') : 'не проверен'}`);
  console.log(`карт: ${отчёт.карта?.карт ?? 0}; адресов: ${отчёт.карта?.адресов.length ?? 0}; под адресом: ${отчёт.карта?.подАдресом ?? 0}`);
  console.log(`лент: ${отчёт.ленты.length}; встроенный JSON: ${отчёт.встроенный?.ключи.join(', ') || 'нет'}; ld+json: ${отчёт.встроенный?.ldjson ?? 0}; ItemList: ${отчёт.встроенный?.itemlist ? 'есть' : 'нет'}`);
  if (отчёт.карта?.ошибки?.length) console.log(`ошибки карты: ${отчёт.карта.ошибки.join('; ')}`);
  if (отчёт.ошибки.length) console.log(`ошибки: ${отчёт.ошибки.join('; ')}`);
  console.log(`отчёт: ${выход}`);
}

main().catch((ошибка) => {
  console.error(`не разведано: ${ошибка.message}`);
  process.exit(4);
});
