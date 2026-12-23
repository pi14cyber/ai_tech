# 06. Где у нас анализ поиска новых навыков для DSH и других

Дата: 20.12.2026. Вопрос владельца: «посмотри, у нас вроде или в watcher,
или в 77K был анализ того, как находить новые скиллы для DSH и другие».
Разбор по локальным файлам, без установки и запуска чужих навыков.

## Короткий ответ

Основной анализ лежит **у нас, в ai_tech**, а не в 77K:

- `kit/checks/tests/capability.py` — обнаруживает нехватку умения (три вердикта,
  синонимы, «возможно» требует чтения);
- `kit/checks/tests/eval_capability.py` — парные кейсы и метрики precision/recall/F1,
  ложные отказы и ложные попытки;
- `kit/checks/tests/skills_search.py` — локальный и внешний поиск по allowlist;
- `kit/knowledge/02_external/capability_gap_practices_2026.md` — обзор практик
  определения нехватки навыка (progressive disclosure, semantic router,
  abstention, метрики, детекторы застоя);
- `kit/knowledge/skill_catalogs.yaml` — разрешённые каталоги источников;
- `kit/internal/draft/research-notes/dsh-ecosystem-repos-2026.md` и
  `tooling-agent-skills-2026.md` — первичный обзор экосистемы DSH и
  репозиториев навыков (первичный, не глубокий).

В **watcher** есть сохранённый клон `yzfly/awesome-dsh-skills` в
`.qwen/tmp/awesome-dsh-skills/` (коммит `309319f`, 14.12.2026) и упоминание
каталога/линтера в `kit/docs/репозитории.md` и
`.qwen/skills/site-parsing/references/источники.md`. Это каталог и SPEC/линтер,
а не собственный анализ watcher.

В **77K** релевантного анализа не найдено: `kit/practices` и поиск по его
скриптам относятся к домену документов/инбокса, а не к обнаружению
DSH-навыков.

## Что уже работает у нас

### 1. Обнаружение нехватки навыка

- Если триггер `kit/skills/INDEX.md` не совпал или `capability.py` вернул
  «не покрыто», либо две попытки с заранее заданным критерием провалились,
  навык ищется через формальный триггер.
- `capability.py` различает «уверенно / возможно / не покрыто»; «возможно»
  не равно «покрыто» — кандидаты надо читать.
- `eval_capability.py` измеряет три класса и ошибки отдельно; это калибровка
  на наших кейсах, а не гарантия на новых запросах.
- Из `capability_gap_practices_2026.md`: progressive disclosure; при росте
  каталога >100 единиц — BM25/эмбеддинги и явный negative-class `None`;
  runtime-сигналы (две неудачи, застой) дополняют pre-execution проверку.
  Числа из литературного обзора — `[внешнее, частично]`, не наши измерения.

### 2. Внешний и локальный поиск

`skills_search.py "<операция>" [--all]`:

- локально: строит индекс из клона `yzfly/awesome-dsh-skills` (`data/skills.json`,
  сейчас 1362 записи) и локальных клонов с `SKILL.md`/README;
- `--online`: skills.sh API + DSH plugin catalog (jsDelivr);
- `--github`: GitHub repository search;
- `--all`: всё перечисленное; журнал — `workspace/n0001_ai_tech/n0001_workspace/artifacts/skills/searches.md`;
- кэш — `workspace/n0001_ai_tech/n0001_workspace/artifacts/.cache/skills-search.json`, TTL 24 часа;
- найденное — только `[внешнее]`, не установка и не доверие.

Ограничения: GitHub API без токена ограничен по частоте; каталог плагинов
содержит плагины, а не обязательно безопасные навыки; каталог `yzfly`
проверяет в основном наличие/валидность `SKILL.md`, не безопасность и не
пользу; сетевые вызовы из скрипта — read-only GET по allowlist.

### 3. Что есть в watcher

- `yzfly/awesome-dsh-skills` (локальная копия):
  - README на 14.12.2026: 1357 репозиториев, 853 прошли проверку `SKILL.md`;
  - сбор кандидатов — ежедневный обход GitHub topics (`dsh-skill`,
    `dsh-skills`, `deepseek-harness-skill` и др.) и полнотекстовый поиск;
    описания из метаданных репозитория;
  - `SPEC.md` и `dsh-skill-lint`: раскладка, YAML-шапка, триггер,
    пустое/повторяющее тело, секреты, опасные shell-паттерны;
  - README прямо говорит: листинг — не оценка безопасности.
- В `dsh-ecosystem-repos-2026.md` перечислены `dsh-skill-detective`
  (ищет недостающий навык и проверяет безопасность), `dsh-skill-router`
  (варианты маршрутизации/загрузки по требованию), `dsh-skill-curator`,
  `dsh-skills-manager`, `dsh-toolbox-ui`, `cc-switch`.
  Это только кандидаты для изучения; ничего не установлено и не признано
  доверенным.

## Чего не хватает и что предлагает роль методолога

1. **Замкнуть цикл в роль методолога.** После каждого внешнего обзора,
   обновления DSH или пополнения каталога фиксировать: что изменилось,
   какие новые классы/навыки/практики появились, какие наши правила устарели,
   что предлагаем изменить. Выход — пакет предложений владельцу, а не
   самовольная перестройка.
2. **Свести источники в один реестр кандидатов.** Сейчас есть журнал поиска
   (`workspace/n0001_ai_tech/n0001_workspace/artifacts/skills/searches.md`) и `repo_registry.md`, но нет единой
   машиночитаемой карточки кандидата с URL, лицензией, коммитом, sha256,
   датой, вердиктом. Это следующий шаг после `SKILLS.md`.
3. **Добавить `dsh-skill-lint` как внешний фильтр T2→T1.** Сначала прочитать
   его код/лицензию и принять как `[внешнее]`; не запускать на живых
   навыках до проверки. Наш `verify_skills.py` уже проверяет шапку,
   500-символьный `description`, скрытые символы и HTML-комментарии.
4. **Не смешивать обнаружение и установку.** `awesome-dsh-skills` и
   `dsh-skill-detective` могут генерировать кандидатов; установка/адаптеры —
   только после ручного T1-ревью, фиксации commit+sha256, `skill-eval` и
   решения владельца.
5. **Автоматизировать мониторинг обновлений.** Периодически (задача
   методолога) сверять изменения `awesome-dsh-skills`, DSH Skills Spec,
   `agent-skills` и официальных навыков DSH; отчёт — только наблюдение.
   Это часть плана P-002 (аудит обновлений харнесса и новых навыков).

## Источники разбора

- `kit/checks/tests/skills_search.py`, `capability.py`, `eval_capability.py`.
- `kit/knowledge/skill_catalogs.yaml`;
  `kit/knowledge/02_external/capability_gap_practices_2026.md`.
- `kit/internal/draft/research-notes/dsh-ecosystem-repos-2026.md`,
  `tooling-agent-skills-2026.md`.
- `F:\GitHub\watcher\.qwen\tmp\awesome-dsh-skills\README.md`, `SPEC.md`,
  `scripts\crawl.py`, `scripts\verify.py`, `data\skills.json`.
- `F:\GitHub\watcher\kit\docs\репозитории.md`,
  `.qwen\skills\site-parsing\references\источники.md`.
