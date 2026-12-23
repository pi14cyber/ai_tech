'use strict';

/**
 * Реестр проекта: проекты/<проект>/реестр.json.
 * Источники со статусами, счётчики заявок, последняя сводка аудита.
 * Архивные источники (status: archived) сохраняются между пересборками.
 */

const fs = require('node:fs');
const path = require('node:path');
const заявки = require('../src/library/заявки.js');

const ПРОЕКТЫ = заявки.ЗАЯВКИ;

function прочитать(файл, по_умолчанию) {
  try {
    return JSON.parse(fs.readFileSync(файл, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return по_умолчанию;
  }
}

function статусИзАудита(статус) {
  if (статус === 'пауза') return 'paused';
  if (статус === 'ошибка') return 'error';
  return 'active';
}

function счётЗаявок(проект) {
  const папка = заявки.папки(проект);
  const итог = { queued: 0, applied: 0, rejected: 0, всего: 0 };
  if (!fs.existsSync(папка)) return итог;
  for (const имя of fs.readdirSync(папка).filter((и) => и.endsWith('.json'))) {
    const тело = прочитать(path.join(папка, имя), null);
    if (!тело) continue;
    итог.всего += 1;
    if (тело.status === 'applied') итог.applied += 1;
    else if (тело.status === 'rejected') итог.rejected += 1;
    else итог.queued += 1;
  }
  return итог;
}

function источникиПроекта(проект, подписки) {
  const стор = path.join(ПРОЕКТЫ, проект, 'стор');
  const аудит = прочитать(path.join(стор, 'аудит.json'), { источники: [] });
  const поИмени = new Map((аудит.источники || []).map((с) => [с.источник, с]));
  const старый = прочитать(path.join(ПРОЕКТЫ, проект, 'реестр.json'), { sources: [] });
  const архивные = (старый.sources || []).filter((с) => с.status === 'archived');

  const изПодписок = (подписки.projects?.[проект]?.sources || []).map((с) => {
    const а = поИмени.get(с.name);
    return {
      name: с.name,
      type: с.type,
      locator: с.locator,
      priority: с.priority,
      status: а ? статусИзАудита(а.статус) : 'active',
      addedAt: с.addedAt || null,
      lastRun: а?.последнийЗапуск || null,
      records: а?.записей ?? 0,
      errors: а?.ошибка || null,
    };
  });

  const имена = new Set(изПодписок.map((с) => с.name));
  for (const с of архивные) {
    if (!имена.has(с.name)) изПодписок.push(с);
  }

  const каналы = (подписки.projects?.[проект]?.channels || []).map((к) => ({
    name: к.username,
    type: 'telegram',
    locator: `https://t.me/${к.username.replace(/^@/, '')}`,
    priority: к.priority,
    status: 'active',
    addedAt: к.addedAt || null,
    lastRun: null,
    records: 0,
    errors: null,
  }));

  return [...изПодписок, ...каналы];
}

if (!fs.existsSync(ПРОЕКТЫ)) {
  console.log('проектов нет');
  process.exit(0);
}

const подписки = прочитать(заявки.ПОДПИСКИ, { projects: {} });
const проекты = fs.readdirSync(ПРОЕКТЫ, { withFileTypes: true })
  .filter((з) => з.isDirectory() && /^[A-Za-z0-9_-]{1,40}$/.test(з.name))
  .map((з) => з.name)
  .sort();

let записано = 0;
for (const проект of проекты) {
  const источники = источникиПроекта(проект, подписки);
  const запросы = счётЗаявок(проект);
  const реестр = {
    project: проект,
    updated: new Date().toISOString(),
    generatedBy: 'kit/tools/реестр.js',
    sources: источники,
    requests: запросы,
  };
  fs.writeFileSync(path.join(ПРОЕКТЫ, проект, 'реестр.json'), `${JSON.stringify(реестр, null, 2)}\n`, 'utf8');
  записано += 1;
  console.log(`${проект}: источников ${источники.length}, заявок ${запросы.всего} (в очереди ${запросы.queued})`);
}
console.log(`реестров записано: ${записано}`);
