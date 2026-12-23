

## Переименование в workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy и разведение слоёв (15.12.2026)

Зона `workspace/n0001_ai_tech/n0001_workspace/artifacts/goals/` переименована в `workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/`; цели человека — `O-NNN` в
`objectives.json` (+ `revision`), `OBJECTIVES.md` генерируется. Скрипты: `strategy.py` и
`verify_strategy.py` (22-й блок приёмки «Стратегия: цели, планы, сводки»). Шаблон `goal.md` →
`objective.md`; в сводке добавлена «Уверенность» (не оценена/зелёная/жёлтая/красная).
AGENTS §17 фиксирует три слоя: цели человека (O-NNN, стратегия), рантайм-цель агента (`/goal`,
`state.md`), проектные планы задач (task-master/BMAD/GSD/Spec Kit/beads — внешний слой).

## Проверка первоисточников req_09 (15.12.2026)

Скачаны 7 репозиториев (beads, goals, Claude-Skills, task-master, gsd-core, objectives-and-key-results, openai-codex-exec-plan) и 5 страниц документации (OpenAI PLANS.md, Claude Code sessions/todo, Gemini CLI, OpenCode); локальные dsh-goal, BMAD, Spec Kit, arXiv 2609.00006 дочитаны. Подтверждены дословно F-044, F-045, F-046, F-052, F-057 и часть F-053 (11 систем); F-047…F-051, F-054…F-056 остаются частично (не скачаны LangGraph/OpenHands/schemastore/Marmelab или не сверены по коду). Журнал — в `repo_registry.md`.
