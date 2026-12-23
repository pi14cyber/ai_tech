#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Гейт перед массовой правкой: незакоммиченные файлы в зоне работы.

Правило: незакоммиченные файлы нельзя редактировать, перемещать или удалять;
массовые замены путей делаются по `git ls-files` (tracked), а не обходом дерева.
Механика из 77K (`scripts/check_uncommitted.py`), только stdlib.

    python kit/checks/tests/check_uncommitted.py            # весь репозиторий
    python kit/checks/tests/check_uncommitted.py kit inbox  # только эти пути
    python kit/checks/tests/check_uncommitted.py --quiet    # только код возврата

Код: 0 — в зоне чисто; 1 — есть незакоммиченное, работу остановить; 2 — git недоступен.
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

ROOT = Path(__file__).resolve().parent.parent.parent.parent


def main() -> int:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    quiet = "--quiet" in sys.argv
    command = ["git", "-c", "core.quotePath=false", "status", "--porcelain"]
    if args:
        command += ["--"] + args
    result = subprocess.run(command, cwd=str(ROOT), capture_output=True, text=True,
                            encoding="utf-8", errors="replace")
    if result.returncode != 0:
        print("ИТОГ: 2 — git status не выполнился")
        print(result.stderr.strip())
        return 2
    lines = [line for line in result.stdout.splitlines() if line.strip()]
    if not lines:
        if not quiet:
            print("ИТОГ: 0 — в зоне нет незакоммиченных файлов")
        return 0
    if not quiet:
        print("ОСТАНОВКА: в зоне есть незакоммиченные файлы — не редактировать, не перемещать, не удалять.")
        for line in lines:
            print("  " + line)
        print("всего: %d" % len(lines))
        print("ИТОГ: 1 — сначала закоммить или исключить зону")
    return 1


if __name__ == "__main__":
    sys.exit(main())
