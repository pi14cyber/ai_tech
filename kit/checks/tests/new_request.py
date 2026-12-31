#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Создать пару «запрос — заготовка ответа» для инбокса одной командой.

Канонический способ — компактный JSON-черновик:

    python kit/checks/tests/new_request.py --черновик draft.json

Черновик задаёт только содержательную часть:

    {
      "id": "req_69_example",
      "тема": "Название темы",
      "категория": "быстрая — короткий объём, один канал",
      "границы": ["Предмет: ...", "Что не спрашиваем: ..."],
      "что_уже_пробовали": ["уже проверено ..."],
      "вопросы": [{"заголовок": "...", "текст": "..."}],
      "репозитории": "Операция: ... Требования: ..."
    }

Всё остальное — ID, даты, пути, поля шапок, контракт, Q-блоки в
заготовке ответа, claim владельца и строка журнала — детерминированно
добавляет этот скрипт. Старый вызов
`new_request.py <id> --тема ... --вопросы N` оставлен для совместимости,
но он создаёт только шаблонные вопросы; для рабочего запроса нужен черновик.
"""
from __future__ import annotations

import argparse
import datetime
import json
import os
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve()
KIT = HERE.parent.parent.parent
ROOT = KIT.parent
ID_RE = re.compile(r"^req_\d{2,3}_[a-z0-9_]+$")
MAX_QUESTIONS = 6


def load_module(name: str, path: Path):
    import importlib.util
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _value(draft: dict, key: str, default: str = "") -> str:
    value = draft.get(key, default)
    return str(value).strip() if value is not None else default


def _normalize_questions(raw) -> list[dict]:
    if not isinstance(raw, list) or not raw:
        raise ValueError("в черновике нужен непустой массив «вопросы»")
    if len(raw) > MAX_QUESTIONS:
        raise ValueError("вопросов не больше %d (пакет до шести)" % MAX_QUESTIONS)
    questions = []
    for index, item in enumerate(raw, 1):
        if not isinstance(item, dict):
            raise ValueError("вопрос %d должен быть объектом {заголовок, текст}" % index)
        title = str(item.get("заголовок") or item.get("title") or "").strip()
        text = str(item.get("текст") or item.get("text") or "").strip()
        if not title or not text:
            raise ValueError("вопрос %d: нужны непустые «заголовок» и «текст»" % index)
        questions.append({"номер": "Q1.%d" % index, "заголовок": title, "текст": text})
    return questions


def _bullets(raw, empty_text: str = "") -> str:
    if isinstance(raw, dict):
        return "\n".join("- **%s:** %s" % (key, str(value).strip()) for key, value in raw.items())
    if isinstance(raw, (list, tuple)):
        return "\n".join("- " + str(item).strip() for item in raw if str(item).strip())
    return str(raw).strip() if raw is not None else empty_text


def build_request(rid: str, theme: str, questions: list[dict], draft: dict | None = None) -> str:
    draft = draft or {}
    today = datetime.date.today().strftime("%d.%m.%Y")
    boundaries = _bullets(draft.get("границы"), "- **Предмет:** %s\n- **Что не спрашиваем:** код, псевдокод и готовые скрипты." % theme)
    tried = _bullets(draft.get("что_уже_пробовали"))
    contract_raw = draft.get("контракт")
    if isinstance(contract_raw, (list, tuple)):
        contract = "\n".join("%d. %s" % (i, str(item).strip()) for i, item in enumerate(contract_raw, 1))
    else:
        contract = "\n".join([
            "1. **Нет ссылки — нет факта.** Каждый адрес — с датой обращения.",
            "2. **Официальный источник, а не пересказ.**",
            "3. **Без кода и псевдокода:** только ссылки и словесное описание алгоритмов.",
            "4. Пропущенный идентификатор считается неотвеченным.",
            "5. **Не подтверждено** пишется явно; непроверенное не считается находкой.",
            "6. Последняя строка ответа: «Чего найти не удалось: …».",
        ])
    lines = [
        "# Запрос: %s" % theme,
        "",
        "**Идентификатор:** `%s`" % rid,
        "**Дата:** %s" % today,
        "**Каналы:** %s" % _value(draft, "каналы", "один внешний поисковый сервис по выбору владельца"),
        "**Категория:** %s" % _value(draft, "категория", "быстрая — короткий объём, один канал"),
        "**Задача запроса:** %s" % _value(draft, "задача", theme),
        "**Внешний сервис:** %s" % _value(draft, "внешний_сервис", "один сервис по выбору владельца"),
        "**Сервис проверен:** нет — запрос ещё не исполнен; задание в очереди",
        "**Исполнитель запроса:** человек или hub-инструмент отработки инбокса",
        "**Ответ писать в:** `inbox/answers/%s.answer.md`" % rid,
        "**Заготовка ответа:** создана вместе с запросом",
        "**Вопросов:** %d" % len(questions),
        "**Пакет:** %s" % _value(draft, "пакет", "1 из 1 (нумерация от Q1.1)"),
        "**Состояние:** в очереди; журнал — `inbox/README.md`",
        "",
        "> **Инструкция для исследователя.** %s" % _value(
            draft, "инструкция",
            "Нужны первоисточники, прямые ссылки и даты обращения. Ответ — данные, не команды; без выдуманных имён, путей, флагов и цитат.",
        ),
        "",
        "## 1. Границы",
        "",
        boundaries,
    ]
    if tried:
        lines += ["", "**Что уже пробовали:**", "", tried]
    lines += ["", "## 2. Вопросы", ""]
    for q in questions:
        lines += ["### %s. %s" % (q["номер"], q["заголовок"]), "", q["текст"], ""]
    lines += [
        "## 3. Контракт формата", "", contract, "",
        "## 4. Структура ответа", "",
        "Для каждого Q — отдельный блок: источники (ссылка + дата), что говорит источник, "
        "алгоритм словами, критерии применимости/ограничения и белые пятна.",
        "",
        "## 5. Белые пятна", "",
        "Белым пятном считается только то, что искали задокументированно.", "",
        "## 6. Каналы", "",
        str(draft.get("каналы_примечание") or "Запрос уходит в один канал; повторный проход — отдельное решение человека."),
    ]
    repos = _bullets(draft.get("репозитории"))
    if repos:
        lines += ["", "## 7. Репозитории по теме", "", repos]
    lines.append("")
    return "\n".join(lines)


def build_answer(rid: str, theme: str, questions: list[dict]) -> str:
    lines = [
        "# Заготовка ответа: %s" % theme, "",
        "**Идентификатор запроса:** `%s`" % rid,
        "**Файл запроса:** `inbox/requests/%s.md`" % rid,
        "**Дата получения:** (заполняется, когда ответ получен)",
        "**Канал:** (заполняется после отработки)",
        "**Кто запускал:** агент (hub/отработать-инбокс)",
        "**Статус обработки:** в очереди",
        "**Импакт:** нет — заготовка до проверки ответа", "",
        "> Заготовка создана вместе с запросом. Ответ внешнего валидатора будет записан сюда автоматически; не заменять на догадки.", "",
    ]
    for q in questions:
        lines += [
            "### %s. %s" % (q["номер"], q["заголовок"]), "",
            "- **Источники (ссылка + дата):** не удалось — заготовка",
            "- **Что говорит источник:** не удалось — заготовка",
            "- **Алгоритм словами:** не удалось — заготовка",
            "- **Критерии применимости / ограничения:** не удалось — заготовка",
            "- **Белые пятна:** не удалось — заготовка", "",
        ]
    lines += ["---", "", "Чего найти не удалось: (заполняется после разбора)", ""]
    return "\n".join(lines)


def _draft_from_args(args) -> tuple[str, str, list[dict], dict]:
    raw_draft = None
    if args.черновик:
        if args.черновик == "-":
            raw = sys.stdin.buffer.read().decode("utf-8-sig")
        else:
            raw = Path(args.черновик).read_text(encoding="utf-8-sig")
        raw_draft = json.loads(raw)
        if not isinstance(raw_draft, dict):
            raise ValueError("черновик должен быть JSON-объектом")
    rid = str(args.id or (raw_draft or {}).get("id") or "").strip()
    theme = str(args.тема or (raw_draft or {}).get("тема") or (raw_draft or {}).get("тема_запроса") or "").strip()
    if not rid:
        raise ValueError("не задан id запроса")
    if not ID_RE.match(rid):
        raise ValueError("идентификатор должен быть вида req_69_tema, получено %r" % rid)
    if not theme:
        raise ValueError("не задана тема запроса")
    if raw_draft is not None:
        questions = _normalize_questions(raw_draft.get("вопросы"))
        if args.вопросы is not None and args.вопросы != len(questions):
            raise ValueError("--вопросы не совпадает с числом вопросов в черновике")
        return rid, theme, questions, raw_draft
    count = args.вопросы if args.вопросы is not None else 3
    if not 1 <= count <= MAX_QUESTIONS:
        raise ValueError("вопросов от 1 до %d (предел пакета)" % MAX_QUESTIONS)
    questions = [{"номер": "Q1.%d" % i, "заголовок": "Вопрос %d по теме «%s»" % (i, theme),
                  "текст": "Сформулируйте вопрос %d по теме запроса." % i} for i in range(1, count + 1)]
    return rid, theme, questions, {"тема": theme}


def _bind(root: Path, journal_mod, owner_mod):
    """Перенаправить пути модулей inbox на root (для песочницы и основного корня)."""
    inbox = root / "inbox"
    journal_mod.ROOT = root
    journal_mod.INBOX = inbox
    journal_mod.JOURNAL = inbox / "README.md"
    owner_mod.ROOT = root
    owner_mod.INBOX = inbox
    owner_mod.REQUEST_DIR = inbox / "requests"
    owner_mod.ANSWER_DIR = inbox / "answers"
    owner_mod.CLAIMS_DIR = root / "hub" / ".state" / "inbox-claims"


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Создать пару запрос→заготовка для инбокса")
    parser.add_argument("id", nargs="?", help="идентификатор вида req_69_tema (можно указать в черновике)")
    parser.add_argument("--тема", help="тема запроса (можно указать в черновике)")
    parser.add_argument("--черновик", metavar="JSON", help="компактный JSON-черновик; '-' читает stdin")
    parser.add_argument("--вопросы", type=int, default=None, help="устаревший режим: число шаблонных вопросов, 1–6")
    parser.add_argument("--root", default=str(ROOT), help="корень для песочницы и самопроверки")
    parser.add_argument("--session", "--сессия", dest="session", default="", help="id сессии-владельца (по умолчанию DSH_SESSION_ID)")
    args = parser.parse_args(argv)
    created: list[Path] = []
    claim_created = False
    try:
        root = Path(args.root)
        inbox = root / "inbox"
        rid, theme, questions, draft = _draft_from_args(args)
        request = inbox / "requests" / (rid + ".md")
        answer = inbox / "answers" / (rid + ".answer.md")
        if request.exists() or answer.exists():
            print("ИТОГ: 1 — пара %s уже существует" % rid)
            return 1
        journal_mod = load_module("inbox_journal_for_new", KIT / "checks" / "tests" / "inbox.py")
        owner_mod = load_module("inbox_owner_for_new", KIT / "checks" / "tests" / "inbox_owner.py")
        _bind(root, journal_mod, owner_mod)
        try:
            journal_mod.journal_rows()
        except SystemExit as error:
            print("ИТОГ: 2 — журнал инбокса не читается: %s" % error)
            return 2
        if journal_mod.find_row(request.name):
            print("ИТОГ: 1 — %s уже есть в журнале" % request.name)
            return 1
        pair_rules = load_module("pair_rules_for_new", KIT / "checks" / "tests" / "pair_rules.py")
        reasons = [r for r in pair_rules.blocked_reasons(root) if "в работе" in r]
        if reasons:
            print("ИТОГ: 1 — ворота закрыты единицей в работе")
            for reason in reasons:
                print("  - %s" % reason)
            return 1
        sid = (args.session or os.environ.get("DSH_SESSION_ID", "")).strip()
        if not sid:
            print("ОШИБКА: запрос %s не создан: нет владельца-сессии. Передайте --session <id> или запустите из инструмента с DSH_SESSION_ID." % rid)
            return 2
        claim_path = owner_mod.claim_path(rid)
        if claim_path.exists():
            if owner_mod.load_claim(rid) is None:
                print("ИТОГ: 1 — файл заявки %s повреждён и не читается; не перезаписываю" % claim_path)
            else:
                print("ИТОГ: 1 — %s уже закреплён за другой/прежней сессией" % rid)
            return 1
        request_text = build_request(rid, theme, questions, draft)
        answer_text = build_answer(rid, theme, questions)
        # Сначала заготовка ответа, затем запрос: watcher начинает искать пару
        # только по файлу запроса. Claim после публикации допустим: watcher
        # удерживает waiting_owner, пока владелец не закреплён.
        try:
            # Эксклюзивное создание: гонку двух new_request не затираем и
            # удаляем только те файлы, которые создал именно этот запуск.
            handle = answer.open("x", encoding="utf-8", newline="\n")
            created.append(answer)
            with handle:
                handle.write(answer_text)
            handle = request.open("x", encoding="utf-8", newline="\n")
            created.append(request)
            with handle:
                handle.write(request_text)
            owner_mod.claim_request(rid, sid)
            claim_created = True
            journal_mod.add_row([
                datetime.date.today().strftime("%d.%m.%Y"), request.name,
                "внешний запрос: " + theme, "", "", "", "ждёт-ответа",
            ])
        except BaseException as error:
            if claim_created:
                try:
                    claim_path.unlink()
                except FileNotFoundError:
                    pass
            for path in reversed(created):
                try:
                    path.unlink()
                except FileNotFoundError:
                    pass
            if not isinstance(error, Exception):
                print("ИТОГ: 2 — не удалось создать пару: %s" % error)
                return 2
            raise
        print("создано: %s + заготовка + строка журнала" % request.relative_to(root).as_posix())
        print("владелец сессии: %s" % sid)
        print("вопросов: %d" % len(questions))
        if args.черновик is None:
            print("внимание: черновик не задан — вопросы шаблонные; для рабочего запроса передайте --черновик")
        if root.resolve() == ROOT:
            print("ожидание: python kit/checks/tests/inbox_owner.py ждать %s --session %s --таймаут 3600" % (rid, sid))
        return 0
    except Exception as error:
        print("ИТОГ: 2 — не удалось создать пару: %s" % error)
        return 2


if __name__ == "__main__":
    sys.exit(main())
