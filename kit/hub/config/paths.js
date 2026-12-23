'use strict';

/**
 * Корни hub внутри ai_tech.
 *
 *   КОРЕНЬ   — корень репозитория ai_tech (код и методика);
 *   ДАННЫЕ   — workspace/n0001_ai_tech/n0001_workspace/artifacts/hub: состояние, проекции, архив (в git не входит);
 *   СОСТОЯНИЕ — hub/.state/hub-legacy: реестр подписок, состояние опроса, кэш robots, журналы;
 *   ПРОЕКТЫ  — hub/collection/records/hub-projects: заявки и стор проектов;
 *   АРХИВ    — hub/archive/originals (можно переопределить HUB_ARCHIVE).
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
  : path.join(КОРЕНЬ, 'workspace','n0001_ai_tech','n0001_workspace','artifacts', 'hub');
const СОСТОЯНИЕ = path.join(ДАННЫЕ, 'state');
const ПРОЕКТЫ = path.join(ДАННЫЕ, 'проекты');
const АРХИВ = process.env.HUB_ARCHIVE
  ? path.resolve(process.env.HUB_ARCHIVE)
  : path.join(ДАННЫЕ, 'хранилище', 'первоисточники');

module.exports = { КОРЕНЬ, ДАННЫЕ, СОСТОЯНИЕ, ПРОЕКТЫ, АРХИВ };
