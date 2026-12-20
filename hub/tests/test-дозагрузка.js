// Проверка дозагрузки Telegram-канала: преобразование сообщений и слияние с выгрузкой.
// Сеть не нужна — на вход идут объекты той же формы, что отдаёт GramJS.
// Запуск: node scripts/tests/test_телеграм-дозагрузка.js
// Код возврата 1, если нарушен хотя бы один инвариант.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const т = require('../tools/дозагрузка-канала.js');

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

const канал = { title: 'Управление командой|Николай Иванов', id: 2670850198 };
const дата = 1794917702;

console.log('разметка');
{
  const простое = т.вСообщение({ id: 400, date: дата, message: 'просто текст' }, канал);
  равно('без разметки текст строкой', простое.text, 'просто текст');
  равно('без разметки text_entities пустой', простое.text_entities, []);
  проверка('автор и канал проставлены', простое.from === канал.title && простое.from_id === 'channel2670850198');
  проверка('дата местная, как в выгрузке', простое.date === '2026-11-17T15:15:02' && простое.date_unixtime === String(дата), простое.date);

  const сРазметкой = т.вСообщение({
    id: 401,
    date: дата,
    message: 'начало жирный конец',
    entities: [{ className: 'MessageEntityBold', offset: 7, length: 6 }],
  }, канал);
  равно('жирный вырезан отдельным узлом', сРазметкой.text, ['начало ', { type: 'bold', text: 'жирный' }, ' конец']);
  равно('text_entities с plain-кусками', сРазметкой.text_entities, [
    { type: 'plain', text: 'начало ' },
    { type: 'bold', text: 'жирный' },
    { type: 'plain', text: ' конец' },
  ]);

  const соСсылкой = т.вСообщение({
    id: 402,
    date: дата,
    message: 'канал и эмодзи ✈️',
    entities: [
      { className: 'MessageEntityTextUrl', offset: 0, length: 5, url: 'https://t.me/ivanov_NS_emotion' },
      { className: 'MessageEntityCustomEmoji', offset: 15, length: 2, documentId: 5368324170671202286n },
    ],
  }, канал);
  равно('ссылка и кастомный эмодзи', соСсылкой.text, [
    { type: 'text_link', text: 'канал', href: 'https://t.me/ivanov_NS_emotion' },
    ' и эмодзи ',
    { type: 'custom_emoji', text: '✈️', document_id: '5368324170671202286' },
  ]);

  const вложенный = т.вСообщение({
    id: 403,
    date: дата,
    message: 'жирный курсив',
    entities: [
      { className: 'MessageEntityBold', offset: 0, length: 13 },
      { className: 'MessageEntityItalic', offset: 7, length: 6 },
    ],
  }, канал);
  проверка('вложенная разметка не теряет текст', JSON.stringify(вложенный.text).includes('курсив'), JSON.stringify(вложенный.text));
}

console.log('вложения');
{
  const фото = т.вложения({
    photo: { sizes: [{ w: 320, h: 200 }, { w: 960, h: 1280 }] },
  });
  проверка('фото — пометка вместо файла', фото.photo === '(File not included. Change data exporting settings to download.)');
  проверка('размеры фото по крупнейшему', фото.width === 960 && фото.height === 1280, `${фото.width}×${фото.height}`);

  const видео = т.вложения({
    document: {
      size: 11345323n,
      mimeType: 'video/mp4',
      thumbs: [{ className: 'PhotoSize' }],
      attributes: [
        { className: 'DocumentAttributeVideo', w: 720, h: 1270, duration: 43 },
        { className: 'DocumentAttributeFilename', fileName: 'ролик.mp4' },
      ],
    },
    media: { duration: 43 },
    video: true,
  });
  проверка('видео размечено как video_file', видео.media_type === 'video_file', видео.media_type);
  проверка('размер файла числом', видео.file_size === 11345323, String(видео.file_size));
  проверка('имя файла сохранено', видео.file_name === 'ролик.mp4');
  проверка('длительность и размеры', видео.duration_seconds === 43 && видео.width === 720 && видео.height === 1270);

  const кружок = т.вложения({ document: { size: 1n, mimeType: 'video/mp4' }, videoNote: true });
  проверка('видеосообщение — video_message', кружок.media_type === 'video_message', кружок.media_type);

  const стикер = т.вложения({ document: { size: 1n }, sticker: true });
  проверка('стикер — sticker', стикер.media_type === 'sticker', стикер.media_type);
}

console.log('реакции и ответы');
{
  const оценки = т.реакции({
    reactions: {
      results: [
        { count: 7, reaction: { className: 'ReactionEmoji', emoticon: '🔥' } },
        { count: 2, reaction: { className: 'ReactionCustomEmoji', documentId: 123n } },
        { count: 0, reaction: { className: 'ReactionEmoji', emoticon: '💩' } },
      ],
    },
  });
  равно('реакции как в выгрузке', оценки, [
    { type: 'emoji', count: 7, emoji: '🔥' },
    { type: 'custom_emoji', count: 2, document_id: '123' },
  ]);

  проверка('без реакций поля нет', т.реакции({}) === null);

  const ответ = т.вСообщение({ id: 404, date: дата, message: 'ответ', replyTo: { replyToMsgId: 373 } }, канал);
  проверка('ответ ссылается на сообщение', ответ.reply_to_message_id === 373);
}

console.log('слияние');
{
  const данные = {
    name: канал.title,
    type: 'public_channel',
    id: канал.id,
    messages: [
      { id: 1, type: 'service', date: '2025-03-22T10:55:01', date_unixtime: '1742630101' },
      { id: 2, type: 'message', date: '2025-03-22T11:06:55', date_unixtime: '1742630815' },
    ],
  };
  const новые = [
    { id: 5, type: 'message', date: '2026-11-20T10:00:00', date_unixtime: '1795000000' },
    { id: 2, type: 'message', date: '2025-03-22T11:06:55', date_unixtime: '1742630815' },
    { id: 3, type: 'message', date: '2026-11-18T10:00:00', date_unixtime: '1794800000' },
  ];
  const добавлено = т.слить(данные, новые);
  проверка('повтор не добавляется', добавлено === 2, `добавлено ${добавлено}`);
  равно('порядок по id', данные.messages.map((m) => m.id), [1, 2, 3, 5]);
  проверка('последний id — максимум, а не длина', т.последнийId(данные) === 5, String(т.последнийId(данные)));
  проверка('повторный прогон ничего не даёт', т.слить(данные, новые) === 0);
}

console.log('запись файла');
{
  const папка = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-дозагрузка-'));
  const файл = path.join(папка, 'result.json');
  const данные = {
    name: канал.title,
    type: 'public_channel',
    id: канал.id,
    messages: [
      { id: 1, type: 'service', date: '2025-03-22T10:55:01', date_unixtime: '1742630101' },
      { id: 2, type: 'message', date: '2025-03-22T11:06:55', date_unixtime: '1742630815', text: 'раз' },
    ],
  };
  fs.writeFileSync(файл, JSON.stringify(данные, null, 1), 'utf8');

  т.слить(данные, [{ id: 3, type: 'message', date: '2026-11-18T10:00:00', date_unixtime: '1794800000', text: 'два' }]);
  const итог = т.записатьВыгрузку(файл, данные);
  const текст = fs.readFileSync(файл, 'utf8');
  проверка('файл без BOM', текст.charCodeAt(0) !== 0xfeff);
  проверка('отступ 1 пробел, как в выгрузке', текст.split('\n')[1].startsWith(' "name"'), JSON.stringify(текст.split('\n')[1]?.slice(0, 12)));
  проверка('резервная копия создана', fs.existsSync(итог.копия));
  равно('перечитанный файл содержит новую запись', JSON.parse(текст).messages.map((m) => m.id), [1, 2, 3]);
  проверка('проверка структуры пропускает файл', т.проверитьВыгрузку(JSON.parse(текст)) === 3);

  const битый = { messages: [{ id: 5 }, { id: 4 }] };
  let поймано = false;
  try {
    т.проверитьВыгрузку(битый);
  } catch {
    поймано = true;
  }
  проверка('нарушенный порядок id не пропускается', поймано);

  const дубль = { messages: [{ id: 1 }, { id: 1 }] };
  поймано = false;
  try {
    т.проверитьВыгрузку(дубль);
  } catch {
    поймано = true;
  }
  проверка('повтор id не пропускается', поймано);

  fs.rmSync(папка, { recursive: true, force: true });
}

console.log('настоящая выгрузка');
{
  const файл = process.env.TG_EXPORT
    ? path.resolve(process.env.TG_EXPORT)
    : path.join(__dirname, '..', '..', 'проекты', 'MAI_documents', 'стор', '_исходники', 'result.json');
  if (!fs.existsSync(файл)) {
    console.log(`  — пропущено: нет файла ${файл} (задайте TG_EXPORT)`);
  } else {
    const данные = JSON.parse(fs.readFileSync(файл, 'utf8'));
    let разобрано = true;
    try {
      т.проверитьВыгрузку(данные);
    } catch (ошибка) {
      разобрано = false;
      console.log(`    ${ошибка.message}`);
    }
    проверка('текущая выгрузка проходит проверку структуры', разобрано);
    проверка('канал тот самый', данные.id === 2670850198, String(данные.id));
    проверка('есть что дозагружать по id', Number(данные.messages[данные.messages.length - 1].id) >= 373, String(данные.messages[данные.messages.length - 1].id));
  }
}

console.log(`\nитог: пройдено ${пройдено}, провалено ${провалено}`);
process.exit(провалено ? 1 : 0);
