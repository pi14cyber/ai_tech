#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Проверка вопросов владельцу (парность с 77K verify_questions.py).

Вопросы живут в `inbox/questions/*.md` и (если заведён) `workspace/n0001_ai_tech/n0001_workspace/artifacts/questions.md`.
Правила:
  1. вопросы пронумерованы, номера не дублируются;
  2. у каждого вопроса есть строка `Ответ:` (пустая — открыт, заполненная — отвечен);
  3. открытые вопросы выше отвеченных;
  4. таблиц в вопросах нет;
  5. вопрос короткий, один «?», без «;».

Нет файлов с вопросами — проверять нечего (код 0). Коды: 0/1/2.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve()
ROOT = HERE.parent.parent.parent.parent
ZONE = ROOT / "inbox" / "questions"
EXTRA = ROOT / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "questions.md"
SKIP = {"README.md", "desktop.ini", ".gitkeep"}
QUESTION_RE = re.compile(r"^\s*(\d+)[.)]\s+(.+?)\s*$")
ANSWER_RE = re.compile(r"^\s*\**Ответ:\**\s*(.*)$", re.I)
MAX_LEN = 120

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


def question_files() -> list[Path]:
    files: list[Path] = []
    if ZONE.is_dir():
        files += [p for p in sorted(ZONE.glob("*.md")) if p.name not in SKIP]
    if EXTRA.is_file():
        files.append(EXTRA)
    return files


def check_file(path: Path) -> list[str]:
    problems: list[str] = []
    lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    rel = path.relative_to(ROOT).as_posix()
    if any(line.strip().startswith("|") for line in lines):
        problems.append("%s: таблица в вопросах (вопросы — список, не таблица)" % rel)
    seen: dict[str, int] = {}
    open_at, answered_at = [], []
    for index, line in enumerate(lines):
        match = QUESTION_RE.match(line)
        if not match:
            continue
        number, text = match.group(1), match.group(2).strip()
        if number in seen:
            problems.append("%s:%d: номер %s повторяется" % (rel, index + 1, number))
        seen[number] = index
        if text.count("?") != 1:
            problems.append("%s:%d: в вопросе %s должен быть один «?»" % (rel, index + 1, number))
        if ";" in text:
            problems.append("%s:%d: в вопросе %s есть «;»" % (rel, index + 1, number))
        if len(text) > MAX_LEN:
            problems.append("%s:%d: вопрос %s длиннее %d знаков" % (rel, index + 1, number, MAX_LEN))
        answer = None
        for follow in lines[index + 1:index + 4]:
            found = ANSWER_RE.match(follow)
            if found:
                answer = found.group(1).strip()
                break
            if QUESTION_RE.match(follow):
                break
        if answer is None:
            problems.append("%s:%d: у вопроса %s нет строки «Ответ:»" % (rel, index + 1, number))
            continue
        if answer:
            answered_at.append(index)
        else:
            open_at.append(index)
    if not seen:
        if any(line.strip() for line in lines):
            problems.append("%s: нет ни одного пронумерованного вопроса" % rel)
        return problems
    if open_at and answered_at and max(open_at) > min(answered_at):
        problems.append("%s: открытый вопрос стоит ниже отвеченного" % rel)
    return problems


def check() -> list[str]:
    files = question_files()
    problems: list[str] = []
    for path in files:
        problems.extend(check_file(path))
    return problems


def main() -> int:
    try:
        files = question_files()
        problems = check()
    except Exception as error:
        print("ИТОГ: 2 — проверка вопросов упала: %s" % error)
        return 2
    for line in problems:
        print("НАРУШЕНИЕ: %s" % line)
    if problems:
        print("ИТОГ: 1 — вопросы владельцу расходятся (%d)" % len(problems))
        return 1
    print("ИТОГ: 0 — вопросы владельцу в порядке (файлов: %d)" % len(files))
    return 0


if __name__ == "__main__":
    sys.exit(main())
