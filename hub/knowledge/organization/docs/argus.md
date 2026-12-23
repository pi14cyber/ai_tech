# Argus — локальный MCP-сервер для контроля загрузки стенда

Argus — локальный MCP-сервер (Windows Task Manager), который отдаёт **измерения текущей и прошлой загрузки компьютера**: CPU, GPU, память, диск, сеть, процессы и метрики. Работает только на чтение, ничего не меняет. Времена локальные с UTC-смещением; единицы в именах метрик (`MiB`, `KiBps`, `Percent`); `null` означает «не измерено».

## Конфигурация в DSH Desktop

Argus подключён как stdio MCP-сервер в профиле DSH Desktop:
`C:\Users\misha\.dsh\profiles\desktop\cordis.patch.yml` — отдельная строка
`mcp-server-argus` (`@deepseek-ai/dsh-mcp-manager/server`, `serverName: argus`,
`command: C:\Program Files\Argus\argus.exe`, `args: ['--mcp']`).
DSH сам запускает `argus.exe --mcp` и отдаёт инструменты MCP агентам DSH.

## Конфигурация в OpenCode V2

Файл: `C:\Users\misha\.config\opencode\opencode.jsonc` (глобальный конфиг OpenCode V2).

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "argus": {
        "type": "local",
        "command": [
          "C:\\Program Files\\Argus\\argus.exe",
          "--mcp"
        ]
      }
    }
  }
}
```

В OpenCode V2 `type: "local"` означает транспорт **stdio**; exe и аргумент `--mcp` передаются в `command`.

## Доступ и перезагрузка

- В DSH Desktop сервер подключается через `@deepseek-ai/dsh-mcp-manager/server`; после изменения `cordis.patch.yml` профиль DSH подхватывает строку и запускает процесс `argus.exe --mcp`.
- В OpenCode инструменты Argus доступны агенту через Code Mode: `execute` → `tools["argus"]`.
- Конфигурация применяется **без перезапуска** OpenCode: он следит за файлами конфигурации и переподключает MCP-серверы. Принудительно обновить всё — команда `/reload` в TUI.
- Проверить список/статус: `opencode mcp list`; в TUI — `/mcps`.

## Зачем нам

- Смотреть фактическую загрузку GPU/CPU/RAM/диска и **историю**, а не только разовый снимок `nvidia-smi`.
- Понимать, реально ли `llama-server`/тесты грузят GPU, нет ли простоя, утечек памяти и пиков VRAM.
- Использовать вместе с `nvidia-smi` и логами `llama-server`: Диспетчер задач Windows часто **не показывает или занижает** нагрузку CUDA на второй/вычислительной карте (у нас на 3060 он показывал 0/почти 0, тогда как `nvidia-smi` — 90%+). Argus берёт более полные системные/драйверные счётчики и для контроля тестов надёжнее UI Диспетчера задач.

## Быстрый сценарий контроля теста LLM

1. Проверить файлы результатов в `workspace/n0001_ai_tech/n0001_workspace/artifacts/hub/state/проверка-связок/строгий-новые-2026-12-19/` (`*-pair.json`, `*-pair_np2.json`, `*-libra.json`, `*-chat.json`).
2. Проверить живы ли `python`/`llama-server` и последние строки вывода фонового процесса.
3. Посмотреть GPU через Argus и `nvidia-smi`; сопоставить с логами (время последнего обновления, счётчики токенов).
4. Автоматический контроль прогресса полного теста LLM настроен каждые 30 минут (automation).
