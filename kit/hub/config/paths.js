'use strict';

/**
 * Корни hub внутри ai_tech.
 *
 *   КОРЕНЬ   — корень репозитория ai_tech (код и методика);
 *   ДАННЫЕ   — workspace/hub: состояние, проекции, архив (в git не входит);
 *   СОСТОЯНИЕ — workspace/hub/state: реестр подписок, состояние опроса, кэш robots, журналы;
 *   ПРОЕКТЫ  — workspace/hub/проекты: заявки и стор проектов;
 *   АРХИВ    — workspace/hub/хранилище/первоисточники (можно переопределить HUB_ARCHIVE).
 *
 * Переменные окружения: HUB_ROOT (корень проекта), HUB_DATA (каталог данных),
 * HUB_ARCHIVE (архив первоисточников).
 */

const path = require('node:path');

const КОРЕНЬ = process.env.HUB_ROOT
  ? path.resolve(process.env.HUB_ROOT)
  : path.resolve(__dirname, '..', '..', '..');
const ДАННЫЕ = process.env.HUB_DATA
  ? path.resolve(process.env.HUB_DATA)
  : path.join(КОРЕНЬ, 'workspace', 'hub');
const СОСТОЯНИЕ = path.join(ДАННЫЕ, 'state');
const ПРОЕКТЫ = path.join(ДАННЫЕ, 'проекты');
const АРХИВ = process.env.HUB_ARCHIVE
  ? path.resolve(process.env.HUB_ARCHIVE)
  : path.join(ДАННЫЕ, 'хранилище', 'первоисточники');

module.exports = { КОРЕНЬ, ДАННЫЕ, СОСТОЯНИЕ, ПРОЕКТЫ, АРХИВ };
