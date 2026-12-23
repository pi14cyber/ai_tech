// Проверка приёма заявок: правила версии 2, совместимость с версией 1, слияние реестра.
// Сеть не нужна. Каталог проекта подменяется через HUB_ROOT, реальные данные в workspace/n0001_ai_tech/n0001_workspace/artifacts/hub/ не трогаются.
// Запуск: node tests/test-заявки.js
// Код возврата 1, если нарушен хотя бы один инвариант.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const корень = fs.mkdtempSync(path.join(os.tmpdir(), 'watcher-заявки-'));
process.env.HUB_ROOT = корень;
const заявки = require('../src/library/заявки.js');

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

function равно(имя, факт, ожидание) {
  const фактТекст = JSON.stringify(факт);
  const ожиданиеТекст = JSON.stringify(ожидание);
  проверка(имя, фактТекст === ожиданиеТекст, фактТекст === ожиданиеТекст ? '' : `получено ${фактТекст}, ждали ${ожиданиеТекст}`);
}

function отказ(имя, заявка, кусокПричины) {
  const ошибки = заявки.проверить(заявка);
  проверка(имя, ошибки.some((о) => о.includes(кусокПричины)), ошибки.join('; ') || 'ошибок нет');
}

function годная(имя, заявка) {
  const ошибки = заявки.проверить(заявка);
  проверка(имя, ошибки.length === 0, ошибки.join('; ') || '');
}

const телеграм = { name: 'tg-news', type: 'telegram', locator: 'example_channel', priority: 'high', mode: 'новое' };
const json = {
  name: 'deals', type: 'json', locator: 'https://example.org/ajax/', priority: 'normal', mode: 'новое',
  request: { headers: { 'X-Requested-With': 'XMLHttpRequest' }, pageParam: 'page', firstPage: 0 },
  items: 'startups',
  extract: { item: '/startups/(\\d+)/', itemField: 'name', fields: { title: 'name' }, stripHtml: ['name'] },
};
const rss = { name: 'articles', type: 'rss', locator: 'https://example.org/feed', priority: 'low', mode: 'новое' };
const html = {
  name: 'funds', type: 'html', locator: 'https://example.org/list/', priority: 'normal', mode: 'новое',
  pagination: { kind: 'query', param: 'page', firstPage: 1, maxPages: 3 },
  detail: true,
  extract: { item: '<a href="(/item/[^"]+)">', fields: { title: '<h1[^>]*>([^<]+)</h1>' } },
};
const страница = {
  name: 'market-map', type: 'page', locator: 'https://example.org/article/', priority: 'low', mode: 'новое',
  extract: { fields: { title: '<h1[^>]*>([^<]+)</h1>' } },
};

const заявка2 = (sources, проект = 'test_project') => ({ project: проект, version: 2, comment: 'тест', sources });

console.log('правила версии 2');
{
  годная('все пять типов проходят', заявка2([телеграм, json, rss, html, страница]));
  отказ('неизвестный тип назван в причине', заявка2([{ ...html, type: 'graphql' }]), 'telegram, json, rss, html или page');
  отказ('дубль имени источника', заявка2([html, { ...html, locator: 'https://example.org/other/' }]), 'источник повторяется');
  отказ('имя источника с заглавными буквами', заявка2([{ ...html, name: 'Funds' }]), '.name:');
  отказ('адрес не https', заявка2([{ ...html, locator: 'http://example.org/list/' }]), 'только https');
  отказ('режим вне списка', заявка2([{ ...html, mode: 'всё' }]), 'mode');
  отказ('приоритет вне списка', заявка2([{ ...html, priority: 'urgent' }]), 'priority');
  отказ('источников больше 20', заявка2(Array.from({ length: 21 }, (_, i) => ({ ...html, name: `s${i}` }))), 'не больше 20');
  отказ('версия 3 не поддерживается', { ...заявка2([html]), version: 3 }, 'version');
  отказ('пустой список источников', заявка2([]), 'хотя бы один источник');
}

console.log('правило извлечения');
{
  отказ('регулярка без группы', заявка2([{ ...html, extract: { item: '/item/\\d+' } }]), 'ровно одна группа');
  отказ('регулярка с двумя группами', заявка2([{ ...html, extract: { item: '/item/(\\d+)/(x)' } }]), 'найдено 2');
  отказ('регулярка не компилируется', заявка2([{ ...html, extract: { item: '(/item/(' } }]), 'не компилируется');
  отказ('поле карточки не регулярка', заявка2([{ ...страница, extract: { fields: { title: 42 } } }]), 'строка с регулярным выражением');
  отказ('html без pagination', заявка2([{ ...html, pagination: undefined }]), 'pagination');
  отказ('sitemap без include', заявка2([{ ...html, pagination: { kind: 'sitemap', url: 'https://example.org/sitemap.xml' } }]), 'include');
  отказ('query без имени параметра', заявка2([{ ...html, pagination: { kind: 'query', firstPage: 1 } }]), 'param');
  отказ('json без items', заявка2([{ ...json, items: undefined }]), 'items');
  годная('json с путями вместо регулярок в fields', заявка2([{ ...json, extract: { item: '(\\d+)', fields: { title: 'name', text: 'description' } } }]));
  годная('html с одной страницей без пагинации', заявка2([{ ...html, pagination: { kind: 'none' } }]));
  годная('html с sitemap не требует extract.item', заявка2([{
    ...html,
    pagination: { kind: 'sitemap', url: 'https://i.moscow/sitemap.xml', include: '/park/[a-f0-9]{32}$' },
    extract: {},
  }]));
}

console.log('совместимость с версией 1');
{
  const старый = {
    project: 'old_project', version: 1, mode: 'новое',
    channels: [{ username: 'example_channel', priority: 'high', sinceId: 0, trackDeletions: false, filter: { hashtags: ['#тест'], keywords: [] } }],
  };
  годная('заявка версии 1 по-прежнему годная', старый);
  равно('нормализация версии 1 даёт канал без «@»', заявки.нормализовать(старый).channels[0].username, 'example_channel');
  равно('нормализация версии 2 сохраняет порядок полей типа', заявки.нормализовать(заявка2([json])).sources[0].extract.itemField, 'name');
}

console.log('образец заявки из репозитория');
{
  const образец = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'hub', 'knowledge', 'organization', 'forms', 'пример-заявки.json'), 'utf8'));
  годная('пример-заявки.json проходит проверку', образец);
}

console.log('применение в реестр');
{
  const имя1 = заявки.подать(заявка2([html, страница]));
  проверка('заявка легла в заявки проекта', fs.existsSync(path.join(корень, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'hub', 'проекты', 'test_project', 'заявки', имя1)), имя1);

  const итог = заявки.разобрать();
  равно('принята одна заявка', итог.принято.length, 1);
  равно('в заявке два источника', итог.принято[0].элементов, 2);

  const реестр = заявки.подписки().projects.test_project;
  равно('источники в реестре по алфавиту', реестр.sources.map((и) => и.name), ['funds', 'market-map']);
  равно('поле detail сохранено', реестр.sources.find((и) => и.name === 'funds').detail, true);

  const статус = заявки.статус('test_project');
  равно('status.json знает про источники', статус.sources.length, 2);
  равно('status.json помнит заявку', статус.lastRequest, имя1);

  заявки.подать(заявка2([{ ...html, priority: 'low' }, { ...html, name: 'extra' }]));
  заявки.разобрать();
  const после = заявки.подписки().projects.test_project;
  равно('повтор не дублирует источник', после.sources.filter((и) => и.name === 'funds').length, 1);
  равно('новый источник добавился', после.sources.map((и) => и.name), ['extra', 'funds', 'market-map']);
  равно('приоритет обновлён', после.sources.find((и) => и.name === 'funds').priority, 'low');

  заявки.подать({
    project: 'test_project', version: 1, mode: 'новое',
    channels: [{ username: 'example_channel', priority: 'high', sinceId: 0 }],
  });
  заявки.разобрать();
  const смешанный = заявки.подписки().projects.test_project;
  равно('версия 1 не стёрла источники', смешанный.sources.length, 3);
  равно('версия 1 записала канал', смешанный.channels.map((к) => к.username), ['example_channel']);

  const битая = { ...заявка2([{ ...html, extract: { item: 'без группы' } }]), project: 'bad_project' };
  let поймано = '';
  try {
    заявки.подать(битая);
  } catch (ошибка) {
    поймано = ошибка.message;
  }
  проверка('подача отклоняет битую заявку', поймано.includes('ровно одна группа'), поймано);
  const очередьБитой = path.join(корень, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'hub', 'проекты', 'bad_project', 'заявки');
  const вОчереди = fs.existsSync(очередьБитой)
    ? fs.readdirSync(очередьБитой).filter((и) => и.startsWith('bad_project-'))
    : [];
  равно('битая заявка не попала в очередь', вОчереди.length, 0);
}

fs.rmSync(корень, { recursive: true, force: true });

console.log(`\nитог: пройдено ${пройдено}, провалено ${провалено}`);
process.exit(провалено ? 1 : 0);
