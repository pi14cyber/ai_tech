#!/usr/bin/env node
'use strict';

/**
 * Уведомления по готовым ответам инбокса.
 *
 *   node kit/inbox/tools/inbox-notify.js [--корень=<путь>] [--id=<req_...>]
 *   node kit/inbox/tools/inbox-notify.js --следить [--интервал-сек=15]
 *   node kit/inbox/tools/inbox-notify.js --разослать-готовые [--сухо]
 *
 * Один проход проверяет готовые ответы, чьи запросы ещё лежат в inbox:
 *  - при первом обнаружении/после сбоя доставки отправляет промпт владельцу
 *    через DSH bus /inject (сессия из workspace/n0001_ai_tech/n0001_workspace/artifacts/inbox-claims/<id>.json);
 *  - по возрасту ответа (--напомнить-мин, по умолчанию 10) шлёт ОДНО напоминание
 *    только если владелец не работает и с последнего прогресса/уведомления прошла тишина;
 *  - если ответ после автогенерации правил сам владелец, возрастное напоминание
 *    не шлётся вообще: ждём отработки;
 *  - повторный (дублирующий) промпт — не чаще одного раза и только через
 *    --дубль-мин (по умолчанию 300 = 5 часов) после завершения последнего этапа
 *    поиска либо после последней правки/работы владельца; 0 отключает;
 *  - если сессия-владелец пропала/не восстановилась, создаётся сессия-преемник
 *    с расширенным промптом и атомарным переназначением claim;
 *  - ничего не пишет в .answer.md/.json-ответы, закрытие — только сессией-владельцем.
 *
 * Состояние: workspace/n0001_ai_tech/n0001_workspace/artifacts/inbox-notifier/state.json; журнал: .../journal.jsonl.
 * --следить — периодический проход; остановка Ctrl+C.
 */

const fs = require('node:fs');
const path = require('node:path');
const {
  обработатьГотовые, списокЗапросов, пути, нормализоватьАдрес,
} = require('../src/research/inbox-notify');

function справка() {
  return [
    'Уведомления инбокса о готовых, но не отработанных ответах.',
    '',
    '  node kit/inbox/tools/inbox-notify.js [--корень=<путь>] [--id=<req_...>]',
    '  node kit/inbox/tools/inbox-notify.js --следить [--интервал-сек=15]',
    '',
    'Ключи:',
    '  --корень=<путь>          корень проекта (по умолчанию репозиторий)',
    '  --id=<req_...>           только один запрос',
    '  --разослать-готовые      разослать/напомнить по всем готовым открытым ответам',
    '  --следить                периодически проверять очередь и возраст ответов',
    '  --интервал-сек=<N>       период опроса в режиме --следить (по умолчанию 15)',
    '  --напомнить-мин=<N>      одно напоминание по возрасту ответа (по умолчанию 10; 0 — выкл.)',
    '  --дубль-мин=<N>          один дубль после последнего этапа/правки (по умолчанию 300; 0 — никогда)',
    '  --повтор-сек=<N>         пауза между повторами одной неудачной доставки (по умолчанию 30)',
    '  --сухо                   только показать, что было бы сделано',
    '  --json                   машинный вывод',
    '',
    'Шина DSH: --шина=<URL> или DSH_BUS_URL; по умолчанию http://127.0.0.1:8082 (только loopback).',
  ].join('\n');
}

function аргументы(список) {
  const итог = { корень: path.resolve(__dirname, '..', '..', '..'), id: null, следить: false, один: false, сухо: false, json: false, интервалСек: 15, напомнитьМин: undefined, дубльМин: undefined, повторСек: undefined, шина: process.env.DSH_BUS_URL || '', помощь: false };
  for (const а of список) {
    if (а === '--следить') итог.следить = true;
    else if (а === '--разослать-готовые') итог.один = true;
    else if (а === '--сухо') итог.сухо = true;
    else if (а === '--json') итог.json = true;
    else if (а === '--помочь' || а === '--help' || а === '-h') итог.помощь = true;
    else if (а.startsWith('--корень=')) итог.корень = path.resolve(а.slice('--корень='.length));
    else if (а.startsWith('--id=')) итог.id = а.slice('--id='.length);
    else if (а.startsWith('--интервал-сек=')) итог.интервалСек = Math.max(3, Number(а.slice('--интервал-сек='.length)) || 15);
    else if (а.startsWith('--напомнить-мин=')) { const n = Number(а.slice('--напомнить-мин='.length)); итог.напомнитьМин = Number.isFinite(n) ? Math.max(0, n) : 10; }
    else if (а.startsWith('--дубль-мин=')) { const n = Number(а.slice('--дубль-мин='.length)); итог.дубльМин = Number.isFinite(n) ? Math.max(0, n) : 300; }
    else if (а.startsWith('--эскалация-мин=')) { const n = Number(а.slice('--эскалация-мин='.length)); итог.дубльМин = Number.isFinite(n) ? Math.max(0, n) : 300; }
    else if (а.startsWith('--повтор-сек=')) итог.повторСек = Math.max(0, Number(а.slice('--повтор-сек='.length)) || 30);
    else if (а.startsWith('--шина=')) итог.шина = а.slice('--шина='.length);
    else throw new Error(`неизвестный аргумент: ${а}`);
  }
  return итог;
}

function печать(итог, арг) {
  if (!итог.length) { if (!арг.json) console.log('готовых незакрытых ответов нет'); return; }
  if (арг.json) { console.log(JSON.stringify(итог, null, 2)); return; }
  for (const x of итог) {
    const хвост = [x.sessionId, x.kind, x.error].filter(Boolean).join(', ');
    console.log(`${x.id}: ${x.action}${хвост ? ` (${хвост})` : ''}`);
  }
}

async function проход(арг) {
  const параметры = {
    root: арг.корень, dryRun: арг.сухо, onlyId: арг.id || undefined,
    busUrl: арг.шина || undefined,
    remindMin: арг.напомнитьМин, duplicateMin: арг.дубльМин, retryMs: арг.повторСек !== undefined ? арг.повторСек * 1000 : undefined,
  };
  return обработатьГотовые(арг.корень, параметры);
}

async function main() {
  let арг;
  try { арг = аргументы(process.argv.slice(2)); } catch (e) { console.error(ошибка(e)); process.exitCode = 2; return; }
  if (арг.помощь) { console.log(справка()); return; }
  try { if (арг.шина) нормализоватьАдрес(арг.шина); } catch (e) { console.error(String(e.message || e)); process.exitCode = 2; return; }
  if (!арг.следить && !арг.один && !арг.сухо && !арг.json) арг.один = true;
  if (арг.следить) {
    console.log(`inbox-notify: следим (${арг.корень}); одно напоминание ${арг.напомнитьМин ?? 10} мин, дубль после тишины ${арг.дубльМин ?? 300} мин`);
    const шаг = async () => {
      try { печать(await проход(арг), арг); } catch (e) { console.error(`inbox-notify: ошибка прохода: ${e && e.message || e}`); }
    };
    await шаг();
    const таймер = setInterval(шаг, арг.интервалСек * 1000);
    const стоп = () => { clearInterval(таймер); process.exit(0); };
    process.on('SIGINT', стоп); process.on('SIGTERM', стоп);
    return;
  }
  печать(await проход(арг), арг);
}

if (require.main === module) main().catch((e) => { console.error(e && e.stack || String(e)); process.exitCode = 2; });

module.exports = { аргументы, справка };
