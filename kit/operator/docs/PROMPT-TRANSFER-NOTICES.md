# Telegram-уведомления о передаче промптов между сессиями

`kit/operator/tools/prompt-transfer-notice.mjs` показывает в Telegram, что
один харнесс-компонент передал промпт конкретной сессии: **откуда**, **куда**,
тип и **полный текст**.

## Когда отправляется

`repair-dispatch.mjs` после успешного `отправитьВШину`:

- заявка ремонта (`kind: repair_ticket`, `ticketId`, `fromSessionId = requestedBy`,
  цель — сессия-ремонтник, промпт — `ticketPrompt`);
- объявление/обновление роли дежурного ремонтника (`kind: repair_role`,
  источник — `inbox-watcher · repair-dispatch`, промпт — `repairRolePrompt`).

Источник и цель содержат подпись сессии (если её удалось получить из шины) и
полный session id. Заголовок содержит вид передачи и id заявки.

## Доставка

- Отправка идёт через локальный Bot API relay (`http://127.0.0.1:8081`) тем же
  ботом, что у Telegram-модуля; токен читается из `~/.dsh/.credentials.yaml`,
  chat id — из `tg-bridge/module-config.json`. В логи/журнал токен не пишется.
- Telegram принимает до 4096 символов. Промпт режется на части по 3000
  символов, но граница выбирается по переводу строки (предпочтительно) или
  пробелу, а не посреди слова, URL или пути. Иначе Telegram может вернуть
  `ENTITY_BOUNDS_INVALID` и выбросить часть. Каждая часть содержит шапку и
  номер `(i/N)`; полный текст воспроизводится без потери.
- Текст уходит как литеральный HTML (`parse_mode: HTML`, `&`, `<`, `>` экранированы).
  Локальный relay при отсутствии `parse_mode` отдаёт разбор GramJS в Markdown
  по умолчанию; непарные `**`, `~~` или `[]` из трассировки тогда дают
  `ENTITY_BOUNDS_INVALID`. Явный HTML после экранирования сохраняет символы
  буквально и не зависит от случайной Markdown-разметки в промпте.
- В `hub/.state/prompt-transfers/journal.jsonl` пишется полная запись:
  `at`, `kind`, `ticketId`, `from`, `to`, `promptLength`, `prompt`,
  `delivered`, `noticeMessageIds`, `deliveryError`.
- В заявке `hub/.state/repair/tickets/<id>.json` после уведомления
  сохраняется `promptTransferNotice { ok, messageIds, error }`.
- Ошибка Telegram (недоступен relay, нет chat id) **не отменяет доставку
  заявки ремонтнику** — она попадает в журнал как `deliveryError` и в лог
  события `prompt_transfer_notice_failed`. При успехе — `prompt_transfer_notified`.

## Проверка и эксплуатация

```sh
node --test kit/operator/tests/prompt-transfer.test.mjs kit/operator/tests/result-gate.test.mjs
```

После правки `repair-dispatch.mjs` уже запущенный `inbox-watcher` нужно
перезапустить через runtime supervisor (порт 8085): `POST /restart/inbox-watcher`.
Без перезапуска старый процесс продолжит использовать загруженный модуль.
