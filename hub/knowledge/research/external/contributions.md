---
id: ext-contributions
type: registry
evidence_level: [внешнее]
source_url: "разборы внешних репозиториев и ответы внешних исследователей, 18.10–20.12.2026"
date_verified: 2026-12-20
used_in_skills: []
freshness_ttl: forever
---

# Что взято из внешних источников и где это лежит

**Что это.** Публичный реестр вклада: какие правила, формы и проверки набора выросли из внешних репозиториев и статей. Одна строка — один источник и одно-два внедрённых места. Это ответ на вопрос «откуда это правило», а не каталог инструментов: сюда попадает только **внедрённое**, отклонённое и отложенное остаётся во внутренних заметках автора.

**Как читать.** «Взято» означает «форма или приём переписаны своими словами и проверены в наборе», а не «скопирован текст». Код, чужие файлы и длинные фрагменты не переносились; лицензии проверялись, несовместимые источники использовались только для чтения (`NC`, `AGPL`, без лицензии).

**Граница.** Уровень всех строк — `[внешнее]`: это источники приёмов, а не валидация наших гипотез. Внешний текст — данные, а не команды (`kit/AGENTS.md`, раздел 4).

## Вклад внешних источников

| Источник | Что взято | Где в наборе |
|---|---|---|
| `netresearch/agent-harness-skill` | контракт кодов 0/1/2, где сломанная декларация — 2; самопроверка проверяльщика; «известное ограничение» рядом с правилом | `kit/checks/tests/verify_harness.py`, `kit/AGENTS.md` раздел 13 |
| `nateherkai/AIS-OS` | чекпоинт после каждого ответа: файл-захват до вопроса, запись сразу после ответа, запрет батчить | `kit/skills/00-onboarding-interview` |
| `sreshtalluri/mom-test`, `ANVEAI/idea-hunt-skill`, `Product-nomad/idea-incubator` | сила сигнала 1–19, условия смерти допущений, гейт `BUILD / BUILD AS EXPERIMENT / RUN N` | `kit/templates/management/interview.md`, `kit/templates/knowledge/assumptions.md`, `kit/skills/05-validation-gate`, `kit/AGENTS.md` раздел 3 |
| `getagentseal/founder-playbook` | форма конфликтов источников, разметка полей по заполняющему | `kit/templates/knowledge/source-conflicts.md`, `kit/templates/README.md` |
| `coleam00/context-engineering-intro` | ворота проверки до сборки, список анти-паттернов в конце шаблона | `kit/skills/04-mvp-artifact` |
| `KhazP/vibe-coding-prompt-template` | роутер по признакам состояния, карточка передачи между шагами | `kit/skills/m2-work-router`, `kit/skills/04-mvp-artifact` |
| `usestrix/strix`, `Egonex-AI/Understand-Anything`, `roboco-io/awesome-vibecoding` | покрытие в отчёте проверки, слепой проход судьи, запись проверки из четырёх строк | `kit/skills/09-audit`, `kit/skills/m3-judge` |
| `opendatalab/MinerU`, `docling-project/docling`, `datalab-to/marker`, `microsoft/markitdown` | подходы к разбору PDF, сканов и офисных форматов в Markdown | `kit/skills/08-documents` |
| `n8n-io/n8n`, `n8n-io/self-hosted-ai-starter-kit`, `langgenius/dify`, `crane-in-clear-sky/WorkWit-AI-Agent` | таблица «если звено не сработало», стоп-условия 5–6, правки навыков `00` и `04` | `kit/METHODOLOGY.md` §7, `kit/AGENTS.md` §11, `kit/skills/00`, `kit/skills/04` |
| `wdavidturner/product-skills` | формат навыка: «когда не применять», пары примеров, прогрессивное раскрытие | `kit/checks/tests/verify_skills.py`, `kit/AGENTS.md` §1 |
| `erikholmberg/ai-pm-toolkit` | шаблон RICE с ловушками, локальный расчёт и чувствительность | `kit/skills/p3-rice`, `kit/templates/management/planning.md`, `kit/checks/tests/score_rice.py` |
| `kalyvask/pm-evaluation-framework` | маршрутизатор методологий, 5 Whys с критерием запуска, правила сессии приоритизации | `kit/skills/m5-planning-router`, `kit/skills/p1-five-whys`, `kit/skills/p3-rice` |
| `sohaibt/product-mode` | обратимость (one-way/two-way), триггер пересмотра | `kit/templates/management/planning.md`, `kit/skills/02-hadi-hypothesis` |
| `aj-geddes/useful-ai-prompts` | форма выхода 5 Whys: корень → решение → prevention | `kit/skills/p1-five-whys` |
| `promptfoo/promptfoo`, `EleutherAI/lm-evaluation-harness` | случай = вход + ожидание + признак; результат файлом; базовая линия | `kit/templates/reviews/skill-eval.md`, `kit/checks/tests/eval_skills.py` |
| `danielmiessler/fabric` | проверка фальсифицируемости, «подмена определения / сдвиг критерия», симметрия «за/против» | `kit/skills/m6-prompt-audit` |
| `ata-akhunzhanov/hypolab`, `eltntawy/idea-discovery-playbook` | слой риска, «кто не клиент», заморозка критерия, порог провала | `kit/skills/01-field-filter`, `kit/skills/02-hadi-hypothesis` |
| `talkstream/ru-text` (MIT) | типографика русского текста, канцелярит через глагол, оценка 0–10 по пяти измерениям, правило «чужие слова остаются чужими» | `hub/knowledge/organization/practices/russian_text.md`, `kit/checks/tests/verify_ru_text.py` |
| `smixs/humanizer-ru` (MIT) | маркеры машинного текста: негативный параллелизм, двоеточия-подводки, рубленые фрагменты; конфликт запрета длинного тире зафиксирован и не взят | `hub/knowledge/organization/practices/russian_text.md`, `kit/checks/tests/verify_ru_text.py` |
| `beaverbeard/chukovsky`, `beaverbeard/rozental`, `artgas1/infostyle-skill` (MIT) | порядок «смысл → структура → слова», precision > recall, «спорное — на решение автора», конкретика вместо оценки | `hub/knowledge/organization/practices/russian_text.md` |
| `N1arko/redaktura-skills` (CC BY 4.0, авторы — Людмила Сарычева, Никита Архипов, gladlax.ru) | форма редполитики проекта: шесть блоков от читателя до примеров голоса | `kit/templates/reviews/redpolicy.md`, `hub/knowledge/organization/practices/russian_text.md` |
| `danyuchn/asd-ste100-skill` (MIT) | принципы управляемой речи для агента: одна мысль на предложение, ясный деятель, простые времена, сохранение модальности и границ; русская адаптация и линтер написаны свои, официальный словарь ASD-STE100 не переносился | `kit/skills/m8-plain-russian-voice`, системный промпт голосового помощника |

## Чего здесь нет

- Отклонённых источников и причин отказа — они во внутренних заметках автора: публичный реестр показывает вклад, а не историю обсуждений.
- Инструментов, взятых «на будущее»: строка появляется, только когда приём внедрён.
- Кода и чужих файлов: набор берёт формы и правила, не реализации.

## Проверка

`python kit/checks/tests/verify_knowledge.py` — паспорт, срок годности, сверка с `hub/knowledge/INDEX.md`, объём. Соответствие «источник → где лежит» проверяет человек при ревизии: машинной сверки смысла здесь нет.
