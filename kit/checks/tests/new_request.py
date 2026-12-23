#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Создание пары «запрос — заготовка ответа» для инбокса (парность с 77K).

Одна команда делает обе половины пары и строку журнала, чтобы ответ не потерялся:

    python kit/checks/tests/new_request.py req_08_test --тема "тестовая тема" --вопросы 3

Проверки до записи: формат идентификатора, дубликат, ворота (единица «в работе»),
число вопросов 1–6, отсутствие кода и ссылок на другие запросы в формулировках.
Только stdlib. Коды: 0 — создано; 1 — отказ; 2 — сбой.
"""

from __future__ import annotations

import argparse
import datetime
import os
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve()
KIT = HERE.parent.parent.parent
ROOT = KIT.parent

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

ID_RE = re.compile(r"^req_\d{2,3}_[a-z0-9_]+$")


def load_module(name: str, path: Path):
    import importlib.util
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def build_request(rid: str, theme: str, questions: list[str]) -> str:
    today = datetime.date.today().strftime("%d.%m.%Y")
    lines = [
        "# Запрос: %s" % theme, "",
        "**Идентификатор:** `%s`" % rid,
        "**Дата:** %s" % today,
        "**Каналы:** один, на выбор по покрытию темы",
        "**Категория:** `быстрая` — короткий объём, пятнадцать минут, один канал",
        "**Задача запроса:** %s" % theme,
        "**Внешний сервис:** один сервис по выбору владельца",
        "**Сервис проверен:** нет — запрос ещё не исполнен; ворота заблокированы, задание в очереди",
        "**Исполнитель запроса:** человек (агент в сеть не ходит)",
        "**Ответ писать в:** `inbox/answers/%s.answer.md`" % rid,
        "**Заготовка ответа:** создана вместе с запросом",
        "**Вопросов:** %d" % len(questions),
        "**Пакет:** 1 из 1 (нумерация от `Q1.1`)",
        "**Состояние:** в работе: не отправлен; журнал — `inbox/README.md`", "",
        "## 1. Границы", "",
        "- **Предмет:** %s" % theme,
        "- **Что не спрашиваем:** код, псевдокод, готовые скрипты, оценки «полезно/нет».", "",
        "## 2. Вопросы", "",
    ]
    for index, question in enumerate(questions, 1):
        lines += ["### Q1.%d. %s" % (index, question), "", "Формулировка вопроса.", ""]
    lines += [
        "## 3. Контракт формата", "",
        "1. **Нет ссылки — нет факта.** Каждый адрес — с датой обращения.",
        "2. **Официальный источник, а не пересказ.**",
        "3. **Без кода и без пиратского доступа.**",
        "4. Пропущенный идентификатор считается неотвеченным.",
        "5. Последняя строка ответа: «Чего найти не удалось: …».", "",
        "## 4. Структура ответа", "",
        "```markdown", "### Q1.1. Название вопроса", "", "- **Источники (ссылка + дата):**",
        "- **Что говорит источник:**", "- **Условия доступа / формат:**", "- **Белые пятна:**",
        "```", "",
        "## 5. Белые пятна", "",
        "Белым пятном считается только то, что искали задокументированно.", "",
        "## 6. Каналы", "",
        "Запрос короткий и уходит в один канал; повторный проход — отдельное решение человека.", "",
    ]
    return "\n".join(lines)


def build_answer(rid: str, questions: list[str]) -> str:
    lines = [
        "# Заготовка ответа", "",
        "**Идентификатор запроса:** `%s`" % rid,
        "**Файл запроса:** `inbox/requests/%s.md`" % rid,
        "**Дата получения:** (заполняется, когда ответ получен)",
        "**Канал:** один (какой сервис вписать)",
        "**Кто запускал:** (вписать)",
        "**Пакет:** 1 из 1",
        "**Кода нет:** да / нет (вписать по факту)",
        "**Статус обработки:** в очереди", "",
        "> Заполняется по фактам из ответа сервиса. Нужны официальные адреса и условия доступа.", "",
    ]
    for index, question in enumerate(questions, 1):
        lines += ["### Q1.%d. %s" % (index, question), "",
                  "- **Источники (ссылка + дата):** не удалось — заготовка, канал не исполнялся",
                  "- **Что говорит источник:** не удалось — заготовка",
                  "- **Условия доступа / формат:**",
                  "- **Белые пятна:** не удалось — заготовка", ""]
    lines += ["---", "", "Чего найти не удалось: (заполняется после разбора)", ""]
    return "\n".join(lines)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Создать пару запрос→заготовка для инбокса")
    parser.add_argument("id", help="идентификатор вида req_08_tema")
    parser.add_argument("--тема", required=True, help="тема запроса")
    parser.add_argument("--вопросы", type=int, default=3, help="число вопросов, 1–6")
    parser.add_argument("--root", default=str(ROOT), help="корень для самопроверки")
    args = parser.parse_args(argv)
    try:
        root = Path(args.root)
        inbox = root / "inbox"
        if not ID_RE.match(args.id):
            print("ИТОГ: 1 — идентификатор должен быть вида req_08_tema, получено %r" % args.id)
            return 1
        if not 1 <= args.вопросы <= 6:
            print("ИТОГ: 1 — вопросов от 1 до 6 (предел пакета)")
            return 1
        request = inbox / "requests" / (args.id + ".md")
        answer = inbox / "answers" / (args.id + ".answer.md")
        if request.exists() or answer.exists():
            print("ИТОГ: 1 — пара %s уже существует" % args.id)
            return 1
        pair_rules = load_module("pair_rules", KIT / "checks" / "tests" / "pair_rules.py")
        reasons = [r for r in pair_rules.blocked_reasons(root) if "в работе" in r]
        if reasons:
            print("ИТОГ: 1 — ворота закрыты единицей в работе")
            for reason in reasons:
                print("  - %s" % reason)
            return 1
        questions = ["Вопрос %d по теме «%s»" % (i, args.тема) for i in range(1, args.вопросы + 1)]
        request.write_text(build_request(args.id, args.тема, questions), encoding="utf-8", newline="\n")
        answer.write_text(build_answer(args.id, questions), encoding="utf-8", newline="\n")
        inbox_journal = load_module("inbox_journal", KIT / "checks" / "tests" / "inbox.py")
        inbox_journal.add_row([
            datetime.date.today().strftime("%d.%m.%Y"), args.id + ".md",
            "внешний запрос: " + args.тема, "", "", "", "ждёт-ответа",
        ])
        print("создано: %s + заготовка + строка журнала" % request.relative_to(root).as_posix())
        sid = os.environ.get("DSH_SESSION_ID", "").strip()
        if sid and root.resolve() == ROOT:
            try:
                sys.path.insert(0, str(HERE.parent))
                from inbox_owner import claim_request
                claim_request(args.id, sid)
                print("владелец сессии: %s" % sid)
            except Exception as error:
                print("внимание: заявка не закреплена за сессией: %s" % error)
        return 0
    except Exception as error:
        print("ИТОГ: 2 — не удалось создать пару: %s" % error)
        return 2


if __name__ == "__main__":
    sys.exit(main())
