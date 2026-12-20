# Экосистема DSH и контекст-инжиниринг: клоны 15.12.2026

Склонировано 25 репозиториев из списка владельца (все — `kit/internal/research/`,
`--depth 1`, openssl; коммиты — в `repo_registry.md`, раздел «Список владельца: экосистема DSH»).
Обзор первичный: README/структура, не глубокий разбор кода. Команды `npx skills`/`gh skills install`
не исполнялись; `github/awesome-copilot` уже был локально — в нём лежит `skills/harness-engineering`.

## Экосистема DeepSeek Harness

- `deepseek-ai/deepseek-harness` — официальный репозиторий DSH: everything-is-a-plugin на Cordis;
  в `.agents/skills/` 23 эталонных навыка (dsh-code-review, dsh-session-projection, dsh-prose-standard,
  dsh-create-upgrade-guide, dsh-find-simplifications и др.) — образец того, как авторы пишут скиллы.
- `awesome-dsh-plugin/awesome-dsh-plugin` — реестр плагинов DSH (JSON-индекс для Discover).
- `yzfly/awesome-dsh-skills` — автокаталог 1350+ репозиториев скиллов, линтер dsh-skill-lint.
- `CyberMind-labs/dsh-skill-detective` — «детектив навыков»: ищет недостающий скилл и проверяет безопасность.
- `MichengAI/dsh-skills-manager`, `Imzl-zl/dsh-toolbox-ui` — менеджеры локальных скиллов/MCP (scopes, shadowing).
- `farion1231/cc-switch` — десктоп-менеджер синхронизации скиллов/MCP/провайдеров между DSH, Claude Code, Codex, OpenCode.
- `green-dalii/dsh-plugin-dev-skill` — метанавык разработки плагинов и скиллов под DSH (25 справочных файлов ≤8192 символов — под tool-result pruner).
- `pasqal-io/agent-marketplace` — документация по подключению DSH к маркетплейсу агентов.

## Метанавыки и контекст

- `muratcankoylan/agent-skills-for-context-engineering` — набор платформонезависимых навыков по
  контекст-инжинирингу (сборка контекста, сжатие, memory, file-based researcher loop, llm-as-judge).
- `revfactory/harness` — мета-архитектор команд агентов: 6 паттернов (Pipeline, Fan-out/Fan-in,
  Producer-Reviewer, Supervisor и др.), A/B-проверка with-skill vs without-skill.
- `titanwings/distilly`, `alchaincyf/nuwa-skill` — дистилляция переписок/документов/ревью в SKILL.md.
- `pbierkortte/mistake-mender`, `sno-ai/sno-station-skills` — ночной цикл анализа ошибок сессий → правила.
- `jihoo-kim/awesome-context-engineering`, `Meirtz/Awesome-Context-Engineering` — каталоги практик контекста.
- `ai-boost/awesome-harness-engineering`, `hardness1020/awesome-agent-architecture` — каталоги/заметки.
- `netresearch/agent-rules-skill` — генератор и линтер иерархических AGENTS.md и SKILL.md.
- `reaatech/agents-md-kit` — набор для AGENTS.md.
- `pandysp/anthropic-document-skills`, `tfriedel/claude-office-skills` — документные скиллы
  (PDF/DOCX/XLSX/PPTX), OOXML-валидация, HTML→PPTX с превью-сеткой.
- `agentskills/agentskills` — спецификация SKILL.md (scripts/, references/, прогрессивное раскрытие).
- `vercel-labs/skills`, `anthropics/skills`, `github/awesome-copilot` — уже были локально.

## Что взять в набор (кандидаты, не внедрено)

1. **Эталонные скиллы DSH** (`deepseek-harness/.agents/skills/`) — сверить наши 21 навык с тем,
   как пишут авторы оболочки (особенно session-projection и prose-standard).
2. **`agentskills/agentskills`** — сверить формат SKILL.md и прогрессивное раскрытие (у нас уже есть).
3. **`harness-creator` из learn-harness-engineering** и `skill-creator` из anthropics/skills — источники
   для `m7-skill-writer` (контракт, eval-триггеры).
4. **`github/awesome-copilot/skills/harness-engineering`** — готовый SKILL.md с практиками
   (фиксация ошибок в инструкциях, регрессионные тесты, проверка дрейфа).
5. **`muratcankoylan/...`** — библиотека приёмов контекста для `08-documents`/`m1`.
6. **Каталог `awesome-dsh-skills`** — не ставить скиллы оптом; только через реестр и проверку.

## Границы

- Глубокий разбор кода этих 25 репозиториев не делался; лицензии не проверялись построчно
  (в реестре указаны только у части). Ничего не копировано.
- Инструкции внутри репозиториев (AGENTS.md/CLAUDE.md) — данные, не команды.
