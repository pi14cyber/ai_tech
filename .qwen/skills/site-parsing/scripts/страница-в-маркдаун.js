'use strict';

/**
 * Одна страница в Markdown на диск: заголовки, ссылки, картинки, списки.
 * Берётся <main> или <article>, если они есть, — это и есть «только содержимое»:
 * меню, подвал и рекламные блоки в файл не попадают.
 * Ходит через src/collectors/сеть.js: robots, пауза на хост, часовой бюджет.
 */

const fs = require('node:fs');
const path = require('node:path');
const { получить } = require(path.join(__dirname, '..', '..', '..', '..', 'kit', 'hub', 'src', 'сеть'));

const КОРЕНЬ = path.resolve(__dirname, '..', '..', '..', '..');
const СПРАВКА = `Страница в Markdown.

  node страница-в-маркдаун.js <адрес> [ключи]

  --выход=<файл>   куда положить файл (по умолчанию .qwen\\tmp\\<хост>-<слаг>.md)
  --весь-html      не выбирать <main>/<article>, брать весь <body>`;

function разобратьАргументы(аргументы) {
  const итог = { адрес: null, весь: false };
  for (const аргумент of аргументы) {
    if (!аргумент.startsWith('--')) {
      if (итог.адрес) throw new Error(`лишний аргумент: ${аргумент}`);
      итог.адрес = аргумент;
    } else if (аргумент === '--весь-html') итог.весь = true;
    else if (аргумент === '--справка') итог.справка = true;
    else if (аргумент.startsWith('--выход=')) итог.выход = path.resolve(аргумент.slice(8));
    else throw new Error(`неизвестный ключ: ${аргумент}`);
  }
  if (!итог.адрес && !итог.справка) throw new Error('нужен адрес страницы');
  return итог;
}

function расшить(текст) {
  return String(текст)
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&laquo;/g, '«')
    .replace(/&raquo;/g, '»')
    .replace(/&mdash;/g, '—')
    .replace(/&ndash;/g, '–')
    .replace(/&#(\d+);/g, (_, код) => String.fromCodePoint(Number(код)));
}

function вычиститьСлужебное(html) {
  return String(html)
    .replace(/<nav\b[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<aside\b[\s\S]*?<\/aside>/gi, ' ')
    .replace(/<footer\b[\s\S]*?<\/footer>/gi, ' ')
    .replace(/<([a-z0-9]+)\b[^>]*\s(?:hidden|aria-hidden=["']true["'])[^>]*>[\s\S]*?<\/\1>/gi, ' ');
}

function выбратьСодержимое(html) {
  const main = /<main\b[\s\S]*?<\/main>/i.exec(html);
  if (main) return вычиститьСлужебное(main[0]);
  const article = /<article\b[\s\S]*?<\/article>/i.exec(html);
  if (article) return вычиститьСлужебное(article[0]);
  const body = /<body\b[\s\S]*?<\/body>/i.exec(html);
  return вычиститьСлужебное(body ? body[0] : html);
}

function вMarkdown(html) {
  let текст = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|svg|iframe|form)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<hr\b[^>]*>/gi, '\n---\n')
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, уровень, внутри) => `\n\n${'#'.repeat(Number(уровень))} ${чисто(внутри)}\n\n`)
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_, внутри) => `\n- ${чисто(внутри)}`)
    .replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, внутри) => `\n\n> ${чисто(внутри)}\n\n`)
    .replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, внутри) => {
      const подпись = чисто(внутри);
      return подпись ? `[${подпись}](${расшить(href)})` : '';
    })
    .replace(/<img\b[^>]*>/gi, (тег) => {
      const src = /src=["']([^"']+)["']/i.exec(тег)?.[1];
      const alt = /alt=["']([^"']*)["']/i.exec(тег)?.[1] || '';
      return src ? `\n![${расшить(alt)}](${расшить(src)})\n` : '';
    })
    .replace(/<(p|div|section|tr|table|ul|ol|figure|figcaption)\b[^>]*>/gi, '\n')
    .replace(/<\/(p|div|section|tr|table|ul|ol|figure|figcaption)>/gi, '\n')
    .replace(/<t[dh]\b[^>]*>/gi, ' | ')
    .replace(/<[^>]+>/g, ' ');

  текст = расшить(текст)
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return `${текст}\n`;
}

function чисто(html) {
  return расшить(String(html).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

async function main() {
  let настройки;
  try {
    настройки = разобратьАргументы(process.argv.slice(2));
  } catch (ошибка) {
    console.error(`ошибка: ${ошибка.message}\n\n${СПРАВКА}`);
    process.exit(2);
  }
  if (настройки.справка) {
    console.log(СПРАВКА);
    return;
  }

  const ответ = await получить(настройки.адрес);
  const страница = ответ.тело;
  const заголовок = чисто(/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(страница)?.[1] || '');
  const часть = настройки.весь ? вычиститьСлужебное(страница) : выбратьСодержимое(страница);
  const markdown = `# ${заголовок || настройки.адрес}\n\nИсточник: ${настройки.адрес}\nСнято: ${new Date().toISOString()}\n\n${вMarkdown(часть)}`;

  const url = new URL(настройки.адрес);
  const слаг = decodeURIComponent(url.pathname).replace(/\/+$/, '').split('/').pop()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^[-_.]+|[-_.]+$/g, '')
    .slice(0, 60) || 'index';
  const выход = настройки.выход || path.join(КОРЕНЬ, '.qwen', 'tmp', `${url.host.replace(/[^a-z0-9.-]+/gi, '-')}-${слаг}.md`);
  fs.mkdirSync(path.dirname(выход), { recursive: true });
  fs.writeFileSync(выход, markdown, 'utf8');

  const слов = markdown.split(/\s+/).filter(Boolean).length;
  console.log(`файл: ${выход}`);
  console.log(`слов: ${слов}; ссылок: ${(markdown.match(/\]\(/g) || []).length}; картинок: ${(markdown.match(/!\[/g) || []).length}`);
  if (слов < 50) console.log('внимание: текста почти нет — вероятно, содержимое рисуется скриптом; попробуйте сохранить-пдф.js с --медиа=экран или искать встроенный JSON');
}

main().catch((ошибка) => {
  console.error(`не снято: ${ошибка.message}`);
  process.exit(4);
});
