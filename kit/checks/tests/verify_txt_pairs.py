#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Проверка пар «тяжёлый файл → TXT» по всему репо (парность с 77K).

Правило: тяжёлая единица (PDF, DOCX, XLSX, PPTX, EPUB, DJVU) без TXT-копии
не считается разобранной. Реестр пар — `workspace/n0001_ai_tech/n0001_workspace/artifacts/inbox-txt/REGISTRY.md`.

    python kit/checks/tests/verify_txt_pairs.py --check
    python kit/checks/tests/verify_txt_pairs.py --write

Только stdlib. Коды: 0 — сходится; 1 — расхождение; 2 — сбой.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

HERE = Path(__file__).resolve()
ROOT = HERE.parent.parent.parent.parent
INBOX = ROOT / "inbox"
ARCHIVE = ROOT / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "inbox-archive"
TXT = ROOT / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "inbox-txt"
REGISTRY = TXT / "REGISTRY.md"
HEAVY = {".pdf", ".docx", ".xlsx", ".pptx", ".epub", ".djvu"}
MIN_BYTES = 200

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


def heavy_files() -> list[Path]:
    found: list[Path] = []
    if INBOX.is_dir():
        found += [p for p in INBOX.iterdir() if p.is_file() and p.suffix.lower() in HEAVY]
    if ARCHIVE.is_dir():
        found += [p for p in ARCHIVE.rglob("*") if p.is_file() and p.suffix.lower() in HEAVY]
    return sorted(found)


def txt_for(path: Path) -> Path | None:
    if not TXT.is_dir():
        return None
    for candidate in TXT.rglob(path.name + ".txt"):
        return candidate
    return None


def registry_rows() -> list[tuple[str, str]]:
    if not REGISTRY.exists():
        return []
    rows: list[tuple[str, str]] = []
    for line in REGISTRY.read_text(encoding="utf-8").splitlines():
        if not line.strip().startswith("|"):
            continue
        cells = [c.strip().strip("`") for c in line.strip().strip("|").split("|")]
        if len(cells) >= 2 and cells[0] not in ("Тяжёлый файл", "") and not cells[0].startswith("-"):
            rows.append((cells[0], cells[1]))
    return rows


def build_registry() -> str:
    lines = ["# Реестр пар «тяжёлый файл → TXT»", "",
             "Правило: без TXT тяжёлая единица не закрыта. Обновляется:",
             "`python kit/checks/tests/verify_txt_pairs.py --write`.", "",
             "| Тяжёлый файл | TXT | Статус |", "|---|---|---|"]
    for path in heavy_files():
        txt = txt_for(path)
        lines.append("| `%s` | %s | %s |" % (
            path.relative_to(ROOT).as_posix(),
            ("`%s`" % txt.relative_to(ROOT).as_posix()) if txt else "—",
            "есть" if txt else "НЕТ"))
    return "\n".join(lines) + "\n"


def check() -> list[str]:
    problems: list[str] = []
    files = heavy_files()
    if files and not REGISTRY.exists():
        problems.append("нет реестра пар: workspace/n0001_ai_tech/n0001_workspace/artifacts/inbox-txt/REGISTRY.md")
    rows = registry_rows()
    by_heavy: dict[str, str] = {}
    for heavy_rel, txt_rel in rows:
        if heavy_rel in by_heavy:
            problems.append("реестр: дубль строки %s" % heavy_rel)
        by_heavy[heavy_rel] = txt_rel
    for path in files:
        rel = path.relative_to(ROOT).as_posix()
        txt = txt_for(path)
        if txt is None:
            problems.append("нет TXT-копии: %s" % rel)
        else:
            try:
                size = txt.stat().st_size
            except OSError:
                size = 0
            if size < MIN_BYTES:
                problems.append("TXT слишком короткий (%d < %d байт): %s"
                                % (size, MIN_BYTES, txt.relative_to(ROOT).as_posix()))
        if rel not in by_heavy:
            problems.append("реестр: нет строки для %s" % rel)
        elif by_heavy[rel] in ("", "—", "-"):
            problems.append("реестр: у %s нет TXT" % rel)
        elif not (ROOT / by_heavy[rel]).exists():
            problems.append("реестр: TXT не существует: %s" % by_heavy[rel])
    for heavy_rel, txt_rel in rows:
        if not (ROOT / heavy_rel).exists():
            problems.append("реестр: тяжёлого файла нет: %s" % heavy_rel)
    return problems


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Пары тяжёлый файл → TXT")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--check", action="store_true")
    group.add_argument("--write", action="store_true")
    args = parser.parse_args(argv)
    try:
        if args.write:
            TXT.mkdir(parents=True, exist_ok=True)
            REGISTRY.write_text(build_registry(), encoding="utf-8", newline="\n")
            print("реестр пар записан: %s" % REGISTRY.relative_to(ROOT).as_posix())
            return 0
        problems = check()
    except Exception as error:
        print("ИТОГ: 2 — проверка пар упала: %s" % error)
        return 2
    for line in problems:
        print("НАРУШЕНИЕ: %s" % line)
    if problems:
        print("ИТОГ: 1 — пары «тяжёлый файл → TXT» расходятся (%d)" % len(problems))
        return 1
    print("ИТОГ: 0 — пары «тяжёлый файл → TXT» сходятся")
    return 0


if __name__ == "__main__":
    sys.exit(main())
