# Шаблоны

Пустые формы, которые заполняются в `workspace/n0001_ai_tech/n0001_workspace/artifacts/`. Агент **никогда не пишет в `kit/templates/`**: он копирует нужный шаблон в `workspace/n0001_ai_tech/n0001_workspace/artifacts/` и заполняет копию.

**Сколько их:** 38 шаблонов (без этого README). Число и таблицу сверяет машинно `kit/checks/tests/verify_consistency.py`.

## Что здесь лежит

| Шаблон | Кто заполняет в основном | Куда копируется |
|---|---|---|
| `management/profile.md` | агент из базы и из ответов человека | `workspace/n0001_ai_tech/n0001_workspace/artifacts/profile.md` |
| `management/state.md` | агент ведёт; режим, контур и статусы артефакта подтверждает человек | `workspace/n0001_ai_tech/n0001_workspace/artifacts/state.md` |
| `knowledge/activity-map.md` | агент по данным замера, человек подтверждает | `workspace/n0001_ai_tech/n0001_workspace/artifacts/activity-map.md` |
| `management/field-choice.md` | агент предлагает, человек выбирает поле | `workspace/n0001_ai_tech/n0001_workspace/artifacts/field-choice.md` |
| `knowledge/assumptions.md` | агент предлагает, человек утверждает условие смерти | `workspace/n0001_ai_tech/n0001_workspace/artifacts/assumptions.md` |
| `knowledge/hadi-tracker.md` | агент ведёт, статусы и «Ответ человека» — только человек | `workspace/n0001_ai_tech/n0001_workspace/artifacts/hadi-tracker.md` |
| `management/interview.md` | агент размечает после разговора | `workspace/n0001_ai_tech/n0001_workspace/artifacts/interviews/` |
| `management/network.md` | человек отвечает, агент записывает | `workspace/n0001_ai_tech/n0001_workspace/artifacts/network.md` |
| `management/people.md` | человек называет, агент ведёт статусы | `workspace/n0001_ai_tech/n0001_workspace/artifacts/people.md` |
| `knowledge/access-log.md` | агент ведёт счёт, человек подтверждает контакты | `workspace/n0001_ai_tech/n0001_workspace/artifacts/access-log.md` |
| `management/artifact.md` | агент собирает, человек решает показывать | `workspace/n0001_ai_tech/n0001_workspace/artifacts/artifact.md` |
| `knowledge/run-log.md` | человек заполняет по ходу прогона | `workspace/n0001_ai_tech/n0001_workspace/artifacts/run-log.md` |
| `management/audit-log.md` | агент пишет находки, статусы внедрения — по факту | `workspace/n0001_ai_tech/n0001_workspace/artifacts/audit-log.md` |
| `reviews/judge-report.md` | отдельный проход судьи | `workspace/n0001_ai_tech/n0001_workspace/artifacts/judge-report-<дата>.md` |
| `inbox/case.md` | агент при разборе единицы инбокса; депозит и действия-следствия | `workspace/n0001_ai_tech/n0001_workspace/artifacts/cases/<месяц>/<единица>.md` |
| `management/decisions.md` | агент готовит основание, решение вписывает человек | `workspace/n0001_ai_tech/n0001_workspace/artifacts/memory/decisions.md` |
| `inbox/research-queue.md` | агент пишет задания, внешний исследователь приносит факты | `workspace/n0001_ai_tech/n0001_workspace/artifacts/research-queue.md` |
| `inbox/research-repos.md` | агент по итогам поиска решений | `workspace/n0001_ai_tech/n0001_workspace/artifacts/research/repos.md` |
| `reviews/prevalidation-report.md` | агент после разбора ответа | `workspace/n0001_ai_tech/n0001_workspace/artifacts/research/prevalidation-<дата>.md` |
| `inbox/request-short.md` | агент перед быстрой предвалидацией | `workspace/n0001_ai_tech/n0001_workspace/artifacts/requests/` |
| `inbox/request-full.md` | агент перед полной предвалидацией | `workspace/n0001_ai_tech/n0001_workspace/artifacts/requests/` |
| `inbox/research-response.md` | не копируется: форма устарела | актуальные формы — `inbox/response-short.md` и `inbox/response-full.md` |
| `inbox/response-short.md` | внешний исследователь по короткому запросу, затем агент разбирает | `workspace/n0001_ai_tech/n0001_workspace/artifacts/responses/` |
| `inbox/response-full.md` | внешний исследователь по полному запросу (один канал по умолчанию), затем агент разбирает | `workspace/n0001_ai_tech/n0001_workspace/artifacts/responses/` |
| `knowledge/source-conflicts.md` | агент, когда источники спорят | `workspace/n0001_ai_tech/n0001_workspace/artifacts/source-conflicts.md` |
| `knowledge/time-log.md` | человек отвечает, агент записывает | `workspace/n0001_ai_tech/n0001_workspace/artifacts/time-log.md` |
| `knowledge/file-log.md` | агент по метаданным, человек разрешает | `workspace/n0001_ai_tech/n0001_workspace/artifacts/file-log.md` |
| `knowledge/tracker-export.md` | человек выгружает, агент сводит | `workspace/n0001_ai_tech/n0001_workspace/artifacts/tracker-export.md` |
| `knowledge/knowledge-card.md` | агент при добавлении карточки знания | `hub/knowledge/` |
| `management/planning.md` | агент по выбранному методу, решения и пересмотр — человек | `workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/method.md` |
| `reviews/redpolicy.md` | агент по ответам человека и примерам текстов | `workspace/n0001_ai_tech/n0001_workspace/artifacts/redpolicy.md` |
| `reviews/skill-candidate.md` | агент записывает кандидата, решение о включении — человек | `workspace/n0001_ai_tech/n0001_workspace/artifacts/skills/candidates.md` |
| `reviews/skill-eval.md` | агент или человек прогоняет навык; результат фиксируется формой | `workspace/n0001_ai_tech/n0001_workspace/artifacts/eval/skill-<имя>-<дата>.md` |
| `management/methodologist-proposal.md` | методолог заполняет только новый файл в инбоксе; решение — человек | `inbox/methodologist-<дата>-<тема>.md` |
| `management/methodologist-report.md` | методолог — новый отчёт о прогрессе фреймворка и внешних запросах | `inbox/methodologist-<дата>-progress.md` |

## Разметка полей по заполняющему

Приём, которого нет у разобранных нами чужих наборов: **у каждого шаблона назван владелец полей** — это снимает главный вопрос человека «а что мне тут писать».

- `[человек]` — знает только он: личный опыт, доступы, границы, выбор, решения.
- `[агент]` — выводится из базы и уже сказанного.
- `[внешний]` — приносит внешний исследователь со ссылкой и датой.
- `[замер]` — приходит из данных замера (нулевой цикл).

Метка по умолчанию — колонка «Кто заполняет» в таблице выше. Если у поля другой владелец, он помечается прямо в шаблоне: например, главные решения в `management/decisions.md` и `management/state.md` помечены как человеческие.

## Правила заполнения

1. Копия, а не оригинал. Правки только в `workspace/n0001_ai_tech/n0001_workspace/artifacts/`.
2. Метка достоверности обязательна у каждого пункта: `[validated: data]`, `[validated]`, `[assumption]`.
3. Статусы меняет человек. Агент может предложить смену и привести основание.
4. Пустое поле лучше выдуманного: пустое видно, выдуманное нет.
5. Новый шаблон добавляется в таблицу этого файла и в проверку числа шаблонов — иначе он невидим.

## Пара «запрос — ответ»

Заготовка ответа копируется под конкретный запрос **вместе с ним**; пар две — у человека и у проекта (канон — `kit/AGENTS.md`, раздел 4):

- у человека: `kit/templates/inbox/request-short.md`/`inbox/request-full.md` → `workspace/n0001_ai_tech/n0001_workspace/artifacts/requests/<id>.md`; `kit/templates/inbox/response-short.md`/`inbox/response-full.md` → `workspace/n0001_ai_tech/n0001_workspace/artifacts/responses/<id>.answer.md`;
- у проекта: та же пара в его внутренней папке запросов и ответов (пути — `kit/AGENTS.md`, раздел 4).

Полный порядок (триггер → отправка → разбор → архив) — один канон: `kit/skills/m4-external-check`, раздел «Полный пайплайн запроса».
| `management/objective.md` | цель O-NNN: критерий, контур, горизонт, пересмотр |
| `management/plan.md` | план P-NNN: шаги, сроки, доказательства |
| `management/week-summary.md` | недельная сводка B-NNN: прогресс, риски, решение человека |
