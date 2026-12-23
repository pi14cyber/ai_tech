#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Формальная проверка триггера «не хватает умения» и журнала поиска скиллов.

Контур: `workspace/n0001_ai_tech/n0001_workspace/artifacts/state.md` поле «Нужен навык» → `turn.py` → `m1-repo-search`
→ `skills_search.py --all` пишет строку в `workspace/n0001_ai_tech/n0001_workspace/artifacts/skills/searches.md` →
кандидат в `workspace/n0001_ai_tech/n0001_workspace/artifacts/skills/candidates.md` (если найдено) → поле снимается.

Проверяет:
  1. если поле «Нужен навык» заполнено (не «нет»), в журнале поиска есть строка
     с тем же запросом (по словам);
  2. если по строке найдено > 0, в журнале кандидатов есть блок с полем
     «Глобальный поиск скиллов» и ссылкой;
  3. журнал поиска не содержит строк с пустым запросом.
Нет поля или «нет» — проверять нечего (код 0). Коды: 0/1/2.
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve()
ROOT = HERE.parent.parent.parent.parent
STATE = ROOT / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "state.md"
SEARCHES = ROOT / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "skills" / "searches.md"
CANDIDATES = ROOT / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "skills" / "candidates.md"
NEED_RE = re.compile(r"\*\*Нужен навык:\*\*\s*([^\n]*)")
ROW_RE = re.compile(r"^\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|")

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


def need_value() -> str:
    if not STATE.exists():
        return ""
    match = NEED_RE.search(STATE.read_text(encoding="utf-8", errors="replace"))
    value = (match.group(1) if match else "").strip().strip("`")
    if value.startswith("(") or value.lower() in ("", "нет", "—", "-", "(нет)"):
        return ""
    return value


def search_rows() -> list[dict]:
    if not SEARCHES.exists():
        return []
    rows = []
    for line in SEARCHES.read_text(encoding="utf-8", errors="replace").splitlines():
        match = ROW_RE.match(line.strip())
        if not match:
            continue
        cells = [c.strip() for c in match.groups()]
        if cells[0].lower() in ("дата", "date") or cells[0].startswith("-"):
            continue
        rows.append({"date": cells[0], "query": cells[1], "sources": cells[2],
                     "found": cells[3], "status": cells[4]})
    return rows


def words(text: str) -> set[str]:
    return {w for w in re.findall(r"[a-zа-яё0-9]+", text.lower()) if len(w) >= 3}


def candidate_has_global() -> bool:
    if not CANDIDATES.exists():
        return False
    text = CANDIDATES.read_text(encoding="utf-8", errors="replace")
    return "Глобальный поиск скиллов" in text and re.search(r"https?://", text) is not None


def check() -> list[str]:
    problems: list[str] = []
    rows = search_rows()
    for row in rows:
        if not row["query"]:
            problems.append("журнал поиска: строка без запроса (%s)" % row["date"])
    need = need_value()
    if not need:
        return problems
    if not any(k in need.lower() for k in ("не покрыто", "неудач", "повтор")):
        problems.append("«Нужен навык: %s» — укажите причину: не покрыто проверкой | две неудачи | повтор" % need)
        return problems
    need_tokens = {w for w in words(need) if w not in ("причина", "покрыто", "неудачи", "повтор", "проверкой", "две")}
    matching = [r for r in rows if need_tokens & words(r["query"])]
    if not matching:
        problems.append("«Нужен навык: %s» — нет строки в журнале поиска скиллов; "
                        "запустите `python kit/checks/tests/skills_search.py \"%s\" --all`" % (need, need))
        return problems
    if not any(r["found"] == "0" or "не найдено" in r["status"].lower() for r in matching):
        if not candidate_has_global():
            problems.append("поиск по «%s» что-то нашёл, но в workspace/n0001_ai_tech/n0001_workspace/artifacts/skills/candidates.md "
                            "нет кандидата с полем «Глобальный поиск скиллов» и ссылкой" % need)
    return problems


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Проверка триггера нехватки умения")
    parser.add_argument("--state", default=str(STATE))
    args = parser.parse_args(argv)
    try:
        problems = check()
    except Exception as error:
        print("ИТОГ: 2 — проверка поиска скиллов упала: %s" % error)
        return 2
    for line in problems:
        print("НАРУШЕНИЕ: %s" % line)
    if problems:
        print("ИТОГ: 1 — триггер «не хватает умения» расходится (%d)" % len(problems))
        return 1
    print("ИТОГ: 0 — триггер «не хватает умения» и журнал поиска сходятся")
    return 0


if __name__ == "__main__":
    sys.exit(main())
