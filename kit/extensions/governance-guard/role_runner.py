#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Минимальный раннер read-only роли: привязка sessionId → allowlist.

Привязка лежит в owner-зоне и подхватывается host-плагином на каждом
вызове инструмента. Это машинный контур прав, а не отчёт о независимости:
полноценная запись назначения появится отдельным шагом после живого пилота.

    python kit/extensions/governance-guard/role_runner.py bind SESSION_ID \
        --allowed read,grep,glob --expires-at 2026-12-23T12:00:00+03:00
    python kit/extensions/governance-guard/role_runner.py show SESSION_ID
    python kit/extensions/governance-guard/role_runner.py unbind SESSION_ID
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

ROOT = Path(__file__).resolve().parents[3]
BINDINGS = ROOT / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "role-bindings"
ASSIGNMENTS = ROOT / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "role-assignments"
READ_ONLY_TOOLS = {"read", "grep", "glob", "list", "search", "view", "read_file", "ls"}
SESSION_RE = re.compile(r"^[A-Za-z0-9._-]+$")


def binding_path(session_id: str) -> Path:
    if not SESSION_RE.fullmatch(session_id):
        raise ValueError("недопустимый sessionId")
    return BINDINGS / (session_id + ".json")


def cmd_bind(args: argparse.Namespace) -> int:
    tools = [x.strip().lower() for x in args.allowed.split(",") if x.strip()]
    bad = sorted(set(tools) - READ_ONLY_TOOLS)
    if not tools or bad:
        print("ОШИБКА: allowlist только из read-only инструментов: %s" % ", ".join(sorted(READ_ONLY_TOOLS)))
        return 1
    try:
        expires = datetime.fromisoformat(args.expires_at)
        if expires.tzinfo is None:
            raise ValueError("нужен часовой пояс")
        if expires <= datetime.now(timezone.utc):
            raise ValueError("срок уже истёк")
        path = binding_path(args.session_id)
    except ValueError as error:
        print("ОШИБКА: %s" % error)
        return 1
    if path.exists() and not args.force:
        print("ОШИБКА: привязка уже есть; используйте --force после решения раннера")
        return 1
    BINDINGS.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({
        "schema": 1, "sessionId": args.session_id, "role": "evaluator",
        "mode": "read-only", "allowedTools": tools,
        "createdAt": datetime.now(timezone.utc).isoformat(),
        "expiresAt": expires.isoformat(), "issuedBy": "role_runner.py",
    }, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    print("привязано: %s → read-only (%s), до %s" % (args.session_id, ",".join(tools), expires.isoformat()))
    return 0


def cmd_show(args: argparse.Namespace) -> int:
    path = binding_path(args.session_id)
    if not path.is_file():
        print("привязки нет")
        return 1
    print(path.read_text(encoding="utf-8"), end="")
    return 0


def cmd_unbind(args: argparse.Namespace) -> int:
    path = binding_path(args.session_id)
    if not path.is_file():
        print("ОШИБКА: привязки уже нет")
        return 1
    path.unlink()
    print("привязка снята: %s" % args.session_id)
    return 0


def _sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def cmd_record(args: argparse.Namespace) -> int:
    """Создать запись назначения evaluator из реальной read-only привязки."""
    bid = binding_path(args.session_id)
    if not bid.is_file():
        print("ОШИБКА: нет привязки роли для %s" % args.session_id)
        return 1
    binding = json.loads(bid.read_text(encoding="utf-8-sig"))
    if binding.get("mode") != "read-only":
        print("ОШИБКА: привязка не read-only")
        return 1
    expires = datetime.fromisoformat(binding["expiresAt"])
    if expires <= datetime.now(timezone.utc):
        print("ОШИБКА: привязка истекла")
        return 1
    try:
        started = datetime.fromisoformat(args.started_at) if args.started_at else datetime.now(timezone.utc)
        if started.tzinfo is None:
            raise ValueError("startedAt без часового пояса")
    except ValueError as error:
        print("ОШИБКА: startedAt: %s" % error)
        return 1
    criteria = (ROOT / args.criteria).resolve()
    arts = [(ROOT / p).resolve() for p in args.artifact]
    for p in [criteria] + arts:
        if not p.is_file():
            print("ОШИБКА: нет файла %s" % p)
            return 1
        try:
            p.relative_to(ROOT)
        except ValueError:
            print("ОШИБКА: файл вне корня: %s" % p)
            return 1
    recorded = datetime.now(timezone.utc)
    if recorded < started:
        print("ОШИБКА: recordedAt раньше startedAt")
        return 1
    criterion_run = criteria.stat().st_mtime
    if criterion_run >= started.timestamp():
        print("ОШИБКА: criteria изменены после startedAt; заморозьте критерии до старта")
        return 1
    canonical = json.dumps(binding, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    record = {
        "schema": 1,
        "assignmentId": args.assignment_id,
        "taskId": args.task_id,
        "roleId": "evaluator",
        "recordedAt": recorded.isoformat(),
        "recordedBy": "runner",
        "startedAt": started.isoformat(),
        "actor": {
            "kind": "agent", "sessionId": args.session_id,
            "model": {"provider": args.model_provider, "id": args.model_id, "family": args.model_family},
        },
        "author": {"sessionId": args.author_session, "model": {"family": args.author_family}},
        "context": {"origin": "fresh", "sharesHistoryWithAuthor": False},
        "criteria": {
            "path": criteria.relative_to(ROOT).as_posix(), "sha256": _sha(criteria),
            "frozenAt": datetime.fromtimestamp(criterion_run, timezone.utc).isoformat(),
        },
        "artifacts": [
            {"path": p.relative_to(ROOT).as_posix(), "sha256": _sha(p)} for p in arts
        ],
        "permissions": {"mode": "read-only", "allowedTools": binding["allowedTools"]},
        "independenceClaim": args.independence,
        "risk": args.risk,
        "runner": {
            "tool": "role_runner.py", "binding": binding,
            "bindingSha256": hashlib.sha256(canonical).hexdigest(),
        },
    }
    out = ASSIGNMENTS / (args.assignment_id + ".json")
    if out.exists() and not args.force:
        print("ОШИБКА: запись уже существует: %s" % out)
        return 1
    ASSIGNMENTS.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(record, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    print("запись назначения создана: %s" % out.relative_to(ROOT).as_posix())
    return 0


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description="Минимальный read-only ролевой раннер")
    sub = p.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("bind")
    b.add_argument("session_id")
    b.add_argument("--allowed", default="read,grep,glob")
    b.add_argument("--expires-at", required=True)
    b.add_argument("--force", action="store_true")
    b.set_defaults(func=cmd_bind)
    s = sub.add_parser("show")
    s.add_argument("session_id")
    s.set_defaults(func=cmd_show)
    u = sub.add_parser("unbind")
    u.add_argument("session_id")
    u.set_defaults(func=cmd_unbind)
    r = sub.add_parser("record")
    r.add_argument("session_id")
    r.add_argument("--assignment-id", required=True)
    r.add_argument("--task-id", required=True)
    r.add_argument("--criteria", required=True)
    r.add_argument("--artifact", action="append", required=True)
    r.add_argument("--author-session", required=True)
    r.add_argument("--author-family", required=True)
    r.add_argument("--model-provider", required=True)
    r.add_argument("--model-id", required=True)
    r.add_argument("--model-family", required=True)
    r.add_argument("--independence", choices=["I1", "I2"], required=True)
    r.add_argument("--risk", choices=["low", "normal", "high"], required=True)
    r.add_argument("--started-at")
    r.add_argument("--force", action="store_true")
    r.set_defaults(func=cmd_record)
    args = p.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
