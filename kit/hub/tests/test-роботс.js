// Проверка robots.txt по RFC 9309: префиксное сравнение, '*', '$', приоритет по октетам,
// равенство в пользу Allow, отдельная группа под нашего агента, нестандартный шаблон.
// Запуск: node tests/test-роботс.js
const { разобрать, проверить } = require('../src/collectors/роботс');

let пройдено = 0;
let провалено = 0;

function проверка(имя, условие, подробности) {
  if (условие) {
    пройдено += 1;
    console.log(`  ✓ ${имя}${подробности ? ` — ${подробности}` : ''}`);
    return;
  }
  провалено += 1;
  console.log(`  ✕ ${имя}${подробности ? ` — ${подробности}` : ''}`);
}

function ждём(имя, роботс, путь, разрешено, пометки = {}) {
  const правила = разобрать(роботс, 'watcher');
  const итог = проверить(правила.правила, путь);
  проверка(имя, итог.разрешено === разрешено, `путь ${путь}, получено ${итог.разрешено ? 'разрешено' : `закрыто «${итог.шаблон}»`}`);
  if (пометки.нестандартное !== undefined) {
    проверка(`${имя}: пометка о нестандартном правиле`, итог.нестандартное === пометки.нестандартное, String(итог.нестандартное));
  }
}

console.log('приоритет правил');
{
  const р = 'User-agent: *\nDisallow: /a\nAllow: /a/b\n';
  ждём('длинное Allow перекрывает короткое Disallow', р, '/a/b/c', true);
  ждём('под коротким Disallow закрыто', р, '/a/c', false);
  ждём('равные правила — побеждает Allow', 'User-agent: *\nDisallow: /a\nAllow: /a\n', '/a', true);
  ждём('не упомянутый путь разрешён', р, '/b', true);
}

console.log('\nшаблоны');
{
  ждём('* в конце: закрывает префикс', 'User-agent: *\nDisallow: /private*\n', '/private/x', false);
  ждём('$ закрывает конец пути', 'User-agent: *\nDisallow: /*.gif$\n', '/x.gif', false);
  ждём('$ не закрывает параметры', 'User-agent: *\nDisallow: /*.gif$\n', '/x.gif?v=1', true);
  ждём('* в начале и параметр', 'User-agent: *\nDisallow: /*?tab=\n', '/ventures_list?tab=inno_object&page=2', false);
  ждём('* в начале не трогает чистый адрес', 'User-agent: *\nDisallow: /*?tab=\n', '/ventures_list/', true);
}

console.log('\nнестандартный шаблон (без ведущего «/»)');
{
  const р = 'User-agent: *\nDisallow: *?tab=\n';
  ждём('применяем, хотя RFC требует ведущий «/»', р, '/ventures_list?tab=inno_object', false, { нестандартное: true });
  ждём('чистый адрес не задет', р, '/ventures_list/', true);
}

console.log('\nгруппы агентов');
{
  const р = [
    'User-agent: *',
    'Disallow: /',
    '',
    'User-agent: watcher',
    'Disallow: /secret',
    'Crawl-delay: 3',
  ].join('\n');
  ждём('наша группа перекрывает общую', р, '/page', true);
  ждём('наше правило работает', р, '/secret/x', false);
  const разобранные = разобрать(р, 'watcher');
  проверка('Crawl-delay прочитан', разобранные.crawlDelay === 3, String(разобранные.crawlDelay));
}

console.log('\nпустые правила');
{
  ждём('пустой Disallow разрешает всё', 'User-agent: *\nDisallow:\n', '/anything', true);
  ждём('файла нет — всё разрешено', '', '/anything', true);
}

console.log(`\nитог: пройдено ${пройдено}, провалено ${провалено}`);
process.exit(провалено ? 1 : 0);
