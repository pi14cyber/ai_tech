#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Пайплайн инбокса: журнал, зоны, приём единицы, запрос, закрытие и проверка.

Механика перенесена из `77K_documents` (scripts/инбокс.py, kit/INBOX-PIPELINE.md,
выверено там 17.11.2026): инбокс — зона транзита, три зоны (`questions`, `requests`,
`answers`), входящие файлы — в корень, журнал разбора — таблица в `inbox/README.md`,
«готово» = приёмка зелёная и в инбоксе нет единиц `в работе` и `ждёт-ответа`.

Жёсткие правила приёмки (как в 77K):
- каждый файл инбокса имеет строку журнала;
- тяжёлый файл без TXT-копии валит приёмку;
- единицы «в работе» и «ждёт-ответа» держат приёмку красной до закрытия;
- «разобрано» допустимо только после выезда файла из инбокса.

Отличие ai_tech: личные зоны `inbox/` и `workspace/n0001_ai_tech/n0001_workspace/artifacts/` вне git; сохранность —
физическим переездом.

Команды (русские, как в 77K):
    python kit/checks/tests/inbox.py статус
    python kit/checks/tests/inbox.py проверить
    python kit/checks/tests/inbox.py новая <файл> --тема "<тема>"
    python kit/checks/tests/inbox.py запрос <id> --тема "<тема>"
    python kit/checks/tests/inbox.py закрыть <id> --выехал "<каталог>"

Коды возврата: 0 — сходится; 1 — расхождения; 2 — команда не выполнена.
Только stdlib.
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import re
import sys
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

HERE = Path(__file__).resolve()
KIT = HERE.parent.parent.parent
ROOT = KIT.parent
INBOX = ROOT / "inbox"
JOURNAL = INBOX / "README.md"
CASES = ROOT / "hub" / "knowledge" / "research" / "cases"
ARCHIVE = ROOT / "hub" / "archive" / "originals" / "inbox-archive"
TXT = ROOT / "hub" / "archive" / "texts" / "inbox"
CASE_TEMPLATE = KIT / "templates" / "inbox" / "case.md"

ZONES = ("questions", "requests", "answers")
STATUSES = ("непрочитано", "в работе", "ждёт-ответа", "разобрано")
HEAVY = {".pdf", ".docx", ".pptx", ".xlsx", ".odt", ".odp", ".ods", ".rtf"}
COLUMNS = ("Дата", "Файл", "Что взято", "Депозит", "Кейс", "Куда выехал", "Статус")
SKIP = {"README.md", "desktop.ini", ".gitkeep"}


def today() -> str:
    return datetime.date.today().strftime("%d.%m.%Y")


def rel(path: Path) -> str:
    return path.resolve().relative_to(ROOT.resolve()).as_posix()


def read(path: Path) -> str:
    return path.read_text(encoding="utf-8", errors="replace")


def write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8", newline="\n")


def cells(line: str) -> list[str]:
    raw = line.strip()
    if raw.startswith("|"):
        raw = raw[1:]
    if raw.endswith("|"):
        raw = raw[:-1]
    return [c.strip() for c in raw.split("|")]


def is_separator(row: list[str]) -> bool:
    return bool(row) and all(re.fullmatch(r":?-{2,}:?", c or "") for c in row)


def journal_lines() -> list[str]:
    if not JOURNAL.exists():
        return []
    return read(JOURNAL).splitlines()


def journal_rows() -> list[dict]:
    rows, started, seen = [], False, False
    for index, line in enumerate(journal_lines()):
        if not line.strip().startswith("|"):
            if started:
                break
            continue
        row = cells(line)
        if not started:
            if any(c.lower() == "дата" for c in row):
                started = True
            continue
        if is_separator(row):
            continue
        if seen and len(row) < 2:
            continue
        seen = True
        while len(row) < len(COLUMNS):
            row.append("")
        rows.append({"line": index, "cells": row[: len(COLUMNS)]})
    return rows


def find_row(name: str) -> dict | None:
    stem = Path(name).stem
    for row in journal_rows():
        cell = row["cells"][1]
        if cell == name or Path(cell).stem == stem:
            return row
    return None


def write_journal(rows: list[list[str]]) -> None:
    """Переписать таблицу журнала, сохранив шапку и текст вокруг."""
    lines = journal_lines()
    start = None
    for index, line in enumerate(lines):
        if line.strip().startswith("|") and any(c.lower() == "дата" for c in cells(line)):
            start = index
            break
    if start is None:
        raise SystemExit("ИТОГ: 2 — в inbox/README.md нет таблицы журнала")
    end = start
    while end + 1 < len(lines) and lines[end + 1].strip().startswith("|"):
        end += 1
    header = "| " + " | ".join(COLUMNS) + " |"
    sep = "|" + "|".join("---" for _ in COLUMNS) + "|"
    body = ["| " + " | ".join((row + [""] * len(COLUMNS))[: len(COLUMNS)]) + " |" for row in rows]
    write(JOURNAL, "\n".join(lines[:start] + [header, sep] + body + lines[end + 1:]) + "\n")


def root_files() -> list[Path]:
    if not INBOX.is_dir():
        return []
    return sorted(p for p in INBOX.iterdir() if p.is_file() and p.name not in SKIP)


def zone_files(zone: str) -> list[Path]:
    folder = INBOX / zone
    if not folder.is_dir():
        return []
    return sorted(p for p in folder.iterdir() if p.is_file() and p.name not in SKIP)


def heavy(path: Path) -> bool:
    return path.suffix.lower() in HEAVY


def txt_path(name: str) -> Path:
    return TXT / (name + ".txt")


def txt_path_for(path: Path) -> Path:
    return TXT / (path.relative_to(INBOX).as_posix() + ".txt")


def unit_name(value: str) -> str:
    text = value.strip().strip("`")
    if text.endswith(".answer.md"):
        return text[: -len(".answer.md")]
    if text.endswith(".md"):
        return text[: -len(".md")]
    return text


def answer_status(answer: Path) -> str:
    if not answer.exists():
        return ""
    match = re.search(r"Статус обработки:?\s*\**\s*([^\n]*)", read(answer))
    return (match.group(1) if match else "").strip(" *`").lower()


def answer_blank(answer: Path) -> bool:
    if not answer.exists():
        return True
    text = read(answer)
    if "(заполняется" in text or "(заполнит" in text:
        return True
    if "не удалось — заготовка" in text:
        return True
    return False


def add_row(row: list[str]) -> None:
    rows = [r["cells"] for r in journal_rows()] + [row]
    write_journal(rows)


def update_row(name: str, **changes) -> bool:
    rows = journal_rows()
    touched = False
    for row in rows:
        cell = row["cells"][1]
        if cell != name and Path(cell).stem != Path(name).stem:
            continue
        for key, value in changes.items():
            row["cells"][COLUMNS.index(key)] = value
        touched = True
        break
    if touched:
        write_journal([r["cells"] for r in rows])
    return touched


def render_case(theme: str, source: str) -> str:
    template = read(CASE_TEMPLATE)
    return (template.replace("{theme}", theme).replace("{source}", source)
            .replace("{today}", today()))


def cmd_new(args) -> int:
    source = INBOX / Path(args.файл).name if not Path(args.файл).is_absolute() else Path(args.файл)
    if not source.exists():
        print("ИТОГ: 2 — файла нет в инбоксе: %s" % args.файл)
        return 2
    if source.parent.resolve() != INBOX.resolve():
        print("ИТОГ: 2 — единица должна лежать в корне инбокса, не в зоне")
        return 2
    if find_row(source.name):
        print("ИТОГ: 1 — единица уже есть в журнале: %s" % source.name)
        return 1
    in_work = [r for r in journal_rows() if r["cells"][COLUMNS.index("Статус")] == "в работе"]
    if in_work and not getattr(args, "force", False):
        print("ИТОГ: 1 — в работе уже есть единица: %s (сначала закройте её; обход — --force)"
              % in_work[0]["cells"][1])
        return 1
    month = datetime.date.today().strftime("%Y-%m")
    case = CASES / month / (source.stem + ".md")
    if not case.exists():
        write(case, render_case(args.тема, rel(source)))
    add_row([today(), source.name, args.тема, "", rel(case), "", "в работе"])
    print("новая единица в работе: %s" % source.name)
    print("кейс: %s" % rel(case))
    return 0


def cmd_request(args) -> int:
    request = INBOX / "requests" / (args.id + ".md")
    answer = INBOX / "answers" / (args.id + ".answer.md")
    if not request.exists():
        print("ИТОГ: 2 — нет файла запроса: %s" % rel(request))
        return 2
    if not answer.exists():
        print("ИТОГ: 2 — нет заготовки ответа: %s" % rel(answer))
        return 2
    # Запрос без владельца не существует как рабочий запрос: иначе внешний
    # watcher отработает его, а нотификатору некуда доставить готовый ответ.
    # DSH передаёт id сессии инструментам pwsh; cua_run_code его не наследует,
    # поэтому для такого вызова владелец задаётся явно: --session <id>.
    sid = (getattr(args, "session_id", "") or os.environ.get("DSH_SESSION_ID", "")).strip()
    if not sid:
        print("ОШИБКА: запрос %s не зарегистрирован: нет владельца-сессии. "
              "Запустите из инструмента с DSH_SESSION_ID или укажите --session <session-id>."
              % args.id)
        return 2
    if str(HERE.parent) not in sys.path:
        sys.path.insert(0, str(HERE.parent))
    try:
        from inbox_owner import claim_path, claim_request, load_claim
        existed = load_claim(args.id) is not None
        claim_request(args.id, sid)
    except Exception as error:
        print("ОШИБКА: запрос %s не зарегистрирован: не удалось закрепить за %s: %s"
              % (args.id, sid, error))
        return 2
    registered = False
    try:
        if find_row(request.name):
            registered = update_row(request.name, Что="внешний запрос: " + args.тема,
                                    Статус="ждёт-ответа")
        else:
            add_row([today(), request.name, "внешний запрос: " + args.тема,
                     "", "", "", "ждёт-ответа"])
            registered = True
    except Exception:
        # Регистрация и закрепление — одна операция: не оставляем ни строку
        # журнала без owner, ни новый claim от неудавшейся регистрации.
        if not existed:
            try:
                claim_path(args.id).unlink(missing_ok=True)
            except Exception:
                pass
        raise
    if not registered:
        if not existed:
            try:
                claim_path(args.id).unlink(missing_ok=True)
            except Exception:
                pass
        print("ОШИБКА: запрос %s не зарегистрирован: строка журнала не обновлена" % args.id)
        return 2
    print("запрос зарегистрирован: %s (ждёт-ответа)" % args.id)
    print("владелец сессии: %s" % sid)
    return 0


def close_pair(args, request: Path, answer: Path) -> int:
    status = answer_status(answer)
    if not (status.startswith("принят") or status.startswith("отклон")):
        print("ИТОГ: 1 — ответ без закрытого статуса «принят»/«отклонён»: %s (статус: %r)" % (args.id, status))
        return 1
    # Закрытие пары — ворота депозита: непрошедший разбор не уезжает в кейс.
    if str(HERE.parent) not in sys.path:
        sys.path.insert(0, str(HERE.parent))
    from review_claims import validate_review
    review_problems, _ = validate_review(ROOT, args.id, answer=answer)
    if review_problems:
        print("ИТОГ: 1 — разбор ответа не принят, закрывать рано:")
        for problem in review_problems:
            print("  - %s" % problem)
        print("  исправить и проверить: python kit/checks/tests/review_claims.py check %s" % args.id)
        return 1
    resolution = None
    if status.startswith("отклон"):
        # Отклонение ответа — не тупик: владелец обязан явно решить, будет ли
        # уточнённый повтор новым запросом или тема закрывается с причиной.
        claim_file = ROOT / "hub" / ".state" / "inbox-claims" / (args.id + ".json")
        if claim_file.exists():
            try:
                claim = json.loads(claim_file.read_text(encoding="utf-8"))
            except Exception as error:
                print("ИТОГ: 1 — заявка владельца не читается: %s (%s)" % (rel(claim_file), error))
                return 1
            resolution = claim.get("resolution") if isinstance(claim, dict) else None
            if not isinstance(resolution, dict) or resolution.get("answerVerdict") != "rejected":
                print("ИТОГ: 1 — отклонённый ответ нельзя закрыть без решения владельца:")
                print("  повторить уточнённым запросом: создайте новую пару и вызовите")
                print("    python kit/checks/tests/inbox_owner.py закрыть %s --повторить-запросом <new_id>" % args.id)
                print("  или откажитесь от повтора: --не-повторять --причина \"почему\"")
                return 1
            disposition = resolution.get("requestDisposition")
            followups = resolution.get("followUpRequestIds") or []
            if disposition not in ("retry_refined", "stop"):
                print("ИТОГ: 1 — resolution.requestDisposition должен быть retry_refined или stop")
                return 1
            if disposition == "retry_refined" and not followups:
                print("ИТОГ: 1 — retry_refined без followUpRequestIds")
                return 1
            if disposition == "stop" and not str(resolution.get("reason") or "").strip():
                print("ИТОГ: 1 — stop без причины отказа от повтора")
                return 1
    dest = Path(args.выехал) if args.выехал else CASES / datetime.date.today().strftime("%Y-%m") / args.id
    if not dest.is_absolute():
        dest = ROOT / dest
    dest.mkdir(parents=True, exist_ok=True)
    for item in (request, answer):
        target = dest / item.name
        os.replace(item, target)
        print("уехало: %s → %s" % (rel(item), rel(target)))
    if resolution is not None:
        (dest / "решение.json").write_text(
            json.dumps({"requestId": args.id, **resolution}, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
    update_row(request.name, **{"Куда выехал": rel(dest), "Статус": "разобрано"})
    print("пара закрыта: %s" % args.id)
    return 0


def close_unit(args) -> int:
    source = INBOX / args.id
    if not source.exists():
        matches = [p for p in root_files() if p.stem == Path(args.id).stem]
        if not matches:
            print("ИТОГ: 2 — нет единицы в корне инбокса: %s" % args.id)
            return 2
        source = matches[0]
    if heavy(source) and not txt_path(source.name).exists():
        print("ИТОГ: 1 — сначала TXT-копия: python kit/checks/tests/inbox_to_txt.py")
        return 1
    dest = Path(args.выехал) if args.выехал else ARCHIVE / source.stem
    if not dest.is_absolute():
        dest = ROOT / dest
    dest.mkdir(parents=True, exist_ok=True)
    target = dest / source.name
    os.replace(source, target)
    update_row(source.name, **{"Куда выехал": rel(dest), "Статус": "разобрано"})
    print("единица разобрана и выехала: %s → %s" % (source.name, rel(dest)))
    return 0


def cmd_close(args) -> int:
    request = INBOX / "requests" / (args.id + ".md")
    answer = INBOX / "answers" / (args.id + ".answer.md")
    if request.exists() and answer.exists():
        return close_pair(args, request, answer)
    return close_unit(args)


def cmd_reopen(args) -> int:
    """Вернуть разобранную пару из кейса в инбокс для повторного разбора.

    Ничего не перезаписывает: если файл с тем же именем уже есть в инбоксе,
    команда останавливается. Прежний каталог кейса и причина повторного
    открытия сохраняются в заявке владельца (`inbox_owner.py переоткрыть`).
    """
    request = INBOX / "requests" / (args.id + ".md")
    answer = INBOX / "answers" / (args.id + ".answer.md")
    if request.exists() or answer.exists():
        print("ИТОГ: 1 — пара уже открыта в инбоксе: %s" % args.id)
        return 1
    row = find_row(request.name)
    if row is None:
        print("ИТОГ: 2 — нет строки журнала для %s" % request.name)
        return 2
    status = row["cells"][COLUMNS.index("Статус")]
    if status != "разобрано":
        print("ИТОГ: 2 — %s не разобран (статус: %r)" % (args.id, status))
        return 2
    dest = row["cells"][COLUMNS.index("Куда выехал")].strip(" `")
    if not dest:
        print("ИТОГ: 2 — у %s не указано, куда выехала пара" % args.id)
        return 2
    case_dir = (ROOT / dest).resolve()
    try:
        case_dir.relative_to(ROOT.resolve())
    except ValueError:
        print("ИТОГ: 2 — каталог кейса вне рабочей папки: %s" % dest)
        return 2
    if not case_dir.is_dir():
        print("ИТОГ: 2 — каталог кейса не существует: %s" % dest)
        return 2
    pairs = ((case_dir / request.name, request), (case_dir / answer.name, answer))
    missing = [str(source.relative_to(ROOT)) for source, _ in pairs if not source.is_file()]
    if missing:
        print("ИТОГ: 2 — в кейсе нет файлов пары: %s" % ", ".join(missing))
        return 2
    occupied = [str(target.relative_to(ROOT)) for _, target in pairs if target.exists()]
    if occupied:
        print("ИТОГ: 1 — цель уже существует, перезапись запрещена: %s" % ", ".join(occupied))
        return 1
    for source, target in pairs:
        target.parent.mkdir(parents=True, exist_ok=True)
        os.replace(source, target)
        print("возвращено: %s → %s" % (rel(source), rel(target)))
    update_row(request.name, **{"Куда выехал": "", "Статус": "в работе", "Депозит": ""})
    print("пара открыта для повторного разбора: %s" % args.id)
    return 0


def cmd_status(_args) -> int:
    rows = {Path(r["cells"][1]).stem: r["cells"] for r in journal_rows()}
    counts = {s: 0 for s in STATUSES}
    for row in rows.values():
        status = row[COLUMNS.index("Статус")]
        counts[status] = counts.get(status, 0) + 1
    print("единиц в журнале: %d" % len(rows))
    for status in STATUSES:
        print("  %-12s %d" % (status, counts.get(status, 0)))
    print("в корне инбокса файлов: %d" % len(root_files()))
    for zone in ZONES:
        print("  %s: %d" % (zone, len(zone_files(zone))))
    return 0


def check() -> list[str]:
    problems: list[str] = []
    if not INBOX.is_dir():
        return ["нет папки инбокса: %s" % rel(INBOX)]
    if not JOURNAL.exists():
        problems.append("нет журнала: %s" % rel(JOURNAL))
    for zone in ZONES:
        folder = INBOX / zone
        if not folder.is_dir():
            problems.append("нет зоны: inbox/%s" % zone)
        elif not (folder / "README.md").exists():
            problems.append("зона без README: inbox/%s" % zone)
    for item in INBOX.iterdir():
        if item.is_dir() and item.name not in ZONES:
            problems.append("лишняя папка в инбоксе: %s" % item.name)
    rows = journal_rows()
    seen: dict[str, int] = {}
    covered: set[str] = set()
    status_by_unit: dict[str, str] = {}
    for row in rows:
        name = row["cells"][1]
        status = row["cells"][COLUMNS.index("Статус")]
        if not name:
            problems.append("строка журнала без файла: %s" % row["cells"])
            continue
        if status not in STATUSES:
            problems.append("%s: неизвестный статус %r" % (name, status))
        unit = unit_name(name)
        covered.add(unit)
        status_by_unit[unit] = status
        key = Path(name).stem
        seen[key] = seen.get(key, 0) + 1
        dest = row["cells"][COLUMNS.index("Куда выехал")]
        if status == "разобрано":
            if not dest:
                problems.append("%s: статус «разобрано», но «Куда выехал» пусто" % name)
            else:
                target = ROOT / dest
                if not target.exists():
                    problems.append("%s: путь выезда не существует: %s" % (name, dest))
        else:
            found = (INBOX / name).exists() or any((INBOX / z / name).exists() for z in ZONES)
            if not found:
                problems.append("%s: строка журнала есть, файла нет" % name)
    for key, count in seen.items():
        if count > 1:
            problems.append("%s: дубль строки журнала" % key)
    # Жёсткая проверка наличия: каждый физический файл инбокса учтён в журнале,
    # тяжёлый имеет TXT-копию до разбора, «разобрано» не лежит в инбоксе.
    physical: dict[str, Path] = {}
    for path in root_files():
        physical[unit_name(path.name)] = path
    for zone in ZONES:
        for path in zone_files(zone):
            physical[unit_name(path.name)] = path
    for unit, path in physical.items():
        if unit not in covered:
            problems.append("%s: лежит в инбоксе без записи в журнале" % rel(path))
        if status_by_unit.get(unit) == "разобрано":
            problems.append("%s: статус «разобрано», но файл ещё в инбоксе" % rel(path))
        if heavy(path) and not txt_path_for(path).is_file():
            problems.append("%s: нет TXT-копии; сначала python kit/checks/tests/inbox_to_txt.py" % rel(path))

    open_units = [
        r for r in rows
        if r["cells"][COLUMNS.index("Статус")] in ("в работе", "ждёт-ответа")
    ]
    if open_units:
        names = ", ".join(
            "%s (%s)" % (r["cells"][1], r["cells"][COLUMNS.index("Статус")])
            for r in open_units
        )
        problems.append("инбокс не пуст: %s — сначала закройте перечисленное" % names)
    for request in zone_files("requests"):
        rid = request.stem
        answer = INBOX / "answers" / (rid + ".answer.md")
        if not answer.exists():
            problems.append("%s: нет заготовки ответа в inbox/ответы" % rid)
            continue
        status = answer_status(answer)
        if status.startswith("принят") or status.startswith("отклон"):
            problems.append("%s: пара закрыта статусом, но осталась в инбоксе — закройте её" % rid)
        elif answer_blank(answer):
            if not find_row(request.name):
                problems.append("%s: пара в инбоксе без строки журнала" % rid)
    # депозит и кейс (парность с 77K): у разобранной единицы оба пути обязаны существовать
    for row in rows:
        name = row["cells"][1]
        status = row["cells"][COLUMNS.index("Статус")]
        if status != "разобрано":
            continue
        case = row["cells"][COLUMNS.index("Кейс")].strip(" `")
        deposit = row["cells"][COLUMNS.index("Депозит")].strip(" `")
        if not case:
            problems.append("%s: статус «разобрано», но «Кейс» пуст" % name)
        else:
            cpath = ROOT / case
            if not cpath.exists():
                problems.append("%s: файл кейса не существует: %s" % (name, case))
            elif "hub/knowledge/research/cases" not in case.replace("\\", "/"):
                problems.append("%s: кейс вне hub/knowledge/research/cases: %s" % (name, case))
        if not deposit:
            problems.append("%s: статус «разобрано», но «Депозит» пуст" % name)
        else:
            for part in [p.strip(" `") for p in deposit.split(";") if p.strip(" `")]:
                if not (ROOT / part).exists():
                    problems.append("%s: путь депозита не существует: %s" % (name, part))
    # полнота ответов по Q-блокам (парность с 77K: request_precheck/pair_rules)
    try:
        import importlib.util
        spec = importlib.util.spec_from_file_location("pair_rules", Path(__file__).resolve().parent / "pair_rules.py")
        rules = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(rules)
        for pair in rules.pairs(ROOT):
            for problem in rules.answer_problems(pair["request"], pair["answer"]):
                problems.append(problem)
    except Exception as error:
        problems.append("не смог проверить полноту ответов: %s" % error)
    return problems


def cmd_check(_args) -> int:
    problems = check()
    for line in problems:
        print("НАРУШЕНИЕ: %s" % line)
    if problems:
        print("\nИТОГ: 1 — инбокс нарушает правила (%d)" % len(problems))
        return 1
    print("\nИТОГ: 0 — инбокс сходится: зоны, журнал, пары и выезды на месте")
    return 0


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Пайплайн инбокса (механика 77K)")
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("статус")
    sub.add_parser("проверить")
    new = sub.add_parser("новая")
    new.add_argument("файл")
    new.add_argument("--тема", required=True)
    req = sub.add_parser("запрос")
    req.add_argument("id")
    req.add_argument("--тема", required=True)
    req.add_argument("--session", dest="session_id", default="",
                     help="id сессии-заказчика (по умолчанию DSH_SESSION_ID)")
    close = sub.add_parser("закрыть")
    close.add_argument("id")
    close.add_argument("--выехал", default="")
    reopen = sub.add_parser("переоткрыть")
    reopen.add_argument("id")
    args = parser.parse_args(argv)
    return {
        "статус": cmd_status,
        "проверить": cmd_check,
        "новая": cmd_new,
        "запрос": cmd_request,
        "закрыть": cmd_close,
        "переоткрыть": cmd_reopen,
    }[args.cmd](args)


if __name__ == "__main__":
    sys.exit(main())
