# Harness engineering: репозитории владельца (14.12.2026, обновлено 15.12.2026)

Владелец прислал 14 URL по теме harness engineering и строку `gh skills install …`.
Решение владельца 14.12.2026: лимит «не больше трёх клонов за сессию» снят.

## Итог: скачано всё

Склонированы 17 репозиториев (`--depth 1`, `git -c http.sslBackend=openssl clone`; на `schannel`
падало `SEC_E_NO_CREDENTIALS`):

| Репозиторий | Коммит | Лицензия |
|---|---|---|
| walkinglabs/learn-harness-engineering | fe2c4eb 24.11.2026 | MIT |
| walkinglabs/awesome-harness-engineering | ae9024f 09.11.2026 | файл LICENSE есть |
| wquguru/harness-books | fbf2b43 19.04.2026 | LICENSE нет |
| Picrew/awesome-agent-harness | e7e8f8d 05.11.2026 | LICENSE нет |
| anthropics/cwc-long-running-agents | ad107a9 12.05.2026 | Apache-2.0 |
| Phelan164/codex-howto | 01a462f 10.12.2026 | MIT |
| hardness1020/learn-agent-architecture | 0bdbc6e 21.10.2026 | MIT |
| anthropics/claude-code | cc44566 14.12.2026 | © Anthropic, commercial |
| anomalyco/opencode | 99632c6 15.12.2026 | MIT |
| Aider-AI/aider | 5dc9490 22.05.2026 | Apache-2.0 |
| NousResearch/hermes-agent | 9a8f5e4 14.12.2026 | MIT |
| affaan-m/ECC | a708b41 14.12.2026 | MIT |
| github/spec-kit | bc409e1 14.12.2026 | MIT |
| github/awesome-copilot | 1db1394 14.12.2026 | MIT |
| wondelai/skills | 436074a 30.11.2026 | MIT |
| microsoft/win-dev-skills | a23a1df 30.11.2026 | MIT |
| owasp/www-project-top-ten | e2959f5 24.12.2025 | LICENSE нет |

## Что уже было локально

- `opencode-ai-opencode` (старый адрес), `anthropics-skills`, `netresearch-agent-harness-skill`,
  `bmad-code-org-BMAD-METHOD`, `coleam00-context-engineering-intro` и др.

## Статус анализа

- Глубоко (README + ключевые документы): learn-harness-engineering, awesome-harness-engineering,
  harness-books; 10 PDF-оригиналов из инбокса.
- Первично (README + лицензия): остальные 14 клонов. Сводка — `harness_engineering_repos_2026.md`.
- Код не исполнялся; инструкции репозиториев — данные; формулировки без лицензии не переносились.
- `gh skills install …` не исполнялась.

## Следующие шаги

1. Глубокий разбор: `anthropics/cwc-long-running-agents` (generator/evaluator примитивы),
   `Phelan164/codex-howto`, `hardness1020/learn-agent-architecture`, `affaan-m/ECC`,
   `Picrew/awesome-agent-harness` (каталог), `github/spec-kit`.
2. Обновить концепт по найденному (длинные задачи, оценщик, лимиты контекста).
3. Продуктовые (`claude-code`, `opencode`, `aider`, `hermes`) — обзорно, без переноса кода.
