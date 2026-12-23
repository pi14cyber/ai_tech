#!/usr/bin/env node
'use strict';

/**
 * Состояние парка репозиториев: git status/log, health.json, счётчики заданий.
 * Пишет kit/state/парк-состояние.json; сводка берёт оттуда.
 *
 * node kit/tools/парк.js [--корень <каталог>]
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : def;
};

const ROOT = path.resolve(opt('--корень', path.join(__dirname, '..', '..', '..')));
const STATE = path.join(ROOT, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'hub', 'state');
const PARK = path.join(STATE, 'парк.json');
const OUT = path.join(STATE, 'парк-состояние.json');

const readJson = (p) => {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
};

function git(repoPath, argv) {
  return execFileSync('git', ['-C', repoPath, ...argv], {
    encoding: 'utf8',
    timeout: 10000,
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
}

function countTasks(base) {
  const out = {};
  for (const kind of ['queued', 'applied', 'rejected']) {
    try {
      out[kind] = fs.readdirSync(path.join(base, kind))
        .filter((name) => name.endsWith('.json')).length;
    } catch {
      out[kind] = 0;
    }
  }
  return out;
}

function inspect(entry) {
  const repo = { repo: entry.repo, writable: Boolean(entry.writable) };
  if (!entry.path || !fs.existsSync(entry.path)) {
    return { ...repo, состояние: 'недоступен', причина: 'нет каталога ' + (entry.path || '') };
  }
  const health = readJson(path.join(entry.path, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'hub', 'state', 'health.json'));
  if (health) repo.health = health;
  try {
    const status = git(entry.path, ['status', '--porcelain=v2', '--branch']);
    const branch = /# branch\.head (.+)/.exec(status);
    repo.ветка = branch ? branch[1] : null;
    repo.dirty = status.split('\n').some((line) => /^[12u?] /.test(line));
    repo.состояние = 'доступен';
  } catch (error) {
    repo.состояние = 'git недоступен';
    repo.причина = String(error.message || error);
  }
  try {
    repo.последнийКоммит = new Date(Number(git(entry.path, ['log', '-1', '--format=%ct'])) * 1000).toISOString();
  } catch {
    repo.последнийКоммит = null;
  }
  if (entry.tasks) repo.tasks = countTasks(path.join(entry.path, entry.tasks));
  return repo;
}

function main() {
  const park = readJson(PARK);
  if (!Array.isArray(park)) {
    console.error('нет ' + PARK);
    return 1;
  }
  const repos = park.map(inspect);
  const state = { generated_at: new Date().toISOString(), repos };
  fs.mkdirSync(STATE, { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(state, null, 2) + '\n', 'utf8');
  for (const repo of repos) {
    const parts = [repo.repo + ':', repo.состояние];
    if (repo.ветка) parts.push('ветка ' + repo.ветка);
    if (repo.dirty !== undefined) parts.push(repo.dirty ? 'грязное дерево' : 'чисто');
    if (repo.tasks) parts.push(`заданий ${repo.tasks.queued}/${repo.tasks.applied}/${repo.tasks.rejected}`);
    if (repo.причина) parts.push('(' + repo.причина + ')');
    console.log(parts.join(' '));
  }
  return 0;
}

process.exitCode = main();
