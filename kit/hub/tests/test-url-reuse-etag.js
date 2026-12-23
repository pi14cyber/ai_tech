'use strict';

// Повторный URL берётся из архива без сети; документ с ETag/Last-Modified
// проходит условный GET, а 304 переиспользует прежний docId/TXT.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const box = fs.mkdtempSync(path.join(os.tmpdir(), 'url-reuse-test-'));
const data = path.join(box, 'data');
const archive = path.join(data, 'хранилище', 'первоисточники');
const projectDir = path.join(data, 'проекты', 'ai_tech', 'стор', 'reuse_test', 'первоисточники');
fs.mkdirSync(archive, { recursive: true });
fs.mkdirSync(projectDir, { recursive: true });
process.env.HUB_DATA = data;
process.env.HUB_ARCHIVE = archive;

let passed = 0;
const ok = (name, condition) => { assert.ok(condition, name); passed += 1; console.log(`  ✓ ${name}`); };

const docId = '0123456789abcdef';
const url = 'https://reuse.example/doc';
const variantUrl = 'https://Reuse.Example:443/doc/?utm_source=test&utm_medium=email#section';
const manifestFile = path.join(archive, `${docId}.json`);
const pdfFile = path.join(archive, `${docId}.pdf`);
const txtFile = path.join(projectDir, `${docId}.txt`);
fs.writeFileSync(pdfFile, '%PDF-1.4\nreused fixture\n', 'utf8');
fs.writeFileSync(txtFile, 'reused text\n', 'utf8');
fs.writeFileSync(manifestFile, JSON.stringify({
  docId, status: 'ok', reason: null,
  captures: [{ project: 'ai_tech', source: 'reuse_test', kind: 'page-pdf', url, title: 'Reused page' }],
  pdf: { file: `${docId}.pdf`, bytes: fs.statSync(pdfFile).size, sha256: 'a'.repeat(64), pages: 1 },
  text: { chars: 12, sha256: 'b'.repeat(64), method: 'test', pages: 1 },
  createdAt: '2026-12-23T00:00:00.000Z', updatedAt: '2026-12-23T00:00:00.000Z',
}), 'utf8');
fs.writeFileSync(path.join(archive, 'index.jsonl'), `${JSON.stringify({
  docId, url, status: 'ok', kind: 'page-pdf', title: 'Reused page',
})}\n`, 'utf8');

(async () => {
  console.log('URL уже в архиве — загрузчик не идёт в сеть');
  const report = path.join(box, 'report.json');
  const { нормализоватьUrl } = require('../src/archive/первоисточники');
  ok('нормализация: регистр хоста, порт, слэш, tracking и якорь', нормализоватьUrl(variantUrl) === нормализоватьUrl(url));
  const res = spawnSync(process.execPath, [
    path.join(__dirname, '..', 'tools', 'первоисточник.js'), variantUrl,
    '--проект=ai_tech', '--источник=reuse_test', '--вид=страница',
    `--корень=${data}`, `--архив=${archive}`, `--отчёт=${report}`,
  ], { encoding: 'utf8', timeout: 10000, env: { ...process.env, HUB_DATA: data, HUB_ARCHIVE: archive } });
  ok('повторный URL завершился кодом 0 без Chrome', res.status === 0 && /из архива/.test(res.stdout));
  const rep = JSON.parse(fs.readFileSync(report, 'utf8'));
  ok('в отчёте один переиспользованный документ', rep.total === 1 && rep.saved === 1 && rep.results[0].reused === true && rep.results[0].docId === docId);

  console.log('\nусловный GET и 304');
  const { получитьБуфер } = require('../src/collectors/сеть');
  const originalFetch = global.fetch;
  let seen = null;
  process.env.HUB_CONTACT_EMAIL = 'owner@example.org';
  try {
    global.fetch = async (_url, options) => {
      seen = options.headers;
      return new Response(null, { status: 304, headers: { etag: '"v1"', 'last-modified': 'Wed, 21 Oct 2015 07:28:00 GMT' } });
    };
    const ответ = await получитьБуфер('https://etag.example/doc.pdf', {
      etag: '"v1"', lastModified: 'Wed, 21 Oct 2015 07:28:00 GMT',
    });
    ok('User-Agent содержит контакт из HUB_CONTACT_EMAIL', /owner@example\.org/.test(seen['user-agent']));
    ok('получитьБуфер отправил If-None-Match', seen['if-none-match'] === '"v1"');
    ok('получитьБуфер отправил If-Modified-Since', seen['if-modified-since'] === 'Wed, 21 Oct 2015 07:28:00 GMT');
    ok('304 не считается ошибкой и не читает тело', ответ.статус === 304 && ответ.буфер.length === 0);
  } finally {
    global.fetch = originalFetch;
    delete process.env.HUB_CONTACT_EMAIL;
  }
  console.log(`\nИТОГ: пройдено ${passed}, провалено 0`);
  fs.rmSync(box, { recursive: true, force: true });
})().catch((error) => {
  console.error(error && error.stack || error);
  try { fs.rmSync(box, { recursive: true, force: true }); } catch { /* */ }
  process.exit(1);
});
