#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Пакеты заявок: папка заявки только для активного адресата (обобщение 77K).

77K-оригинал проверяет `выходные/investors/appl/<инвестор>/` против
`реестр-инвесторов.csv` (активные статусы: кандидат/отправлено/ответ/DD/диалог,
остальные — в `_вне-фокуса/`). Здесь принцип обобщён: если в workspace есть
`applications/`, рядом обязан быть реестр `APPLICATIONS.md` со статусами и
таблицей соответствия «папка → адресат → статус».

Нет `workspace/n0001_ai_tech/n0001_workspace/artifacts/applications/` — проверять нечего (код 0). Коды: 0/1/2.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve()
ROOT = HERE.parent.parent.parent.parent
APPL = ROOT / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "applications"
REGISTRY = APPL / "APPLICATIONS.md"
ACTIVE = ("кандидат", "отправлено", "ответ", "DD", "диалог", "в работе")
ROW = re.compile(r"^\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|")

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


def active(status: str) -> bool:
    value = (status or "").strip()
    return any(value == prefix or value.startswith(prefix + " ") or value.startswith(prefix + "(")
               or value.startswith(prefix + " (") for prefix in ACTIVE)


def check() -> list[str]:
    if not APPL.is_dir():
        return []
    problems: list[str] = []
    if not REGISTRY.exists():
        return ["есть workspace/n0001_ai_tech/n0001_workspace/artifacts/applications/, но нет реестра APPLICATIONS.md"]
    mapping: dict[str, str] = {}
    for line in REGISTRY.read_text(encoding="utf-8", errors="replace").splitlines():
        match = ROW.match(line.strip())
        if not match:
            continue
        folder, _addressee, status = [c.strip().strip("`") for c in match.groups()]
        if folder.lower() in ("папка", "folder") or folder.startswith("-"):
            continue
        mapping[folder] = status
    for item in APPL.iterdir():
        if not item.is_dir() or item.name.startswith("_"):
            continue
        if item.name not in mapping:
            problems.append("папка заявки без строки в APPLICATIONS.md: %s" % item.name)
        elif not active(mapping[item.name]):
            problems.append("папка заявки с неактивным статусом %r: %s" % (mapping[item.name], item.name))
    for folder, status in mapping.items():
        if active(status) and not (APPL / folder).is_dir():
            problems.append("в реестре активная заявка, папки нет: %s" % folder)
    return problems


def main() -> int:
    try:
        problems = check()
    except Exception as error:
        print("ИТОГ: 2 — проверка заявок упала: %s" % error)
        return 2
    for line in problems:
        print("НАРУШЕНИЕ: %s" % line)
    if problems:
        print("ИТОГ: 1 — пакеты заявок расходятся (%d)" % len(problems))
        return 1
    print("ИТОГ: 0 — пакеты заявок сходятся (или заявок нет)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
