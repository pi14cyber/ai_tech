'use strict';

/**
 * Проверка инбокса: только разрешённые зоны, TXT у тяжёлых файлов, строка в журнале,
 * заготовка ответа на каждый запрос и обратная пара для ответа.
 * Код возврата 1 — есть нарушения. --тихо печатает только нарушения.
 */

const fs = require('node:fs');
const path = require('node:path');

const КОРЕНЬ = path.resolve(__dirname, '..', '..', '..');
const ИНБОКС = path.join(КОРЕНЬ, 'inbox');
const ЖУРНАЛ = path.join(ИНБОКС, 'README.md');
const РАЗРЕШЕНЫ = new Set(['README.md', 'questions', 'requests', 'answers']);
const ТЯЖЁЛЫЕ = new Set(['.pdf', '.docx', '.pptx', '.xlsx', '.xls', '.doc']);
const тихо = process.argv.includes('--тихо');

const нарушения = [];
const сказать = (текст) => {
  if (тихо) console.error(текст);
  else console.log(текст);
};

if (!fs.existsSync(ИНБОКС)) {
  if (!тихо) console.log('инбокса нет — проверять нечего');
  process.exit(0);
}

const записи = fs.readdirSync(ИНБОКС, { withFileTypes: true });
const журнал = fs.existsSync(ЖУРНАЛ) ? fs.readFileSync(ЖУРНАЛ, 'utf8') : '';

for (const запись of записи) {
  if (запись.isDirectory()) {
    if (!РАЗРЕШЕНЫ.has(запись.name)) нарушения.push(`посторонняя папка в инбоксе: ${запись.name}`);
    continue;
  }
  if (запись.name === 'README.md') continue;
  const имя = запись.name;
  const основа = path.parse(имя).name;
  const расширение = path.extname(имя).toLowerCase();

  if (ТЯЖЁЛЫЕ.has(расширение)) {
    const копия = записи.some((другая) => другая.isFile()
      && path.parse(другая.name).name === основа
      && path.extname(другая.name).toLowerCase() === '.txt');
    if (!копия) нарушения.push(`нет TXT-копии у тяжёлого файла: ${имя}`);
  }
  if (!журнал.includes(имя)) нарушения.push(`нет строки в журнале разбора: ${имя}`);
}

const папкаЗапросов = path.join(ИНБОКС, 'requests');
const папкаОтветов = path.join(ИНБОКС, 'answers');

for (const зона of ['questions', 'requests', 'answers']) {
  if (!fs.existsSync(path.join(ИНБОКС, зона, 'README.md'))) нарушения.push(`нет README.md в зоне ${зона}`);
}

if (fs.existsSync(папкаЗапросов)) {
  for (const файл of fs.readdirSync(папкаЗапросов).filter((и) => и.endsWith('.md') && и !== 'README.md')) {
    const основа = файл.replace(/\.md$/, '');
    const ответ = `${основа}.answer.md`;
    const естьОтвет = fs.existsSync(path.join(папкаОтветов, ответ));
    if (!естьОтвет) нарушения.push(`нет заготовки ответа для запроса ${файл}`);
    if (!журнал.includes(файл)) нарушения.push(`запрос ${файл} не отмечен в журнале`);
    if (естьОтвет && !журнал.includes(ответ)) нарушения.push(`ответ ${ответ} не отмечен в журнале`);
    if (естьОтвет) {
      const голова = fs.readFileSync(path.join(папкаЗапросов, файл), 'utf8').slice(0, 600);
      if (/ответ получен/i.test(голова)) нарушения.push(`разобранная пара ${файл} осталась в инбоксе — переезжает в kit/docs/исследования`);
    }
  }
}

if (fs.existsSync(папкаОтветов)) {
  for (const файл of fs.readdirSync(папкаОтветов).filter((и) => и.endsWith('.answer.md'))) {
    const запрос = `${файл.replace(/\.answer\.md$/, '')}.md`;
    if (!fs.existsSync(path.join(папкаЗапросов, запрос))) нарушения.push(`ответ без запроса: ${файл}`);
  }
}

if (нарушения.length) {
  for (const нарушение of нарушения) сказать(`✖ ${нарушение}`);
  if (!тихо) console.log(`\nнарушений: ${нарушения.length}`);
  process.exit(1);
}

if (!тихо) {
  const файлов = записи.filter((з) => з.isFile() && з.name !== 'README.md').length;
  const запросов = fs.existsSync(папкаЗапросов) ? fs.readdirSync(папкаЗапросов).filter((и) => и.endsWith('.md') && и !== 'README.md').length : 0;
  const ответов = fs.existsSync(папкаОтветов) ? fs.readdirSync(папкаОтветов).filter((и) => и.endsWith('.answer.md')).length : 0;
  console.log(`инбокс в порядке: файлов ${файлов}, запросов ${запросов}, ответов ${ответов}`);
}
