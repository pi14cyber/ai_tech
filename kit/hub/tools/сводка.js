#!/usr/bin/env node
'use strict';

/**
 * Сводка дня: собирает digest_latest.json и digest_latest.md из реестров,
 * аудита, статусов, заявок, инбокса, реестра фактов и гипотез.
 *
 * Запуск: node kit/tools/сводка.js [--корень <каталог>]
 * Коды: 0 — сводка собрана; 2 — уже идёт другой прогон.
 */

const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : def;
};

const ROOT = path.resolve(opt('--корень', path.join(__dirname, '..', '..', '..')));
const STATE = path.join(ROOT, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'hub', 'state');
const KNOW = path.join(ROOT, 'hub', 'knowledge');
const JSON_OUT = path.join(STATE, 'digest_latest.json');
const MD_OUT = path.join(STATE, 'digest_latest.md');
const LOCK = path.join(STATE, 'hub.lock');
const JOURNAL = path.join(STATE, 'журнал-сводок.ndjson');
const LIMIT_JSON = 4096;
const LIMIT_WORDS = 800;
const SECTIONS = ['сбои', 'источники', 'заявки', 'инбокс', 'гипотезы', 'факты'];

const readJson = (p) => {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
};
const readText = (p) => {
  try {
    return fs.readFileSync(p, 'utf8');
  } catch {
    return '';
  }
};
const listDir = (p) => {
  try {
    return fs.readdirSync(p, { withFileTypes: true });
  } catch {
    return [];
  }
};
const num = (v) => Number(v || 0);

function localIso(date = new Date()) {
  const pad = (n) => String(Math.abs(n)).padStart(2, '0');
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    + `${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
}

function lockAlive() {
  const lock = readJson(LOCK);
  if (!lock || !lock.pid) return false;
  try {
    process.kill(lock.pid, 0);
    return true;
  } catch {
    return false;
  }
}

function takeLock() {
  if (fs.existsSync(LOCK)) {
    if (lockAlive()) return false;
    fs.rmSync(LOCK, { force: true });
  }
  fs.mkdirSync(STATE, { recursive: true });
  fs.writeFileSync(LOCK, JSON.stringify({
    pid: process.pid,
    started_at: localIso(),
  }), 'utf8');
  return true;
}

const releaseLock = () => {
  try {
    fs.rmSync(LOCK, { force: true });
  } catch {
    // лок уже снят
  }
};

function collectProjects() {
  const сбои = [];
  const по_проектам = [];
  const заявки = { queued: 0, applied: 0, rejected: 0, всего: 0 };
  let всего = 0;
  let архив = 0;
  let записей = 0;
  let самыйСтарый = null;

  for (const entry of listDir(path.join(ROOT, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'hub', 'проекты'))) {
    if (!entry.isDirectory()) continue;
    const проект = entry.name;
    const реестр = readJson(path.join(ROOT, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'hub', 'проекты', проект, 'реестр.json'));
    if (!реестр) {
      сбои.push({ проект, причина: 'нет реестр.json' });
      continue;
    }
    const аудит = readJson(path.join(ROOT, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'hub', 'проекты', проект, 'стор', 'аудит.json'));
    const статус = readJson(path.join(ROOT, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'hub', 'проекты', проект, 'стор', 'status.json'));
    let источников = 0;
    let записейПроекта = 0;
    let архивПроекта = 0;
    for (const source of реестр.sources || []) {
      источников += 1;
      записейПроекта += num(source.records);
      if (source.status === 'archived' || source.archived) архивПроекта += 1;
      if (source.errors) {
        сбои.push({ проект, источник: source.name, причина: String(source.errors) });
      }
      if (source.lastRun) {
        if (!самыйСтарый || source.lastRun < самыйСтарый.последнийЗапуск) {
          самыйСтарый = { источник: source.name, последнийЗапуск: source.lastRun };
        }
      }
    }
    if (аудит && Array.isArray(аудит.источники)) {
      for (const row of аудит.источники) {
        if (row.ошибка) {
          сбои.push({ проект, источник: row.источник, причина: String(row.ошибка) });
        }
      }
    }
    if (статус && Array.isArray(статус.errors)) {
      for (const err of статус.errors) {
        сбои.push({ проект, причина: String(err) });
      }
    }
    const req = реестр.requests || {};
    for (const key of ['queued', 'applied', 'rejected']) {
      заявки[key] += num(req[key]);
    }
    заявки.всего += num(req['всего']);
    всего += источников;
    архив += архивПроекта;
    записей += записейПроекта;
    по_проектам.push({
      проект,
      источников,
      записей: записейПроекта,
      ...(архивПроекта ? { архив: true } : {}),
    });
  }
  return {
    сбои,
    источники: {
      всего,
      активных: всего - архив,
      архив,
      сОшибкой: сбои.length,
      записей,
      по_проектам,
      самый_старый_запуск: самыйСтарый,
    },
    заявки,
  };
}

function collectInbox() {
  const requests = listDir(path.join(ROOT, 'inbox', 'requests'))
    .filter((e) => e.isFile() && e.name.endsWith('.md') && e.name !== 'README.md');
  const answers = listDir(path.join(ROOT, 'inbox', 'answers'))
    .filter((e) => e.isFile() && e.name.endsWith('.answer.md'));
  const answered = new Set(answers.map((e) => e.name.replace(/\.answer\.md$/, '')));
  const ждёт = requests.filter((e) => !answered.has(e.name.replace(/\.md$/, ''))).length;
  return {
    файлов: listDir(path.join(ROOT, 'inbox'))
      .filter((e) => e.isFile() && e.name !== 'README.md').length,
    ждёт_ответа: ждёт,
  };
}

function collectFacts() {
  const text = readText(path.join(KNOW, 'facts', 'facts.yaml'));
  const counts = { всего: 0, 'подтверждён': 0, 'частично': 0, 'открыт': 0, 'опровергнут': 0 };
  let current = null;
  for (const line of text.split(/\r?\n/)) {
    const id = /^\s*-\s*id:\s*(F-\d+)/.exec(line);
    if (id) {
      current = true;
      counts.всего += 1;
      continue;
    }
    const status = /^\s*status:\s*(.+?)\s*$/.exec(line);
    if (status && current) {
      const value = status[1].replace(/^["']|["']$/g, '');
      if (value in counts) counts[value] += 1;
      current = null;
    }
  }
  return counts;
}

function collectGoals() {
  const data = readJson(path.join(ROOT, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'strategy', 'objectives.json'));
  if (!data || !Array.isArray(data.objectives)) return null;
  const today = localIso().slice(0, 10);
  const goals = data.objectives;
  const plansDir = path.join(ROOT, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'strategy', 'plans');
  let планов = 0;
  let шагов = 0;
  let выполнено = 0;
  const просрочено = [];
  for (const entry of listDir(plansDir)) {
    if (!entry.isFile() || !/^P-\d+\.md$/.test(entry.name)) continue;
    планов += 1;
    for (const line of readText(path.join(plansDir, entry.name)).split(/\r?\n/)) {
      const step = /^- \[([ xX])\]\s+(.*)$/.exec(line.trim());
      if (!step) continue;
      шагов += 1;
      if (step[1].toLowerCase() === 'x') {
        выполнено += 1;
        continue;
      }
      const due = /срок:\s*(\d{2})\.(\d{2})\.(\d{4})/.exec(step[2]);
      if (!due) continue;
      const iso = `${due[3]}-${due[2]}-${due[1]}`;
      if (iso < today) {
        просрочено.push({
          план: entry.name.replace(/\.md$/, ''),
          шаг: step[2].split(/\s+—\s+/)[0].slice(0, 80),
        });
      }
    }
  }
  return {
    всего: goals.length,
    активных: goals.filter((goal) => goal.status === 'активна').length,
    планов,
    шагов,
    выполнено,
    просрочено: просрочено.slice(0, 5),
    просрочено_всего: просрочено.length,
  };
}

function collectHypotheses() {
  const text = readText(path.join(KNOW, 'hypotheses', 'hypotheses.yaml'));
  const today = localIso().slice(0, 10);
  let на_проверке = 0;
  const просрочено = [];
  let block = null;
  for (const line of text.split(/\r?\n/)) {
    const id = /^\s*-\s*id:\s*(H-\d+)/.exec(line);
    if (id) {
      if (block && block.status === 'testing') {
        на_проверке += 1;
        if (block.due && block.due < today) просрочено.push(block.id);
      }
      block = { id: id[1] };
      continue;
    }
    if (!block) continue;
    const status = /^\s*status:\s*(.+?)\s*$/.exec(line);
    if (status) block.status = status[1].replace(/^["']|["']$/g, '');
    const due = /^\s*due:\s*(\d{4}-\d{2}-\d{2})/.exec(line);
    if (due) block.due = due[1];
  }
  if (block && block.status === 'testing') {
    на_проверке += 1;
    if (block.due && block.due < today) просрочено.push(block.id);
  }
  return { на_проверке, просрочено };
}

function collectPark() {
  const state = readJson(path.join(STATE, 'парк-состояние.json'));
  if (!state || !Array.isArray(state.repos)) return null;
  return state.repos.map((repo) => ({
    repo: repo.repo,
    состояние: repo.состояние,
    dirty: repo.dirty,
    tasks: repo.tasks,
  }));
}

function collectActivity() {
  const state = readJson(path.join(STATE, 'активность.json'));
  if (!state) return null;
  if (!state.доступен) return { доступен: false, причина: state.причина || null };
  return {
    доступен: true,
    минут: Math.round((state.активно_секунд || 0) / 60),
    приложения: (state.приложения || []).slice(0, 3).map((item) => ({
      приложение: item.приложение,
      минут: Math.round((item.секунд || 0) / 60),
    })),
  };
}

function voiceSummary(digest) {
  const s = digest.источники;
  const parts = [
    `Сводка на ${digest.generated_at.slice(0, 10).split('-').reverse().join('.')}.`,
    `В реестре ${s.всего} источников, работают ${s.активных}, в архиве ${s.архив}, ошибок ${digest.сбои.length}.`,
    `Записей ${s.записей}.`,
  ];
  const заявки = digest.заявки;
  parts.push(заявки.всего
    ? `Заявок всего ${заявки.всего}, в очереди ${заявки.queued}.`
    : 'Заявок нет.');
  parts.push(digest.инбокс.ждёт_ответа
    ? `В инбоксе ждут ответа ${digest.инбокс.ждёт_ответа}.`
    : 'Инбокс пуст.');
  if (digest.гипотезы.на_проверке) {
    parts.push(`Гипотез на проверке ${digest.гипотезы.на_проверке}`
      + (digest.гипотезы.просрочено.length
        ? `, просрочено ${digest.гипотезы.просрочено.length}.` : '.'));
  } else {
    parts.push('Гипотез на проверке нет.');
  }
  if (digest.цели) {
    parts.push(`Целей ${digest.цели.всего}, активных ${digest.цели.активных}, планов ${digest.цели.планов}`
      + (digest.цели.просрочено_всего
        ? `, просрочено шагов ${digest.цели.просрочено_всего}.` : '.'));
  }
  if (digest.активность && digest.активность.доступен) {
    parts.push(`Активность сегодня ${digest.активность.минут} минут.`);
  }
  return parts.join(' ').slice(0, 600);
}

function buildMarkdown(digest) {
  const s = digest.источники;
  const lines = [`# Сводка дня — ${digest.generated_at.slice(0, 16).replace('T', ' ')}`, ''];
  lines.push('## Сбои');
  lines.push(digest.сбои.length
    ? digest.сбои.map((e) => `- ${e.проект}${e.источник ? '/' + e.источник : ''}: ${e.причина}`).join('\n')
    : 'Нет.');
  lines.push('', '## Источники');
  lines.push(`В реестре ${s.всего} | работают ${s.активных} | архив ${s.архив} | ошибок ${digest.сбои.length} | записей ${s.записей}`);
  if (s.самый_старый_запуск) {
    lines.push(`Старейший запуск: \`${s.самый_старый_запуск.источник}\` — ${s.самый_старый_запуск.последнийЗапуск.slice(0, 10)}.`);
  }
  lines.push('', '## Заявки');
  lines.push(digest.заявки.всего
    ? `В очереди ${digest.заявки.queued} | принято ${digest.заявки.applied} | отклонено ${digest.заявки.rejected}.`
    : 'Заявок нет.');
  lines.push('', '## Инбокс');
  lines.push(digest.инбокс.ждёт_ответа
    ? `Ждут ответа: ${digest.инбокс.ждёт_ответа}.`
    : 'Пусто, ничего не ждёт ответа.');
  lines.push('', '## Гипотезы');
  lines.push(digest.гипотезы.на_проверке
    ? `На проверке ${digest.гипотезы.на_проверке}`
      + (digest.гипотезы.просрочено.length
        ? `, просрочено: ${digest.гипотезы.просрочено.join(', ')}.` : '.')
    : 'На проверке нет.');
  if (digest.цели) {
    lines.push('', '## Цели');
    lines.push(`Всего ${digest.цели.всего} | активных ${digest.цели.активных} | планов ${digest.цели.планов} | шагов ${digest.цели.выполнено}/${digest.цели.шагов}.`);
    for (const item of digest.цели.просрочено) {
      lines.push(`- просрочен шаг ${item.план}: ${item.шаг}`);
    }
  }
  const f = digest.факты;
  lines.push('', '## Факты');
  lines.push(`Всего ${f.всего} | подтверждено ${f['подтверждён']} | открыто ${f['открыт']} | опровергнуто ${f['опровергнут']}.`);
  if (digest.парк) {
    lines.push('', '## Парк');
    for (const repo of digest.парк) {
      lines.push(`- \`${repo.repo}\`: ${repo.состояние}`
        + (repo.dirty === null ? '' : `, грязное дерево: ${repo.dirty ? 'да' : 'нет'}`)
        + (repo.tasks ? `, заданий в очереди ${repo.tasks.queued}` : ''));
    }
  }
  if (digest.активность) {
    lines.push('', '## Активность');
    if (!digest.активность.доступен) {
      lines.push('ActivityWatch недоступен' + (digest.активность.причина ? `: ${digest.активность.причина}` : '.'));
    } else {
      lines.push(`Активно ${digest.активность.минут} мин.`);
      for (const app of digest.активность.приложения) {
        lines.push(`- ${app.приложение}: ${app.минут} мин`);
      }
    }
  }
  return lines.join('\n') + '\n';
}

function truncateJson(digest) {
  let text = JSON.stringify(digest, null, 2);
  let dropped = 0;
  while (Buffer.byteLength(text, 'utf8') > LIMIT_JSON) {
    if (digest.источники.по_проектам.length > 1) {
      digest.источники.по_проектам.pop();
      dropped += 1;
    } else if (digest.сбои.length > 1) {
      digest.сбои.pop();
      dropped += 1;
    } else {
      break;
    }
    digest.обрезано = dropped;
    text = JSON.stringify(digest, null, 2);
  }
  return text;
}

function truncateMarkdown(text) {
  const words = text.split(/\s+/);
  if (words.length <= LIMIT_WORDS) return text;
  return words.slice(0, LIMIT_WORDS).join(' ') + '\n\n…обрезано\n';
}

function main() {
  if (!takeLock()) {
    console.error('сводка уже собирается: ' + LOCK);
    return 2;
  }
  try {
    const projects = collectProjects();
    const digest = {
      generated_at: localIso(),
      generated_by: 'kit/tools/сводка.js',
      sections: SECTIONS,
      сбои: projects.сбои,
      источники: projects.источники,
      заявки: projects.заявки,
      инбокс: collectInbox(),
      гипотезы: collectHypotheses(),
      факты: collectFacts(),
    };
    const парк = collectPark();
    if (парк) {
      digest.парк = парк;
      digest.sections = [...SECTIONS, 'парк'];
    }
    const цели = collectGoals();
    if (цели) {
      digest.цели = цели;
      digest.sections = [...digest.sections, 'цели'];
    }
    const активность = collectActivity();
    if (активность) {
      digest.активность = активность;
      digest.sections = [...digest.sections, 'активность'];
    }
    digest.voice_summary = voiceSummary(digest);

    fs.mkdirSync(STATE, { recursive: true });
    const jsonText = truncateJson(digest);
    const mdText = truncateMarkdown(buildMarkdown(digest));
    fs.writeFileSync(JSON_OUT, jsonText + '\n', 'utf8');
    fs.writeFileSync(MD_OUT, mdText, 'utf8');
    fs.appendFileSync(JOURNAL, JSON.stringify({
      ts: digest.generated_at,
      источников: digest.источники.всего,
      ошибок: digest.сбои.length,
      bytes_json: Buffer.byteLength(jsonText, 'utf8'),
      bytes_md: Buffer.byteLength(mdText, 'utf8'),
    }) + '\n', 'utf8');

    console.log(`сводка: источников ${digest.источники.всего}, ошибок ${digest.сбои.length}, `
      + `записей ${digest.источники.записей}, ${Buffer.byteLength(jsonText, 'utf8')} байт JSON`);
    return 0;
  } finally {
    releaseLock();
  }
}

process.exitCode = main();
