# Архитектура модуля `dsh-voice-operator` (голосовое управление DSH + визуал)

**Реализация (MVP):** `dsh-voice-operator/` в корне репозитория; ручная установка и сценарий проверки — `dsh-voice-operator/README.md`.

18.12.2026. Основано на исследовании локальной копии DSH 0.3.0-rc.2 (`hub/knowledge/organization/docs/результаты/исследование-dsh-кнопки-2026-12-18.md`) и документации/исходниках `@deepseek-ai/dsh` (включая `dsh-agent`, `dsh-agent-preset`, `dsh-tools`, `dsh-user-approval`, `dsh-user-questions`, `dsh-session-projection`, `dsh-client-ui-*`, `dsh-talk`).

## 1. Цель и границы

Модуль — один устанавливаемый DSH-бандл (**Host-плагин + Client-плагин + agent preset оператора**), который даёт голосовое и визуальное управление уже запущенным DSH:

- **Целевой клиент — сам DSH Desktop (Electron-окно), а не браузерная версия `dsh web`.** Desktop-приложение поднимает встроенный Host и загружает тот же клиентский плагинный слой (`dsh.client`), поэтому наш плагин регистрируется в окне DSH Desktop и ставится в профиль `desktop`; веб-профиль — только вторичная совместимость.
- **Исполнитель** — существующая главная сессия DSH (не создаётся модулем); у неё полный набор инструментов DSH, модель переключается при необходимости.
- **Оператор** — отдельная сессия с пресетом `voice-operator` и локальной моделью; общается с хозяином, собирает и согласует бриф, отправляет его исполнителю, следит за прогрессом, озвучивает важное, ведёт визуальную панель.
- **Визуал** — панель оператора внутри клиента DSH: микрофон/уровень, живой транскрипт, редактор брифа, подтверждение, статус исполнителя/модели/уровня доступа, лента важных вех, карточки approval/вопросов, кнопки стоп/пауза/повторить.
- **Чего модуль не делает:** не даёт оператору доступ к инструментам исполнителя; не позволяет оператору менять свои настройки/права/промпт/модель (это только через исполнителя); не обходит approval/права DSH; не создаёт второй исполнительный агент.

## 2. Состав модуля (пакет-бандл)

```
dsh-voice-operator/
  package.json            # name, type: module, exports ".", "./client", "./locale/*.json", "./icon",
                          # dsh.bundle.patch: ./cordis.patch.yml
                          # dsh.client: { platform: "web", inject: [...], external?: [...] }
  cordis.patch.yml        # insert: host-плагин, client-плагин, preset-voice-operator, policy/config
  index.js (или lib/)     # Host-плагин: TypertRemoteService voiceOperator + tools + hooks + политика
  client.js               # Client-плагин: панель оператора (React через module table, слоты, тема, locale)
  operator/
    preset.js/patch       # dsh-agent-preset id: voice-operator, plugins: [persona/instructions, наш плагин]
    restrictions.js       # вызов agent.ctx.tools.restrict({allow: [...]}) для агентов пресета
  policy.yaml             # уровни доступа моделей, правила подтверждений, allowlist UI-действий
  prompts/operator.md     # системный промпт оператора (kit/operator/prompts/operator.md)
  locale/en.json, ru.json # meta.title/description/detail + строки UI
  docs/DETAIL.md, icon.svg
  tests/...
```

Установка — штатно через `plugin_manager action: install_bundle` (или **Plugins → Add plugin** локальной папкой), без ручной правки `~/.dsh/profiles/*/cordis.patch.yml`. Для локальной разработки — `file:`/локальный путь; HMR подхватит изменения client.js/хоста после recomposition.

### Пресет оператора

```yaml
- id: preset-voice-operator
  name: '@deepseek-ai/dsh-agent-preset'
  config:
    id: voice-operator
    name: "Voice operator"
    order: 10
    plugins:
      - id: persona
        name: '@deepseek-ai/dsh-persona'
        config:
          prefix: <содержимое prompts/operator.md>
      - id: voice-operator-host
        name: '@local/dsh-voice-operator/operator-tools'
      # при необходимости compaction-basic, time-context; НИКАКИХ bash/fs/web/skill/subagent/plugin/cua
```

Сессия оператора создаётся как обычная сессия DSH с `agentPreset: 'voice-operator'` (`session.create({agentPreset, workspaceId|cwd})`), чтобы её сообщения/история были видны в DSH и использовали `dsh-talk`/проекции. Пресет меняется только у сессии без идущего хода (`agent-preset-registry`).

### Ограничение инструментов оператора (два рубежа)

1. **`ctx.tools.restrict({ allow: [...] })`** на scope агента-оператора (в `agent/created` listener по пресету или в дочернем плагине пресета): оператор видит только свои инструменты, зарегистрированные нашим плагином, и `speak` (глобальный инструмент `dsh-talk`). Собственные инструменты scope не затрагиваются. Скрытые инструменты исчезают из схемы, поиска и исполнения — это рекомендованный DSH механизм (`docs/subsystems/tools.md`, `references/practices.md`).
2. **`tools/pre-execute` + `ctx.tools.guard()`** fail-closed: если агент принадлежит пресету `voice-operator` (или его сессия — операторская), разрешены только имена из allowlist; всё остальное — `deny` с записью в аудит. Guard синхронный и срабатывает после approval; он защищает даже от новых плагинов, которые добавят инструменты позже. Для исполнителя этот guard не применяется (у него своя политика по уровню модели).

Allowlist оператора: `speak`, `ask_owner`, `propose_brief`, `start_executor_task`, `cancel_executor_task`, `executor_status`, `set_executor_model` (последний — только если политика разрешает), `voice_ui_action` (только действия из allowlist, см. §6). Инструмента `confirm_brief` у оператора нет: подтверждение делает только детерминированный host-код после явного ответа хозяина. Оператор не получает `bash`, `pwsh`, файловые, web, subagent, plugin_manager, plugin_market, `cordis_inspect`, `settings`, `terminal`, CUA, MCP, IM/Telegram, goal/schedule/todo/workflow, `ask_user_question` исполнителя и т.п.

## 3. Host-плагин `voiceOperator`

Реализуется как `TypertRemoteService` (`@deepseek-ai/dsh-typert-protocol`) по образцу `dsh-talk`: сервис `ctx.voiceOperator` + Remote-методы/стримы для Client-плагина; в `inject` — `agents`, `sessionController`, `tools`, `userQuestions`, `approval`, `sessionProjections`, `settings`/`storage` (опционально), `configEditor` (если нужны сохранения), `talk` (опционально), `modelPolicy` (наш сервис).

### 3.1. Состояние и state machine

На каждую задачу оператора хранится `OperatorTask`:

```
id, createdAt, state:
  idle -> drafting -> awaiting_owner_confirm -> dispatching -> running
       -> awaiting_owner_approval / awaiting_owner_question
       -> done | failed | cancelled
executorSessionId, requestedModel, appliedModel, accessTier
briefText, briefHash, confirmedAt, confirmedBy
progressHighlights[], lastSpokenAt, pendingApproval, pendingQuestion
```

Состояние — в плагинном сервисе/`ctx.storage` (не через кастомные session events: DSH запрещает новые типы session-событий без `ignorable`, практики требуют производные данные держать в projections/storage). Изменения состояния публикуются в Client через Remote-стрим или сериализованный snapshot (для UI); при необходимости добавляется host-only/ wire-projection unit в `ctx.sessionProjections` для derived-фактов (например, последний бриф/статус), но не для хранения самой истины.

### 3.2. Инструменты оператора (регистрируются в scope пресета)

- `ask_owner(question)` — короткий уточняющий вопрос хозяину (голос + карточка в UI).
- `propose_brief(goal, context, constraints, acceptance, target_session?, model?, detail_mode?)` — собрать/обновить бриф; плагин нормализует, сохраняет `draft_id`/`sha256`, переводит host state machine в `PENDING_CONFIRMATION` и возвращает краткое резюме для озвучки и полный текст для UI. **Инструмента `confirm_brief` у LLM нет**: подтверждение — детерминированный переход в host-коде по кнопке UI или по явной голосовой фразе хозяина (после окончания TTS + пауза ~250 мс; белый список фраз вроде «да, подтверждаю», «запускай», игнорировать короткое эхо/неуверенное ASR).
- `start_executor_task(brief_id, brief_hash)` — **проверяет в host-состоянии** `state === confirmed && approvedByOwner === true && approvedHash === brief_hash`; без этого детерминированно отказывает. Модель не может «подтвердить сама себя».
- `cancel_executor_task(reason)` — отмена/прерывание хода исполнителя (`agent.cancel` / `sessionController.cancel`), очистка очереди по политике.
- `executor_status()` — краткий статус/последние вехи (для голоса без повторного чтения логов).
- `set_executor_model(provider, model, reasoning_effort?)` — смена модели главной сессии по политике; оператор не может сменить модель оператора/дефолт пользователя.
- `voice_ui_action(action, params)` — ограниченный набор пользовательских UI-действий (§6), только из allowlist и по уровню/подтверждению.

Каждый инструмент проверяет, что вызывающий агент — оператор (scope/preset), и пишет аудит (`voice.operator.tool`).

### 3.3. Работа с существующей сессией исполнителя

- **Выбор исполнителя:** по конфигу `executor.sessionId` / «последняя активная не-операторская сессия» / явный выбор в UI. Получаем `agent = ctx.agents.get(sessionId)` (живой агент), регистрируем подписку на события.
- **Смена модели:** `agent.model.select({provider, model, reasoningEffort})` (меняет только сессию и применяется со следующего запроса; идущий шаг сохраняет модель). Не использовать `session.selectModel`, если не хотим менять дефолт пользователя: `sessionController.selectModel` в фоне сохраняет выбор как default (`agentDefaultModel.saveSelection`). Перед переключением проверить модель через `models.catalog`/политику и залогировать `voice.executor.model_changed` (было/стало, tier).
- **Отправка подтверждённого брифа:** `sessionController.prompt({requestId, sessionId, mode: 'queue'|'steer', content: [{type:'text', text: briefText}], clientTimeZone}, source)` (или `agent.followup({content, source})`). `prompt` принимает вставку в inbox и возвращает `accepted: true` (это не завершение!). `requestId` уникальный, чтобы не дублировать при повторе. В сообщении — явная пометка, что это подтверждённый бриф оператора; полный текст виден в чате исполнителя.
- **Отмена/очередь:** `sessionController.cancel({sessionId})` или `agent.cancel(cause, keepInbox?)`; `sessionController.updateQueue` для правки очереди.
- **События:** подписка на durable события сессии (через `ctx.sessionProjections`/сессионный лог; практики DSH: не сканировать `session.events` вручную на каждый чих, а использовать projection-юнит или подписку на события) + live `agent/status`/`agent/created`; ждать `turn/end`, `assistant/message`, `tool/result`, `approval/*`, `command/*`. Для UI-прогресса — свой projection/wire-view либо Remote-стрим.

### 3.4. Политика ответственности (уровни моделей)

Файл `policy.yaml` + сервис `modelPolicy`:

| Уровень | Кому | Права исполнителя |
|---|---|---|
| L0 | оператор всегда; слабые/непроверенные локальные модели | только чтение/ответы; изменения/shell/сеть запрещены |
| L1 | локальные с результатами тестов ниже порога | запись только в sandbox/workspace, каждое действие через approval |
| L2 | сильные локальные (порог по routing/tool-call/facts/JSON/refusal) | запись в workspace, безопасные команды; опасное/внешнее — approval |
| L3 | онлайн-модели (`opencode-go` и др.) | полный доступ, авто-подтверждение (как указано хозяином) |

Реализация:

- при смене модели исполнителя `tier = modelPolicy.tierFor(provider, model)`; `tier` хранится в задаче и показывается в UI/озвучке;
- `ctx.on('tools/pre-execute', ...)` для агента-исполнителя: если tier L0 — `deny` мутирующих/сетевых/shell; L1 — `ask`/`deny` по списку; L2 — `ask` для опасных; L3 — `next()` (полный доступ); неизвестная модель → L0 (fail-closed);
- параллельно штатные `sandbox/mode` + `approval/policy` DSH остаются вторым контуром; политика не ослабляет их, а только усиливает;
- голосовые настройки/оператор/DSH-настройки меняет только исполнитель по приказу хозяина: оператору запрещены settings/plugin_manager/plugin_market/configEditor и собственный пресет.

### 3.5. Approval и user-questions голосом

- **Approval:** `ctx.approval` вызывает waterfall `approval/request`. Штатный браузерный `ui-approval` — терминальный answerer на клиенте через `ctx.remote.$on('approval/request', ...)`, результат `allowed-once`/`rejected`/`cancelled`/`unavailable`; без answerer'а — fail-closed. Проектируем **координатор ответов**:
  - host-listener регистрируется с `{ prepend: true }`; внутри `Promise.race` между веткой браузера `next()` и веткой голосового ответа хозяина; проигравший канал абортится (`AbortController`), чтобы не было двойного ответа/двойной озвучки;
  - `next()` при закрытой вкладке браузера может завершиться ошибкой — оборачиваем `.catch(() => pending)`, чтобы не сорвать голосовое подтверждение ложным отказом; по таймауту (например 90 с) — только fail-closed `rejected`/`cancelled`, никогда не `allowed-once`;
  - `allowed-once` возвращается только на явное «да» хозяина; таймаут/потеря связи → `cancelled`/`unavailable`; все ответы пишутся в аудит DSH (`approval/asked`, `approval/decided`);
  - если `dsh-talk` всё же установлен в профиле (например, web), отключить/не дублировать его озвучку approval при активном голосовом операторе; в целевом desktop-профиле `dsh-talk` не нужен.
- **User questions / plan-review:** `ctx.userQuestions` (`ask`/`askTimed`) + Remote `userQuestions.answer(agent, callId, answer)`; `intent: approval/plan-review` для карточек подтверждения. Голосовой координатор использует тот же арбитраж `Promise.race`/`prepend` поверх waterfall `user-questions/request` + `answer` по callId; озвучивает вопрос/план, собирает ответ хозяина; голос не отвечает «за хозяина» молча.

### 3.6. Голосовой вывод и мониторинг

- **TTS/STT:** собственный голосовой адаптер модуля (запись из панели DSH Desktop, локальный STT whisper.cpp/FunASR и TTS piper/Silero); `dsh-talk` не является зависимостью и не используется по умолчанию — в desktop-профиле он не установлен, а его браузерная кнопка микрофона привязана к активному композитору. Перед синтезом — наши проверенные функции: `verbalize_numbers` (Silero не читает цифры), чистка Markdown/путей, ограничение длины; служебные уведомления — отдельным голосом/тоном; уважать приоритет (approval/ошибка > прогресс).
- **Прогресс:** projection/подписка на события исполнителя → детерминированный фильтр важности (без вызова LLM на каждый шаг) → короткие фразы:
  - озвучиваются только 4 класса вех: старт брифа; ключевое/опасное действие (shell/правка/веб-поиск) с коалесценцией `read_file`/поиска в счётчик и троттлингом ~12–15 с; approval/user-question (высший приоритет, прерывает фоновую фразу); завершение/ошибка;
  - не озвучивать каждый tool call и сырые JSON; дедуплицировать, не говорить поверх речи пользователя (наш pre-guard/1.6 с паузы); очередь с приоритетами; `dsh-talk` уже умеет `announce` turn/approval/error — отключить/настроить дубли;
  - локальная модель-суммаризатор вызывается только в конце для финальной сводки.
- **Финальная сводка:** локальная модель/оператор получает последний `assistant/message`, список изменённых файлов/`deliverables`, ошибки/статусы → 2–4 коротких предложения с ключевыми фактами/числами/рисками; полный ответ остаётся в чате DSH, в UI — раскрываемые детали.

### 3.7. Конфигурация и хранение

- `Config` (Schemastery) для плагина: `executor.sessionId`/`executor.selection`, `operatorPresetId`, `voice.*`, `progress.*`, `policyPath`/`tiers`, `confirmation.*`, `ui.*`; значения меняются через Plugins/`configEditor` (исполнителем/хозяином), не оператором.
- Секреты — только через `ctx.credentials` (не в config/логах).
- Персистентность состояния (история задач/брифов/аудита) — `ctx.storage` (домен плагина) или `storage-json`; в session-лог не дописывать произвольные типы событий.

## 4. Client-плагин и визуал

Делается как обычный DSH web UI плагин (см. `dsh-doc/references/ui-plugin.md`, `practices.md`):
- `package.json`: `dsh.client` (`platform: "web"`, `immediately` при необходимости, `inject`), экспорт `./client` (собранный формат `window.__ModuleLoader__.load({ id: '@local/dsh-voice-operator', factory(require) { ... } })` или через client build tooling), `./locale/*.json`, `./icon`.
- React берётся из module table (`require('react')`), **не** импортировать `@deepseek-ai/dsh-client-ui-primitives` и не подключать свой React/CDN; стили — только токены `--dsw-alias-*`, тексты — через `ctx.locale`; не iframe и не DOM вне компонента.
- Регистрация через `ctx.slots.inject(ownerKey, () => ctx.slots.register(...))`; сервисы получать через `ctx.inject`, не через глобальные DOM-хаки.

### 4.1. Визуальные поверхности

1. **Правая панель «Оператор»** (основная):
   - `ctx.sidebarRightTabs.register({ id: '@local/dsh-voice-operator/operator', kind: 'page'|'operator', title: () => t('operator.title'), ... })` + слот `sidebar.right.pane.tab` (`key: id`) — по правилам `dsh-client-ui-sidebar-right`; панель живёт в доке/плавающем окне/на весь экран.
   - Содержимое:
     - шапка: состояние (`слышу / думаю / жду подтверждения / исполнитель работает / жду ответа / пауза / ошибка`), микрофон/индикатор уровня, кнопка «Слушать/Стоп», «Пауза», выбор сессии-исполнителя (только чтение/по политике), модель исполнителя + tier (L0–L3) с замком, индикатор готовности (`models.ready`-аналог);
     - живой транскрипт речи и ответы оператора (последние реплики);
     - **карточка брифа**: редактируемый текст (textarea/contenteditable), поля цели/ограничений/критериев, кнопки «Подтвердить и запустить», «Поправить», «Отмена»; при подтверждении — блокировка и переход в `running`;
     - **лента прогресса**: highlights с иконками/временем/уровнем важности, сворачиваемые детали, счётчик шагов; progress bar для длительных операций (по правилам practices);
     - **карточки approval/ask-user/plan-review** с кнопками «Разрешить один раз» / «Отклонить» / ответом; при voice-first дублируют голосовой запрос;
     - история задач/брифов (последние N), кнопка «Повторить/уточнить»;
     - ошибки/пустое состояние (нет активной сессии, модель недоступна, сеть/STT).
2. **Компактный индикатор в композере** (`conversation.composer.dock`): плашка состояния оператора и кнопка открыть панель; не мешает полю ввода исполнителя.
3. **Модальное подтверждение** (`shell.overlay` / слот по образцу approval/plan card) для быстрого «Запускать? Да/Нет/Поправить» при голосовом сценарии; фокус/Enter/Esc как в approval.
4. **Опционально — элементы в чате операторской сессии:** через `ctx.uiConversation.events.register()` + слот `conversation.chat.node` (карточки брифа/подтверждения/вех) или обычные сообщения сессии; на первом этапе достаточно панели и обычного чата.

### 4.2. Связь с Host

- Client-плагин вызывает `ctx.remote.voiceOperator.*` (snapshot/stream состояния, `editDraft`, `confirmDraft`, `cancel`, `answerApproval`, `answerQuestion`, `selectExecutor`, `setExecutorModel`, `retry`, `voiceUiAction`), подписывается на поток обновлений (аналог `dsh-talk` remote/projection). Долгие операции — стрим/снапшоты с версией/revision.
- Микрофон: собственный компонент записи в панели (MediaRecorder/VAD) → `ctx.remote.voiceOperator.transcribe` (или сервис `talk`/`whisper`) → текст в оператор; либо интеграция с `dsh-talk` STT. Перебивание: локальный `talk`/audio stop, наш pre-guard, чтобы оператор не говорил поверх хозяина.
- Видимые тексты — ru/en через locale JSON; `meta.title/description/detail` для Plugin Manager; иконка.

### 4.3. Визуальные действия пользователя (UI-мост)

Полное голосовое управление DSH требует «нажимать» и пользовательские кнопки. Делим действия на три слоя:
- **Host API/команды (семантический слой):** session model/permission/prompt/cancel, workspace/n0001_ai_tech/n0001_workspace/artifacts/session list/rename/archive/pin, files read/list/search, settings describe/update/mutate, plugin manager/market, schedule/goal, userQuestions/approval. Вызываются из host-плагина/действий оператора напрямую с проверкой allowlist/уровня/подтверждения.
- **Клиентские визуальные действия:** открыть вкладку правого сайдбара (settings/files/browser/terminal/review), открыть настройки/плагины, свернуть/развернуть сайдбар, фокус композера, открыть диалог. Реализуются тонким клиентским мостом в нашем плагине через `ctx.sidebarRight`, `ctx.slots`, `commandUi`/`shortcuts`; host отправляет запрос через Remote-событие/стрим, клиент выполняет и возвращает результат. Без доступа к чужим DOM-узлам.
- **Fallback:** нативная UI-автоматизация (CUA/computer-use на desktop) в MVP **не используется** (медленно/хрупко/опасно); только два слоя — Host API/команды и тонкий клиентский UI-мост. CUA можно включить позже явной настройкой хозяина для desktop-only случаев, где нет API.
- **GPU-раскладка:** резидентный локальный оператор (9B + STT/TTS) — на RTX 3060 12 ГБ; локальные исполнители L1/L2 — на RTX 4060 Ti 16 ГБ (+ RAM для MoE), без захвата памяти 3060; онлайн-исполнитель L3 конфликта VRAM не создаёт. Это фиксируется в `policy.yaml`/конфиге моделей.

В `policy.yaml` для каждого действия: `id`, `title`, `layer` (host/client/fallback), `tier` (кому разрешено), `confirm` (true/false/always), `requiresOwner`, `audit`. Оператор получает только те, что разрешены (например, чтение/навигация — да; настройки/плагины/терминал/права/голосовые настройки — только через исполнителя или явное подтверждение хозяина).

## 5. Основные потоки

**A. Голосовой запрос → задача:**
1. Хозяин говорит → микрофон панели/`dsh-talk` → STT → сообщение в сессию оператора.
2. Оператор уточняет (1–3 вопроса), вызывает `propose_brief`; плагин формирует `OperatorTask`, сохраняет `draft_id`/`briefHash`, переводит state machine в `awaiting_owner_confirm` и возвращает краткое резюме для озвучки; UI показывает карточку.
3. Плагин озвучивает сводку и запрашивает подтверждение: кнопка в карточке или явная голосовая фраза хозяина (после окончания TTS и паузы ~250 мс, по белому списку фраз; случайное «угу»/эхо не считается).
4. Хозяин говорит «да/поправь/отмена» или нажимает кнопку; при правках цикл 2–3; при явном «да» host-код детерминированно фиксирует `approvedByOwner` и `approvedHash`.
5. `start_executor_task(brief_id, brief_hash)` проверяет в host-состоянии `state === confirmed && approvedByOwner === true && approvedHash === brief_hash`, выбирает/проверяет модель, применяет tier, вызывает `sessionController.prompt` для главной сессии исполнителя; UI переходит в `running`, в чат исполнителя уходит подтверждённый бриф.

**B. Мониторинг и озвучка:**
события исполнителя → фильтр важности/коалесценция → highlights в UI + короткие TTS-фразы; approval/user-questions → приоритетный голосовой запрос + карточка; ошибки/завершение → сводка 2–4 предложения; полный текст — в чате.

**C. Управление во время работы:**
- «стоп/отмена» → `cancel_executor_task` (`agent.cancel`/`session.cancel`) + остановка TTS;
- «что там?» → `executor_status` (из кэша вех, без чтения логов);
- «подробнее» → оператор пересказывает последнюю сводку/просит исполнителя раскрыть (если разрешено);
- «поправь…» → остановка/пауза по политике + новый черновик и подтверждение;
- переключение модели исполнителя — через `set_executor_model` с проверкой policy/tier и подтверждением хозяина (не меняет дефолт пользователя).

**D. Approval/вопрос от исполнителя:**
событие/answerer → голосовая суть + UI-карточка → явное «да/нет» хозяина → `allowed-once`/`rejected` (или `userQuestions.answer`) → аудит.

## 6. Безопасность и ответственность

- Оператор: L0 всегда; allowlist инструментов + `tools.restrict` + `tools/pre-execute` guard; никаких settings/plugin/terminal/cua/web/fs/shell; не может менять свой пресет/промпт/модель/голосовые настройки.
- Исполнитель: tier по модели из `policy.yaml`; онлайн-модели — L3 (полный доступ по требованию хозяина), локальные — L0–L2 по результатам тестов; неизвестная модель → L0; guard на `tools/pre-execute` + штатные sandbox/approval DSH.
- Подтверждение хозяина обязательно для запуска задачи, смены модели/permission, опасных/властных действий; authority-granting действия (approval, ответ на вопрос, ослабление политики) — только по явному ответу хозяина (правило DSH `user-actions.md`).
- Аудит: события плагина (`voice.*`: brief_created/confirmed, model_changed, dispatch, approval_announced/answered, policy_denied, ui_action) + штатные `approval/asked|decided`, session-события; секреты не логируются.
- Никаких новых session-событий в лог; UI-состояние — Remote-стрим/проекция.

## 7. Этапы реализации

1. **MVP-0:** бандл + host-плагин (сервис, `voiceOperator` remote, state machine, `agent/created` + `tools.restrict`, `tools/pre-execute` guard) + пресет `voice-operator` + инструменты `propose_brief/start_executor_task/cancel_executor_task/executor_status/set_executor_model` + детерминированное подтверждение в host/UI + Client-панель (статус, транскрипт, карточка брифа, подтверждение, лента вех) + выбор модели/отправка в главную сессию. Проверка: текстовая панель без голоса → затем микрофон/STT/TTS.
2. **MVP-1:** голосовой ввод/вывод (STT/TTS, числа прописью, анти-перебивание, `speak`/`talk`), approval/ask-user голосом, прогресс-фильтр + финальная сводка, аудит/политика L0–L3.
3. **MVP-2:** расширенный UI-мост действий (навигация/настройки/файлы по allowlist), история задач, визуальные карточки в чате оператора, desktop-специфика/CUA-fallback, метрики качества (успех задач, задержки, ложные подтверждения, покрытие вех).
4. **Проверки на живом DSH:** waterfall approval/user-questions вместе с браузерным UI; совместимость `dsh-talk` 0.3.40 с DSH 0.3.0-rc.2 (в README заявлено <0.3.0); маршрутизация микрофона в операторскую сессию; проекции/подписки событий; HMR/установка бандла; desktop-профиль (Electron, CUA/telegram).

## 8. Дополнительно проверено по исходникам (18.12.2026)

- **События сессии:** host-плагин может подписаться на durable-события через `ctx.on('session/event', (session, event) => ...)` (пример в `dsh-session/README.md`); для производного состояния клиента рекомендуется `ctx.sessionProjections` unit с `init/apply` и `wire.view` (без ручного сканирования `session.events`; host-only unit — без `wire`). Для прогресса оператора используем projection/сервис + remote-стрим; в лог не пишем новые типы событий.
- **Agent API:** `agent.followup({content, source})` ставит следующий ход, `agent.steer(...)` — следующий шаг, `agent.inject(...)` — контекст без пробуждения, `agent.cancel(cause, keepInbox?)` — отмена, `agent.whenIdle()` — ожидание; `agent.model.select({provider, model, reasoningEffort})` переключает модель сессии; `ctx.agents.get(id)`/`list()` — доступ к живым агентам; регистрации на `agent.ctx` живут до dispose агента.
- **Prompt / cancel / model:** `sessionController.prompt({requestId, sessionId, mode:'queue'|'steer', content:[{type:'text', text}], clientTimeZone?}, source)` возвращает `accepted: true` (вставка в inbox, не завершение); `sessionController.cancel({sessionId})`; `agent.model.select` не трогает дефолт пользователя, тогда как `sessionController.selectModel` сохраняет выбор как default в фоне.
- **Approval:** `ctx.approval.request()` вызывает `ctx.waterfall(scopeTarget(agent), 'approval/request', req, noAnswerer('unavailable'))`; `dsh-api-remotes` пересылает `approval/request` как waterfall и в браузер, где `ui-approval` отвечает через `ctx.remote.$on('approval/request', ...)`. `dsh-talk` уже слушает `approval/request`, вызывает `next()` (не забирает ответ) и озвучивает запрос. Наш голосовой answerer может зарегистрироваться на host через `ctx.on('approval/request', ...)` и вернуть `allowed-once`/`rejected`/`cancelled` только после явного ответа хозяина; чтобы не было двойного запроса, в voice-режиме он должен забирать ответ первым (порядок/`prepend` проверить на живом DSH) или координироваться с браузерной карточкой.
- **User questions:** `ctx.userQuestions.ask/askTimed` вызывает waterfall `user-questions/request`; он также пересылается в браузер (`dsh-api-remotes`), где `ui-user-questions` подписан через `ctx.remote.$on`. Для timed/continued вопросов есть `remote.userQuestions.answer(agent, callId, answer)` и `attachWait`; blocking-вопросы (plan-review/approval/ask_user) требуют answerer'а в waterfall. Голосовой координатор должен работать как answerer + карточка в UI, не отвечать молча за хозяина; при отсутствии ответа — fail-closed/таймаут.
- **dsh-talk:** клиент использует `ctx.remote.talk` (`talk/transcribe` для локального STT, `talk:speech` projection и `talk/audio` для воспроизведения) и `inputActions.setDraft/submit` **активной** сессии; микрофон в композере привязан к активному композеру, а не к произвольному `sessionId`. Для оператора делаем собственную панель с микрофоном, который вызывает `remote.talk.transcribe` (или свой STT) и отправляет текст в сессию оператора, а не в композер исполнителя; TTS прогресса — через `talk.speak(text, {reason, session})`/`speak`.
- **Версии:** в `~/.dsh/profiles/web/node_modules` установлен `dsh-talk` **0.3.34**, чьи `engines.dsh`/peer-зависимости требуют `<0.3.0`, тогда как DSH — `0.3.0-rc.2`; в `F:\Tools\dsh-talk-0.3.40.tgz` лежит 0.3.40 с поддержкой `>=0.2.1-0 <0.4.0-0`. Перед сборкой модуля нужно обновить `dsh-talk` до 0.3.40 и повторить патч piper.
- **Client bundle:** `dsh-client-modules` валидирует `dsh.client.platform === 'web'`, `inject`/`external` (массивы строк), `immediately` (boolean), требует экспорт `./client`; фабрика клиентского модуля регистрируется через `window.__ModuleLoader__.load({ id: <имя пакета>, factory(require) {...} })`; локальный бандл ставится через `plugin_manager install_bundle` (или Plugins → Add plugin), файлы из локальной папки подхватываются при recomposition/HMR.
- **Права/подтверждения:** authority-granting действия (approval, ответ на вопрос, ослабление политики) по `references/user-actions.md` остаются user-only; UI-действия и tool-действия должны вызывать один Host-метод, а не дублировать логику.

## 9. Открытые вопросы для живой проверки

- Порядок waterfall `approval/request`/`user-questions/request` при одновременной регистрации голосового host-answerer'а (`{ prepend: true }`), браузерного `ui-approval`/`ui-user-questions` и `dsh-talk`; проверить, что `next()` при закрытой вкладке не вешает/не роняет голосовую ветку, и настроить «первый ответ выигрывает» + отключение дубля announce в dsh-talk.
- Захват микрофона и воспроизведение TTS внутри DSH Desktop (Electron): разрешения `media`, CSP, Web Audio/MediaRecorder, работа нашего собственного STT/TTS-адаптера в окне DSH без `dsh-talk`.
- Точный способ доставки обновлений состояния `voiceOperator` в клиент (Remote-стрим/снапшоты vs projection `wire.view`) и поведение при перезагрузке страницы/переподключении.
- Проверка установки локального бандла через `plugin_manager install_bundle` и HMR для пары host/client; проверка отображения в Plugin Manager (`meta.title/description/detail/icon`).
- Скрытие/пометка служебной сессии оператора в списке пользовательских сессий (чтобы не засорять UI); desktop-профиль (Electron) и CUA/telegram отдельно: включение, права, отсутствие доступа оператора.
- Внешняя валидация req_59 подтвердила ключевые поправки (детерминированное подтверждение без `confirm_brief` у LLM, `Promise.race`/`prepend`, отказ от CUA в MVP, GPU-изоляция, фильтр вех); детали — `hub/knowledge/organization/docs/результаты/проверка-req_59-2026-12-18.md`.

## 9. Источники по архитектуре

- `docs/subsystems/{tools,scope,subagent,user-questions,approval,permission-presets,session,session-projection,settings,commands,web-client}.md`, `docs/architecture.md`, `docs/agent-lifecycle.md`, `docs/tool-catalog.md`;
- `dsh-agent-preset/skills/dsh-doc/references/{user-actions.md,ui-plugin.md,host-plugin.md,plugin-development.md,practices.md,composition-reference.md}`;
- исходники: `dsh-tools/src/index.ts`, `dsh-agent/src/index.ts` (Agent API: `followup/steer/inject/cancel/whenIdle`, `agent.model.select`, `agent.ctx`), `dsh-agent-preset*`, `dsh-api-session-controller/src/{types,commands,index}.ts`, `dsh-user-approval`, `dsh-user-questions`, `dsh-session-projection`, `dsh-client-ui-sidebar-right`, `dsh-client-ui-model-selection`, `dsh-client-ui-permission-presets`, `dsh-talk/lib/index.js`, `dsh-client-ui-*`.
