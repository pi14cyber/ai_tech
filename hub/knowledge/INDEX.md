# Индекс базы знаний

**Читать после `kit/AGENTS.md` и `workspace/n0001_ai_tech/n0001_workspace/artifacts/state.md`.** Агент открывает этот файл до содержательных предложений и берёт из базы только те карточки, которые нужны текущему шагу. Целиком база не читается никогда.

Четыре зоны:

| Зона | Что внутри | Кто меняет |
|---|---|---|
| `organization/canon/` | канон метода: выжимки из книг, `[база]` | поставляется с репозиторием |
| `research/external/` | внешние факты со ссылками и датой, `[внешнее]` | пополняется после ресёрча |
| `organization/practices/` | приёмы и рецепты: как делать | пополняется после успешных прогонов |
| `organization/artifacts/` | обезличенные эталоны артефактов | пополняется по согласию |

Тяжёлые первоисточники и полные тексты книг — у автора набора, в публичный набор не входят; карточки ссылаются на них строкой и главой, но не дублируют текст.

## Маршрутизатор

| Файл | Тип и уровень | О чём | На каком шаге открывать |
|---|---|---|---|
| `organization/canon/thiel_monopoly.md` | канон, `[база]` | монополия, конкуренция, где искать незанятое | 01-field-filter |
| `organization/canon/fitzpatrick_momtest.md` | канон, `[база]` | три вида шума, вопросы о прошлом, обязательства, шкала сигнала | 00-onboarding-interview, 03-prevalidation, 05-validation-gate |
| `organization/canon/blank_custdev.md` | канон, `[база]` | четыре этапа Customer Development, критерии выхода, границы применимости | 05-validation-gate, 02-hadi-hypothesis |
| `organization/canon/hadi_cycles.md` | канон, `[база]` | HADI-цикл: четыре этапа, формула гипотезы, нормы 20–30%, типовые ошибки | 02-hadi-hypothesis |
| `research/external/networking_practices.md` | внешнее, `[внешнее]` | числа по каналам доступа, размеру списка, форме сообщения, пределам рассылок | 06-access |
| `research/external/source_addresses.md` | внешнее, `[внешнее]` | адреса 19 arXiv-препринтов и 23 документов; кандидаты ссылок, агентом не открывались | 03-prevalidation, m4-external-check |
| `research/external/repo_registry.md` | реестр, `[внешнее]` | репозитории, которые агент может клонировать сам: лицензия, что даёт, что взяли, правила клонирования | m1-repo-search, m4-external-check, 03-prevalidation |
| `research/external/contributions.md` | реестр, `[внешнее]` | что взято из внешних источников и где это лежит в наборе | m3-judge, m4-external-check |
| `research/external/agent_harness_practices_2026.md` | внешнее, `[внешнее]` | практики агентных харнессов: сущности, раскладка файлов, ворота, независимый судья, слепые запросы (ссылки не открывались) | m2-work-router, m3-judge, m4-external-check |
| `research/external/agent_inbox_models_i18n_2026.md` | внешнее, `[внешнее]` | инбокс и защита сырья, видимость навыков, слабые модели, локализация, переносимость, развитие (ссылки не открывались) | m4-external-check, m1-repo-search, 08-documents |
| `research/external/harness_engineering_primary_sources_2026.md` | внешнее, `[внешнее]` | сводка 10 локальных оригиналов по harness engineering: формула Agent = Model + Harness, долгие агенты, генератор/оценщик, контекст-инжиниринг | m4-external-check, m2-work-router |
| `research/external/harness_engineering_repos_2026.md` | внешнее, `[внешнее]` | разбор трёх клонов: курс learn-harness-engineering, awesome-каталог, две книги по Claude Code и Codex | m2-work-router, m4-external-check |
| `research/external/harness_engineering_papers_2026.md` | внешнее, `[внешнее]` | arXiv 2609.00006: анатомия 11 харнессов (7 подсистем, 29 паттернов); OpenAI harness engineering: 0 ручного кода, 1 млн строк | m2-work-router, m4-external-check |
| `research/external/capability_gap_practices_2026.md` | внешнее, `[внешнее]` | как определяют нехватку навыка: progressive disclosure, семантический роутер, abstention, метрики, детекторы застревания | m1-repo-search, m2-work-router |
| `research/external/goal_plan_frameworks_2026.md` | внешнее, `[внешнее]` | три слоя: цель агента в харнессе (runtime), глобальные цели человека (OKR), проектные планы задач; практики доказательств и схем | m5-planning-router, m2-work-router |
| `organization/practices/russian_text.md` | практика, `[внешнее]` | типографика, канцелярит, признаки машинного текста, оценка, редполитика | 04-mvp-artifact, 07-conversation, 08-documents, m6-prompt-audit |

## План пополнения

| Файл | Тип | Состояние |
|---|---|---|
| `organization/canon/blankdorf_worksheets.md` | канон | каталог рабочих листов — в материалах автора набора |
| `research/external/rates_ai_vs_human.md` | ресёрч | ждёт повторного прохода: вопросы `Q1.1`–`Q1.3` |
| `research/external/unstandardized_fields.md` | ресёрч | ждёт повторного прохода: вопросы `Q1.1`–`Q1.3` |
| `research/external/agent_skills_spec.md` | ресёрч | ждёт повторного прохода: вопросы `Q1.3`–`Q1.5` |
| `research/external/software_integrations.md` | ресёрч | снят 19.10.2026: покрыт карточкой `documents_tools` |
| `research/external/networking_practices.md` | ресёрч | **готова** 20.10.2026 из ответа внешнего исследователя |
| `research/external/source_addresses.md` | реестр | **готова частично** 21.10.2026: 4 ключевых источника проверены копиями (arXiv 2608.27646v1, SR 26-2, ISO 9001:2026, CDC Ch.7); остальные 38 адресов — кандидаты |
| `research/external/documents_tools.md` | ресёрч | ждёт повторного прохода: вопросы `Q1.1`–`Q1.6` |
| `research/external/conversation_practices.md` | ресёрч | ждёт повторного прохода: вопросы `Q1.1`–`Q1.4` |
| `research/external/agent_tooling.md` | ресёрч | ждёт повторного прохода по заданию 11: ответ есть, адресов нет; материал — внутренний разбор инструментов агента |
| `organization/practices/blind_research_prompts.md` | практика | правила готовы в навыке `03-prevalidation` |
| `organization/practices/pretext_mvp_patterns.md` | практика | нужен живой прогон |

## Как пополняется

1. **После внешнего ресёрча.** Ответ исследователя разбирается, подтверждённые факты со ссылками выжимаются в карточку `research/external/` и регистрируются здесь.
2. **После успешного разговора.** Если артефакт открыл дверь и принёс обязательство, агент предлагает сохранить его обезличенную структуру в `organization/practices/`.
3. **При добавлении источника.** Пользователь кладёт файл в `workspace/n0001_ai_tech/n0001_workspace/artifacts/sources/`, агент выжимает карточку по шаблону `kit/templates/knowledge/knowledge-card.md`; оригинал остаётся в `workspace/n0001_ai_tech/n0001_workspace/artifacts/sources/`, карточка идёт в `hub/knowledge/`.

## Проверка

```
python kit/checks/tests/verify_knowledge.py
```

Проверяет: паспорт каждой карточки, срок годности, соответствие индекса и файлов в обе стороны, объём карточки.
