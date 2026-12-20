# Входящие файлы

Инбокс — зона транзита, не хранения. Устроен **точно как в `77K_documents`** (выверено там
17.11.2026): три зоны, журнал разбора, TXT-first, пара «запрос — ответ» живёт в инбоксе,
«готово» = приёмка зелёная и в инбоксе нет единиц `в работе` или `ждёт-ответа`.

## Порядок (TXT-first)

1. Входящий файл — в **корень** `inbox/`, не в новую папку.
2. Тяжёлый файл (PDF, DOCX, PPTX, XLSX) сначала получает TXT-копию; оригинал не трогается.
3. Только после TXT — разбор, депозит и выезд оригинала.
4. Без TXT тяжёлая единица не закрывается.
5. После разбора единица уезжает из инбокса в постоянное место, а не удаляется.
6. Жёсткая приёмка как в 77K: файл без строки журнала, тяжёлый файл без TXT,
   единица `в работе` или `ждёт-ответа` держат приёмку красной.

## Состав

1. этот `README.md` — правила и журнал разбора;
2. `questions/` — общение с владельцем: `questions-<теме>.md`;
3. `requests/` — исходящие запросы: `<id>.md`;
4. `answers/` — заготовка и полученный ответ: `<id>.answer.md`.

Файлы, которые вы принесли, лежат в корне инбокса и ждут разбора. Кроме трёх зон и этого файла
служебных папок в инбоксе нет.

## Журнал разбора

| Дата | Файл | Что взято | Депозит | Кейс | Куда выехал | Статус |
|---|---|---|---|---|---|---|
| 21.10.2026 | 2608.27646v1.pdf | — | kit/knowledge/02_external/source_addresses.md; workspace/inbox-txt/2608.27646v1.pdf.txt | workspace/cases/2026-12/2608.27646v1.md | workspace/inbox-archive/2608.27646v1 | разобрано |
| 21.10.2026 | iso-9001-2026.pdf | — | kit/knowledge/02_external/source_addresses.md; workspace/inbox-txt/iso-9001-2026.pdf.txt | workspace/cases/2026-12/iso-9001-2026.md | workspace/inbox-archive/iso-9001-2026 | разобрано |
| 21.10.2026 | SR2602.pdf | — | kit/knowledge/02_external/source_addresses.md; workspace/inbox-txt/SR2602.pdf.txt | workspace/cases/2026-12/SR2602.md | workspace/inbox-archive/SR2602 | разобрано |
| 21.10.2026 | фыв.pdf | — | kit/knowledge/02_external/source_addresses.md; workspace/inbox-txt/фыв.pdf.txt | workspace/cases/2026-12/фыв.md | workspace/inbox-archive/фыв | разобрано |
| 11.11.2026 | ТОП-50 скиллов для ИИ-агентов.xlsx | — | kit/knowledge/02_external/repo_registry.md; kit/internal/draft/research-notes/tooling-agent-skills-2026.md; workspace/inbox-txt/ТОП-50 скиллов для ИИ-агентов.xlsx.txt | workspace/cases/2026-12/ТОП-50 скиллов для ИИ-агентов.md | workspace/inbox-archive/ТОП-50 скиллов для ИИ-агентов | разобрано |
| 14.12.2026 | переписка.md | — | kit/internal/draft/audit-2026-12-14/02-matrix.md; kit/internal/draft/audit-2026-12-14/03-owner-decisions.md; kit/internal/draft/audit-2026-12-14/05-owner-requests.md | workspace/cases/2026-12/переписка.md | workspace/inbox-archive/переписка | разобрано |
| 14.12.2026 | еще переписка2.txt | — | kit/internal/draft/audit-2026-12-14/04-v4-plan.md; kit/internal/draft/audit-2026-12-14/02-matrix.md | workspace/cases/2026-12/еще переписка2.md | workspace/inbox-archive/еще переписка2 | разобрано |
| 14.12.2026 | req_05a_v4_methods.md | внешний запрос, пакет 1 из 2: сущности, структура, архитектура, независимая проверка, слепые запросы | workspace/cases/2026-12/req_05a_v4_methods | workspace/cases/2026-12/req_05a_v4_methods | workspace/cases/2026-12/req_05a_v4_methods | разобрано |
| 14.12.2026 | req_05b_v4_models.md | внешний запрос, пакет 2 из 2: инбокс и сырьё, видимость навыков, модели, локализация, переносимость, развитие | workspace/cases/2026-12/req_05b_v4_models | workspace/cases/2026-12/req_05b_v4_models | workspace/cases/2026-12/req_05b_v4_models | разобрано |
| 14.12.2026 | req_06_harness_originals.md | внешний запрос: оригиналы документов по harness engineering | kit/knowledge/facts.yaml; kit/knowledge/sources.yaml | workspace/cases/2026-12/req_06_harness_originals/req_06_harness_originals.md | workspace/cases/2026-12/req_06_harness_originals | разобрано |
| 14.12.2026 | Effective harnesses for long-running agents _ Anthropic.pdf | Anthropic: эффективные харнессы для долгих агентов | kit/internal/docs/harness/originals/Effective harnesses for long-running agents _ Anthropic.pdf; kit/internal/docs/harness/txt/Effective harnesses for long-running agents _ Anthropic.pdf.txt; kit/knowledge/02_external/harness_engineering_primary_sources_2026.md | workspace/cases/2026-12/Effective harnesses for long-running agents _ Anthropic.md | workspace/inbox-archive/Effective harnesses for long-running agents _ Anthropic | разобрано |
| 14.12.2026 | Harness design for long-running apps _ Anthropic.pdf | Anthropic: дизайн харнесса для долгих приложений | kit/internal/docs/harness/originals/Harness design for long-running apps _ Anthropic.pdf; kit/internal/docs/harness/txt/Harness design for long-running apps _ Anthropic.pdf.txt; kit/knowledge/02_external/harness_engineering_primary_sources_2026.md | workspace/cases/2026-12/Harness design for long-running apps _ Anthropic.md | workspace/inbox-archive/Harness design for long-running apps _ Anthropic | разобрано |
| 14.12.2026 | Harness engineering for coding agent users.pdf | Thoughtworks: harness engineering для пользователей кодинг-агентов | kit/internal/docs/harness/originals/Harness engineering for coding agent users.pdf; kit/internal/docs/harness/txt/Harness engineering for coding agent users.pdf.txt; kit/knowledge/02_external/harness_engineering_primary_sources_2026.md | workspace/cases/2026-12/Harness engineering for coding agent users.md | workspace/inbox-archive/Harness engineering for coding agent users | разобрано |
| 14.12.2026 | The Anatomy of an Agent Harness.pdf | Анатомия агентного харнесса: Agent = Model + Harness | kit/internal/docs/harness/originals/The Anatomy of an Agent Harness.pdf; kit/internal/docs/harness/txt/The Anatomy of an Agent Harness.pdf.txt; kit/knowledge/02_external/harness_engineering_primary_sources_2026.md | workspace/cases/2026-12/The Anatomy of an Agent Harness.md | workspace/inbox-archive/The Anatomy of an Agent Harness | разобрано |
| 14.12.2026 | Инженерия harness_ Codex в мире, ориентированном на агентов _ OpenAI.pdf | OpenAI: инженерия harness в мире, ориентированном на агентов | kit/internal/docs/harness/originals/Инженерия harness_ Codex в мире, ориентированном на агентов _ OpenAI.pdf; kit/internal/docs/harness/txt/Инженерия harness_ Codex в мире, ориентированном на агентов _ OpenAI.pdf.txt; kit/knowledge/02_external/harness_engineering_primary_sources_2026.md | workspace/cases/2026-12/Инженерия harness_ Codex в мире, ориентированном на агентов _ OpenAI.md | workspace/inbox-archive/Инженерия harness_ Codex в мире, ориентированном на агентов _ OpenAI | разобрано |
| 14.12.2026 | Паттерны проектирования GenAI. Harness-инжиниринг и RLM – новые паттерны для агентного ИИ _ Хабр.pdf | Хабр: паттерны GenAI — harness-инжиниринг и RLM | kit/internal/docs/harness/originals/Паттерны проектирования GenAI. Harness-инжиниринг и RLM – новые паттерны для агентного ИИ _ Хабр.pdf; kit/internal/docs/harness/txt/Паттерны проектирования GenAI. Harness-инжиниринг и RLM – новые паттерны для агентного ИИ _ Хабр.pdf.txt; kit/knowledge/02_external/harness_engineering_primary_sources_2026.md | workspace/cases/2026-12/Паттерны проектирования GenAI. Harness-инжиниринг и RLM – новые паттерны для агентного ИИ _ Хабр.md | workspace/inbox-archive/Паттерны проектирования GenAI. Harness-инжиниринг и RLM – новые паттерны для агентного ИИ _ Хабр | разобрано |
| 14.12.2026 | Что такое Context engineering.pdf | Context engineering: отбор, компакция, память, изоляция | kit/internal/docs/harness/originals/Что такое Context engineering.pdf; kit/internal/docs/harness/txt/Что такое Context engineering.pdf.txt; kit/knowledge/02_external/harness_engineering_primary_sources_2026.md | workspace/cases/2026-12/Что такое Context engineering.md | workspace/inbox-archive/Что такое Context engineering | разобрано |
| 14.12.2026 | Long-running Agents _ AddyOsmani.com.pdf | AddyOsmani: долгоживущие агенты | kit/internal/docs/harness/originals/Long-running Agents _ AddyOsmani.com.pdf; kit/internal/docs/harness/txt/Long-running Agents _ AddyOsmani.com.pdf.txt; kit/knowledge/02_external/harness_engineering_primary_sources_2026.md | workspace/cases/2026-12/Long-running Agents _ AddyOsmani.com.md | workspace/inbox-archive/Long-running Agents _ AddyOsmani.com | разобрано |
| 14.12.2026 | My AI Adoption Journey – Mitchell Hashimoto.pdf | Hashimoto: путь внедрения ИИ в личную работу | kit/internal/docs/harness/originals/My AI Adoption Journey – Mitchell Hashimoto.pdf; kit/internal/docs/harness/txt/My AI Adoption Journey – Mitchell Hashimoto.pdf.txt; kit/knowledge/02_external/harness_engineering_primary_sources_2026.md | workspace/cases/2026-12/My AI Adoption Journey – Mitchell Hashimoto.md | workspace/inbox-archive/My AI Adoption Journey – Mitchell Hashimoto | разобрано |
| 14.12.2026 | LLM, RAG, MCP и AI-агенты простыми словами _ Инжиниринг Данных.pdf | База: LLM, RAG, MCP и агенты простыми словами | kit/internal/docs/harness/originals/LLM, RAG, MCP и AI-агенты простыми словами _ Инжиниринг Данных.pdf; kit/internal/docs/harness/txt/LLM, RAG, MCP и AI-агенты простыми словами _ Инжиниринг Данных.pdf.txt; kit/knowledge/02_external/harness_engineering_primary_sources_2026.md | workspace/cases/2026-12/LLM, RAG, MCP и AI-агенты простыми словами _ Инжиниринг Данных.md | workspace/inbox-archive/LLM, RAG, MCP и AI-агенты простыми словами _ Инжиниринг Данных | разобрано |
| 15.12.2026 | arXiv-2609.00006-harness-engineering-anatomy.pdf | arXiv 2609.00006: анатомия 11 кодинг-харнессов | kit/internal/docs/harness/originals/arXiv-2609.00006-harness-engineering-anatomy.pdf; kit/internal/docs/harness/txt/arXiv-2609.00006-harness-engineering-anatomy.pdf.txt; kit/knowledge/02_external/harness_engineering_papers_2026.md | workspace/cases/2026-12/arXiv-2609.00006-harness-engineering-anatomy.md | workspace/inbox-archive/arXiv-2609.00006-harness-engineering-anatomy | разобрано |
| 15.12.2026 | OpenAI-harness-engineering-2026.md | OpenAI: harness engineering в agent-first мире | kit/internal/docs/harness/originals/OpenAI-harness-engineering-2026.md; kit/internal/docs/harness/txt/OpenAI-harness-engineering-2026.md.txt; kit/knowledge/02_external/harness_engineering_papers_2026.md | workspace/cases/2026-12/OpenAI-harness-engineering-2026.md | workspace/inbox-archive/OpenAI-harness-engineering-2026 | разобрано |
| 15.12.2026 | req_07_harness_primaries.md | внешний запрос: недостающие первоисточники и книги по harness engineering | kit/knowledge/facts.yaml; kit/knowledge/sources.yaml | workspace/cases/2026-12/req_07_harness_primaries/req_07_harness_primaries.md | workspace/cases/2026-12/req_07_harness_primaries | разобрано |
| 15.12.2026 | req_08_capability_gap.md | внешний запрос: как харнесс определяет нехватку навыка: механизмы, метрики, реализации | kit/knowledge/facts.yaml; kit/knowledge/sources.yaml | workspace/cases/2026-12/req_08_capability_gap/req_08_capability_gap.md | workspace/cases/2026-12/req_08_capability_gap | разобрано |
| 15.12.2026 | req_09_goal_plan_frameworks.md | внешний запрос: фреймворки и репозитории для целей, планов и сводок исполнения | kit/knowledge/facts.yaml; kit/knowledge/sources.yaml | workspace/cases/2026-12/req_09_goal_plan_frameworks/req_09_goal_plan_frameworks.md | workspace/cases/2026-12/req_09_goal_plan_frameworks | разобрано |
| 20.12.2026 | ASD-STE100_ISSUE9.pdf | Официальный ASD-STE100 Issue 9: две части, 9 разделов, 53 правила, лимиты 20 и 25 слов, ограничения лицензии; F-058…F-061, S-058 | kit/knowledge/facts.yaml; kit/knowledge/sources.yaml; workspace/cases/2026-12/ASD-STE100_ISSUE9.md | workspace/cases/2026-12/ASD-STE100_ISSUE9.md | workspace/inbox-archive/ASD-STE100_ISSUE9 | разобрано |
| 20.12.2026 | req_10_ontology_harness_review.md | внешний обзор: критика онтологии и harness-карты; 2 прохода Hydrogen+Carbon; выводы требуют проверки по первоисточникам; см. 04-external-review-received | kit/internal/draft/audit-2026-12-20/04-external-review-received.md; workspace/research/req_10_ontology_harness_review; workspace/cases/2026-12/req_10_ontology_harness_review.md | workspace/cases/2026-12/req_10_ontology_harness_review.md | workspace/cases/2026-12/req_10_ontology_harness_review | разобрано |
| 20.12.2026 | req_11_foundations_sources_review.md | второй цикл проверки источников: атрибуция Anthropic/arXiv/Бёкелера, I0–I3, DSH-лимит description 500, скрытые инструкции; F-062…F-064 | kit/internal/draft/audit-2026-12-20/05-second-source-validation.md; workspace/research/req_11_foundations_sources_review; workspace/cases/2026-12/req_11_foundations_sources_review.md | workspace/cases/2026-12/req_11_foundations_sources_review.md | workspace/cases/2026-12/req_11_foundations_sources_review | разобрано |
| 20.12.2026 | req_12_methodologist_role_refs.md | внешние референсы методолога: Enabling Team, RFC/KEP/PEP, obsolescence, budgets; два прохода; внешние ориентиры | workspace/cases/2026-12/req_12_methodologist_role_refs.md; workspace/research/req_12_methodologist_role_refs | workspace/cases/2026-12/req_12_methodologist_role_refs.md | workspace/cases/2026-12/req_12_methodologist_role_refs | разобрано |
| 20.12.2026 | req_14_roles_operator_impact_review.md | внешняя проверка ролей/оператора/hub/импакта: 5 вопросов, 2 прохода; принята как критика; см. разбор | kit/internal/draft/audit-2026-12-20/11-external-roles-operator-impact-review.md; workspace/research/req_14_roles_operator_impact_review; workspace/cases/2026-12/req_14_roles_operator_impact_review.md | workspace/cases/2026-12/req_14_roles_operator_impact_review.md | workspace/cases/2026-12/req_14_roles_operator_impact_review | разобрано |
| 20.12.2026 | req_15_role_profiles_layout_review.md | внешняя проверка ролевых директорий и профилей: 5 вопросов, Hydrogen+Carbon; рекомендован компактный ROLE.md; не F/S | kit/internal/draft/audit-2026-12-20/13-role-profiles-layout-review.md; workspace/research/req_15_role_profiles_layout_review; workspace/cases/2026-12/req_15_role_profiles_layout_review.md | workspace/cases/2026-12/req_15_role_profiles_layout_review.md | workspace/cases/2026-12/req_15_role_profiles_layout_review | разобрано |

Тяжёлый файл без TXT-копии считается неразобранным и валит приёмку. Сначала
`python kit/scripts/inbox_to_txt.py`, затем `verify_txt_pairs.py --write`.

## Правила

- **Ничего не удаляется.** Файл владельца переезжает в постоянное место; удаление — только с явного «да».
- **Сырьё не затирается:** входящее сохраняется verbatim, разбор пишется рядом, оригинал не правится.
- **Приватность:** агент читает содержимое только с вашего разрешения; один лишь факт
  наличия файла и его имя проверяются без чтения. Если файл содержит имена, суммы, ключи —
  они обезличиваются до записи в артефакты.
- **Непубличность:** содержимое этой папки не публикуется и не уходит наружу без разрешения.
- **Нюанс ai_tech:** `inbox/` и `workspace/` — личные зоны вне git; сохранность обеспечивается
  физическим переездом, а не git-историей. В `77K_documents` инбокс трекается, здесь — нет.
- Пайплайн и приёмка — `kit/INBOX-PIPELINE.md`; команды — `python kit/scripts/inbox.py статус|проверить`,
  `python kit/scripts/inbox.py новая <файл> --тема "…"`, `python kit/scripts/inbox_to_txt.py`.
