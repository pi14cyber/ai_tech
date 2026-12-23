'use strict';

// Проверка эксклюзивной очереди загрузки первоисточников между процессами.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { взятьБлокировку } = require('../src/блокировка-загрузки');

let passed = 0;
const ok = (name, condition) => {
  assert.ok(condition, name);
  passed += 1;
  console.log(`  ✓ ${name}`);
};

(async () => {
  const box = fs.mkdtempSync(path.join(os.tmpdir(), 'source-lock-test-'));
  try {
    const lockFile = path.join(box, 'state', 'lock.json');
    const release = await взятьБлокировку({ файл: lockFile, владелец: 'first/manual' });
    ok('первый загрузчик получает замок', fs.existsSync(lockFile));
    await assert.rejects(
      () => взятьБлокировку({ файл: lockFile, владелец: 'second', ждатьМс: 40 }),
      (error) => error.код === 'locked' && /уже идёт/.test(error.message),
    );
    ok('второй загрузчик не может начать параллельно', true);
    release();
    release();
    ok('повторное освобождение безопасно', !fs.existsSync(lockFile));
    const release2 = await взятьБлокировку({ файл: lockFile, владелец: 'second' });
    ok('после освобождения замок снова доступен', fs.existsSync(lockFile));
    release2();

    fs.writeFileSync(lockFile, JSON.stringify({ pid: 99999999, owner: 'dead/process' }), 'utf8');
    const release3 = await взятьБлокировку({ файл: lockFile, владелец: 'next', ждатьМс: 100 });
    ok('замок мёртвого процесса переиспользуется', JSON.parse(fs.readFileSync(lockFile, 'utf8')).owner === 'next');
    release3();

    // Реальный CLI: пока держим замок, второй процесс ДОЛЖЕН получить код 6, а не качать.
    const data = path.join(box, 'hubdata');
    const cliLock = path.join(data, 'state', 'загрузка-источников.lock');
    const releaseCli = await взятьБлокировку({ файл: cliLock, владелец: 'test/parent' });
    const res = spawnSync(process.execPath, [
      path.join(__dirname, '..', 'tools', 'первоисточник.js'),
      'https://example.com/', '--проект=ai_tech', '--источник=lock_test', '--вид=страница',
      `--корень=${data}`, `--архив=${path.join(data, 'archive')}`,
    ], {
      encoding: 'utf8', timeout: 5000,
      env: { ...process.env, HUB_DATA: data, HUB_ARCHIVE: path.join(data, 'archive'), SOURCE_LOCK_WAIT_MS: '100' },
    });
    ok('второй экземпляр CLI не стартует при занятой очереди', res.status === 6 && /уже идёт/.test(res.stderr));
    ok('занятый загрузчик не создал архив', !fs.existsSync(path.join(data, 'archive')));
    releaseCli();
  } finally {
    fs.rmSync(box, { recursive: true, force: true });
  }
  console.log(`\nИТОГ: пройдено ${passed}, провалено 0`);
})().catch((error) => {
  console.error(error && error.stack || error);
  process.exit(1);
});
