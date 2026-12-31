#!/usr/bin/env node
/** Build one auditable model/trial ledger from strict dialogue JSONL results. */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const scorer = path.join(here, 'voice-dialogue-score.mjs');
const root = path.resolve(process.argv[2] || path.join(here, '..', '..', '..', 'hub/.state/voice-operator-eval/20261231-015559'));
const outJson = process.argv[3] || path.join(root, 'voice-test-ledger.json');
const outMd = process.argv[4] || path.join(root, 'voice-test-ledger.md');
const routerUrl = process.env.ROUTER_STATUS_URL || 'http://127.0.0.1:18080/status';

let catalog = { discovered: [], special: [] };
try {
  const status = await (await fetch(routerUrl, { signal: AbortSignal.timeout(5000) })).json();
  catalog = { discovered: status.catalog?.discovered || [], special: status.catalog?.special || [] };
} catch { /* offline ledger still works from existing result files */ }
const aliases = [...new Set([...catalog.discovered, ...catalog.special])].sort();

function classify(row) {
  const t = String(row.finalText || '');
  if (/не ответила за \d+ секунд/i.test(t)) return 'timeout';
  if (/пошёл в повтор|дегенерац|повторяться/i.test(t)) return 'degeneration';
  if (/HTTP 503|Не удалось связаться с локальной моделью/.test(t)) return 'http503';
  return 'semantic_or_tool';
}
function quantile(values, q) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((s.length - 1) * q))];
}

const trials = [];
for (const name of fs.readdirSync(root).filter((n) => n.endsWith('.jsonl')).sort()) {
  const rows = fs.readFileSync(path.join(root, name), 'utf8').split(/\r?\n/).filter(Boolean)
    .flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
  const byModel = new Map();
  for (const row of rows) if (row.model) byModel.set(row.model, [...(byModel.get(row.model) || []), row]);
  for (const [model, rr] of byModel) {
    if (rr.length < 21 || rr.length > 22) continue; // incomplete/old 20-turn runs are not a strict trial
    let scoreText = '';
    try { scoreText = execFileSync(process.execPath, [scorer, path.join(root, name)], { encoding: 'utf8' }); } catch (error) {
      // A mixed batch may contain an in-progress model; still ledger its
      // already-completed 22-turn peers from scorer stdout.
      scoreText = String(error?.stdout || '');
      if (!scoreText) continue;
    }
    const line = scoreText.split(/\r?\n/).find((x) => x.includes(` ${model} failed=`));
    if (!line) continue;
    const m = line.trim().match(/^(\d+)\/22\s+\d+%\s+\S+ failed=(.*)$/);
    if (!m) continue;
    const failed = m[2] === '-' ? [] : m[2].split(',').map(Number);
    const classes = { timeout: 0, degeneration: 0, http503: 0, semantic_or_tool: 0 };
    for (const turn of failed) {
      const row = rr.find((x) => x.turn === turn);
      if (!row) { classes.semantic_or_tool += 1; continue; }
      classes[classify(row)] += 1;
    }
    const elapsed = rr.map((x) => Number(x.elapsedMs)).filter(Number.isFinite);
    trials.push({
      model, file: name, score: Number(m[1]), max: 22, failed, classes,
      complete: rr.length === 22 && new Set(rr.map((x) => x.turn)).size === 22,
      p50Ms: quantile(elapsed, 0.5), p95Ms: quantile(elapsed, 0.95),
      recovery: /retry|backoff|recovery/.test(name),
    });
  }
}

const models = [...new Set([...aliases, ...trials.map((x) => x.model)])].sort().map((model) => {
  const ts = trials.filter((x) => x.model === model && x.complete);
  const best = ts.slice().sort((a, b) => b.score - a.score)[0] || null;
  const full = ts.filter((x) => x.score === 22).length;
  const infraFailed = ts.length > 0 && ts.every((x) => x.score === 0 && x.classes.http503 === 22);
  return {
    model, inCatalog: aliases.includes(model), strictTrials: ts.length,
    fullPassTrials: full, bestScore: best?.score ?? null,
    bestFile: best?.file ?? null, status: !ts.length ? 'untested_strict'
      : infraFailed ? 'load_failed_inferred'
      : full ? 'full_pass_observed' : 'tested_below_full',
  };
});
const report = { generatedAt: new Date().toISOString(), root, catalog, models, trials };
fs.writeFileSync(outJson, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
const md = [
  '# Единый ledger тестирования голосового оператора', '',
  `Сгенерировано: ${report.generatedAt}. Каталог: ${aliases.length} валидных алиасов.`,
  '', '| Модель | В каталоге | Строгих прогонов | Полных 22/22 | Лучший балл | Статус |',
  '|---|---:|---:|---:|---:|---|',
  ...models.map((x) => `| ${x.model} | ${x.inCatalog ? 'да' : 'нет'} | ${x.strictTrials} | ${x.fullPassTrials} | ${x.bestScore ?? '—'}/22 | ${x.status} |`),
  '', 'Полный построчный журнал испытаний — в voice-test-ledger.json.', '',
].join('\n');
fs.writeFileSync(outMd, md, 'utf8');
console.log(md);
