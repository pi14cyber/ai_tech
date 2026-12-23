#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Статус первоисточников: «Открыто / Частично закрыты / Закрыто» (парность с 77K).

Проверяет список `workspace/n0001_ai_tech/n0001_workspace/artifacts/sources/harness-engineering/ПЕРВОИСТОЧНИКИ.md`:
секции на месте, у закрытых строк есть существующий путь, у частичных — путь и
хвост «не хватает:». Только stdlib. Коды: 0/1/2.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve()
ROOT = HERE.parent.parent.parent.parent
LIST = ROOT / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "sources" / "harness-engineering" / "ПЕРВОИСТОЧНИКИ.md"
SECTIONS = ("## Открыто", "## Частично закрыты", "## Закрыто")
PATH_RE = re.compile(r"`([^`]+)`")

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


def check() -> list[str]:
    problems: list[str] = []
    if not LIST.exists():
        return ["нет списка первоисточников: %s" % LIST.relative_to(ROOT).as_posix()]
    text = LIST.read_text(encoding="utf-8", errors="replace")
    for section in SECTIONS:
        if section not in text:
            problems.append("нет секции: %s" % section)
    parts = {}
    for index, section in enumerate(SECTIONS):
        start = text.find(section)
        end = text.find(SECTIONS[index + 1]) if index + 1 < len(SECTIONS) else len(text)
        if start != -1:
            parts[section] = text[start:end]
    for section, body in parts.items():
        for line in body.splitlines():
            line = line.strip()
            if not line.startswith("- "):
                continue
            paths = [p for p in PATH_RE.findall(line) if not p.startswith("http")]
            if section == "## Закрыто":
                if not paths:
                    problems.append("закрыто без пути: %s" % line[:80])
                for path in paths:
                    if not (ROOT / path).exists():
                        problems.append("закрыто, но пути нет: %s" % path)
            elif section == "## Частично закрыты":
                if not paths:
                    problems.append("частично без пути в репо: %s" % line[:80])
                if "не хватает" not in line:
                    problems.append("частично без хвоста «не хватает: …»: %s" % line[:80])
                for path in paths:
                    if not (ROOT / path).exists():
                        problems.append("частично, но пути нет: %s" % path)
            else:
                for path in paths:
                    if (ROOT / path).exists():
                        problems.append("открыто, но первоисточник уже в репо: %s" % path)
    return problems


def main() -> int:
    try:
        problems = check()
    except Exception as error:
        print("ИТОГ: 2 — проверка первоисточников упала: %s" % error)
        return 2
    for line in problems:
        print("НАРУШЕНИЕ: %s" % line)
    if problems:
        print("ИТОГ: 1 — список первоисточников расходится (%d)" % len(problems))
        return 1
    print("ИТОГ: 0 — первоисточники сходятся: открыто/частично/закрыто")
    return 0


if __name__ == "__main__":
    sys.exit(main())
