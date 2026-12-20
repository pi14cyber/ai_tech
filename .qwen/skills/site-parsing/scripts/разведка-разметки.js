#!/usr/bin/env node
'use strict';

/**
 * Разведка разметки сохранённой страницы: по каким классам повторяются карточки,
 * как устроены ссылки на них и есть ли пагинация.
 *
 *   node scripts\разведка-разметки.js <файл.html|файл.json> [...]
 *
 * Ничего не скачивает и не пишет: только читает переданные файлы и печатает находки.
 */

const fs = require('node:fs');

function частоты(html) {
  const классы = new Map();
  const re = /class="([^"]+)"/g;
  let m;
  while ((m = re.exec(html))) {
    for (const токен of m[1].split(/\s+/)) {
      if (!токен || токен.length < 3) continue;
      классы.set(токен, (классы.get(токен) || 0) + 1);
    }
  }
  return [...классы.entries()].filter(([, n]) => n >= 5).sort((a, b) => b[1] - a[1]);
}

function шаблоныСсылок(html) {
  const группы = new Map();
  const re = /href="([^"]+)"/g;
  let m;
  while ((m = re.exec(html))) {
    const шаблон = m[1].replace(/\d+/g, ':n').replace(/\?.*$/, '?…');
    if (!группы.has(шаблон)) группы.set(шаблон, { n: 0, пример: m[1] });
    группы.get(шаблон).n += 1;
  }
  return [...группы.entries()].filter(([, v]) => v.n >= 3).sort((a, b) => b[1].n - a[1].n);
}

function пагинация(html) {
  const признаки = [];
  if (/data-pagenum="\d+"/.test(html)) признаки.push('есть data-pagenum');
  if (/rel="next"/.test(html)) признаки.push('есть rel="next"');
  const страницы = new Set();
  const re = /(?:href="[^"]*[?&]page=(\d+)[^"]*"|data-pagenum="(\d+)")/g;
  let m;
  while ((m = re.exec(html))) страницы.add(Number(m[1] || m[2]));
  if (страницы.size) признаки.push(`номера страниц: ${[...страницы].sort((a, b) => a - b).join(', ')}`);
  if (/class="[^"]*pagination/.test(html)) признаки.push('есть контейнер pagination');
  if (/class="[^"]*pager/.test(html)) признаки.push('есть контейнер pager');
  return признаки;
}

function маркерыПриложения(html) {
  const м = [];
  for (const [метка, шаблон] of [
    ['__NEXT_DATA__', /__NEXT_DATA__/],
    ['window.__INITIAL_STATE__', /__INITIAL_STATE__/],
    ['Vue', /\bVue\b/],
    ['React', /\breact\b/i],
    ['Angular', /\bng-version\b/],
    ['вызов ajax/', /['"]ajax\/['"]/],
    ['путь /api/', /['"]\/api\//],
    ['type="application/json"', /type="application\/json"/],
  ]) {
    if (шаблон.test(html)) м.push(метка);
  }
  return м;
}

function вокруг(html, токен, сколько) {
  const куски = [];
  let с = 0;
  let сМеста = -1;
  while ((сМеста = html.indexOf(токен, с)) !== -1 && куски.length < сколько) {
    куски.push(html.slice(Math.max(0, сМеста - 700), сМеста + 700).replace(/\s+/g, ' '));
    с = сМеста + токен.length;
  }
  return куски;
}

function разобратьHtml(файл, html, метка) {
  console.log(`\n=== ${файл} — HTML, ${html.length} символов`);
  if (метка) {
    const куски = вокруг(html, метка, 2);
    console.log(`фрагменты вокруг «${метка}»: ${куски.length}`);
    for (const к of куски) console.log(`  …${к}…`);
    return;
  }
  const классы = частоты(html);
  console.log(`повторяющиеся классы (top 12 из ${классы.length}):`);
  for (const [к, n] of классы.slice(0, 12)) console.log(`  ${String(n).padStart(4)}  ${к}`);
  const ссылки = шаблоныСсылок(html);
  console.log(`шаблоны ссылок (top 10 из ${ссылки.length}):`);
  for (const [ш, v] of ссылки.slice(0, 10)) console.log(`  ${String(v.n).padStart(4)}  ${ш}\n         пример: ${v.пример}`);
  const п = пагинация(html);
  console.log(`пагинация: ${п.length ? п.join('; ') : 'признаков нет'}`);
  const м = маркерыПриложения(html);
  console.log(`приложение: ${м.length ? м.join(', ') : 'статический HTML'}`);
}

function разобратьJson(файл, текст) {
  console.log(`\n=== ${файл} — JSON, ${текст.length} символов`);
  let данные;
  try {
    данные = JSON.parse(текст);
  } catch (ошибка) {
    console.log(`  не разбирается как JSON: ${ошибка.message}`);
    return;
  }
  if (Array.isArray(данные)) {
    console.log(`  корень — массив, элементов ${данные.length}`);
    if (данные[0]) console.log(`  поля элемента: ${Object.keys(данные[0]).join(', ')}`);
    return;
  }
  console.log(`  поля ответа: ${Object.keys(данные).join(', ')}`);
  for (const [к, v] of Object.entries(данные)) {
    if (Array.isArray(v)) {
      console.log(`  ${к}: массив, элементов ${v.length}`);
      if (v[0] && typeof v[0] === 'object') {
        console.log(`    поля: ${Object.keys(v[0]).join(', ')}`);
        console.log(`    первый: ${JSON.stringify(v[0]).slice(0, 400)}`);
      }
    } else if (typeof v === 'string') {
      console.log(`  ${к}: строка ${JSON.stringify(v.slice(0, 100))}`);
    } else {
      console.log(`  ${к}: ${JSON.stringify(v).slice(0, 200)}`);
    }
  }
}

const файлы = process.argv.slice(2).filter((а) => !а.startsWith('--вокруг='));
const метка = process.argv.slice(2).find((а) => а.startsWith('--вокруг='));
if (!файлы.length) {
  console.error('укажите файл: node scripts\\разведка-разметки.js <файл.html|файл.json> [--вокруг=класс]');
  process.exit(2);
}
for (const файл of файлы) {
  const текст = fs.readFileSync(файл, 'utf8');
  if (/^\s*[[{]/.test(текст)) разобратьJson(файл, текст);
  else разобратьHtml(файл, текст, метка ? метка.slice('--вокруг='.length) : '');
}
