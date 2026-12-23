// Проверка первоисточников: валидный PDF → TXT/манифест/проекция, дедупликация
// по sha256 и captures[], пустой/скан → no-text/«нужен OCR», ошибки извлечения,
// определение вида по URL, очередь ссылок и скачивание прилинкованного PDF.
// Запуск: node kit/tests/test-первоисточник.js
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const п = require('../src/archive/первоисточники');
const инструмент = require('../tools/первоисточник');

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

function экранироватьPdf(текст) {
  return String(текст).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

/** Минимальный корректный PDF с текстовыми страницами (ASCII) для офлайн-тестов. */
function создатьPdf(страницыТекста = ['']) {
  const страницы = Array.isArray(страницыТекста) ? страницыТекста : [страницыТекста];
  const объекта = [];
  const дети = [];
  объекта[0] = '<< /Type /Catalog /Pages 2 0 R >>';
  объекта[2] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  страницы.forEach((текст, индекс) => {
    const idСтраницы = 4 + индекс * 2;
    const idСодержимого = 5 + индекс * 2;
    дети.push(`${idСтраницы} 0 R`);
    объекта[idСтраницы - 1] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] /Resources << /Font << /F1 3 0 R >> >> /Contents ${idСодержимого} 0 R >>`;
    const поток = текст ? `BT /F1 12 Tf 20 250 Td (${экранироватьPdf(текст)}) Tj ET\n` : '';
    объекта[idСодержимого - 1] = `<< /Length ${Buffer.byteLength(поток, 'latin1')} >>\nstream\n${поток}endstream`;
  });
  объекта[1] = `<< /Type /Pages /Kids [${дети.join(' ')}] /Count ${страницы.length} >>`;
  let тело = '%PDF-1.4\n';
  const смещения = [0];
  for (let i = 0; i < объекта.length; i += 1) {
    смещения.push(Buffer.byteLength(тело, 'latin1'));
    тело += `${i + 1} 0 obj\n${объекта[i]}\nendobj\n`;
  }
  const смещениеXref = Buffer.byteLength(тело, 'latin1');
  тело += `xref\n0 ${объекта.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= объекта.length; i += 1) {
    тело += `${String(смещения[i]).padStart(10, '0')} 00000 n \n`;
  }
  тело += `trailer\n<< /Size ${объекта.length + 1} /Root 1 0 R >>\nstartxref\n${смещениеXref}\n%%EOF\n`;
  return Buffer.from(тело, 'latin1');
}

function новыйКорень() {
  const корень = fs.mkdtempSync(path.join(os.tmpdir(), 'watcher-первоисточник-'));
  return { корень, архив: path.join(корень, 'хранилище', 'первоисточники') };
}

function прочитатьJson(файл) {
  return JSON.parse(fs.readFileSync(файл, 'utf8'));
}

function строкиИндекса(файл) {
  if (!fs.existsSync(файл)) return [];
  return fs.readFileSync(файл, 'utf8').trim().split('\n').filter(Boolean).map((с) => JSON.parse(с));
}

(async () => {
  console.log('извлечение текста из PDF');
  {
    const временная = fs.mkdtempSync(path.join(os.tmpdir(), 'watcher-pdf-тест-'));
    try {
      const файл = path.join(временная, 'текст.pdf');
      fs.writeFileSync(файл, создатьPdf([
        'First test paragraph of the primary source: enough text to verify extraction from PDF.',
        'Second page has enough English text to pass the per-page character threshold easily.',
      ]));
      const извлечено = п.извлечьТекстPdf(файл);
      проверка('экстрактор вернул метод (PyMuPDF или pdftotext)', ['pymupdf', 'pdftotext'].includes(извлечено.method), извлечено.method);
      проверка('страниц две', извлечено.pages === 2 && извлечено.pageTexts.length === 2, `${извлечено.pages}/${извлечено.pageTexts.length}`);
      проверка('текст первой страницы извлечён', /First test paragraph/.test(извлечено.pageTexts[0]));
      проверка('текст второй страницы извлечён', /enough English text/.test(извлечено.pageTexts[1]));
      const собранный = п.собратьТекстИзСтраниц(извлечено);
      проверка('TXT в статусе ok', собранный.status === 'ok');
      проверка('разделители страниц на месте', собранный.text.includes('=== стр. 1 ===') && собранный.text.includes('=== стр. 2 ==='));
      проверка('sha256 TXT из 64 hex', /^[0-9a-f]{64}$/.test(собранный.meta.sha256));
    } finally {
      fs.rmSync(временная, { recursive: true, force: true });
    }
  }

  console.log('\nсохранение PDF, проекция и дедупликация');
  {
    const { корень, архив } = новыйКорень();
    try {
      const pdf = создатьPdf('Primary source text for deduplication and projection test. This line is long enough to pass the threshold.');
      const сЛожнымСчётчиком = Buffer.concat([pdf, Buffer.from('\n/Count 12\n', 'latin1')]);
      проверка('число страниц: /Count не подменяет листья Page',
        п.числоPdfСтраниц(сЛожнымСчётчиком) === 1, String(п.числоPdfСтраниц(сЛожнымСчётчиком)));
      const первый = п.сохранитьPdf({
        буфер: pdf,
        url: 'https://example.org/source/one',
        finalUrl: 'https://example.org/source/one',
        title: 'Первый документ',
        kind: 'linked-pdf',
        проект: 'project-1',
        источник: 'source-1',
        запись: 'rec-1',
        корень,
        архив,
        now: '2026-12-20T00:00:00.000Z',
      });
      проверка('первый PDF сохранён', первый.ok && первый.status === 'ok' && первый.createdPdf === true);
      проверка('docId — 16 hex от sha256 PDF', /^[0-9a-f]{16}$/.test(первый.docId) && первый.docId === первый.sha256Pdf.slice(0, 16));
      проверка('PDF лежит в архиве', fs.existsSync(первый.pdfFile) && fs.readFileSync(первый.pdfFile).equals(pdf));
      const манифест = прочитатьJson(первый.manifestFile);
      проверка('манифест содержит docId, captures, pdf, text, status', манифест.docId === первый.docId
        && Array.isArray(манифест.captures) && манифест.captures.length === 1
        && манифест.pdf.sha256 === первый.sha256Pdf && манифест.pdf.pages === 1
        && манифест.text.sha256 === первый.sha256Txt && манифест.status === 'ok');
      проверка('захват записал проект, источник, запись, URL, kind', манифест.captures[0].project === 'project-1'
        && манифест.captures[0].source === 'source-1'
        && манифест.captures[0].recordId === 'rec-1'
        && манифест.captures[0].url === 'https://example.org/source/one'
        && манифест.captures[0].kind === 'linked-pdf');
      проверка('TXT в проекте создан и содержит текст', fs.existsSync(первый.txtFile) && fs.readFileSync(первый.txtFile, 'utf8').includes('Primary source text'));
      const указатель = прочитатьJson(первый.pointerFile);
      проверка('указатель проекта ссылается на hub:// и sha256', указатель.hubUri === `hub://первоисточники/${первый.docId}`
        && указатель.sha256Pdf === первый.sha256Pdf && указатель.sha256Txt === первый.sha256Txt
        && указатель.status === 'ok' && указатель.ocrNeeded === false && указатель.txtFile === `${первый.docId}.txt`);
      проверка('индекс архива содержит одну строку', строкиИндекса(path.join(архив, 'index.jsonl')).length === 1);
      const папкаПроекта = path.dirname(первый.txtFile);
      проверка('индекс проекта содержит одну строку', строкиИндекса(path.join(папкаПроекта, 'index.jsonl')).length === 1);

      const второй = п.сохранитьPdf({
        буфер: pdf,
        url: 'https://mirror.example.org/same.pdf',
        title: 'Тот же документ',
        kind: 'linked-pdf',
        проект: 'project-2',
        источник: 'source-2',
        корень,
        архив,
        now: '2026-12-20T01:00:00.000Z',
      });
      проверка('дубль PDF не создаёт второй файл', второй.createdPdf === false && второй.docId === первый.docId);
      проверка('дубль добавляет capture', второй.addedCapture === true);
      const манифест2 = прочитатьJson(второй.manifestFile);
      проверка('в captures два проекта', манифест2.captures.length === 2
        && манифест2.captures.some((з) => з.project === 'project-2' && з.source === 'source-2'));
      проверка('в архиве один PDF и один манифест', fs.readdirSync(архив).filter((и) => и.endsWith('.pdf')).length === 1
        && fs.readdirSync(архив).filter((и) => /^[0-9a-f]{16}\.json$/.test(и)).length === 1);
      проверка('второй проект получил TXT с тем же sha256', fs.existsSync(второй.txtFile)
        && п.хэшБуфера(fs.readFileSync(второй.txtFile)) === первый.sha256Txt);
      проверка('в индексе архива всё ещё одна строка', строкиИндекса(path.join(архив, 'index.jsonl')).length === 1);

      const повтор = п.сохранитьPdf({
        буфер: pdf,
        url: 'https://mirror.example.org/same.pdf',
        kind: 'linked-pdf',
        проект: 'project-2',
        источник: 'source-2',
        корень,
        архив,
        now: '2026-12-20T02:00:00.000Z',
      });
      проверка('повтор того же захвата не дублирует captures', повтор.addedCapture === false
        && прочитатьJson(повтор.manifestFile).captures.length === 2);

      fs.writeFileSync(первый.txtFile, 'подменённый текст', 'utf8');
      const восстановлен = п.сохранитьPdf({
        буфер: pdf,
        url: 'https://example.org/source/one',
        kind: 'linked-pdf',
        проект: 'project-1',
        источник: 'source-1',
        корень,
        архив,
        now: '2026-12-20T03:00:00.000Z',
      });
      проверка('испорченный TXT перегенерирован из PDF по хэшу', п.хэшБуфера(fs.readFileSync(восстановлен.txtFile)) === первый.sha256Txt
        && fs.readFileSync(восстановлен.txtFile, 'utf8').includes('Primary source text'));

      fs.writeFileSync(первый.pdfFile, создатьPdf('Другой PDF на месте архива.'));
      let поймана = false;
      try {
        п.сохранитьPdf({
          буфер: pdf,
          url: 'https://example.org/source/one',
          kind: 'linked-pdf',
          проект: 'project-1',
          источник: 'source-1',
          корень,
          архив,
        });
      } catch (ошибка) {
        поймана = /повреждён|не совпадает/.test(ошибка.message);
      }
      проверка('испорченный PDF в архиве обнаруживается', поймана);
    } finally {
      fs.rmSync(корень, { recursive: true, force: true });
    }
  }

  console.log('\nневалидный PDF, скан/пустой текст, ошибка извлечения');
  {
    const { корень, архив } = новыйКорень();
    try {
      let отклонён = false;
      try {
        п.сохранитьPdf({
          буфер: Buffer.from('это не PDF'),
          url: 'https://example.org/not-pdf',
          kind: 'linked-pdf',
          проект: 'project-1',
          источник: 'source-1',
          корень,
          архив,
        });
      } catch (ошибка) {
        отклонён = /%PDF-/.test(ошибка.message);
      }
      проверка('файл без %PDF- отклонён', отклонён);
      проверка('после отказа архив не содержит PDF', !fs.existsSync(архив)
        || fs.readdirSync(архив).filter((и) => и.endsWith('.pdf')).length === 0);

      const пустой = п.сохранитьPdf({
        буфер: создатьPdf(['']),
        url: 'https://example.org/scan.pdf',
        title: 'Скан',
        kind: 'linked-pdf',
        проект: 'project-1',
        источник: 'source-1',
        корень,
        архив,
        now: '2026-12-20T00:00:00.000Z',
      });
      проверка('пустой PDF получает статус no-text', пустой.status === 'no-text' && пустой.ok === true && пустой.ocrNeeded === true);
      проверка('TXT для скана не создан', пустой.txtFile === null && !fs.existsSync(path.join(корень, 'проекты', 'project-1', 'стор', 'source-1', 'первоисточники', `${пустой.docId}.txt`)));
      const указатель = прочитатьJson(пустой.pointerFile);
      проверка('указатель скана помечен «нужен OCR»', указатель.status === 'no-text' && указатель.ocrNeeded === true
        && указатель.textStatus === 'нужен OCR' && указатель.sha256Txt === null && указатель.txtFile === null);
      const манифест = прочитатьJson(пустой.manifestFile);
      проверка('манифест скана: no-text, причина про OCR, sha256 TXT null', манифест.status === 'no-text'
        && /нужен OCR/i.test(манифест.reason) && манифест.text.sha256 === null);
      проверка('PDF скана остаётся в архиве', fs.existsSync(пустой.pdfFile));
      const строкаИндекса = строкиИндекса(path.join(архив, 'index.jsonl')).find((с) => с.docId === пустой.docId);
      проверка('в индексе архива скан отмечен no-text и без sha256 TXT', Boolean(строкаИндекса
        && строкаИндекса.status === 'no-text' && строкаИндекса.sha256Txt === null));

      const сбой = п.сохранитьPdf({
        буфер: создатьPdf('Текст, но экстрактор упал.'),
        url: 'https://example.org/error',
        kind: 'page-pdf',
        проект: 'project-1',
        источник: 'source-1',
        корень,
        архив,
        извлечьТекст: () => { throw new Error('экстрактор недоступен'); },
      });
      проверка('ошибка экстрактора даёт status failed, не пустой TXT', сбой.ok === false && сбой.status === 'failed'
        && сбой.txtFile === null && !fs.existsSync(path.join(корень, 'проекты', 'project-1', 'стор', 'source-1', 'первоисточники', `${сбой.docId}.txt`)));
      проверка('причина ошибки извлечения записана в манифест', /экстрактор недоступен/.test(прочитатьJson(сбой.manifestFile).reason || ''));
    } finally {
      fs.rmSync(корень, { recursive: true, force: true });
    }
  }

  console.log('\nвид по URL, очередь ссылок и скачивание PDF');
  {
    проверка('URL .pdf?query → документ', п.определитьВид('https://example.org/files/report.PDF?dl=1', 'авто') === 'документ');
    проверка('обычная страница → страница', п.определитьВид('https://example.org/news/item', 'авто') === 'страница');
    проверка('явный вид имеет приоритет', п.определитьВид('https://example.org/a.pdf', 'страница') === 'страница');
    let толькоHttps = false;
    try { п.определитьВид('http://example.org/a.pdf'); } catch (ошибка) { толькоHttps = /только https/.test(ошибка.message); }
    проверка('http отклоняется', толькоHttps);
    let видПроверен = false;
    try { п.определитьВид('https://example.org/a', 'бред'); } catch (ошибка) { видПроверен = /вид должен/.test(ошибка.message); }
    проверка('неизвестный --вид отклоняется', видПроверен);

    const временная = fs.mkdtempSync(path.join(os.tmpdir(), 'watcher-очередь-'));
    try {
      const jsonl = path.join(временная, 'источники.jsonl');
      fs.writeFileSync(jsonl, [
        JSON.stringify({ url: 'https://example.org/one', resolved: true }),
        JSON.stringify({ url: 'https://example.org/two.pdf', resolved: true }),
        JSON.stringify({ url: 'https://www.google.com/goto?url=x', resolved: false, google: true }),
        JSON.stringify({ url: 'https://example.org/one', resolved: true }),
        JSON.stringify({ url: 'http://example.org/insecure', resolved: true }),
        'https://example.org/three',
      ].join('\n'), 'utf8');
      const изJsonl = инструмент.собратьUrlsИзФайла(jsonl);
      проверка('JSONL: только уникальные разрешённые https', JSON.stringify(изJsonl) === JSON.stringify([
        'https://example.org/one', 'https://example.org/two.pdf', 'https://example.org/three',
      ]), изJsonl.join(', '));
      const md = path.join(временная, 'links.md');
      fs.writeFileSync(md, 'Смотри [1](https://example.org/doc.pdf) и https://example.org/doc.pdf, а также http://no.example.\n', 'utf8');
      проверка('Markdown: ссылки извлечены и дедуплицированы', JSON.stringify(инструмент.собратьUrlsИзФайла(md)) === JSON.stringify(['https://example.org/doc.pdf']));
      const разбор = path.join(временная, 'разбор-ответа.json');
      fs.writeFileSync(разбор, JSON.stringify({
        claims: [{ id: 'C-01', quote: 'проверяемое утверждение' }],
        links: [
          { url: 'https://example.org/selected', decision: 'selected', claimIds: ['C-01'] },
          { url: 'https://example.org/reserve', decision: 'reserve', claimIds: ['C-01'] },
          { url: 'https://example.org/rejected', decision: 'rejected' },
          { url: 'https://example.org/unfilled', decision: '' },
        ],
      }), 'utf8');
      const изРазбора = инструмент.собратьUrlsИзФайла(разбор);
      проверка('JSON разбора: качаются только selected, reserve/rejected/пустые — нет',
        JSON.stringify(изРазбора) === JSON.stringify(['https://example.org/selected']), изРазбора.join(', '));
      проверка('папка: берётся источники.jsonl', JSON.stringify(инструмент.собратьUrlsИзФайла(временная)) === JSON.stringify([
        'https://example.org/one', 'https://example.org/two.pdf', 'https://example.org/three',
      ]));
    } finally {
      fs.rmSync(временная, { recursive: true, force: true });
    }

    const pdf = создатьPdf('PDF для проверки скачивания по HTTPS.');
    const вызвали = [];
    const скачанный = await п.скачатьPdf('https://example.org/doc.pdf', {
      доступ: async () => ({ разрешено: true }),
      получитьБуфер: async (url, опции) => {
        вызвали.push({ url, опции });
        return { буфер: pdf, тип: 'application/pdf', url, статус: 200 };
      },
    });
    проверка('скачивание возвращает буфер и finalUrl', скачанный.буфер.equals(pdf) && скачанный.finalUrl === 'https://example.org/doc.pdf');
    проверка('в запрос передан лимит байт', Number(вызвали[0]?.опции?.максимумБайт) > 0);

    let запрет = null;
    let неСкачивали = true;
    try {
      await п.скачатьPdf('https://example.org/secret.pdf', {
        доступ: async () => ({ разрешено: false, шаблон: '/secret' }),
        получитьБуфер: async () => { неСкачивали = false; return { буфер: pdf, тип: 'application/pdf' }; },
      });
    } catch (ошибка) { запрет = ошибка; }
    проверка('запрет robots → blocked без скачивания', запрет?.код === 'blocked' && неСкачивали);

    let неPdf = null;
    try {
      await п.скачатьPdf('https://example.org/page', {
        получитьБуфер: async () => ({ буфер: Buffer.from('<html>нет</html>'), тип: 'text/html' }),
      });
    } catch (ошибка) { неPdf = ошибка; }
    проверка('HTML вместо PDF отклонён', Boolean(неPdf && /%PDF-|а не PDF/.test(неPdf.message)));

    let чужойТип = null;
    try {
      await п.скачатьPdf('https://example.org/weird', {
        получитьБуфер: async () => ({ буфер: pdf, тип: 'application/zip' }),
      });
    } catch (ошибка) { чужойТип = ошибка; }
    проверка('неожиданный content-type отклонён даже с %PDF-', Boolean(чужойТип && /content-type/.test(чужойТип.message)));

    let неHttps = null;
    try {
      await п.скачатьPdf('http://example.org/doc.pdf', { получитьБуфер: async () => ({ буфер: pdf }) });
    } catch (ошибка) { неHttps = ошибка; }
    проверка('скачивание только https', Boolean(неHttps && /только https/.test(неHttps.message)));
  }

  console.log('\nссылки из записи и блок archives в заявке');
  {
    const запись = {
      url: 'https://example.org/card/1',
      title: 'Карточка',
      text: 'Отчёт: /files/report.pdf и https://cdn.example.org/other.pdf?dl=1; не pdf.',
      fields: { вложение: { ссылка: 'https://example.org/doc.PDF' }, заметка: 'https://example.org/page' },
    };
    const archives = { documents: { linkPattern: '\\.pdf(?:[?#]|$)', maxFiles: 2, maxBytes: 1024 * 1024 } };
    const ссылки = п.ссылкиИзЗаписи(запись, archives, 'https://example.org/list/');
    проверка('ссылки на PDF извлечены из текста/полей, относительные разрешены, лимит соблюдён',
      ссылки.length === 2 && ссылки[0] === 'https://example.org/files/report.pdf'
      && ссылки[1] === 'https://cdn.example.org/other.pdf?dl=1', ссылки.join(', '));
    проверка('без блока documents ссылок нет', п.ссылкиИзЗаписи(запись, { pagePdf: true }, 'https://example.org/').length === 0);

    const заявки = require('../src/library/заявки');
    const основа = {
      project: 'test-project',
      version: 2,
      sources: [{
        name: 'archive-source', type: 'page', locator: 'https://example.org/page',
        priority: 'normal', mode: 'новое', extract: { fields: { title: '<h1>([^<]+)</h1>' } },
        archives: { pagePdf: true, documents: { linkPattern: '\\.pdf$', maxFiles: 3, maxBytes: 1048576 } },
      }],
    };
    проверка('годная заявка с archives проходит проверку', заявки.проверить(основа).length === 0);
    const норм = заявки.нормализовать(основа);
    проверка('archives сохраняются при нормализации', норм.sources[0].archives.pagePdf === true
      && норм.sources[0].archives.documents.maxFiles === 3
      && норм.sources[0].archives.documents.linkPattern === '\\.pdf$');
    const битая = JSON.parse(JSON.stringify(основа));
    битая.sources[0].archives = { pagePdf: 'да', documents: { linkPattern: '(', maxFiles: 0, maxBytes: 1 } };
    const причины = заявки.проверить(битая);
    проверка('ошибки archives называются в проверке заявки', причины.some((п_) => /archives\.pagePdf/.test(п_))
      && причины.some((п_) => /archives\.documents\.linkPattern/.test(п_))
      && причины.some((п_) => /archives\.documents\.maxFiles/.test(п_)));
    проверка('без archives нормализация не добавляет лишнее поле',
      !Object.prototype.hasOwnProperty.call(заявки.нормализовать({
        ...основа, sources: [{ ...основа.sources[0], archives: undefined }],
      }).sources[0], 'archives'));
  }

  console.log('\nCLI --справка и --сухо');
  {
    const скрипт = path.join(__dirname, '..', 'tools', 'первоисточник.js');
    const справка = spawnSync(process.execPath, [скрипт, '--справка'], { encoding: 'utf8' });
    проверка('справка печатается с кодом 0', справка.status === 0 && /первоисточник/.test(справка.stdout));
    const сухо = spawnSync(process.execPath, [скрипт, '--сухо', 'https://example.org/a.pdf', 'https://example.org/page'], { encoding: 'utf8' });
    проверка('--сухо показывает авто-вид без сети', сухо.status === 0
      && /linked-pdf/.test(сухо.stdout) && /page-pdf/.test(сухо.stdout));
    let аргументыОшибка = false;
    try { инструмент.аргументы(['--проект', 'p', '--источник', 's', '--вид', 'бред']); } catch (ошибка) { аргументыОшибка = /--вид/.test(ошибка.message); }
    проверка('неверный --вид в CLI отклоняется', аргументыОшибка);
  }

  console.log(`\nитог: пройдено ${пройдено}, провалено ${провалено}`);
  process.exit(провалено ? 1 : 0);
})();
