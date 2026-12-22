// Проверка коллекторов сайтов на настоящих фикстурах из разведки 2026-11-24.
// Сеть не нужна: загрузчик подменяется, адреса разводятся по хосту и пути.
// Запуск: node tests/test-коллекторы.js
const fs = require('node:fs');
const path = require('node:path');

const веб = require('../src/коллекторы/веб');

const читать = (имя) => fs.readFileSync(path.join(__dirname, 'fixtures', имя), 'utf8');
const файлы = {
  ventureguide: читать('ventureguide.json'),
  imoscow: читать('imoscow-listing.html'),
  imoscowCard: читать('imoscow-card.html'),
  topinvest: читать('topinvestrussia-listing.html'),
  topinvestCard: читать('topinvestrussia-card.html'),
  unicorn: читать('unicorn-listing.html'),
  feed: читать('pe-feed.xml'),
  article: читать('pe-article.html'),
  sitemap: читать('sitemap.xml'),
};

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

function загрузчик(журнал) {
  return async (адрес) => {
    if (журнал) журнал.push(адрес);
    if (адрес.includes('ventureguide')) return { статус: 200, тело: файлы.ventureguide };
    if (адрес.includes('/park/')) return { статус: 200, тело: файлы.imoscowCard };
    if (адрес.includes('sitemap.xml')) return { статус: 200, тело: файлы.sitemap };
    if (адрес.includes('topinvestrussia.ru/funds/')) {
      const карточка = /\/funds\/[^/]+\/?$/.test(new URL(адрес).pathname) && !/\/funds\/?$/.test(new URL(адрес).pathname);
      return { статус: 200, тело: карточка ? файлы.topinvestCard : файлы.topinvest };
    }
    if (адрес.includes('unicornbase.ru')) return { статус: 200, тело: файлы.unicorn };
    if (адрес.includes('/feed')) return { статус: 200, тело: файлы.feed };
    if (адрес.includes('blog.privateequitylist.com')) return { статус: 200, тело: файлы.article };
    throw new Error(`неожиданный адрес в тесте: ${адрес}`);
  };
}

const пределы = { страниц: 3, записей: 50 };
const пусто = () => new Set();

(async () => {

console.log('список из JSON (ventureguide)');
{
  const источник = {
    name: 'ventureguide-deals', type: 'json', locator: 'https://ventureguide.i.moscow/startups/ajax/',
    request: { headers: { 'X-Requested-With': 'XMLHttpRequest' }, pageParam: 'page', firstPage: 0 },
    items: 'startups',
    extract: {
      item: '/startups/(\\d+)/',
      itemField: 'name',
      fields: { title: 'name', text: 'description', round: 'round', volume: 'volume' },
      stripHtml: ['name'],
    },
  };
  const журнал = [];
  const итог = await веб.собрать(источник, { загрузить: загрузчик(журнал), известные: пусто(), пределы });
  проверка('две записи на первой странице', итог.записи.length === 2, String(итог.записи.length));
  проверка('идентификатор взят из ссылки в поле name', /^\d{3,5}$/.test(итог.записи[0].recordId), итог.записи[0].recordId);
  проверка('разметка из названия вырезана', !String(итог.записи[0].title).includes('<'), итог.записи[0].title);
  проверка('обход остановился на первой известной странице', итог.страниц === 2 && журнал.length === 2, `страниц ${итог.страниц}, запросов ${журнал.length}`);
  проверка('поля ответа разложены', итог.записи[0].fields.round !== undefined || итог.записи[0].fields.volume !== undefined);

  const повтор = await веб.собрать(источник, { загрузить: загрузчик([]), известные: new Set(итог.записи.map((з) => з.recordId)), пределы });
  проверка('повторный обход не даёт новых', повтор.записи.length === 0, String(повтор.записи.length));
}

console.log('\nсписок из HTML с обходом карточек (topinvestrussia)');
{
  const источник = {
    name: 'topinvestrussia-funds', type: 'html', locator: 'https://topinvestrussia.ru/funds/',
    pagination: { kind: 'query', param: 'page', firstPage: 1, maxPages: 3 },
    detail: true,
    extract: { item: '<a href="(/funds/[^"]+)" class="card-link-wrapper">', fields: { title: '<h1[^>]*>([\\s\\S]*?)</h1>' } },
  };
  const журнал = [];
  const итог = await веб.собрать(источник, { загрузить: загрузчик(журнал), известные: пусто(), пределы: { страниц: 1, записей: 10 } });
  проверка('карточки найдены по правилу item', итог.записи.length === 2, String(итог.записи.length));
  проверка('название взято со страницы карточки', Boolean(итог.записи[0].title), итог.записи[0].title);
  проверка('адрес карточки абсолютный', /^https:\/\/topinvestrussia\.ru\/funds\//.test(итог.записи[0].url), итог.записи[0].url);
  проверка('запрошены страница списка и карточки', журнал.length === 3, журнал.join(' | '));
}

console.log('\nсписок из HTML по категории (unicornbase)');
{
  const источник = {
    name: 'unicorn-funds', type: 'html', locator: 'https://unicornbase.ru/investors/funds',
    pagination: { kind: 'query', param: 'page', firstPage: 1, maxPages: 3 },
    detail: false,
    extract: { item: '<a href="(/investors/funds/[^"]+)"', fields: {} },
  };
  const итог = await веб.собрать(источник, { загрузить: загрузчик([]), известные: пусто(), пределы: { страниц: 1, записей: 10 } });
  проверка('карточки категории найдены', итог.записи.length === 2, String(итог.записи.length));
  проверка('идентификатор — путь карточки', итог.записи[0].recordId.startsWith('investors_funds_'), итог.записи[0].recordId);
}

console.log('\nпо карте сайта (i.moscow)');
{
  const источник = {
    name: 'i-moscow-ventures', type: 'html', locator: 'https://i.moscow/ventures_list/',
    pagination: { kind: 'sitemap', url: 'https://i.moscow/sitemap.xml', include: '/park/[a-f0-9]{32}$' },
    detail: true,
    extract: { fields: { title: '<h1[^>]*>([^<]+)</h1>' } },
  };
  const п = { загрузить: загрузчик([]), известные: пусто(), пределы };
  const адреса = await веб.адресаИзКарты(источник, п);
  проверка('include отбирает только карточки парка', адреса.length === 3 && адреса.every((а) => /\/park\/[a-f0-9]{32}$/.test(а)), `${адреса.length} адресов`);
  const итог = await веб.собрать(источник, п);
  проверка('по карте создаются записи', итог.записи.length === адреса.length, `${итог.записи.length} из ${адреса.length}`);
  проверка('название взято со страницы карточки', Boolean(итог.записи[0]?.title), String(итог.записи[0]?.title));

  const повтор = await веб.собрать(источник, { ...п, известные: new Set(итог.записи.map((з) => з.recordId)) });
  проверка('известные адреса не тянутся заново', повтор.записи.length === 0, String(повтор.записи.length));
}

console.log('\nлента (blog.privateequitylist.com)');
{
  const источник = { name: 'pe-list-articles', type: 'rss', locator: 'https://blog.privateequitylist.com/feed', extract: { fields: { text: 'description' } } };
  const итог = await веб.собрать(источник, { загрузить: загрузчик([]), известные: пусто(), пределы });
  проверка('записи ленты разобраны', итог.записи.length === 2, String(итог.записи.length));
  проверка('дата публикации приведена к ISO', /^\d{4}-\d{2}-\d{2}T/.test(String(итог.записи[0].publishedAt)), String(итог.записи[0].publishedAt));
  проверка('описание очищено от разметки', !String(итог.записи[0].text || '').includes('<'), String(итог.записи[0].text || '').slice(0, 60));
}

console.log('\nодна страница (статья-карта рынка)');
{
  const источник = {
    name: 'pe-market-map', type: 'page',
    locator: 'https://blog.privateequitylist.com/russia-private-equity-and-venture-capital-pe-vc-market-map/',
    extract: { fields: { title: '<h1[^>]*>([^<]+)</h1>', text: '<article class="post[^"]*"[^>]*>([\\s\\S]*?)</article>' } },
  };
  const п = { загрузить: загрузчик([]), известные: пусто(), пределы };
  const итог = await веб.собрать(источник, п);
  проверка('страница даёт одну запись', итог.записи.length === 1, String(итог.записи.length));
  проверка('название найдено', Boolean(итог.записи[0].title), итог.записи[0].title);
  проверка('текст статьи не пустой', String(итог.записи[0].text || '').length > 500, String(String(итог.записи[0].text || '').length));
  проверка('идентификатор содержит отпечаток содержимого', /^page-.+-[0-9a-f]{8}$/.test(итог.записи[0].recordId), итог.записи[0].recordId);

  const повтор = await веб.собрать(источник, { ...п, известные: new Set([итог.записи[0].recordId]) });
  проверка('та же версия страницы не пишется второй раз', повтор.записи.length === 0);
}

console.log('\nкурсор страниц в режиме «история»');
{
  const источник = {
    name: 'history', type: 'json', mode: 'история', locator: 'https://ventureguide.i.moscow/startups/ajax/',
    request: { pageParam: 'page', firstPage: 0 }, items: 'startups',
    extract: { item: '/startups/(\\d+)/', itemField: 'name', fields: { title: 'name' } },
  };
  const основа = { загрузить: загрузчик([]), известные: пусто(), пределы: { страниц: 1, записей: 50 } };
  const первый = await веб.собрать(источник, { ...основа, сСтраницы: 0 });
  проверка('после первой страницы курсор равен 1', первый.следующаяСтраница === 1 && !первый.завершено, String(первый.следующаяСтраница));
  const второй = await веб.собрать(источник, { ...основа, известные: new Set(первый.записи.map((з) => з.recordId)), сСтраницы: 1 });
  проверка('второй проход идёт со второй страницы, а не застревает на известных', второй.следующаяСтраница === 2, String(второй.следующаяСтраница));
}

console.log('\nтерпимость к битым карточкам');
{
  const карта = '<?xml version="1.0"?><urlset><url><loc>https://example.org/park/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa</loc></url><url><loc>https://example.org/park/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb</loc></url></urlset>';
  const загрузитьБитую = async (адрес) => {
    if (адрес.includes('sitemap.xml')) return { статус: 200, тело: карта };
    if (адрес.endsWith('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')) throw new Error(`HTTP 404: ${адрес}`);
    return { статус: 200, тело: '<h1>Живая карточка</h1>' };
  };
  const источник = {
    name: 'битая', type: 'html', locator: 'https://example.org/list/',
    pagination: { kind: 'sitemap', url: 'https://example.org/sitemap.xml', include: '/park/[a-f0-9]{32}$' },
    detail: true,
    extract: { fields: { title: '<h1[^>]*>([^<]+)</h1>' } },
  };
  const итог = await веб.собрать(источник, { загрузить: загрузитьБитую, известные: пусто(), пределы });
  проверка('битая карточка не валит источник', итог.записи.length === 1, `${итог.записи.length} записей`);
  проверка('пропуск назван с адресом и причиной', итог.пропущено.length === 1 && итог.пропущено[0].url.includes('aaaaaaaa'), JSON.stringify(итог.пропущено[0]).slice(0, 120));
  проверка('живая карточка разобрана', итог.записи[0].title === 'Живая карточка', итог.записи[0].title);
}

console.log(`\nитог: пройдено ${пройдено}, провалено ${провалено}`);
process.exit(провалено ? 1 : 0);

})().catch((ошибка) => {
  console.error(`сбой теста: ${ошибка.message}`);
  process.exit(1);
});
