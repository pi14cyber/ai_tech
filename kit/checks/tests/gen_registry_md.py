#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Сборка человекочитаемых реестров из facts.yaml и sources.yaml.

Итоговый артефакт базы знаний — не россыпь карточек, а сжатые реестры:
`hub/knowledge/facts/REGISTRY-FACTS.md` и `hub/collection/sources/REGISTRY-SOURCES.md`.
Реестры генерируются, а не пишутся руками; --check сверяет их с YAML.

    python kit/checks/tests/gen_registry_md.py --write
    python kit/checks/tests/gen_registry_md.py --check

Только stdlib. Коды: 0 — сходится; 1 — расхождение; 2 — сбой.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

HERE = Path(__file__).resolve()
ROOT = HERE.parent.parent.parent.parent
KNOWLEDGE = ROOT / "hub" / "knowledge"
FACTS_DIR = KNOWLEDGE / "facts"
SOURCES_DIR = ROOT / "hub" / "collection" / "sources"
FACTS = FACTS_DIR / "facts.yaml"
SOURCES = SOURCES_DIR / "sources.yaml"
FACTS_MD = FACTS_DIR / "REGISTRY-FACTS.md"
SOURCES_MD = SOURCES_DIR / "REGISTRY-SOURCES.md"
CHECKS_MD = ROOT / "kit" / "CHECKS.md"
CANON = ROOT / "kit" / "rules" / "canon" / "canon.json"

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


def parse(path: Path, key: str) -> list[dict]:
    items: list[dict] = []
    current: dict | None = None
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        stripped = line.strip()
        if stripped.startswith("- id:"):
            current = {"id": stripped.split(":", 1)[1].strip().strip('"')}
            items.append(current)
            continue
        if current is None or not stripped or stripped.startswith("#"):
            continue
        if ":" in stripped and not stripped.startswith("- "):
            field, value = stripped.split(":", 1)
            field = field.strip()
            value = value.strip().strip('"')
            if field in ("claim", "source", "level", "status", "verified", "tags",
                         "kind", "title", "url", "local", "author", "date", "license"):
                current[field] = value
    return items


def cell(value) -> str:
    value = (value or "—").replace("|", "/").strip()
    return value or "—"


def facts_md() -> str:
    facts = parse(FACTS, "facts")
    lines = ["# Реестр фактов (сгенерирован)", "",
             "Источник данных: `hub/knowledge/facts/facts.yaml`. Проверка: "
             "`python kit/checks/tests/gen_registry_md.py --check`.", "",
             "| ID | Факт | Источник | Уровень | Статус | Проверен |",
             "|---|---|---|---|---|---|"]
    for fact in facts:
        lines.append("| %s | %s | %s | %s | %s | %s |" % (
            cell(fact.get("id")), cell(fact.get("claim")), cell(fact.get("source")),
            cell(fact.get("level")), cell(fact.get("status")), cell(fact.get("verified"))))
    lines += ["", "Фактов: %d." % len(facts), ""]
    return "\n".join(lines)


def sources_md() -> str:
    sources = parse(SOURCES, "sources")
    lines = ["# Реестр источников (сгенерирован)", "",
             "Источник данных: `hub/collection/sources/sources.yaml`. Проверка: "
             "`python kit/checks/tests/gen_registry_md.py --check`.", "",
             "| ID | Тип | Название | Где лежит | Лицензия | Статус |",
             "|---|---|---|---|---|---|"]
    for source in sources:
        lines.append("| %s | %s | %s | %s | %s | %s |" % (
            cell(source.get("id")), cell(source.get("kind")), cell(source.get("title")),
            cell(source.get("local")), cell(source.get("license")), cell(source.get("status"))))
    lines += ["", "Источников: %d." % len(sources), ""]
    return "\n".join(lines)


def checks_md() -> str:
    import json as _json
    canon = _json.loads(CANON.read_text(encoding="utf-8"))
    rows = canon.get("checks_expected", [])
    lines = ["# Проверки приёмки (сгенерировано)", "",
             "Источник — `kit/rules/canon/canon.json`; запуск — `python kit/checks/verify.py`.", "",
             "| # | Блок | Скрипт |", "|---|---|---|"]
    for i, row in enumerate(rows, 1):
        lines.append("| %d | %s | `%s` |" % (i, row[0], row[1]))
    lines += ["", "Блоков: %d." % len(rows), ""]
    return "\n".join(lines)


def check() -> list[str]:
    problems: list[str] = []
    for path, builder, label in ((FACTS_MD, facts_md, "реестр фактов"),
                                 (SOURCES_MD, sources_md, "реестр источников"),
                                 (CHECKS_MD, checks_md, "список проверок")):
        if not path.exists():
            problems.append("нет %s: %s (запустите --write)" % (label, path.relative_to(ROOT).as_posix()))
        elif path.read_text(encoding="utf-8", errors="replace") != builder():
            problems.append("%s расходится с YAML (запустите --write)" % label)
    return problems


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Генерация реестров фактов и источников")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--write", action="store_true")
    group.add_argument("--check", action="store_true")
    args = parser.parse_args(argv)
    try:
        if not FACTS.exists() or not SOURCES.exists():
            print("ИТОГ: 2 — нет facts.yaml или sources.yaml")
            return 2
        if args.write:
            FACTS_MD.write_text(facts_md(), encoding="utf-8", newline="\n")
            SOURCES_MD.write_text(sources_md(), encoding="utf-8", newline="\n")
            CHECKS_MD.write_text(checks_md(), encoding="utf-8", newline="\n")
            print("реестры записаны: REGISTRY-FACTS.md, REGISTRY-SOURCES.md, CHECKS.md")
            return 0
        problems = check()
    except Exception as error:
        print("ИТОГ: 2 — генерация реестров упала: %s" % error)
        return 2
    for line in problems:
        print("НАРУШЕНИЕ: %s" % line)
    if problems:
        print("ИТОГ: 1 — реестры расходятся (%d)" % len(problems))
        return 1
    print("ИТОГ: 0 — реестры фактов и источников сходятся")
    return 0


if __name__ == "__main__":
    sys.exit(main())
