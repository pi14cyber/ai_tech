# operator — голосовой оператор DSH (`@local/dsh-voice-operator`)

Голосовой контур DeepSeek Harness Desktop: непрерывный разговор с локальной моделью `qwen3.8-9b` через loopback-роутер, подтверждение задач хозяином, запуск исполнителя DSH и озвучка результата. Без облачного fallback.

## Архитектура

- **Host conductor** (`lib/index.js`, `lib/core.js`): состояние на каждую сессию DSH, стандартный `brief@1`, подтверждение владельца, файлы задачи, диспетчеризация исполнителя, валидация `result@1`/`control@1`, постоянный диалог модели в `~/.dsh/voice-operator/dialogue.json`, очередь озвучки и правая панель.
- **Нейро-оператор** (`router-local/qwen3.8-9b`): сам ведёт разговор и вызывает инструменты: `list_sessions`, `switch_session`, `create_session`, `propose_task`, `start_task`, `cancel_task`, `task_status`, `session_history`, `resolve_approval`, `answer_question`. Персона и общие принципы — в `prompts/operator.md` («Ганида»). Модель сама выбирает форму ответа; история DSH-сессии читается через `session_history` (DSH session events / deriveMessages). Финальный ответ по задаче строится из `result.spoken_summary` исполнителя, а не из мета-отчёта контролёра `control@1`.
- **Исполнитель**: выбранная сессия DSH. Получает конверт с брифом, пишет `result.json` (`result@1`) и `result.md`.
- **Голос**: Whisper.cpp с Silero VAD (параметры горячего теста `голос-чат.py`: threshold `0.5`, min speech `150 ms`, `-sns`); TTS — Silero `baya` 48 кГц через демон `kit/operator/scripts/silero-tts.py` (`127.0.0.1:18082`).
- **Перебивание и эхо**: резидентный Python-хелпер `kit/operator/scripts/loopback-audio.py` (`127.0.0.1:18083`) сам захватывает микрофон и WASAPI loopback default-колонок через PyAudioWPatch, сводит оба потока в 16 кГц mono 10-мс кадры и пропускает через WebRTC AEC3 (`pywebrtc-audio`: AEC3 + NS + HPF), оценивая задержку Bluetooth-тракта по кросс-корреляции. VAD и GigaAM получают только очищенный `near_clean`, поэтому голос видео/музыки/ассистента из колонок не попадает в распознавание; в браузер по WebSocket идут статус/уровень, события `speech-start`/`transcript`. При перебивании TTS останавливается, в историю пишется только произнесённая часть с `[interrupted]`, а следующая реплика модели получает заметку о недосказанном. Перед ответом — pre-guard 0.35 с: если хозяин уже говорит, ассистент не перебивает его.
- **Панель**: статус, карточки подтверждения/вопроса/брифа, лента оператора, кнопка «Говорить», «Подробно» и скрытый текст. Состояние хранится по сессиям в `~/.dsh/voice-operator/sessions/<session-id>.json`.

## Проверка

```sh
node --test kit/operator/tests/*.test.js
```

## Установка

Код плагина в ai_tech лежит в `kit/operator/`. Рабочий профиль desktop (`~/.dsh/profiles/desktop/package.json` и junction в `node_modules/@local/dsh-voice-operator`) пока указывает на копию в `F:/GitHub/watcher/dsh-voice-operator`; после переноса путь профиля надо переключить на `operator/` и перезапустить DSH. Внутренний id пакета `@local/dsh-voice-operator` сохранён.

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
