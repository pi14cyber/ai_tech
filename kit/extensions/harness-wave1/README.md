# harness-wave1 — HarnWork Wave 1 (DSH Cordis bundle, out-of-tree)

Один пакет `@local/dsh-harness-wave1` (v1.0.0) закрывает шесть рантайм-пунктов первой волны:

| # | Возможность | Как работает |
|---|---|---|
| 18 | execpolicy (policy-as-code) | JSON-правила из `~/.dsh/policies/*.json` на `tools/pre-execute`: `match.tool`, `match.argsPattern`, `decision: allow|deny|ask`, `priority` (больше = раньше). **v1: ask = fail-closed deny.** |
| 19 | user hooks | `~/.dsh/hooks.json` (массив): `{id, event:"tools/pre-execute", match:{tool,argsPattern}, command, timeoutMs, blockOnNonZero}`; shell-команда получает env `WAVE1_TOOL_NAME`, `WAVE1_TOOL_ARGS`; ненулевой exit → deny (если `blockOnNonZero` не false). |
| 12 | авто-память | `~/.dsh/memory/MEMORY.md` (и `USER.md`), cap 2200 символов; секция `harness-wave1:memory` в systemPrompt (снимок на старте плагина); команда `/remember <текст>` дописывает и обрезает по cap. |
| 2 | lessons | `hub/knowledge/organization/harness-lessons/lessons.jsonl`: только `status:accepted` уроки → секция `harness-wave1:lessons` (≤ 4000 символов, ≤ 5). |
| 24 | /rewind | читает снапшоты governance-guard (`hub/.state/governance-guard/<stamp>/`): `/rewind list`, `/rewind <stamp>` (предпросмотр), `/rewind <stamp> --apply`, `--cwd <корень ai_tech>` (по умолчанию process.cwd()). |
| 10 | бюджет + наследование | `maxToolCalls` (конфиг, дефолт 500) на agent.id за время жизни плагина; при превышении `tools/pre-execute` → deny «бюджет исчерпан». При первом превышении, если у агента есть активный Goal, `lib/budget-successor.js` создаёт чистую сессию-преемника в том же workspace, переносит в неё тот же Goal, наследует фактическое имя старой сессии и пишет самодостаточный `hub/.state/harness-wave1/handoffs/<old-id>.md` (objective, последние assistant-тексты, последнее сообщение пользователя, указание читать файлы состояния и беречь новый бюджет). Преемнику отправляется короткий промпт со ссылкой на handoff-файл, старый Goal ставится на паузу, исчерпанный ход отменяется. Одна попытка на старую сессию; журнал — `hub/.state/harness-wave1/budget-handoffs.jsonl`; `budgetHandoff: false` отключает. Команда `/budget` показывает usage. |
| 25 | ворота результата | нативный `agent/turn-stopping` (`lib/result-gate.js`): каждый агентский ход обязан иметь свежие `done`/`cancelled` ворота, `verified`/`active` закрываются через `result_gate.py`, явные `waiting_*` пропускаются. Нет ворот — хук стеерит точную команду `открыть`; после 6 игнорирований ход падает ошибкой. Журнал — `hub/.state/result-gate/enforcer.jsonl`; отключается `resultGate: false`. |

## Установка (после бэкапа профиля)

Пакет — обычный DSH bundle: `package.json` c `dsh.bundle.patch` → `cordis.patch.yml`, который вставляет строку `dsh-harness-wave1`.
Установить можно через менеджер плагинов / CLI DSH, например:
`dsh plugin --profile desktop add D:\github\ai_tech\kit\extensions\harness-wave1` (точную команду уточнить в вашей версии DSH).
Пока пакет НЕ установлен в живой профиль — он проверен unit-тестами.

## Конфиг (cordis row `config`)

```yaml
memory: true
policy: true
hooks: true
budget: true
maxToolCalls: 500
budgetHandoff: true
rewind: true
lessons: true
resultGate: true
# policyDir: ~/.dsh/policies
# hooksFile: ~/.dsh/hooks.json
# memoryDir: ~/.dsh/memory
# lessonsFile: <ai_tech>/hub/knowledge/organization/harness-lessons/lessons.jsonl
```

## Пример политики (`~/.dsh/policies/work.json`)

```json
{
  "rules": [
    {"id":"no-rm-rf","priority":100,"decision":"deny","match":{"tool":"pwsh","argsPattern":"rm\\s+-rf"},"reason":"rm -rf запрещён в рабочей папке"},
    {"id":"no-secret-read","priority":50,"decision":"deny","match":{"tool":"read","argsPattern":".ssh|id_rsa"},"reason":"секретные пути"}
  ]
}
```

## Пример хука (`~/.dsh/hooks.json`)

```json
[
  {"id":"block-rm","event":"tools/pre-execute","match":{"tool":"pwsh","argsPattern":"rm "},"command":"node -e \"process.exit(1)\"","timeoutMs":3000}
]
```

## Тесты

```bash
cd kit/extensions/harness-wave1
node --test test/harness-wave1.test.mjs
node --test test/result-gate.test.mjs
node --test test/cua-warden.test.mjs
```

Покрыто: policy glob/evaluate/priority/reason, hooks match/run/block, memory append+cap, lessons accepted-only+bounded, rewind preview+restore (на временном репо с snapshot), budget, автоматическое наследование при превышении бюджета (mock goals/sessionController), apply с mock ctx (регистрирует команды `/remember`, `/rewind`, `/budget`, секцию памяти).

## Ограничения v1 (честно)

- policy `ask` трактуется как deny (fail-closed) — нормальный ask-диалог требует отдельного approval-интеграции;
- hooks: только событие `tools/pre-execute` (не весь набор событий DSH/Claude Code);
- память: секция снимается на старте плагина; после `/remember` применится в новой сессии/после перезапуска плагина (prompt-cache discipline);
- lessons-секция пуста, пока в библиотеке нет `accepted` записей (сейчас 3 `proposed` из исследования);
- /rewind полагается на снапшоты governance-guard; без них возвращает «Снапшотов нет»; `--cwd` нужно передать явно, если process.cwd() не корень ai_tech;
- бюджет считает вызовы инструментов по `agent.id` за время жизни плагина (без разбивки по turn и без токенов);
- result gate: лимит 6 стееров защищает от бесконечного цикла; после него ход завершается ошибкой, а не нормальным ответом.
- живой профиль `desktop`: `@local/dsh-harness-wave1` установлен и active, `resultGate` включён; после правки кода плагин перезагружается через `plugin_manager` (disable → enable).

## CUA warden (L-06)

CUA запрещён по умолчанию для всех агентов, включая чтение возможностей и
скриншоты. `lib/cua-warden.js` регистрирует первый `tools/pre-execute` и
отклоняет `cua_run_code`, `cua_*`, `computer_use` до исполнения. Отклонённый
вызов получает id заявки; владелец в чате командой `/cua-allow <id> [секунды]`
выдаёт **одноразовый** мандат в памяти процесса на точного агента, инструмент
и точные аргументы (хеш), TTL по умолчанию 120 с, максимум 600 с.
`/cua-revoke [id]` немедленно отзывает всё; перезапуск/перезагрузка плагина
сбрасывает мандаты в запрет по умолчанию. Расход происходит до `next()`.
Аудит — `hub/.state/cua-warden/audit.jsonl`: время, субъект, инструмент,
хеш аргументов, события `denied/granted/consumed/revoked`; содержимое экрана
и код в аудит не пишутся.

Граница доверия честно ограничена: владелец выдаёт разрешение только UI/Telegram
командой, а не аргументом инструмента. Но агент с `danger-full-access` и правами
того же пользователя ОС может изменить код плагина или обойти его через shell.
Это кооперативные ворота, а не изолированный от враждебного агента брокер;
проверка действующей лицензии CUA также остаётся внешней. Поэтому L-06 в
`laws.json` имеет статус `partial`, а не `enforced`.
