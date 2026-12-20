#!/usr/bin/env node
// Патч dsh-telegram: добавить в /sessions поле running (живая сессия идёт ли ход).
// dsh-sessions.js использует его, чтобы отличить работающую сессию от просто
// открытой. При обновлении dsh-telegram патч теряется — примените снова.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const RUNNING_LINE = "return agents?.get?.(entry.id)?.status === 'running';";

function indentOf(line) {
  return (String(line).match(/^\s*/) || [''])[0];
}

/**
 * Применить патч к исходнику lib/index.js dsh-telegram.
 * Возвращает { changed, text }; changed=false — уже пропатчен.
 * Бросает, если не найден якорь hasAgent.
 */
export function applyRunningPatch(text) {
  const source = String(text);
  if (source.includes(RUNNING_LINE)) return { changed: false, text: source };
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(/\r?\n/);
  const start = lines.findIndex((line) => /^\s*hasAgent:\s*\(\(\)\s*=>\s*\{/.test(line));
  if (start < 0) throw new Error('не найден якорь hasAgent в index.js dsh-telegram');
  const indent = indentOf(lines[start]);
  let end = -1;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (lines[i].trim() === '})(),' && indentOf(lines[i]) === indent) { end = i; break; }
  }
  if (end < 0) throw new Error('не найден конец блока hasAgent в index.js dsh-telegram');
  const block = [
    `${indent}// Статус живой сессии для оператора: идёт ли сейчас ход.`,
    `${indent}running: (() => {`,
    `${indent}  try {`,
    `${indent}    return agents?.get?.(entry.id)?.status === 'running';`,
    `${indent}  } catch {`,
    `${indent}    return false;`,
    `${indent}  }`,
    `${indent})(),`,
  ];
  lines.splice(end + 1, 0, ...block);
  return { changed: true, text: lines.join(eol) };
}

export function isRunningPatched(text) {
  return String(text).includes(RUNNING_LINE);
}

export function defaultTargets() {
  const home = os.homedir();
  return [
    path.join(home, '.dsh', 'profiles', 'desktop', 'node_modules', 'dsh-telegram', 'lib', 'index.js'),
    path.join(home, 'Documents', 'deepseek-harness', 'default-workspace', 'tg-bus', 'index.js'),
  ];
}

function main(argv) {
  const apply = argv.includes('--apply');
  const check = argv.includes('--check');
  const paths = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--path' && argv[i + 1]) { paths.push(argv[i + 1]); i += 1; }
  }
  const targets = paths.length ? paths : defaultTargets();
  let bad = 0;
  for (const file of targets) {
    if (!fs.existsSync(file)) {
      console.log(`нет файла: ${file}`);
      bad += 1;
      continue;
    }
    const before = fs.readFileSync(file, 'utf8');
    if (isRunningPatched(before)) { console.log(`уже пропатчен: ${file}`); continue; }
    if (!apply) { console.log(`НЕ пропатчен: ${file}`); bad += 1; continue; }
    try {
      const result = applyRunningPatch(before);
      if (result.changed) {
        const backup = file + '.bak-tg-bus-running';
        if (!fs.existsSync(backup)) fs.copyFileSync(file, backup);
        fs.writeFileSync(file, result.text, 'utf8');
        console.log(`пропатчен: ${file} (резервная копия ${backup})`);
      }
    } catch (error) {
      console.log(`ОШИБКА ${file}: ${error.message}`);
      bad += 1;
    }
  }
  if (check) console.log(bad ? `проверка: не пропатчено или недоступно — ${bad}` : 'проверка: все цели пропатчены');
  return bad ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
