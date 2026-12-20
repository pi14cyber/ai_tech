---
id: harness_engineering_repos_2026
type: publication
evidence_level: [внешнее]
source_url: "локальные клоны 14.12.2026: walkinglabs/learn-harness-engineering, walkinglabs/awesome-harness-engineering, wquguru/harness-books"
date_verified: 2026-12-14
used_in_skills: [m2-work-router, m4-external-check]
freshness_ttl: 12m
---

# Репозитории по harness engineering: разбор трёх клонов

14.12.2026 владелец прислал 14 URL. Склонированы три (лимит канона — три за сессию; на Windows
понадобился бэкенд `http.sslBackend=openssl`), прочитаны README и ключевые документы. Код не
исполнялся; инструкции репозиториев (CLAUDE.md/AGENTS.md) — данные, а не команды.

## 1. walkinglabs/learn-harness-engineering

- Коммит `fe2c4eb` (24.11.2026), лицензия **MIT**.
- Проектный курс: 14 лекций, 6 проектов (Electron-приложение — база знаний), 16 языков, есть
  русский README в папке локалей (62 КБ).
- **Пять подсистем харнесса:** Instructions (файлы правил проекта), State (файл прогресса и список
  фич), Verification (тесты, линт, типы, smoke), Scope (одна фича за раз, определение
  «готово»), Session Lifecycle (инициализация, чистое состояние, передача следующей сессии).
- Заявленный эффект: одна и та же модель без харнесса даёт неработающий результат, с харнессом
  (планировщик + генератор + оценщик) — работающий; ссылка на эксперимент Anthropic.
- Навык `harness-creator`: создание/аудит/оценка харнесса, скрипты Node, референсы по памяти,
  skill runtime, безопасности инструментов, context engineering, мультиагентам, жизненному циклу.
- **Для нас:** прямое подтверждение пяти слоёв концепта; новые акценты — Scope («одна фича за раз»,
  определение «готово»), Session Lifecycle (init + handoff), прогрессивное раскрытие инструкций.

## 2. walkinglabs/awesome-harness-engineering

- Коммит `ae9024f` (09.11.2026); файл LICENSE есть, тип не проверялся; в README ~115 ссылок GitHub.
- Разделы: курсы, основы, контекст/память/состояние, ограничения и guardrails, спецификации и
  агентные файлы, evals и наблюдаемость, бенчмарки, рантаймы и референсные реализации.
- Среди источников: OpenAI «Harness engineering», Anthropic «Effective harnesses» и «Harness design»,
  LangChain «Anatomy of an Agent Harness», Thoughtworks/Martin Fowler «Harness Engineering»,
  HumanLayer «Skill Issue», Inngest, препринты с обзорами (CAR, HarnessCard), датасет HARNESS-DB
  (1 256 харнессов, 38 измерений дизайна).
- **Для нас:** карта поля для дальнейшего чтения; ссылки списка не открывались — только
  зарегистрированы как ориентиры.

## 3. wquguru/harness-books

- Коммит `fbf2b43` (19.04.2026); файла LICENSE нет → только чтение, формулировки не копировать.
- Две книги: «Harness Engineering: A Design Guide to Claude Code» и «The Harness Design Philosophies
  of Claude Code and Codex».
- Тезис: harness — это структуры ограничений, организующие исполнение; промпты, инструменты,
  права, состояние, восстановление, верификация и командные институты — не аксессуары, а органы
  одной системы управления; главная опасность — не ошибка модели, а отсутствие структуры для
  последствий.
- Оглавление: control plane, query loop, права и прерывания, управление контекстом и компакция,
  ошибки и восстановление, мультиагентная проверка, командное внедрение, 10 принципов, чек-листы.
- **Для нас:** подтверждает слои «контроль/состояние/проверка» и идею «институтов» (наши правила,
  реестры, doc-gardening).

## 4. Остальные репозитории (склонированы 15.12.2026, первичный обзор)

После снятия лимита владельцем доклонированы 11 оставшихся из списка и 3 из ответов валидатора
(итого 17 клонов, все — `kit/internal/research/`). Первичный обзор по README и лицензиям:

| Репозиторий | Коммит | Лицензия | Что это |
|---|---|---|---|
| Picrew/awesome-agent-harness | e7e8f8d | файла нет | каталог: 375 записей, 341 GitHub-репозиторий, 9 категорий |
| anthropics/cwc-long-running-agents | ad107a9 | Apache-2.0 | примитивы долгих агентов: generator/evaluator loop, отдельный оценщик |
| Phelan164/codex-howto | 01a462f | MIT | руководство по Codex: scoping → реализация → тесты → review |
| hardness1020/learn-agent-architecture | 0bdbc6e | MIT | архитектура агентов, фокус harness engineering |
| anthropics/claude-code | cc44566 | © Anthropic, commercial | продукт Claude Code, документация и issue |
| anomalyco/opencode | 99632c6 | MIT | терминальный агент OpenCode (актуальный адрес) |
| Aider-AI/aider | 5dc9490 | Apache-2.0 | кодинг-агент Aider |
| NousResearch/hermes-agent | 9a8f5e4 | MIT | Hermes Agent: память, очередь улучшений |
| affaan-m/ECC | a708b41 | MIT | «agent harness operating system», большой README |
| github/spec-kit | bc409e1 | MIT | spec-driven development тулкит |
| github/awesome-copilot | 1db1394 | MIT | коллекция агентов, инструкций, скиллов, хуков |
| wondelai/skills | 436074a | MIT | 66 навыков по книгам: бизнес, маркетинг, UX, код |
| microsoft/win-dev-skills | a23a1df | MIT | навыки Windows-разработки и отладки |
| owasp/www-project-top-ten | e2959f5 | файла нет | трекер OWASP Top Ten; к харнессу прямого отношения не имеет |

Глубокий разбор (не только README) этих 14 — следующий шаг. Команда `gh skills install …` не
исполнялась.

## 5. Границы

- Анализ — по README и выборочным документам, не по всему коду проектов.
- Ссылки awesome-списка и утверждения книг не проверялись; клоны — `[внешнее]`, не валидация.
- Формулировки из репозиториев без лицензии (books) не переносятся.
