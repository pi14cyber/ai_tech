# Локальный роутер моделей оператора

Рабочая копия роутера теперь лежит в проекте: `kit/operator/tools/local-router/` (`model-router.py`, `start-router.py`, `models.json`). Она слушает только loopback `http://127.0.0.1:18080` и не зависит от исходной папки `~/.qwen`.

## Где что лежит

- `C:\Users\misha\.qwen\scripts\model-router.py` — роутер на `127.0.0.1:18080`. Принимает OpenAI-совместимые запросы `/v1/chat/completions` и сам запускает `C:\llama\llama-server.exe` для нужной модели.
- `C:\Users\misha\.qwen\scripts\start-router.py` — безопасный запуск роутера, отвязанный от консоли; повторный запуск не создаёт второй экземпляр.
- `C:\Users\misha\.qwen\models.json` — каталог моделей: alias, путь к GGUF, `ctx`, порт, аргументы `llama-server`, LoRA. В каталоге 10 моделей; операторская `qwen3.8-9b` занимает порт `8094` с `ctx 32768`, тяжёлая `swift-qwen4-gsq-iq3xxs` — порт `8103` с `ctx 262144`.
- `C:\llama\llama-server.exe` — бинарник llama.cpp (build от 10.12.2026).

В проектной копии `model-router.py` пути к каталогу моделей и логам определяются относительно самого файла; их можно переопределить переменными `LOCAL_ROUTER_DIR`, `LOCAL_ROUTER_MODELS`, `LOCAL_ROUTER_LOG_DIR`, `LOCAL_ROUTER_LLAMA`.

## Как запустить и проверить

```powershell
C:\Python314\python.exe C:\Users\misha\.qwen\scripts\start-router.py
Invoke-WebRequest http://127.0.0.1:18080/health
```

Отдельно запускать модель не нужно: роутер поднимает её по требованию при запросе к `http://127.0.0.1:18080/v1/chat/completions` с `"model": "<alias>"`. Выгрузка моделей — `POST http://127.0.0.1:18080/unload` с телом `{"alias":"*"}`. Состояние на 21.12.2026: `/health` отвечает `ok`, `running: []`, `/v1/models` отдаёт 10 моделей.

Если роутер не запущен, загрузка модели оператора заканчивается `model-load-error: fetch failed` — это не ошибка DSH.

## Автозапуск по кнопке «Загрузить модель»

В `C:\Users\misha\.dsh\voice-operator\router-autostart.json` записана команда:

```json
{
  "router": {
    "command": "C:\\Python314\\python.exe",
    "args": ["C:\\Users\\misha\\.qwen\\scripts\\start-router.py"],
    "cwd": "C:\\Users\\misha\\.qwen\\scripts",
    "readyTimeoutMs": 90000
  }
}
```

`loadModel` в `kit/operator/lib/index.js` перед обращением к модели вызывает `ensureRouterRunning()`: проверяет `/health`, а если порт мёртв — запускает проектную команду `start-router.py` и ждёт готовности до 90 секунд. Рабочий `~/.dsh/voice-operator/router-autostart.json` и пример `kit/operator/router-autostart.example.json` указывают на `D:\github\ai_tech\kit\operator\tools\local-router\start-router.py`. Кроме того, единый супервизор запускает `model-router.py` как четвёртый дочерний сервис `local-model-router`.

## Реальный прогресс загрузки

Роутер отдаёт `GET /status`: для каждой модели известна фактическая фаза (`checking_memory`, `unloading`, `launching`, `waiting_ready`, `ready`, `error`), подробность, PID, порт, время готовности и измеренные сенсоры загрузки. `loadModel` во время запроса к модели опрашивает этот маршрут и показывает в интерфейсе реальную фазу llama-server и горизонтальную полосу прогресса.

Во время `waiting_ready` роутер измеряет композитный фактический след загрузки: `WorkingSetSize` и `PagefileUsage` дочернего `llama-server` через `GetProcessMemoryInfo`, плюс прирост занятой VRAM по `nvidia-smi` относительно замера до запуска. Показатель `loadedMb` считается как `max(workingSetMb, privateCommitMb) + vramDeltaMb` и сравнивается с калиброванной целью; `percent` обновляется по этим живым измерениям. Если замеры недоступны или ещё нулевые, полоса индетерминированная. Это измеряемый след ресурсов, а не точный процент прочитанных загрузчиком тензоров: `llama-server` не публикует такой счётчик. Этапы «Роутер», «Модель», «Голос», «GigaAM» идут в одну горизонтальную строку и отмечаются выполненными только после реального ответа сервиса.

Начальные цели хранятся в `kit/operator/tools/local-router/calibration.json`. Они откалиброваны по истории Argus и живым замерам: для `qwen3.8-9b` около 13 180 МБ, для `swift-qwen4-gsq-iq3xxs` около 22 333 МБ (пик памяти 3 009 МБ + пик VRAM 19 324 МБ по Argus; за загрузку процесс прочитал с диска около 21 270 МБ). После успешной загрузки роутер сам уточняет `observedPeakMb` по фактическому измеренному пику. Так, контрольная загрузка `qwen3.8-9b` прошла `0% → 77.4% (10 207 МБ) → 100% (13 130 МБ)` и завершилась `ready`.
