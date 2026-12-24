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
// Изолированный стенд (тесты задают HUB_DATA или HUB_ROOT) сохраняет старую
// раскладку; рабочий корень ai_tech использует канонические L0-каталоги hub.
const СТЕНД = Boolean(process.env.HUB_DATA || process.env.HUB_ROOT);
const ДАННЫЕ = process.env.HUB_DATA
  ? path.resolve(process.env.HUB_DATA)
  : (СТЕНД
    ? path.join(КОРЕНЬ, 'workspace', 'n0001_ai_tech', 'n0001_workspace', 'artifacts', 'hub')
    : path.join(КОРЕНЬ, 'hub'));
const СОСТОЯНИЕ = СТЕНД
  ? path.join(ДАННЫЕ, 'state')
  : path.join(КОРЕНЬ, 'hub', '.state', 'hub-legacy');
const ПРОЕКТЫ = СТЕНД
  ? path.join(ДАННЫЕ, 'проекты')
  : path.join(КОРЕНЬ, 'hub', 'collection', 'records', 'hub-projects');
const АРХИВ = process.env.HUB_ARCHIVE
  ? path.resolve(process.env.HUB_ARCHIVE)
  : (СТЕНД
    ? path.join(ДАННЫЕ, 'хранилище', 'первоисточники')
    : path.join(КОРЕНЬ, 'hub', 'archive', 'originals'));

module.exports = { КОРЕНЬ, ДАННЫЕ, СОСТОЯНИЕ, ПРОЕКТЫ, АРХИВ };
