#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Установка/проверка/откат governance-контура (L-03/L-04/L-08/L-12).

Плагин DSH ставится штатным plugin_manager (из CLI его вызвать нельзя).
Этот установщик идемпотентно настраивает git-hooksPath, помечает хук
исполняемым в индексе, сохраняет прежнее значение и проверяет, что бандл
подключён к профилю DSH.

    python kit/extensions/governance-guard/install.py --verify
    python kit/extensions/governance-guard/install.py --apply
    python kit/extensions/governance-guard/install.py --dry-run
    python kit/extensions/governance-guard/install.py --rollback
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

HERE = Path(__file__).resolve()
BUNDLE = HERE.parent
DEFAULT_ROOT = HERE.parents[3]
HOOK_REL = "kit/extensions/git-hooks"
HOOK_REL_PATH = HOOK_REL + "/pre-commit"
PLUGIN_NAME = "@local/ai-tech-governance-guard"


def git(root: Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", *args], cwd=root, capture_output=True, text=True,
                          encoding="utf-8", errors="replace")


def hooks_path(root: Path) -> str:
    p = git(root, "config", "--local", "--get", "core.hooksPath")
    return p.stdout.strip() if p.returncode == 0 else ""


def state_path(root: Path) -> Path:
    p = git(root, "rev-parse", "--git-path", "ai-tech-governance-install.json")
    if p.returncode != 0:
        return root / ".git" / "ai-tech-governance-install.json"
    return (root / p.stdout.strip()).resolve()


def profile_dir(raw: str | None) -> Path:
    if raw:
        return Path(raw)
    env = os.environ.get("DSH_PROFILE_DIR")
    if env:
        return Path(env)
    name = os.environ.get("DSH_PROFILE", "desktop")
    return Path.home() / ".dsh" / "profiles" / name


def bundle_installed(profile: Path) -> bool:
    pkg = profile / "node_modules" / "@local" / "ai-tech-governance-guard" / "package.json"
    return pkg.is_file()


def problems(root: Path, profile: Path) -> list[str]:
    out: list[str] = []
    if hooks_path(root) != HOOK_REL:
        out.append("core.hooksPath = %r, ожидается %r" % (hooks_path(root), HOOK_REL))
    hook = root / HOOK_REL_PATH
    if not hook.is_file():
        out.append("нет %s" % HOOK_REL_PATH)
    else:
        text = hook.read_text(encoding="utf-8", errors="replace")
        for needle in ("checks/tests/verify_secrets.py", "checks/verify.py"):
            if needle not in text:
                out.append("hook не ссылается на %s" % needle)
    for rel in ("kit/checks/tests/verify_secrets.py", "kit/checks/verify.py", "kit/extensions/governance-guard/index.js"):
        if not (root / rel).is_file():
            out.append("нет %s" % rel)
    idx = git(root, "ls-files", "-s", "--", HOOK_REL_PATH)
    if not idx.stdout.startswith("100755 "):
        out.append("hook не отмечен исполняемым в индексе: %s" % (idx.stdout.strip() or "нет в индексе"))
    if not bundle_installed(profile):
        out.append("DSH-бандл не установлен в профиле %s (нужен plugin_manager install_bundle)" % profile)
    return out


def apply(root: Path, profile: Path) -> int:
    before = hooks_path(root)
    st = state_path(root)
    if not st.exists():
        st.parent.mkdir(parents=True, exist_ok=True)
        st.write_text(json.dumps({
            "previousHooksPath": before or None,
            "installedAt": datetime.now(timezone.utc).isoformat(),
            "bundle": PLUGIN_NAME,
        }, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    r = git(root, "config", "--local", "core.hooksPath", HOOK_REL)
    if r.returncode:
        print("ОШИБКА: git config не удался: %s" % (r.stderr or "").strip())
        return 1
    if os.name != "nt":
        try:
            os.chmod(root / HOOK_REL_PATH, 0o755)
        except OSError as e:
            print("ПРЕДУПРЕЖДЕНИЕ: chmod: %s" % e)
    else:
        git(root, "update-index", "--chmod=+x", "--", HOOK_REL_PATH)
    bad = problems(root, profile)
    if bad:
        print("УСТАНОВКА НЕ ЗАВЕРШЕНА:")
        for x in bad:
            print("  - " + x)
        return 1
    print("ИТОГ: 0 — hooks и guard установлены; повторный запуск идемпотентен")
    return 0


def rollback(root: Path) -> int:
    st = state_path(root)
    if not st.is_file():
        print("ИТОГ: 1 — нет state установки; откатывать нечего")
        return 1
    data = json.loads(st.read_text(encoding="utf-8"))
    prev = data.get("previousHooksPath")
    r = git(root, "config", "--local", "--unset", "core.hooksPath") if not prev else git(root, "config", "--local", "core.hooksPath", str(prev))
    if r.returncode and "not found" not in (r.stderr or "").lower():
        print("ОШИБКА отката: %s" % (r.stderr or "").strip())
        return 1
    print("hooksPath возвращён: %s" % (prev or "не задан"))
    print("Бандл DSH удаляется отдельно через Plugins; его файлы не затронуты.")
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Governance guard installer")
    ap.add_argument("--root", default=str(DEFAULT_ROOT))
    ap.add_argument("--profile-dir")
    g = ap.add_mutually_exclusive_group()
    g.add_argument("--apply", action="store_true")
    g.add_argument("--verify", action="store_true")
    g.add_argument("--dry-run", action="store_true")
    g.add_argument("--rollback", action="store_true")
    a = ap.parse_args(argv)
    root = Path(a.root).resolve()
    profile = profile_dir(a.profile_dir)
    if a.apply:
        return apply(root, profile)
    if a.rollback:
        return rollback(root)
    bad = problems(root, profile)
    if a.dry_run:
        print("root:", root)
        print("profile:", profile)
        print("before hooksPath:", hooks_path(root) or "не задан")
        print("будет установлено:", HOOK_REL)
        print("проблемы сейчас:", len(bad))
        for x in bad:
            print("  - " + x)
        return 0
    if bad:
        for x in bad:
            print("НЕ УСТАНОВЛЕНО: " + x)
        print("ИТОГ: 1 — governance-контур установлен не полностью")
        return 1
    print("ИТОГ: 0 — governance-контур установлен и воспроизводим")
    return 0


if __name__ == "__main__":
    sys.exit(main())
