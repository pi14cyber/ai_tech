import test from 'node:test';
import assert from 'node:assert/strict';
import { restartPresence } from '../lib/restart-progress.js';

const request = { id: 'req-1', status: 'running' };
const at = 100000;

test('pending-заявка ждёт рестарта, running без свежего прогресса — без ложного отсчёта', () => {
  assert.deepEqual(restartPresence({ id: 'req-1', status: 'pending' }, null, at), { phase: 'pending', label: 'Ждёт рестарта' });
  assert.deepEqual(restartPresence(request, null, at), { phase: 'running', label: 'Перезапуск…' });
  assert.deepEqual(restartPresence(request, { id: 'другая', at, quietUntilAt: at + 20000 }, at), { phase: 'running', label: 'Перезапуск…' });
  assert.deepEqual(restartPresence(request, { id: 'req-1', at: at - 16000, quietUntilAt: at + 5000 }, at), { phase: 'running', label: 'Перезапуск…' });
  assert.equal(restartPresence({ id: 'req-1', status: 'done' }, null, at), null);
});

test('во время работы HUD ждёт бездействия, затем показывает остаток тишины в секундах', () => {
  assert.deepEqual(restartPresence(request, { id: 'req-1', at, busyNow: true }, at), { phase: 'waiting', label: 'Ждёт бездействия' });
  assert.deepEqual(restartPresence(request, { id: 'req-1', at, idle: true }, at), { phase: 'stopping', label: 'Перезапуск…' });
  assert.deepEqual(restartPresence(request, { id: 'req-1', at, busyNow: false, quietUntilAt: at + 20000 }, at), { phase: 'countdown', label: 'Рестарт через 20 с', remainingSec: 20 });
  assert.deepEqual(restartPresence(request, { id: 'req-1', at, busyNow: false, quietUntilAt: at + 15001 }, at), { phase: 'countdown', label: 'Рестарт через 16 с', remainingSec: 16 });
  assert.deepEqual(restartPresence(request, { id: 'req-1', at, busyNow: false, quietUntilAt: at + 1 }, at), { phase: 'countdown', label: 'Рестарт через 1 с', remainingSec: 1 });
  assert.deepEqual(restartPresence(request, { id: 'req-1', at, busyNow: false, quietUntilAt: at }, at), { phase: 'running', label: 'Перезапуск…' });
});
