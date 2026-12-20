#!/usr/bin/env node
'use strict';

/**
 * Сборка маленьких фикстур для тестов из страниц, скачанных при разведке (.qwen/tmp).
 * Каждая фикстура — окно вокруг первых двух карточек, чтобы разметка осталась настоящей.
 *
 *   node scripts\сделать-фикстуры.js
 */

const fs = require('node:fs');
const path = require('node:path');

const КОРЕНЬ = path.resolve(__dirname, '..', '..', '..', '..');
const ТМП = path.join(КОРЕНЬ, '.qwen', 'tmp');
const КУДА = path.join(КОРЕНЬ, 'hub', 'tests', 'fixtures');
fs.mkdirSync(КУДА, { recursive: true });

const читать = (имя) => fs.readFileSync(path.join(ТМП, имя), 'utf8');
const писать = (имя, текст) => {
  fs.writeFileSync(path.join(КУДА, имя), текст, 'utf8');
  console.log(`${имя}: ${текст.length} символов`);
};

/** Окно от первой карточки до конца второй, плюс поля вокруг. */
function окно(html, шаблон, запас = 600) {
  const места = [...html.matchAll(шаблон)].map((м) => м.index);
  if (!места.length) throw new Error('карточки не найдены — проверьте шаблон');
  const начало = Math.max(0, места[0] - запас);
  const конец = Math.min(html.length, (места[1] ?? места[0]) + запас);
  return `<!doctype html><html><head><meta charset="utf-8"><title>фикстура</title></head><body>\n${html.slice(начало, конец)}\n</body></html>`;
}

/** Несколько окон подряд: когда нужные поля разнесены по странице. */
function окна(html, шаблоны, запас = 800) {
  const куски = шаблоны.map((шаблон) => {
    const место = html.search(шаблон);
    if (место < 0) throw new Error(`не найдено: ${шаблон}`);
    return html.slice(Math.max(0, место - запас), Math.min(html.length, место + запас));
  });
  return `<!doctype html><html><head><meta charset="utf-8"><title>фикстура</title></head><body>\n${куски.join('\n<!-- ... -->\n')}\n</body></html>`;
}

/** Отрезок от открывающего шаблона до закрывающего: статья целиком. */
function отрезок(html, открытие, закрытие) {
  const начало = html.search(открытие);
  if (начало < 0) throw new Error(`не найдено начало: ${открытие}`);
  const конец = html.indexOf(закрытие, начало);
  if (конец < 0) throw new Error(`не найдено закрытие: ${закрытие}`);
  return `<!doctype html><html><head><meta charset="utf-8"><title>фикстура</title></head><body>\n${html.slice(начало, конец + закрытие.length)}\n</body></html>`;
}

const сд = читать('ventureguide-ajax-xhr.json');
const данные = JSON.parse(сд);
const маленький = { ...данные, startups: данные.startups.slice(0, 2) };
писать('ventureguide.json', JSON.stringify(маленький, null, 1));

писать('imoscow-listing.html', окно(читать('i-moscow-ventures.html'), /<a class="div_el pl_venchury\s*" href="\/park\/[a-f0-9]{32}">/g));
писать('imoscow-card.html', окна(читать('imoscow-park-card.html'), [/<h1[^>]*>/, /href="mailto:[^"]+"/, /href="tel:[^"]+"/], 1200));
писать('topinvestrussia-listing.html', окно(читать('topinvestrussia-funds.html'), /<a href="\/funds\/[^"]+" class="card-link-wrapper">/g));
писать('topinvestrussia-card.html', окно(читать('ir-fund-card.html'), /<h1[^>]*>/g, 2500));
писать('unicorn-listing.html', окно(читать('unicorn-funds.html'), /<a href="\/investors\/funds\/[^"]+"/g));
const статья = читать('pe-list-article.html');
const заголовокСтатьи = статья.search(/<h1[^>]*>/);
const началоH1 = Math.max(0, заголовокСтатьи - 1200);
const конецСтатьи = статья.indexOf('</article>', заголовокСтатьи) + '</article>'.length;
писать('pe-article.html', `<!doctype html><html><head><meta charset="utf-8"><title>фикстура</title></head><body>\n${статья.slice(началоH1, конецСтатьи)}\n</body></html>`);

const лента = читать('pe-feed.xml');
const шапка = лента.slice(0, лента.indexOf('<item>'));
const элементы = [...лента.matchAll(/<item>[\s\S]*?<\/item>/g)].slice(0, 2).map((м) => м[0]).join('\n');
писать('pe-feed.xml', `${шапка}${элементы}\n</channel>\n</rss>\n`);

const карта = читать('imoscow-sitemap.xml');
const начало = карта.slice(0, карта.indexOf('<url>'));
const всеАдреса = [...карта.matchAll(/<url>[\s\S]*?<\/url>/g)].map((м) => м[0]);
const парк = всеАдреса.filter((блок) => /<loc>[^<]*\/park\/[a-f0-9]{32}<\/loc>/.test(блок)).slice(0, 3);
const прочие = всеАдреса.filter((блок) => !парк.includes(блок)).slice(0, 1);
писать('sitemap.xml', `${начало}${[...парк, ...прочие].join('\n')}\n</urlset>\n`);
