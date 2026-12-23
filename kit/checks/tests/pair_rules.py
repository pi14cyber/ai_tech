#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Правила пары «запрос — заготовка ответа» и ворота инбокса.

Механика из `77K_documents` (kit/checks/tests/pair_rules.py, REQUESTS-PIPELINE.md):
пара живёт в инбоксе, пока идёт работа; новые параллельные запросы разрешены;
закрытая пара (принят/отклонён) обязана уехать из инбокса; ответ проверяется по
полноте Q-блоков и финальной строке.

    python kit/checks/tests/pair_rules.py --state
    python kit/checks/tests/pair_rules.py --gate
    python kit/checks/tests/pair_rules.py --selftest

Коды: 0 — ворота открыты / проверка пройдена; 1 — ворота закрыты / расхождение;
2 — не смог выполниться. Только stdlib.
"""

from __future__ import annotations

import argparse
import os
import re
import shutil
import sys
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

HERE = Path(__file__).resolve()
KIT = HERE.parent.parent.parent
ROOT = KIT.parent
ZONES = ("questions", "requests", "answers")
COLUMNS = ("Дата", "Файл", "Что взято", "Депозит", "Кейс", "Куда выехал", "Статус")
STATUSES = ("непрочитано", "в работе", "ждёт-ответа", "разобрано")
SKIP = {"README.md", "desktop.ini", ".gitkeep"}
STATUS_RE = re.compile(r"Статус обработки:?\s*\**\s*([^\n]*)")
BLOCK_RE = re.compile(r"^###\s*Q(\d+)\.(\d+)\b[^\n]*", re.M)
LINK_RE = re.compile(r"https?://|ст\.\s*\d|статья\s+\d|№\s*\d|п\.\s*\d")
LAST_LINE = "Чего найти не удалось"


def read(path: Path) -> str:
    return path.read_text(encoding="utf-8", errors="replace")


def cells(line: str) -> list[str]:
    raw = line.strip().strip("|")
    return [c.strip() for c in raw.split("|")]


def is_separator(row: list[str]) -> bool:
    return bool(row) and all(re.fullmatch(r":?-{2,}:?", c or "") for c in row)


def journal_rows(root: Path = ROOT) -> list[list[str]]:
    journal = root / "inbox" / "README.md"
    if not journal.exists():
        return []
    rows, started = [], False
    for line in read(journal).splitlines():
        if not line.strip().startswith("|"):
            if started:
                break
            continue
        row = cells(line)
        if not started:
            started = any(c.lower() == "дата" for c in row)
            continue
        if is_separator(row):
            continue
        while len(row) < len(COLUMNS):
            row.append("")
        rows.append(row[: len(COLUMNS)])
    return rows


def answer_status(answer: Path) -> str:
    if not answer.exists():
        return ""
    match = STATUS_RE.search(read(answer))
    return (match.group(1) if match else "").strip(" *`").lower()


def answer_blank(answer: Path) -> bool:
    if not answer.exists():
        return True
    text = read(answer)
    return "(заполняется" in text or "(заполнит" in text or "не удалось — заготовка" in text


def blocks(text: str) -> dict[tuple[int, int], str]:
    found: dict[tuple[int, int], str] = {}
    matches = list(BLOCK_RE.finditer(text))
    for index, match in enumerate(matches):
        end = matches[index + 1].start() if index + 1 < len(matches) else len(text)
        found[(int(match.group(1)), int(match.group(2)))] = text[match.end():end]
    return found


def filled(body: str) -> bool:
    text = body.strip()
    if not text:
        return False
    return bool(LINK_RE.search(text)) or len(text) >= 120


def answer_problems(request: Path, answer: Path) -> list[str]:
    """Полнота ответа по 77K: Q-блоки совпадают, заполнены, есть последняя строка."""
    problems: list[str] = []
    if not answer.exists():
        return ["%s: нет заготовки ответа" % request.stem]
    request_blocks = blocks(read(request))
    answer_blocks = blocks(read(answer))
    if not request_blocks:
        problems.append("%s: в запросе нет блоков Q1.N" % request.stem)
        return problems
    for key in sorted(request_blocks):
        if key not in answer_blocks:
            problems.append("%s: в ответе нет блока Q%d.%d" % ((request.stem,) + key))
        elif not filled(answer_blocks[key]):
            problems.append("%s: блок Q%d.%d не заполнен — нет ссылки или объёма" % ((request.stem,) + key))
    for key in sorted(set(answer_blocks) - set(request_blocks)):
        problems.append("%s: в ответе лишний блок Q%d.%d" % ((request.stem,) + key))
    if answer_blank(answer):
        return problems
    if LAST_LINE not in read(answer):
        problems.append("%s: нет последней строки «%s: …»" % (request.stem, LAST_LINE))
    return problems


def pairs(root: Path = ROOT) -> list[dict]:
    requests = root / "inbox" / "requests"
    answers = root / "inbox" / "answers"
    out: list[dict] = []
    if not requests.is_dir():
        return out
    for request in sorted(requests.glob("*.md")):
        if request.name in SKIP:
            continue
        rid = request.stem
        answer = answers / (rid + ".answer.md")
        status = answer_status(answer)
        if not answer.exists():
            state = "нет заготовки"
        elif status.startswith("принят"):
            state = "принят"
        elif status.startswith("отклон"):
            state = "отклонён"
        elif answer_blank(answer):
            state = "заготовка"
        else:
            state = "ответ получен"
        out.append({"id": rid, "request": request, "answer": answer, "state": state,
                    "status": status})
    return out


def blocked_reasons(root: Path = ROOT) -> list[str]:
    """Ворота 77K: блокирует только единица «в работе» и закрытая пара в инбоксе.

    Незакрытая заготовка не блокирует новые параллельные запросы.
    """
    reasons: list[str] = []
    for row in journal_rows(root):
        status = row[COLUMNS.index("Статус")]
        if status not in STATUSES:
            reasons.append("журнал: неизвестный статус %r у %s" % (status, row[1]))
        if status == "в работе":
            reasons.append("в работе: %s — новая единица не принимается" % row[1])
    for pair in pairs(root):
        if pair["state"] in ("принят", "отклонён"):
            reasons.append("%s: пара закрыта, но осталась в инбоксе — закройте и вывезите" % pair["id"])
        elif pair["state"] == "нет заготовки":
            reasons.append("%s: у запроса нет заготовки ответа" % pair["id"])
    return reasons


def cmd_state(_args) -> int:
    rows = journal_rows()
    counts = {s: 0 for s in STATUSES}
    for row in rows:
        counts[row[COLUMNS.index("Статус")]] = counts.get(row[COLUMNS.index("Статус")], 0) + 1
    print("журнал: %d строк" % len(rows))
    for status in STATUSES:
        print("  %-12s %d" % (status, counts.get(status, 0)))
    for pair in pairs():
        print("пара %-24s %s" % (pair["id"], pair["state"]))
        for problem in answer_problems(pair["request"], pair["answer"]):
            print("  - %s" % problem)
    reasons = blocked_reasons()
    print("ворота: %s" % ("закрыты" if reasons else "открыты"))
    for reason in reasons:
        print("  - %s" % reason)
    return 0


def cmd_gate(_args) -> int:
    reasons = blocked_reasons()
    if reasons:
        print("ИТОГ: 1 — ворота закрыты, новая единица не создаётся")
        for reason in reasons:
            print("  - %s" % reason)
        return 1
    print("ИТОГ: 0 — ворота открыты")
    return 0


def _sandbox() -> Path:
    base = ROOT / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / ".selftest"
    base.mkdir(parents=True, exist_ok=True)
    box = base / ("pair-selftest-%d" % os.getpid())
    if box.exists():
        shutil.rmtree(box, ignore_errors=True)
    box.mkdir(parents=True)
    for zone in ZONES:
        (box / "inbox" / zone).mkdir(parents=True)
        (box / "inbox" / zone / "README.md").write_text("# зона\n", encoding="utf-8")
    (box / "inbox" / "README.md").write_text(
        "# Входящие\n\n| Дата | Файл | Что взято | Депозит | Кейс | Куда выехал | Статус |\n"
        "|---|---|---|---|---|---|---|\n", encoding="utf-8")
    return box


def _request_text(rid: str, questions: int) -> str:
    head = ("# Запрос: тест\n\n**Идентификатор:** `%s`\n**Вопросов:** %d\n\n## 1. Границы\n\n- тест\n\n"
            "## 2. Вопросы\n\n" % (rid, questions))
    body = "".join("### Q1.%d. Вопрос %d\n\nФормулировка.\n\n" % (i, i) for i in range(1, questions + 1))
    return head + body + "## 3. Контракт формата\n\n- тест\n"


def _answer_text(questions: int, blank: bool) -> str:
    parts = ["# Заготовка ответа\n\n**Статус обработки:** %s\n\n" % ("(заполняется после разбора)" if blank else "принят")]
    for i in range(1, questions + 1):
        if blank:
            parts.append("### Q1.%d. Вопрос %d\n\n- **Источники (ссылка + дата):** не удалось — заготовка\n\n" % (i, i))
        else:
            parts.append("### Q1.%d. Вопрос %d\n\n- **Источники (ссылка + дата):** https://example.org/x, 2026-12-15\n"
                         "- **Что говорит источник:** факт\n- **Условия доступа / формат:** открыто\n- **Белые пятна:** нет\n\n" % (i, i))
    if not blank:
        parts.append("Чего найти не удалось: ничего\n")
    return "".join(parts)


def cmd_selftest(_args) -> int:
    box = _sandbox()
    problems: list[str] = []
    if blocked_reasons(box):
        problems.append("пустой инбокс не должен закрывать ворота: %s" % blocked_reasons(box))
    req = box / "inbox" / "requests" / "req_01_test.md"
    ans = box / "inbox" / "answers" / "req_01_test.answer.md"
    req.write_text(_request_text("req_01_test", 2), encoding="utf-8")
    ans.write_text(_answer_text(2, True), encoding="utf-8")
    journal = box / "inbox" / "README.md"
    journal.write_text(journal.read_text(encoding="utf-8") +
                       "| 14.12.2026 | req_01_test.md | внешний запрос | | | | ждёт-ответа |\n",
                       encoding="utf-8")
    if blocked_reasons(box):
        problems.append("незакрытая заготовка не должна блокировать новый запрос: %s" % blocked_reasons(box))
    if not answer_problems(req, ans):
        problems.append("пустая заготовка должна иметь замечания по полноте")
    ans.write_text(_answer_text(2, False), encoding="utf-8")
    if answer_problems(req, ans):
        problems.append("заполненный ответ не должен иметь замечаний: %s" % answer_problems(req, ans))
    if not blocked_reasons(box):
        problems.append("закрытая пара, оставшаяся в инбоксе, должна закрывать ворота")
    req.unlink()
    ans.unlink()
    journal.write_text(journal.read_text(encoding="utf-8").replace(
        "| 14.12.2026 | req_01_test.md | внешний запрос | | | | ждёт-ответа |",
        "| 14.12.2026 | req_01_test.md | внешний запрос | | | workspace/n0001_ai_tech/n0001_workspace/artifacts/cases/req_01_test | разобрано |"),
        encoding="utf-8")
    if blocked_reasons(box):
        problems.append("после выезда пары ворота должны открыться: %s" % blocked_reasons(box))
    for line in problems:
        print("НАРУШЕНИЕ: %s" % line)
    if problems:
        print("\nИТОГ: 1 — самопроверка правил пары не пройдена")
        return 1
    print("ИТОГ: 0 — правила пары и ворота сходятся")
    return 0


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Правила пары и ворота инбокса")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--state", action="store_true")
    group.add_argument("--gate", action="store_true")
    group.add_argument("--selftest", action="store_true")
    args = parser.parse_args(argv)
    try:
        if args.state:
            return cmd_state(args)
        if args.gate:
            return cmd_gate(args)
        return cmd_selftest(args)
    except Exception as error:
        print("ИТОГ: 2 — проверка правил упала: %s" % error)
        return 2


if __name__ == "__main__":
    sys.exit(main())
