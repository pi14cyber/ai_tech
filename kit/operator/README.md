# operator — голосовой оператор DSH (`@local/dsh-voice-operator`)

Голосовой контур DeepSeek Harness Desktop: непрерывный разговор с локальной моделью `gemma-4-12b-it-qat-ud-q4-k-xl` по умолчанию через loopback-роутер, подтверждение задач хозяином, запуск исполнителя DSH и озвучка результата. Без облачного fallback.

## Потоковый спекулятивный префлайт

Пока хозяин говорит, клиент пересылает `transcript-partial` в
`voiceSpeculativeEvent`. Детерминированный слой `lib/speculative.js` выделяет
LocalAgreement-2 устойчивый префикс, заранее только читает каталог/историю
сессии (L0) и, для однозначной команды изменения в чистом git-репозитории,
готовит пустой detached worktree в каталоге состояния (L1). L2 слой не
исполняет: запись, запуск задач и отправки остаются в обычном цикле оператора с
его подтверждениями. После финала фронтенд получает одноразовый advisory-hint;
при противоречии финала с префиксом ветки отбрасываются и worktree удаляется.
Подробно: [docs/SPECULATIVE.md](docs/SPECULATIVE.md).

## Архитектура

- **Host conductor** (`lib/index.js`, `lib/core.js`): состояние на каждую сессию DSH, стандартный `brief@1`, подтверждение владельца, файлы задачи, диспетчеризация исполнителя, валидация `result@1`/`control@1`, постоянный диалог модели в `~/.dsh/voice-operator/dialogue.json`, очередь озвучки и правая панель.
- **Нейро-оператор** (`router-local/gemma-4-12b-it-qat-ud-q4-k-xl` по умолчанию; выбор хранится в preferences): сам ведёт разговор и вызывает инструменты: `list_sessions`, `switch_session`, `create_session`, `propose_task`, `start_task`, `cancel_task`, `task_status`, `session_history`, `resolve_approval`, `answer_question`. Персона и общие принципы — в `prompts/operator.md` («Ганида»). Модель сама выбирает форму ответа; история DSH-сессии читается через `session_history` (DSH session events / deriveMessages). Финальный ответ по задаче строится из `result.spoken_summary` исполнителя, а не из мета-отчёта контролёра `control@1`.
- **Исполнитель**: выбранная сессия DSH. Получает конверт с брифом, пишет `result.json` (`result@1`) и `result.md`.
- **Голос**: Whisper.cpp с Silero VAD (параметры горячего теста `голос-чат.py`: threshold `0.5`, min speech `150 ms`, `-sns`); TTS — Silero `baya` 48 кГц через демон `kit/operator/scripts/silero-tts.py` (`127.0.0.1:18082`).
- **Перебивание и эхо**: резидентный Python-хелпер `kit/operator/scripts/loopback-audio.py` (`127.0.0.1:18083`) сам захватывает микрофон и WASAPI loopback default-колонок через PyAudioWPatch, сводит оба потока в 16 кГц mono 10-мс кадры и пропускает через WebRTC AEC3 (`pywebrtc-audio`: AEC3 + NS + HPF), оценивая задержку Bluetooth-тракта по кросс-корреляции. VAD и GigaAM получают только очищенный `near_clean`, поэтому голос видео/музыки/ассистента из колонок не попадает в распознавание; в браузер по WebSocket идут статус/уровень, события `speech-start`/`transcript`. При перебивании TTS останавливается, в историю пишется только произнесённая часть с `[interrupted]`, а следующая реплика модели получает заметку о недосказанном. Перед ответом — pre-guard 0.35 с: если хозяин уже говорит, ассистент не перебивает его.
- **Панель**: статус, карточки подтверждения/вопроса/брифа, лента оператора, кнопка «Говорить», «Подробно» и скрытый текст. Состояние хранится по сессиям в `~/.dsh/voice-operator/sessions/<session-id>.json`.

## Активность сессий DSH

Оператору важно знать, какие сессии есть и чем заняты. Для этого — `tools/dsh-sessions.js` (монитор сессий DSH; не путать с активностью владельца и ActivityWatch — это другой сервис):
он читает шину `dsh-telegram` (`http://127.0.0.1:8082`: `/health`, `/sessions`, поток `/events`),
очереди внешнего модуля tg-bridge (`http://127.0.0.1:8083/health`) и время изменения
журналов `~/.dsh/sessions/.../session.v4.jsonl.zstd`. Ещё один обязательный признак —
отработка инбокса hub: свежесть файлов `hub/knowledge/research/<id>/` и живой node-процесс
с «отработать-инбокс» в командной строке. Пока он идёт или файлы свежие, DSH не
считается простаивающим — такое прерывать нельзя.

```text
node kit/operator/tools/dsh-sessions.js --снимок [--json]
node kit/operator/tools/dsh-sessions.js --следить [--порог-тишины=300] [--тг]
node kit/operator/tools/dsh-sessions.js --проверка-сессии[=<session-id>]
```

- `--снимок` — один отчёт: сколько сессий, кто работает (`turn/start` … `turn/end`),
  кто ждёт решения (`approval/pending`, `question/pending`), у кого очередь запросов,
  идёт ли отработка инбокса. Код 0 — активной работы нет, 3 — есть работающая или
  ждущая сессия, 1 — шина недоступна.
- `--следить` — постоянно читает поток событий, пишет состояние в
  `hub/.state/voice-operator/dsh-sessions.json`. С `--тг` после `--порог-тишины`
  секунд без событий, без изменений журналов и без отработки инбокса отправляет одно
  сообщение в Телеграм (тот же чат `notifyChatId`, что у `dsh-telegram`, через локальный
  Bot API relay).
- Это эвристика: события `turn/start`/`turn/end` — главный признак, mtime журналов —
  страховка. При старте слежение не переигрывает старую историю, а идёт от текущего
  `seq` шины; после перезапуска шины (`busInstance`) состояние сбрасывается.
- `--проверка-сессии` — обязательная проверка сразу после перезапуска DSH (по умолчанию
  берёт `DSH_SESSION_ID` — ту сессию, что инициировала перезапуск): профиль Desktop
  указывает на `kit/operator`; шина отвечает; сессия есть в `/sessions`; `hasAgent`;
  поле `running` (патч tg-bus загружен); cwd — ai_tech; журнал сессии на месте.
  Код 0 — всё в порядке, 1 — есть проблемы.

## Патч dsh-telegram: поле running в /sessions

`dsh-sessions` берёт прямой статус «идёт ли ход» из `GET /sessions` —
для этого в `dsh-telegram` (0.2.0) добавлено поле `running` рядом с
`hasAgent`. Патч хранится в репозитории: `patches/dsh-telegram-running.patch`
(унифицированный diff для `index.js`), а применяет его по якорю `hasAgent`
скрипт `tools/tg-bus-running-patch.js`.

```powershell
node kit/operator/tools/tg-bus-running-patch.js --check
node kit/operator/tools/tg-bus-running-patch.js --apply
```

Без `--path` скрипт обрабатывает две копии: `~/.dsh/profiles/desktop/node_modules/dsh-telegram/lib/index.js`
и `~/Documents/deepseek-harness/default-workspace/n0001_ai_tech/n0001_workspace/artifacts/tg-bus/index.js`. Перед
записью создаётся резервная копия `<файл>.bak-tg-bus-running`. `--check`
возвращает 0, только если все существующие цели уже пропатчены. При
обновлении `dsh-telegram` патч теряется — повторите `--apply`.
`dsh-sessions.js --проверка-сессии` проверяет, что поле `running` реально
есть в ответе шины.

## Патч dsh-telegram: compaction для /compact

В Desktop `compaction-basic` и `command-compact` намеренно выключены на host-плоскости:
их сервис живёт в изолированном preset-контуре каждого Agent. Поэтому host-plugin
`tg-bus` не видит `ctx.get('compaction')`, а добавление `compaction` в его `export inject`
оставляет плагин навсегда в ожидании несуществующего host-сервиса и ломает загрузку шины.

`tools/tg-bus-compaction-patch.js` не меняет `inject`: обработчик `/compact` получает
живого агента и берёт его сервис через официальный
`ctx.get('agentPresets').serviceFor(agent, 'compaction')` (fallback на host — для
обычной композиции). Затем вызывается `compactNow(agent, signal, sourceCommandId)`;
`null` и `ManualCompactionError` безопасно превращаются в `compacted:false`, успешный
результат — в `compacted:true`. Холодный `hostAgent` теперь делает `agents.resume` с
`setup`, монтирующим записанный preset (или default), иначе возобновлённый без
preset-контура агент не имел бы ни `compaction`, ни остальных preset-сервисов. Для очень большого контекста (1M+) reasoning-модель упирается в потолок summary 65–131 тыс. токенов и обрывает ответ; патч на один вызов `compactNow` временно переключает summarization на `opencode-go/kimi-k3` с `maxTokens=131072` и восстанавливает общий конфиг в `finally`. Обычный диалог остаётся на исходной модели. Патч идемпотентен, поднимает версию tg-bus до 1.8.13 и не трогает model-lock `/model` → 403.

```powershell
node kit/operator/tools/tg-bus-compaction-patch.js --check
node kit/operator/tools/tg-bus-compaction-patch.js --apply
```

Без `--path` патчатся обе копии: `~/.dsh/profiles/desktop/node_modules/dsh-telegram/lib/index.js`
и `~/Documents/deepseek-harness/default-workspace/tg-bus/index.js`. Резервная копия —
`<файл>.bak-tg-bus-compaction`. После применения нужен только согласованный idle-рестарт
DSH; жёсткий `-NoWaitIdle` запрещён.

## Перезапуск DSH

`tools/dsh-restart.ps1` — перезапуск DSH с сохранением геометрии окна:
берёт `GetWindowPlacement` (нормальный прямоугольник и maximized), закрывает
старый процесс, запускает новый, ставит `SetWindowPlacement` с сохранённым
`rcNormalPosition` (а не только `MoveWindow`) и затем сам вызывает
`dsh-sessions.js --проверка-сессии=<SessionId>`. Лог —
`~/.dsh/voice-operator/dsh-restart.log`.

Stdout и stderr самого DSH перенаправляются в
`~/.dsh/voice-operator/dsh-app.stdout.log` и `dsh-app.stderr.log`, а не в
консоль: иначе после рестарта появляется окно с предупреждениями, стектрейсами
и локальным URL доступа. Эти логи может читать только владелец профиля и не
следует пересылать их целиком: URL доступа содержит токен. Тот же запрет
наследования консоли действует в аварийном запуске
`dsh-restart-watchdog.ps1`; главное окно DSH при этом не скрывается.

Штатный `dsh-restart.ps1`, который запускает внешний супервизор, по умолчанию
работает **без окна**. Его запускает GUI-процесс `wscript.exe` через
`dsh-hidden-run.vbs` с `SW_HIDE` от создания процесса; так PowerShell не
успевает даже кратковременно показать консоль до применения
`-WindowStyle Hidden`. Этой же обёрткой `dsh-restart.ps1` запускает аварийный
сторож через WMI. Только для ручной отладки режим можно переопределить
переменной `DSH_RESTART_WINDOW_STYLE=hidden|minimized|normal|maximized` для
супервизора; по умолчанию — `hidden`.

**Ожидание бездействия (по умолчанию включено).** До закрытия окна скрипт опрашивает `dsh-sessions.js --снимок --порог-тишины=<IdleQuietSec> --json` раз в `IdlePollSec` секунд. Перезапуск начинается только при коде 0 и `idle=true`: нет работающих или ждущих сессий, нет **живых фоновых job-процессов DSH**, нет активной отработки инбокса, журналы не менялись `IdleQuietSec` секунд (по умолчанию 300). Ожидание **всегда бессрочное**, таймаута отмены нет; устаревший параметр `IdleTimeoutSec` принимается для совместимости, но игнорируется. Счётчик `queue` Telegram-модуля — только диагностика и не блокирует idle: он бывает устаревшим после ошибки хода или рестарта шины. `-NoWaitIdle` всегда отклоняется с кодом 4 даже с `-OwnerConfirmed`; принудительного пути в скрипте нет. `-DryRun` по-прежнему только сохраняет геометрию и выходит до ожидания и закрытия.

Скрипт нужно запускать отдельным процессом, не дочерним к DSH, иначе он умрёт
вместе с закрываемым DSH (как это уже было). Запуск через WMI:

```powershell
$sid = $env:DSH_SESSION_ID
$script = 'D:\github\ai_tech\kit\operator\tools\dsh-restart.ps1'
$cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$script`" -SessionId $sid"
Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine=$cmd}
```

## Проверка

```sh
node --test kit/operator/tests/*.test.js
```

## Установка

Код плагина в ai_tech лежит в `kit/operator/`. Рабочий профиль desktop (`~/.dsh/profiles/desktop/package.json` и junction в `node_modules/@local/dsh-voice-operator`) переключён на `D:/github/ai_tech/kit/operator`; после смены пути нужен перезапуск DSH. Внутренний id пакета `@local/dsh-voice-operator` сохранён.

Пути к `lib/gigaam-server.py`, `scripts/loopback-audio.py` и `scripts/silero-tts.py` по умолчанию считаются от каталога плагина. Модели и python-окружения остаются внешними (`F:\Tools\...`), переопределяются конфигом.

## Файлы задач

```text
~/.dsh/voice-operator/dialogue.json
~/.dsh/voice-operator/sessions/<session-id>.json
<workspace>/.dsh/voice-operator/tasks/<task-id>/brief.json ...
<result_dir>/<task-id>.result.json
<result_dir>/<task-id>.result.md
```

Подробности — [`docs/DETAIL.md`](docs/DETAIL.md), протокол — [`docs/PROTOCOL.md`](docs/PROTOCOL.md).
