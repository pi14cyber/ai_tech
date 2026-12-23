---
id: goal_plan_frameworks_2026
type: publication
evidence_level: [внешнее]
source_url: "ответ req_09_goal_plan_frameworks (15.12.2026): dsh-goal, OpenAI PLANS.md, OKR-репозитории, task-master/BMAD/GSD/Spec Kit/beads, arXiv 2609.00006; schemastore.org"
date_verified: 2026-12-15
used_in_skills: [m5-planning-router, m2-work-router]
freshness_ttl: 12m
---

# Цели, планы и сводки: три разных слоя (ответ req_09)

Ответ внешнего сервиса на `req_09_goal_plan_frameworks` (15.12.2026); ссылки найдены, полные
тексты не скачивались. Уровень `[внешнее]`, факты F-044…F-057.

## Главное различие

1. **Цель агента в харнессе (runtime goal).** Одна активная цель на сессию или раунд, живёт в
   состоянии сессии/потока: DSH `/goal` (`{id, revision}`, переживает resume/fork, activation
   сбрасывается после рестарта), OpenAI Codex `update_plan`, Claude Code TodoWrite/Task,
   Gemini `write_todos`, LangGraph checkpointer, OpenHands task_id.
2. **Глобальные цели человека (стратегия).** OKR/личные цели на месяцы: JSON-схемы целей и
   ключевых результатов, еженедельные чек-ины с уверенностью red/yellow/green (borghei,
   joelparkerhenderson, goals). Это не рантайм-состояние агента.
3. **Проектные планы задач.** task-master, BMAD, GSD, Spec Kit, beads — PRD → эпики/истории,
   фазы, ворота, git-backed задачи для кодинг-агентов; не личный реестр целей.

Вывод: слово `goal` в харнессе и «цель человека» — разные сущности; в файлах их нельзя
называть одинаково.

## Полезные практики

- **Живой план:** PLANS.md (ExecPlan) с обязательными секциями, включая Validation and Acceptance.
- **Доказательство шага и ворота:** Creator-Verifier, детерминированные проверки; Marmelab —
  только 11 из 246 репозиториев имеют тесты харнесса.
- **Канон и представление:** машинночитаемый JSON/SQLite для состояния + Markdown для чтения;
  свободный Markdown без схемы и revision ведёт к тихой перезаписи статусов (arXiv 2609.00006).
- **Закрытие сессии:** «Land the Plane» в beads — довести состояние до пригодного для передачи.
- **Схемы:** универсальной JSON Schema OKR/Goal/Brief в schemastore.org нет — схему задаём сами.
- **Контекст:** GSD даёт исполнителю волны свежее окно 200k и генерирует fix-планы.

## Что учтено у нас

- Три слоя разведены: цели человека — стратегическая зона `workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/` (`objectives.json`, `O-NNN`), рантайм-цель агента — `/goal` оболочки и `workspace/n0001_ai_tech/n0001_workspace/artifacts/state.md`, проектные планы задач — внешний слой.
- `workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/plans/P-NNN.md`: шаги с доказательствами, сроки, риски, критерий исполнения.
- `workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/week-summaries/B-NNN.md`: прогресс, невыполненное, риски, решение человека, следующий шаг.
- `objectives.json`-подобный канон + генерируемое MD-представление; проверка — `kit/checks/tests/verify_strategy.py`.

## Границы

- Полные тексты репозиториев и статей не читались; числа и схемы взяты из ответа (`частично`).
- Названия и лицензии указаны по ответу; перед заимствованием проверять первоисточник.

## Проверено по первоисточникам (15.12.2026)

После вопроса владельца «ты скачивал?» скачаны и прочитаны 7 репозиториев (beads, goals, Claude-Skills, task-master, gsd-core, objectives-and-key-results, openai-codex-exec-plan) и 5 страниц документации (OpenAI PLANS.md, Claude Code sessions/todo, Gemini CLI, OpenCode); локально уже были dsh-goal, BMAD, Spec Kit и PDF arXiv 2609.00006. Журнал — в `hub/knowledge/research/external/repo_registry.md`, источники S-039…S-057.

Подтверждено дословно: DSH /goal (одна цель на сессию, ctx.goals, pause/resume/block/clear, лимит раундов, process-local activation; id/revision не раскрываются в UI); PLANS.md (Purpose / Big Picture, Validation and Acceptance); borghei OKR (JSON okr_sets, недельные чек-ины Green/Yellow/Red, контр-метрика); goals (плагин Claude Code/Codex, plain files, PACERS, доказательства и решения); beads (MIT, иерархия эпиков, «Land the Plane»); exec-plan (шаблон PLAN.md + AGENTS.md); Spec Kit (служебный feature.json активной фичи); arXiv 2609.00006 (source-code anatomy of eleven production coding harnesses).

Не скачано (таймаут, статус «найдено», факты частично): LangGraph persistence, OpenHands task-tool-set, schemastore.org, Marmelab полный текст, claude-code-ultimate-guide. Не проверялось по коду: оптимистический контроль версий в DSH, 11/246 тестов у Marmelab, «свежее окно 200k» у GSD — оставлено как частично.
