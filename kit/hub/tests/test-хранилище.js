// Проверка хранилища: один файл на запись, повтор не дублирует, index.jsonl, хэш, имена.
// Запуск: node tests/test-хранилище.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const корень = fs.mkdtempSync(path.join(os.tmpdir(), 'watcher-хранилище-'));
process.env.HUB_ROOT = корень;
const х = require('../src/archive/хранилище');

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

const запись = {
  проект: 'проект-1',
  источник: 'источник-1',
  sourceType: 'html',
  locator: 'https://example.org/list/',
  recordId: '/park/4ac390caa98b42b590a8fa40201e0cc9',
  url: 'https://example.org/park/4ac390caa98b42b590a8fa40201e0cc9',
  title: 'Имя',
  text: 'Описание',
  publishedAt: null,
  fields: { тип: 'фонд' },
};

console.log('запись и повтор');
{
  const первый = х.записать(запись);
  const второй = х.записать(запись);
  проверка('первый раз запись создана', первый.создано === true);
  проверка('повтор не создаёт второй файл', второй.создано === false, path.basename(второй.файл));

  const папка = х.каталог('проект-1', 'источник-1');
  const файлы = fs.readdirSync(папка).filter((и) => и.endsWith('.json'));
  проверка('в каталоге один файл записи', файлы.length === 1, файлы.join(','));
  проверка('имя файла обезопасено', файлы[0] === 'park_4ac390caa98b42b590a8fa40201e0cc9.json', файлы[0]);

  const строки = fs.readFileSync(path.join(папка, 'index.jsonl'), 'utf8').trim().split('\n');
  проверка('в index.jsonl одна строка', строки.length === 1, String(строки.length));
  const строка = JSON.parse(строки[0]);
  проверка('в строке индекса есть файл и дата', Boolean(строка.file && строка.fetchedAt));

  const наДиске = JSON.parse(fs.readFileSync(первый.файл, 'utf8'));
  проверка('поля записи на месте', наДиске.recordId === запись.recordId && наДиске.source === 'источник-1');
  проверка('хэш посчитан', /^sha256:[0-9a-f]{16}$/.test(наДиске.hash), наДиске.hash);
}

console.log('\nхэш');
{
  const один = х.хэш({ title: 'a', text: 'b', fields: { x: 1, y: 2 } });
  const другой = х.хэш({ fields: { y: 2, x: 1 }, text: 'b', title: 'a' });
  проверка('порядок ключей не влияет', один === другой, один);
  проверка('изменение текста меняет хэш', один !== х.хэш({ title: 'a', text: 'c', fields: { x: 1, y: 2 } }));
}

console.log('\nвыборки');
{
  х.записать({ ...запись, recordId: 'tg-15', sourceType: 'telegram', title: 'второй' });
  const известные = х.известные('проект-1', 'источник-1');
  проверка('известные содержит оба идентификатора', известные.size === 2 && известные.has('tg-15'), [...известные].join(','));
  проверка('счёт совпадает', х.счёт('проект-1', 'источник-1') === 2);
  проверка('пустой источник даёт ноль', х.счёт('проект-1', 'нет-такого') === 0);

  const пересобрано = х.пересобратьИндекс('проект-1', 'источник-1');
  проверка('индекс пересобирается по каталогу', пересобрано === 2, String(пересобрано));
  const строки = fs.readFileSync(path.join(х.каталог('проект-1', 'источник-1'), 'index.jsonl'), 'utf8').trim().split('\n');
  проверка('после пересборки две строки', строки.length === 2);

  const последняя = х.последняя('проект-1', 'источник-1');
  проверка('последняя запись возвращается', Boolean(последняя && последняя.fetchedAt));
}

console.log('\nдокументы первоисточника');
{
  const документы = [{
    docId: '0123456789abcdef',
    hubUri: 'hub://первоисточники/0123456789abcdef',
    url: 'https://example.org/report.pdf',
    kind: 'linked-pdf',
    sha256Pdf: 'a'.repeat(64),
    sha256Txt: 'b'.repeat(64),
    status: 'ok',
    pages: 2,
  }];
  const итог = х.записать({ ...запись, recordId: 'doc-1', documents: документы });
  const наДиске = JSON.parse(fs.readFileSync(итог.файл, 'utf8'));
  проверка('documents сохраняются в записи', Array.isArray(наДиске.documents)
    && наДиске.documents.length === 1 && наДиске.documents[0].docId === '0123456789abcdef');
  const строки = fs.readFileSync(path.join(х.каталог('проект-1', 'источник-1'), 'index.jsonl'), 'utf8').trim().split('\n');
  const строка = JSON.parse(строки[строки.length - 1]);
  проверка('index.jsonl знает число документов', строка.documents === 1, String(строка.documents));
}

fs.rmSync(корень, { recursive: true, force: true });
console.log(`\nитог: пройдено ${пройдено}, провалено ${провалено}`);
process.exit(провалено ? 1 : 0);
