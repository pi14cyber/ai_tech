#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Индекс ответов (аналог 77K): архивные пары запрос→ответ и их статусы.

Сканирует `workspace/n0001_ai_tech/n0001_workspace/artifacts/cases/**/req_*/`, собирает `workspace/n0001_ai_tech/n0001_workspace/artifacts/cases/ANSWERS-INDEX.md`
и сверяет его с диском.

    python kit/checks/tests/gen_answers_index.py --write
    python kit/checks/tests/gen_answers_index.py --check

Только stdlib. Коды: 0 — сходится; 1 — расхождение; 2 — сбой.
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve()
ROOT = HERE.parent.parent.parent.parent
CASES = ROOT / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "cases"
INDEX = CASES / "ANSWERS-INDEX.md"
STATUS_RE = re.compile(r"Статус обработки:?\s*\**\s*([^\n]*)")

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


def pairs() -> list[tuple[str, str, str, str]]:
    found: list[tuple[str, str, str, str]] = []
    if not CASES.is_dir():
        return found
    for folder in sorted(CASES.rglob("req_*")):
        if not folder.is_dir():
            continue
        answer = next(iter(sorted(folder.glob("*.answer.md"))), None)
        status = ""
        if answer is not None:
            match = STATUS_RE.search(answer.read_text(encoding="utf-8", errors="replace"))
            status = (match.group(1) if match else "").strip(" *`")
        found.append((folder.name, folder.relative_to(ROOT).as_posix(),
                      status or "—", answer.name if answer else "—"))
    return found


def build() -> str:
    lines = ["# Индекс архивных ответов", "",
             "Собирается: `python kit/checks/tests/gen_answers_index.py --write`;",
             "проверяется: `python kit/checks/tests/gen_answers_index.py --check`.", "",
             "| Запрос | Папка | Ответ | Статус |", "|---|---|---|---|"]
    for rid, folder, status, answer in pairs():
        lines.append("| `%s` | `%s` | `%s` | %s |" % (rid, folder, answer, status))
    return "\n".join(lines) + "\n"


def check() -> list[str]:
    problems: list[str] = []
    found = pairs()
    if found and not INDEX.exists():
        return ["нет индекса ответов: workspace/n0001_ai_tech/n0001_workspace/artifacts/cases/ANSWERS-INDEX.md"]
    if INDEX.exists():
        text = INDEX.read_text(encoding="utf-8", errors="replace")
        for rid, folder, status, answer in found:
            if rid not in text:
                problems.append("в индексе нет пары: %s" % rid)
    return problems


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Индекс архивных ответов")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--write", action="store_true")
    group.add_argument("--check", action="store_true")
    args = parser.parse_args(argv)
    try:
        if args.write:
            CASES.mkdir(parents=True, exist_ok=True)
            INDEX.write_text(build(), encoding="utf-8", newline="\n")
            print("индекс ответов записан: %s" % INDEX.relative_to(ROOT).as_posix())
            return 0
        problems = check()
    except Exception as error:
        print("ИТОГ: 2 — индекс ответов не собран: %s" % error)
        return 2
    for line in problems:
        print("НАРУШЕНИЕ: %s" % line)
    if problems:
        print("ИТОГ: 1 — индекс ответов расходится (%d)" % len(problems))
        return 1
    print("ИТОГ: 0 — индекс ответов сходится")
    return 0


if __name__ == "__main__":
    sys.exit(main())
