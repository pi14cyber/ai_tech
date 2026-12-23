# Протокол `dsh-voice-operator` (brief@1 / result@1 / control@1)

Версия протокола: `dsh-voice-operator/brief@1`, `result@1`, `control@1`, `validation@1`.
Основание: внешняя валидация `req_61_voice_operator_protocol_validation` (Hydrogen + Carbon, 18.12.2026) и разбор референсов `dsh-auto-review`, `dsh-fishball`, `dsh-orchestrator`, `dsh-talk`, `dsh-local-ai`, `dsh-auxiliary`, `dsh-click`.

## Роли

- **Хост-кондуктор** — единственный владелец состояния, брифа, подтверждения, файлов задачи, запуска, валидации, озвучки и UI. Статусы задачи меняет только хост.
- **Локальная модель** (`router-local/qwen3.8-9b`, loopback `127.0.0.1:18080`) — только tool-less контроль результата (`control@1`) по HTTP. Не выбирает модель/сессию/путь, не пишет бриф, не запускает follow-up, не имеет инструментов. Облачный fallback запрещён.
- **Исполнитель** — выбранная сессия DSH. Получает промпт-конверт с ключевыми секциями брифа и путями; пишет `result.json` (основной контракт) и `result.md` (читаемое представление).
- **Владелец** — выбирает опции, подтверждает/отменяет, отвечает на вопросы/approval. Голосовые команды подтверждения/отмены обрабатываются детерминированно.

## Файлы задачи

В workspace исполнителя:

```text
.dsh/voice-operator/tasks/<task-id>/
  brief.json          # brief@1
  brief.md            # читаемое представление
  decision.json       # подтверждение владельца (draft_version + brief_sha256)
  state.json          # персистентное состояние (атомарная запись, retry на Windows)
  events.jsonl        # append-only аудит
  validation.json     # результат детерминированного валидатора
  control.json        # результат локального контроля control@1
<result_dir>/<task-id>.result.json   # result@1 (по умолчанию result_dir=workspace/n0001_ai_tech/n0001_workspace/artifacts/voice-operator)
<result_dir>/<task-id>.result.md
```

Пути в артефактах — относительные POSIX-пути внутри workspace. Служебный каталог `.dsh/` рекомендуется добавить в `.gitignore` проекта-исполнителя.

## brief@1

Собирается хостом; `owner_request` — дословный текст владельца. Поля: `protocol`, `task_id`, `created_at`, `owner_request`, `task_type`, `selection` (`operator_model`, `executor_session`, `executor_provider`, `executor_model`, `reasoning_effort`, `mode`, `control_mode`, `detail_speech`, `result_dir`), `workspace`, `budgets` (`max_turns`, `timeout_sec`, `max_questions_per_task`), `forbidden_actions`, `evidence_policy`, `deliverable`, `acceptance` (объекты `{id, text, required, expected_evidence}`), `constraints`, `brief_sha256` (sha256 канонического JSON без confirmation).

Подтверждение привязано к `(task_id, draft_version, brief_sha256)`. Любая правка брифа или настроек увеличивает `draft_version`, меняет `brief_sha256` и сбрасывает подтверждение.

## result.json (result@1)

```json
{
  "protocol": "result@1",
  "task_id": "vo-...",
  "brief_sha256": "...",
  "status": "completed | partial | failed",
  "spoken_summary": "2–4 предложения простым текстом без Markdown, до 350 символов",
  "criteria": [
    {
      "id": "A1",
      "status": "met | unmet | na",
      "evidence_type": "schema | file_line | command_exit | url | file_hash | any",
      "ref": "result.json",
      "quote": "result@1"
    }
  ],
  "artifacts": [{ "path": "relative/path", "sha256": "..." }],
  "unverified": []
}
```

`result.md` — читаемое представление с тем же итогом.

## Детерминированная проверка

`validateResult` проверяет JSON-схему, совпадение `task_id` и `brief_sha256`, наличие всех обязательных критериев, формат доказательств, существование файлов и совпадение цитат/хэшей. Если доказательство не подтверждено, критерий понижается до `unverified`, общий `ok`/`canClose` становится `false`. Результат пишется в `validation.json`.

## control@1 (локальная модель)

Хост вызывает `POST <operator.baseUrl>/chat/completions` (только loopback) с system/user prompt, включающим бриф, validation и result (вход ограничен `operator.maxInputChars`, ответ — `maxTokens`, timeout). Ожидается JSON:

```json
{
  "protocol": "control@1",
  "verdict": "ok | incomplete | needs_owner",
  "spoken_summary": "2–4 коротких предложения по фактам результата",
  "criteria": [
    { "id": "A1", "met": true, "result_quote": "дословная подстрока из result.json/result.md" }
  ],
  "risks": ["..."],
  "ask_owner": null
}
```

Хост проверяет схему, полноту `criteria` и наличие каждого `result_quote` в результате; при несовпадении вердикт отбрасывается как галлюцинация. При ошибке/таймауте/невалидном JSON используется детерминированный fallback (`deterministicControl`) с озвучкой `spoken_summary` из `result.json` и пометкой в действиях оператора.

## Состояния и команды

`idle → awaiting_owner_confirm → confirmed → dispatching → running → waiting (approval/question) → awaiting_review → done | failed | cancelled | interrupted`.

- Голос/текст: явное подтверждение (`подтверждаю`, `запускай`, ...), `отмена`/`стоп`, `статус`, `повтори`, `подробно`/`кратко`.
- При старте после перезапуска незавершённые `confirmed/dispatching/running/waiting` переводятся в `interrupted`.
- Голосовые ответы на approval/question детерминированны; первый ответ (UI или голос) закрывает запрос, повторный игнорируется.
- При явно включённом конфигурацией `mode: read_only` мутирующие инструменты исполнителя блокируются в `tools/pre-execute` и `tools.guard`; разрешена только запись в `result.json` и `result.md` текущей задачи. По умолчанию действуют permission presets DSH.

## Сессионность и несколько проектов

Консоль оператора привязана к сессии DSH, в которой открыта панель, а не к одной глобальной сессии:

- серверный сервис хранит отдельный runtime на `sessionId` (`VoiceOperatorService.runtimes`); все remote-методы (`snapshot`, `ownerMessage`, `updateDraft`, `confirmBrief`, `cancelTask`, `resetTask`, `answerApproval`, `answerQuestion`, `updateOptions` и т. д.) принимают последним параметром `scopeId = sessionId` панели;
- исполнитель для этой панели — та же сессия DSH и её рабочая папка; `resolveExecutorAgent` в scoped-режиме ищет только точный `sessionId` и никогда не откатывается на другую сессию;
- у каждой сессии свой черновик, подтверждение, задача, лента действий, опции (`detailSpeech`), pending approval/question и `paths` в её workspace;
- несколько проектов ведутся как несколько сессий DSH в разных рабочих папках: панель в сессии проекта A не видит и не трогает состояние проекта B; разные сессии могут выполнять задачи параллельно (локальная модель контроля вызывается по очереди самим роутером);
- события `session/event`, `approval/request`, `user-questions/request` и tool-guard маршрутизируются по `agent.id` в runtime соответствующей сессии;
- состояние каждой сессии персистится в `~/.dsh/voice-operator/sessions/<session-id>.json` (плюс task-файлы в workspace); при перезапуске DSH восстанавливаются все сессии, а активные задачи помечаются `interrupted`;
- голосовая очередь общая: глобальный poller клиента получает `poll()` со всех runtime и озвучивает итоги фоновых сессий; `ackSpeech`/`ackUiAction` находят владельца по id;
- `resetTask` очищает только консоль текущей сессии.

## Настройки без дублирования DSH

Панель оператора не дублирует элементы оригинального DSH. В ней остаются только уникальные для голосового контура элементы: кнопка «Говорить», чекбокс «Подробно» (озвучивать ли действия/промежуточные вехи исполнителя), скрытый текстовый ввод и кнопка сброса.

Остальное берётся из самого DSH или конфигурации модуля:
- сессия исполнителя — текущая активная сессия DSH;
- модель и reasoning effort исполнителя — из композера DSH на момент сборки брифа;
- права/режим — из permission presets DSH (по умолчанию `mode=edit_allowed`; внутренний `read_only`-guard не включён и не показывается в UI; его можно включить только конфигурацией);
- модель оператора — `operator.model` в `cordis.patch.yml` (по умолчанию `qwen3.8-9b`);
- папка результата — `options.resultDir` в конфигурации/дефолте (`workspace/n0001_ai_tech/n0001_workspace/artifacts/voice-operator`);
- режим контроля (`deterministic+local` по умолчанию, либо `deterministic`) — конфигурация модуля; при недоступности локального роутера хост явно пересобирает бриф в детерминированный режим и требует повторного подтверждения.

## Озвучка

Всегда озвучиваются ответы оператора, готовность брифа, вопросы, approval, ошибки, отмена и финальный итог. Действия/промежуточные вехи исполнителя озвучиваются только при `detail_speech=true` («Подробно»). Текстовая лента панели содержит только диалог и действия оператора.
