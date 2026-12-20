# DSH Voice Operator — детали

Полная спецификация протокола: [PROTOCOL.md](PROTOCOL.md).

## Что реализовано

- **Нейро-оператор вместо детерминированных фраз**: локальная модель получает системный промпт из `prompts/operator.md` (персона «Ганида» + общие принципы без сценарных предписаний), историю диалога и полный набор инструментов DSH: `dsh_state`, `executor_feed`, `executor_prompt`, `cancel_executor`, `model_control`, `read_file`, `list_files`, `search_files`, `write_file`, `rename_session`, а также `list_sessions`, `switch_session`, `create_session`, `propose_task`, `start_task`, `cancel_task`, `task_status`, `session_history`, `session_trajectory`, `show_result`, `resolve_approval`, `answer_question`. Хост исполняет выбранные моделью инструменты и хранит состояние; подтверждение запуска задачи требуется.
- **История и живой поток DSH**: `session_history` читает сообщения через `agent.session.deriveMessages()` / `sessionController.events`; `session_trajectory` и `executor_feed` отдают расширенные события (сообщения, вызовы инструментов, результаты, ходы); каждый `session/event` привязанной сессии пишется в живую ленту `executorFeed` и кратко подставляется в `operatorRuntimeContext` на каждом шаге. `dsh_state` собирает сессии, UI, модель/статус исполнителя, задачу/изучение, approvals/questions, модели роутера и пути конфигов.
- **Загрузка модели**: `loadModel` выбирает загружаемую модель моделью оператора во всех runtime, затем шлёт вводный промпт через `warmOperatorModel` и держит статус загрузки активным до непустого ответа модели; только после этого идут TTS и GigaAM.
- **Прогресс и реплики во время работы исполнителя**: `operatorRuntimeContext` и `task_status` отдают состояние, прошедшее время, модель и последние события исполнителя; события `session/event` не отбрасываются при простое — они всегда доступны оператору через живой контекст и инструменты.
- **Ответ по задаче**: голосом идёт содержательный `result.spoken_summary` исполнителя (он же добавляется в диалог оператора и `lastSummary`); `control@1` используется для вердикта/критериев/рисков, его `spoken_summary` не подменяет ответ хозяину.
- **Перебивание и эхо**: `kit/operator/scripts/loopback-audio.py` — резидентный Python-процесс на PyAudioWPatch: открывает физический микрофон и default WASAPI loopback, сводит оба потока в 16 кГц mono по 10 мс (160 сэмплов) и непрерывно прогоняет через `pywebrtc-audio.AudioProcessor` (WebRTC AEC3 + NS + HPF, `stream_delay_ms` автоматически оценивается по кросс-корреляции огибающих far/near). VAD с pre-roll 360 мс, min speech 120 мс и хвостом тишины 1.6 с работает по очищенному `near_clean`; в GigaAM (`127.0.0.1:18084`) уходит только `near_clean` WAV. По WebSocket `127.0.0.1:18083/ws` в браузер идут статус/уровень/полосы и события `speech-start`/`speech-end`/`transcript`. Браузер по-прежнему проигрывает TTS через Web Audio; на `speech-start` во время воспроизведения он прерывает TTS (`interruptSpeech`/`stopSpeech`), фиксируя `spoken_fraction`, а затем отправляет `ownerMessage` по готовому транскрипту. Pre-guard 0.35 с не даёт начать ответ поверх говорящего хозяина.
- **VAD/STT**: VAD в AEC-хелпере — калибровка остаточного шума ~1.5 с (`p90*4`, 110–1500 int16), pre-roll 360 мс, 120 мс горячих блоков, тишина 1.6 с, максимум 40 с, хвост ~200 мс; в GigaAM уходит очищенный 16 кГц mono WAV; Whisper остаётся fallback-движком в `engines.js` через `voice.stt.engine: "whisper"`; текстовый фильтр субтитровых галлюцинаций оставлен последним рубежом.
- **Голос**: Silero `baya` 48 кГц; перед синтезом Markdown чистится, числа проговариваются, латиница транслитерируется; демон живёт на `127.0.0.1:18082` с watchdog по PID DSH и `/shutdown`.
- **Глобальный оператор**: один VoiceConductor и одна панель оператора на все сессии и проекты DSH; общий диалог, состояние задачи, очередь речи и UI-действия. `create_session` создаёт сессию через `workspaceId` (с привязкой к группе проекта) и делает её текущей целью, `switch_session` переключает цель и интерфейс; брифы/изучение/сообщения исполнителю после этого адресуются выбранной или новой сессии.
- **Закрытие/скрытие окна**: `visibilitychange`/`pagehide`/`beforeunload` глушат звук, очищают очередь, закрывают loopback WebSocket и просят хостовые демоны завершиться.

## Файлы

- `lib/client.js` — непрерывный голосовой движок, Web Audio TTS, WebSocket к AEC-сервису, UI-индикация/перебивание.
- `lib/index.js` — host-кондуктор, нейро-цикл инструментов, прерывание речи, `task_status`, запуск AEC-хелпера и GigaAM.
- `lib/core.js` — протоколы, конфиг, `spokenPrefix`/`spokenHistoryEntry`, правила озвучки.
- `lib/engines.js` — Whisper/Silero argv и запуск.
- `prompts/operator.md` — персона и правила оператора.
- `kit/operator/scripts/loopback-audio.py` — резидентный mic+WASAPI loopback AEC3/VAD/GigaAM WebSocket-сервис.
- `kit/operator/scripts/silero-tts.py` — TTS-демон.
