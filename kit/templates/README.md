# Шаблоны

Пустые формы, которые заполняются в `workspace/`. Агент **никогда не пишет в `kit/templates/`**: он копирует нужный шаблон в `workspace/` и заполняет копию.

**Сколько их:** 38 шаблонов (без этого README). Число и таблицу сверяет машинно `kit/scripts/verify_consistency.py`.

## Что здесь лежит

| Шаблон | Кто заполняет в основном | Куда копируется |
|---|---|---|
| `profile.md` | агент из базы и из ответов человека | `workspace/profile.md` |
| `state.md` | агент ведёт; режим, контур и статусы артефакта подтверждает человек | `workspace/state.md` |
| `activity-map.md` | агент по данным замера, человек подтверждает | `workspace/activity-map.md` |
| `field-choice.md` | агент предлагает, человек выбирает поле | `workspace/field-choice.md` |
| `assumptions.md` | агент предлагает, человек утверждает условие смерти | `workspace/assumptions.md` |
| `hadi-tracker.md` | агент ведёт, статусы и «Ответ человека» — только человек | `workspace/hadi-tracker.md` |
| `interview.md` | агент размечает после разговора | `workspace/interviews/` |
| `network.md` | человек отвечает, агент записывает | `workspace/network.md` |
| `people.md` | человек называет, агент ведёт статусы | `workspace/people.md` |
| `access-log.md` | агент ведёт счёт, человек подтверждает контакты | `workspace/access-log.md` |
| `artifact.md` | агент собирает, человек решает показывать | `workspace/artifact.md` |
| `run-log.md` | человек заполняет по ходу прогона | `workspace/run-log.md` |
| `audit-log.md` | агент пишет находки, статусы внедрения — по факту | `workspace/audit-log.md` |
| `judge-report.md` | отдельный проход судьи | `workspace/judge-report-<дата>.md` |
| `case.md` | агент при разборе единицы инбокса; депозит и действия-следствия | `workspace/cases/<месяц>/<единица>.md` |
| `decisions.md` | агент готовит основание, решение вписывает человек | `workspace/memory/decisions.md` |
| `research-queue.md` | агент пишет задания, внешний исследователь приносит факты | `workspace/research-queue.md` |
| `research-repos.md` | агент по итогам поиска решений | `workspace/research/repos.md` |
| `prevalidation-report.md` | агент после разбора ответа | `workspace/research/prevalidation-<дата>.md` |
| `request-short.md` | агент перед быстрой предвалидацией | `workspace/requests/` |
| `request-full.md` | агент перед полной предвалидацией | `workspace/requests/` |
| `research-response.md` | не копируется: форма устарела | актуальные формы — `response-short.md` и `response-full.md` |
| `response-short.md` | внешний исследователь по короткому запросу, затем агент разбирает | `workspace/responses/` |
| `response-full.md` | внешний исследователь по полному запросу (один канал по умолчанию), затем агент разбирает | `workspace/responses/` |
| `source-conflicts.md` | агент, когда источники спорят | `workspace/source-conflicts.md` |
| `time-log.md` | человек отвечает, агент записывает | `workspace/time-log.md` |
| `file-log.md` | агент по метаданным, человек разрешает | `workspace/file-log.md` |
| `tracker-export.md` | человек выгружает, агент сводит | `workspace/tracker-export.md` |
| `knowledge-card.md` | агент при добавлении карточки знания | `kit/knowledge/` |
| `planning.md` | агент по выбранному методу, решения и пересмотр — человек | `workspace/strategy/method.md` |
| `redpolicy.md` | агент по ответам человека и примерам текстов | `workspace/redpolicy.md` |
| `skill-candidate.md` | агент записывает кандидата, решение о включении — человек | `workspace/skills/candidates.md` |
| `skill-eval.md` | агент или человек прогоняет навык; результат фиксируется формой | `workspace/eval/skill-<имя>-<дата>.md` |
| `methodologist-proposal.md` | методолог заполняет только новый файл в инбоксе; решение — человек | `inbox/methodologist-<дата>-<тема>.md` |
| `methodologist-report.md` | методолог — новый отчёт о прогрессе фреймворка и внешних запросах | `inbox/methodologist-<дата>-progress.md` |

## Разметка полей по заполняющему

Приём, которого нет у разобранных нами чужих наборов: **у каждого шаблона назван владелец полей** — это снимает главный вопрос человека «а что мне тут писать».

- `[человек]` — знает только он: личный опыт, доступы, границы, выбор, решения.
- `[агент]` — выводится из базы и уже сказанного.
- `[внешний]` — приносит внешний исследователь со ссылкой и датой.
- `[замер]` — приходит из данных замера (нулевой цикл).

Метка по умолчанию — колонка «Кто заполняет» в таблице выше. Если у поля другой владелец, он помечается прямо в шаблоне: например, главные решения в `decisions.md` и `state.md` помечены как человеческие.

## Правила заполнения

1. Копия, а не оригинал. Правки только в `workspace/`.
2. Метка достоверности обязательна у каждого пункта: `[validated: data]`, `[validated]`, `[assumption]`.
3. Статусы меняет человек. Агент может предложить смену и привести основание.
4. Пустое поле лучше выдуманного: пустое видно, выдуманное нет.
5. Новый шаблон добавляется в таблицу этого файла и в проверку числа шаблонов — иначе он невидим.

## Пара «запрос — ответ»

Заготовка ответа копируется под конкретный запрос **вместе с ним**; пар две — у человека и у проекта (канон — `kit/AGENTS.md`, раздел 4):

- у человека: `kit/templates/request-short.md`/`request-full.md` → `workspace/requests/<id>.md`; `kit/templates/response-short.md`/`response-full.md` → `workspace/responses/<id>.answer.md`;
- у проекта: та же пара в его внутренней папке запросов и ответов (пути — `kit/AGENTS.md`, раздел 4).

Полный порядок (триггер → отправка → разбор → архив) — один канон: `kit/skills/m4-external-check`, раздел «Полный пайплайн запроса».
| `objective.md` | цель O-NNN: критерий, контур, горизонт, пересмотр |
| `plan.md` | план P-NNN: шаги, сроки, доказательства |
| `week-summary.md` | недельная сводка B-NNN: прогресс, риски, решение человека |
