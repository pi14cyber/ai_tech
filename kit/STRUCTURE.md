# Структура репозитория

Карта файлов: что где лежит и зачем. **Правило:** публичные файлы и папки перечислены здесь; новая сущность без строки в этой карте невидима — проверка `kit/checks/tests/verify_structure.py` вернёт код 1.

**Одна машинная папка.** Всё, что нужно только агенту, лежит в `kit/`. В корне — только вход для человека и его зоны.

## Корень — для человека

| Файл или папка | Назначение |
|---|---|
| `README.md` | вход для человека: один экран, что это, как начать, куда кидать файлы |
| `AGENTS.md` | указатель для агента: оболочка подгружает его сама, он ведёт к `kit/START.md`; правил не переписывает — короткий маршрут и две страховки со ссылкой на канон |
| `inbox/` | входящие файлы человека: выгрузки, документы, ответы сервисов (в публичную историю не коммитятся) |
| `workspace/n0001_ai_tech/n0001_workspace/artifacts/` | **зона владельца**: личные данные и рабочие артефакты человека — профиль, состояние, артефакты, решения, метрики (не публикуются); не путать с рабочей папкой DSH — это весь корень репозитория |
| `LICENSE` | лицензия набора |
| `runs/` | песочницы прогонов, в т.ч. `runs/self-01` для приёмки (в публичную историю не коммитятся) |
| `gtm-cofounder/` | подмодуль: чужой проект-образец, свои правила (`.gitmodules`); наш набор им не управляется |

## `kit/` — вся машинная часть

| Файл | Назначение |
|---|---|
| `kit/START.md` | запуск: порядок шагов, запреты, формат ответа и стандарт первого ответа |
| `kit/AGENTS.md` | канон правил агента: режимы, доказательства, сеть, зоны, стоп-условия, приёмка, оболочка (цели, режимы, инструменты) |
| `kit/METHODOLOGY.md` | теория метода целиком: принципы, маршрут, гейт, границы |
| `kit/ONTOLOGY.md` | основополагающая карта сущностей: носитель, владелец, где объявлена, строгость машинной проверки, границы автоматизации |
| `kit/HARNESS-MAP.md` | соответствие ai_tech семи подсистемам harness engineering, сильные стороны и разрывы |
| `kit/ROLES.md` | шесть ролей: владелец, оператор, исполнитель, независимый оценщик, методолог, внешний валидатор; режимы и границы |
| `kit/SKILLS.md` | контракт навыка, разбор оболочкой, жизненный цикл разработки, оценка, доверие к внешним навыкам |
| `kit/METHODOLOGIST.md` | пайплайн методолога: read-only проверка актуальности, анализ, предложение в инбокс, неизменность UX и токенов |

## `kit/roles/` — компактные профили ролей

`kit/roles/README.md` — контракт раскладки; `kit/roles/<роль>/ROLE.md` —
один компактный паспорт на роль: миссия и философия, постоянный контекст,
hard skills, soft skills, права и запреты, типичные ошибки, метрики
качества. Роли: `owner`, `operator`, `executor`, `evaluator`,
`methodologist`, `external-validator`. Общие навыки остаются в
`kit/skills/`; копировать их в роли запрещено. `kit/roles/contracts.json` —
машиночитаемые полномочия, запреты, области записи и уровни независимости.
Профиль — декларация, не принуждение: права обеспечиваются
allowlist/sandbox/hooks.
| `kit/GLOSSARY.md` | словарь: наши слова в обычной речи значат другое |
| `kit/STRUCTURE.md` | эта карта: структура файлов и правила её поддержки |
| `kit/CHANGELOG.md` | история версий; версия ставится тегом на коммит |

## `kit/rules/` — канон чисел, статусов и законов агента

| Файл | Назначение |
|---|---|
| `kit/rules/canon/canon.json` | единственный источник чисел, лимитов, статусов, словарей и запрещённых формулировок |
| `kit/rules/canon/check_hashes.json` | манифест sha256 проверок: подмена тела проверки видна, обновляется `python kit/checks/tests/verify_canon.py --write-hashes` |
| `kit/rules/policies/agent-laws.md` | обязательный краткий свод законов агента; CUA — только по лицензии и явному разрешению на каждый вызов |
| `kit/rules/policies/laws.json` | реестр L-01…L-10: область, статус enforced/partial/declared, исполнительный механизм или честный gap |
| `kit/rules/policies/standards.json` | реестр STD-NNN показателей качества: определение, метрика, baseline, цель, владелец, частота пересмотра |
| `kit/rules/policies/principles.md` | рамки толкования ниже законов; PR-01: ясную задачу или ошибку делать и исправлять, не обходя ворота |
| `kit/rules/policies/principles.json` | машиночитаемые PR-NN: утверждение и граница принципа; проверяется `verify_governance.py` |

Менять числа и статусы можно только здесь; остальные файлы сверяются с каноном (`verify_canon.py`).

## `kit/skills/` — навыки (один навык = один этап)

| Навык | Этап |
|---|---|
| `00-onboarding-interview` | шаг 0: данные, источники, профиль, возражения |
| `00b-telemetry-setup` | замер рутины, если данных нет |
| `01-field-filter` | выбор поля и стадии |
| `02-hadi-hypothesis` | гипотеза с критерием и условием смерти |
| `03-prevalidation` | ворота: запросы, ответы, отчёт, белые пятна |
| `04-mvp-artifact` | артефакт-предлог и сообщение |
| `05-validation-gate` | гейт: счёт сигналов и вердикт |
| `06-access` | доступ к людям: сеть, канал, список |
| `07-conversation` | разговор и разметка сигналов |
| `08-documents` | документы: сверка, судья, показ |
| `09-audit` | журнал находок и проверка проверок |
| `m1-repo-search` | поиск готового решения по локальным материалам |
| `m2-work-router` | выбор следующего шага по состоянию |
| `m3-judge` | отдельный проход проверки перед показом |
| `m4-external-check` | триггер внешней проверки и полный пайплайн запроса |
| `m5-planning-router` | мета: выбор метода планирования и запись в план |
| `p1-five-whys` | корневая причина: один вопрос «почему» за сообщение |
| `p2-okr` | цель и измеримые результаты на период |
| `p3-rice` | порядок вариантов при нехватке ресурса |
| `m6-prompt-audit` | разбор слов человека: анти-сущности и пять реакций |
| `m7-skill-writer` | создание навыка из подтверждённой повторяемой операции: кандидат, контракт, ритуал |
| `m8-plain-russian-voice` | русская устная речь для голосового помощника и TTS: короткие ясные фразы без потери смысла, тона и характера |

Реестр с триггерами — `kit/skills/INDEX.md`. Навык читается целиком, канон стоп-условий — в `kit/AGENTS.md` §11 (навыки не переписывают его, только уточняют).

## `kit/templates/` — пустые формы

Копируются в `workspace/n0001_ai_tech/n0001_workspace/artifacts/` (или во внутреннюю папку проекта) и заполняются там; агент не правит `kit/templates/`. Полный список форм и кто их заполняет — `kit/templates/README.md`.

| Группа | Файлы |
|---|---|
| Состояние и шаги | `state.md`, `profile.md`, `activity-map.md`, `field-choice.md`, `assumptions.md`, `hadi-tracker.md` |
| Проверка и артефакт | `prevalidation-report.md`, `artifact.md`, `judge-report.md`, `interview.md`, `decisions.md`, `case.md` |
| Люди и доступ | `people.md`, `access-log.md`, `network.md` |
| Запросы и ответы | `request-short.md`, `request-full.md`, `response-short.md`, `response-full.md`, `research-response.md`, `research-queue.md`, `research-repos.md` |
| Журналы | `audit-log.md`, `run-log.md`, `time-log.md`, `file-log.md`, `tracker-export.md`, `source-conflicts.md` |
| Планирование | `planning.md` |
| Тексты и стиль | `redpolicy.md` |
| Проверка навыков | `skill-eval.md`, `skill-candidate.md` |
| Предложения и отчёты методолога | `methodologist-proposal.md`, `methodologist-report.md` |
| Знания | `knowledge-card.md` |
| Описание | `kit/templates/README.md` |

## `hub/` — корневой машинный модуль (интеграция, не методика)

`hub/` живёт в корне рядом с `kit/`: здесь код, тесты, конфигурация и
документация хаба. `kit/` остаётся методикой — правилами и навыками, — а
данные хаба (состояние, архив первоисточников, проекции) лежат в
`workspace/n0001_ai_tech/n0001_workspace/artifacts/hub/` и в git не попадают.

Сейчас в `hub/` перенесена отработка инбокса: `tools/отработать-инбокс.js`,
`src/inbox-research.js`, `config/research.json`, `config/research-errors.json`;
описание и границы — `hub/README.md`. Профиль Chrome и сырьё по умолчанию
лежат в `workspace/n0001_ai_tech/n0001_workspace/artifacts/`. Остальные модули (реестры, коллекторы, первоисточники)
переносятся постепенно.

## `kit/extensions/quota/` — плагин `/quota`

`kit/extensions/quota/README.md`, `index.js`, тесты — read-only Host-плагин DSH
`@local/dsh-quota`: команда `/quota` показывает окна OpenCode Go и баланс
DeepSeek API, перечисляет остальные активные маршруты без выдуманного
остатка. Ключи читаются через `ctx.credentials`, не печатаются.

## `kit/checks/tests/` — машинные проверки и обслуживание

| Скрипт | Назначение |
|---|---|
| `kit/checks/verify.py` | одна команда приёмки: запускает все проверки ниже |
| `kit/checks/tests/verify_canon.py` | сверка публичных файлов с `kit/rules/canon/canon.json` |
| `kit/checks/tests/check_workspace.py` | проверка артефактов человека: ворота, судья, артефакт, журнал, решения, состояние |
| `kit/checks/tests/verify_sandbox.py` | копия публичного слоя в `runs/self-01` совпадает с репозиторием |
| `kit/checks/tests/verify_structure.py` | все публичные файлы описаны в `kit/STRUCTURE.md` и карта не врёт |
| `kit/checks/tests/verify_harness.py` | заметки по источникам и целостность деклараций |
| `kit/checks/tests/verify_knowledge.py` | паспорт и срок годности карточек, сверка с индексом |
| `kit/checks/tests/verify_research.py` | полнота ответов внешнего исследователя |
| `kit/checks/tests/verify_requests.py` | структура запросов и правило архивации закрытых |
| `kit/checks/tests/verify_state.py` | состояние и архив запросов сходятся с диском |
| `kit/checks/tests/verify_skills.py` | шапки, имена, лимит описания DSH, скрытые Unicode- и HTML-элементы навыков |
| `kit/checks/tests/verify_docs.py` | названные в публичных файлах пути существуют |
| `kit/checks/tests/verify_layers.py` | публичный слой не ссылается на внутренний |
| `kit/checks/tests/verify_notes.py` | ссылки в заметках о клонах |
| `kit/checks/tests/verify_adapters.py` | адаптеры оболочек — только ссылки, без копий |
| `kit/checks/tests/verify_consistency.py` | числа, таблицы, блоки состояния |
| `kit/checks/tests/archive_requests.py` | перенос закрытых запросов и ответов в архив |
| `kit/checks/tests/score_rice.py` | расчёт RICE и чувствительности из CSV, только stdlib |
| `kit/checks/tests/voice_lint.py` | поверхностная проверка русского текста перед озвучкой; смысл, факты и тон не проверяет |
| `kit/checks/tests/verify_planning.py` | проверка формы плана: метод, корневая причина, OKR, арифметика RICE, шаги |
| `kit/checks/tests/verify_ru_text.py` | типографика русского публичного слоя: кавычки, тире, многоточие, пробелы |
| `kit/checks/tests/eval_skills.py` | матрица прогона навыков и проверка заполненного отчёта об оценке |
| `kit/checks/tests/sync_sandbox.py` | пересборка `runs/self-01` после правок публичного слоя |
| `kit/checks/tests/make_skill_adapters.py` | ссылки навыков в каталоги оболочек |
| `kit/checks/tests/make_answer_blanks.py` | заготовки ответов под существующие запросы |
| `kit/checks/tests/eval_capability.py` | eval покрытия: 18 парных кейсов, precision/recall/F1, ложные отказы и попытки |
| `kit/checks/tests/capability.py` | проверка покрытия операции: триггеры навыков, скрипты, шаблоны → покрыто/не покрыто |
| `kit/checks/tests/skills_search.py` | поиск скиллов: локально и глобально (skills.sh, GitHub, DSH plugins, yzfly) по allowlist |
| `kit/checks/tests/strategy.py` | цели, планы и сводки исполнения: создание и генерация B-NNN |
| `kit/checks/tests/verify_strategy.py` | проверка workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy|plans|briefs: реестры, ссылки, доказательства, блоки сводки |
| `kit/checks/tests/verify_hub_archive.py` | строгая проверка архива первоисточников hub (docId=sha256 PDF, хэши PDF/TXT, манифест↔index↔проекция, сироты) и снимка реестров watcher |
| `kit/checks/tests/verify_hypotheses.py` | H-реестр `hub/knowledge/hypotheses/hypotheses.yaml`: H-NNN ↔ O-NNN, статусы, сроки, evidence_facts F-ID |
| `kit/checks/tests/role_assignments.py` | проверка записей назначения ролей в `workspace/n0001_ai_tech/n0001_workspace/artifacts/role-assignments`: автор/оценщик, модель, контекст, замороженные критерии, хеши, права, I1–I3; `--self-test` |
| `kit/checks/tests/verify_secrets.py` | L-12: блокирует секреты в staged-изменениях для pre-commit; `--self-test` |
| `kit/extensions/git-hooks/pre-commit` | активный git-хук: `git config core.hooksPath kit/hooks`; вызывает `verify_secrets.py --staged` |
| `kit/checks/tests/practice_review.py` | короткий обзор релевантных практик перед задачей по `03_practices/registry.json`; `--task --record` пишет след в metrics |
| `kit/checks/tests/verify_governance.py` | проверка реестров законов, стандартов и практик: поля, ID, ссылки на механизмы и факты; `--strict-laws` показывает незрелость |
| `kit/checks/tests/find.py` | локальный поиск по F/S, карточкам, навыкам, клонам, законам, стандартам, принципам и практикам (кэш в workspace/n0001_ai_tech/n0001_workspace/artifacts/.cache) |
| `kit/checks/tests/turn.py` | детерминированный движок хода по таблице m2 |
| `kit/checks/tests/inbox.py` | пайплайн инбокса: журнал, зоны, приём единицы, запрос, закрытие, проверка (механика 77K) |
| `kit/checks/tests/inbox_owner.py` | владелец запроса: закрепить за сессией, ждать «ответ записан», показать ДОКАЧКУ/импакт, закрыть только свои |
| `kit/checks/tests/review_claims.py` | обязательный разбор ответа: все существенные утверждения, решения по ссылкам, F/S и импакт; `init` / `refresh` / `check` / `--self-test` |
| `kit/checks/tests/pair_rules.py` | правила пары «запрос — заготовка», ворота и самопроверка (Q-полнота) |
| `kit/checks/tests/new_request.py` | создание пары запрос→заготовка и строки журнала с precheck (парность 77K) |
| `kit/CHECKS.md` | сгенерированный список 27 блоков приёмки из `kit/rules/canon/canon.json` |
| `kit/REFERENCE.md` | справочник: таблица возможностей оболочки и границы (вынесено из AGENTS §16) |
| `kit/checks/tests/gen_registry_md.py` | сборка реестров `REGISTRY-FACTS.md` и `REGISTRY-SOURCES.md` из YAML, `--check` |
| `kit/checks/tests/inbox_to_txt.py` | TXT-first: копии тяжёлых файлов инбокса и архива, реестр TXT |
| `kit/checks/tests/verify_txt_pairs.py` | пары «тяжёлый файл → TXT» и реестр `workspace/n0001_ai_tech/n0001_workspace/artifacts/inbox-txt/REGISTRY.md` |
| `kit/checks/tests/sources_status.py` | проверка списка первоисточников «Открыто / Частично / Закрыто» |
| `kit/checks/tests/verify_skill_search.py` | формальный триггер «не хватает умения»: поле состояния, журнал поиска скиллов, кандидат |
| `kit/checks/tests/verify_impact.py` | импакт ответов на реестры F/S (`**Импакт:** F-…, S-…`) |
| `kit/checks/tests/verify_roles.py` | структура шести `ROLE.md`, их machine-контракты в `roles/contracts.json`, полномочия и запреты, ссылки из `ROLES.md`, отсутствие копий общих навыков, записи назначений ролей |
| `kit/checks/tests/aggregate_trajectories.py` | read-only агрегатор DSH-траекторий в `workspace/n0001_ai_tech/n0001_workspace/artifacts/metrics/summary.json`: usage, шаги, tool calls, повторы, approvals, compaction; без текстов сообщений |
| `kit/checks/tests/weekly_monitor.py` | дешёвый недельный монитор методолога без LLM и сети: сигналы по локальным метрикам, `git log`, временным файлам → `workspace/n0001_ai_tech/n0001_workspace/artifacts/metrics/weekly-signal.json`; `--self-test` |
| `kit/checks/tests/check_application_packs.py` | пакеты заявок: папка только для активного адресата, реестр `APPLICATIONS.md` |
| `kit/checks/tests/verify_facts.py` | реестр фактов `workspace/n0001_ai_tech/n0001_workspace/artifacts/facts.yaml` (если заведён) |
| `kit/checks/tests/gen_answers_index.py` | индекс архивных ответов `workspace/n0001_ai_tech/n0001_workspace/artifacts/cases/ANSWERS-INDEX.md` и проверка |
| `kit/checks/tests/verify_questions.py` | проверка вопросов владельцу: нумерация, «Ответ:», порядок, без таблиц |
| `kit/checks/tests/verify_inbox.py` | 18-я проверка приёмки: зоны, журнал, пары, Q-полнота, депозиты/кейсы, TXT-пары, первоисточники, факты, индекс ответов |
| `kit/checks/tests/selftest_inbox.py` | e2e-самопроверка цикла инбокса на песочнице |
| `kit/checks/tests/check_uncommitted.py` | гейт перед массовой правкой: незакоммиченные файлы в зоне |

## `kit/knowledge/` — база знаний

| Файл | Назначение |
|---|---|
| `hub/knowledge/facts/facts.yaml` | реестр фактов: F-ID, утверждение, источник, уровень, статус, дата сверки — главный итоговый артефакт |
| `hub/knowledge/registries/skill_catalogs.yaml` | allowlist каталогов для глобального поиска скиллов (только чтение) |
| `hub/collection/sources/sources.yaml` | реестр источников: S-ID, тип, адрес, локальный путь, лицензия, статус |
| `hub/knowledge/organization/practices/registry.json` | реестр P-NNN: триггеры, применимость, противопоказания, статус candidate/trial/adopted/deprecated, F-ID и источники |
| `hub/knowledge/hypotheses/hypotheses.yaml` | H-реестр гипотез: H-NNN, goal_id O-NNN, statement, status, metric, due, linked_tasks, evidence_facts |
| `hub/knowledge/facts/REGISTRY-FACTS.md` | сгенерированное представление реестра фактов |
| `hub/collection/sources/REGISTRY-SOURCES.md` | сгенерированное представление реестра источников |
| `hub/knowledge/INDEX.md` | маршрутизатор: какие карточки нужны какому шагу |
| `hub/knowledge/organization/canon/` | карточки канона: книги и правила метода |
| `hub/knowledge/research/external/` | внешние факты со ссылками и датой |
| `hub/knowledge/organization/practices/` | приёмы и практики, проверенные по источникам |
| `hub/knowledge/organization/artifacts/` | эталоны артефактов и разборы примеров |

## Рабочие зоны

| Зона | Назначение |
|---|---|
| `workspace/n0001_ai_tech/n0001_workspace/artifacts/` | данные человека: профиль, артефакты, запросы, решения (не публикуется) |
| `inbox/` | входящие файлы человека: документы, выгрузки, ответы сервисов (не публикуется) |
| `kit/internal/` | материалы проекта-кейса: черновики, отчёты аудитов, архивы запросов |
| `runs/` | песочницы прогонов, в т.ч. `runs/self-01` для приёмки |
| `.dsh/`, `.claude/`, `.agents/` | адаптеры оболочек: только ссылки на `kit/skills/`, копий нет; оболочка собирает из них каталог навыков, в историю не коммитятся |
| `gtm-cofounder/` | подмодуль: чужой проект-образец, свои правила (`.gitmodules`); наш набор им не управляется |

Внутренний слой (`kit/internal/`, не входит в набор пользователя):

| Подпапка | Назначение |
|---|---|
| `kit/internal/draft/` | черновики метода и презентации, отчёты аудитов, заказы на исправление |
| `kit/internal/docs/` | книги и первоисточники, выжимки |
| `kit/internal/research/` | клоны чужих репозиториев для разбора (gitignored) |

`workspace/n0001_ai_tech/n0001_workspace/artifacts/`, `kit/internal/research/`, `runs/`, каталоги оболочек в публичную историю не коммитятся (`.gitignore`).

## Поддержка структуры

1. Новый файл в корне, навык, шаблон или скрипт → строка в этой карте.
2. Удалил файл → удали строку; проверка ловит и пропажу, и устаревшую запись.
3. Числа и статусы — только в `kit/rules/canon/canon.json`; структура — только здесь.
4. Проверка: `python kit/checks/tests/verify_structure.py` (входит в `python kit/checks/verify.py`).

| `kit/templates/management/objective.md` | цель O-NNN |
| `kit/templates/management/plan.md` | план P-NNN |
| `kit/templates/management/week-summary.md` | сводка B-NNN |
