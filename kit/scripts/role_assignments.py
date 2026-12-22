#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Проверка записей о назначении ролей и доказательств независимости.

Контракт роли — kit/roles/contracts.json. Запись назначения лежит в
workspace/role-assignments/<assignmentId>.json (личная зона, вне git).
Это v1-проверка декларации: она ловит логические противоречия (тот же
автор и оценщик, один контекст, неверно заявленный I2/I3, изменённый
артефакт), но не заменяет доверенный раннер и техническую изоляцию прав.

Команды:
    python kit/scripts/role_assignments.py check workspace/role-assignments/A-001.json
    python kit/scripts/role_assignments.py check workspace/role-assignments
    python kit/scripts/role_assignments.py --self-test
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import tempfile
from datetime import datetime
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

HERE = Path(__file__).resolve()
ROOT = HERE.parent.parent.parent
CONTRACTS = ROOT / "kit" / "roles" / "contracts.json"
ASSIGNMENTS_REL = Path("workspace") / "role-assignments"
HEX = re.compile(r"^[0-9a-f]{64}$")
ID_RE = re.compile(r"^A-[A-Za-z0-9._-]+$")
TOP_REQUIRED = ("schema", "assignmentId", "taskId", "roleId", "recordedAt",
                "recordedBy", "actor")


def sha_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load_contracts(root: Path = ROOT) -> list[dict]:
    data = json.loads((root / "kit" / "roles" / "contracts.json").read_text(encoding="utf-8"))
    return data.get("roles") or []


def _iso(value: object) -> bool:
    try:
        datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return True
    except (TypeError, ValueError):
        return False


def _inside(root: Path, value: object) -> Path | None:
    rel = Path(str(value or ""))
    if not str(value or "").strip() or rel.is_absolute():
        return None
    candidate = (root / rel).resolve()
    try:
        candidate.relative_to(root.resolve())
    except ValueError:
        return None
    return candidate


def _check_file_field(item: dict, key: str, root: Path, problems: list[str], where: str) -> None:
    path = _inside(root, item.get(key))
    if path is None or not path.is_file():
        problems.append("%s: %s отсутствует или выходит за корень: %r" % (where, key, item.get(key)))
        return
    expected = str(item.get("sha256") or "")
    if not HEX.fullmatch(expected):
        problems.append("%s: sha256 должен быть 64 hex" % where)
    elif sha_file(path) != expected:
        problems.append("%s: sha256 не совпадает с файлом %s" % (where, item.get(key)))


def validate_record(data: dict, root: Path = ROOT) -> list[str]:
    """Проверить одну запись назначения; вернуть список нарушений."""
    problems: list[str] = []
    if not isinstance(data, dict):
        return ["запись назначения должна быть JSON-объектом"]
    for key in TOP_REQUIRED:
        if key not in data:
            problems.append("нет обязательного поля %s" % key)
    if data.get("schema") != 1:
        problems.append("schema должен быть 1")
    aid = str(data.get("assignmentId") or "")
    if not ID_RE.fullmatch(aid):
        problems.append("assignmentId должен иметь вид A-<...>")
    if not str(data.get("taskId") or "").strip():
        problems.append("taskId пуст")
    if data.get("recordedBy") not in {"runner", "manual"}:
        problems.append("recordedBy должен быть runner или manual")
    if not _iso(data.get("recordedAt")):
        problems.append("recordedAt должен быть ISO-датой")
    role_ids = {str(r.get("id")) for r in load_contracts(root) if isinstance(r, dict)}
    role_id = str(data.get("roleId") or "")
    if role_id not in role_ids:
        problems.append("неизвестная роль %r" % role_id)

    actor = data.get("actor") if isinstance(data.get("actor"), dict) else {}
    if not actor:
        problems.append("actor должен быть объектом")
    kind = actor.get("kind")
    if kind not in {"agent", "human", "external"}:
        problems.append("actor.kind должен быть agent, human или external")
    if not str(actor.get("sessionId") or "").strip():
        problems.append("actor.sessionId пуст")
    if kind == "agent":
        model = actor.get("model") if isinstance(actor.get("model"), dict) else {}
        for key in ("provider", "id", "family"):
            if not str(model.get(key) or "").strip():
                problems.append("actor.model.%s пуст" % key)

    artifacts = data.get("artifacts")
    if artifacts is not None and not isinstance(artifacts, list):
        problems.append("artifacts должен быть списком")
    if isinstance(artifacts, list):
        for i, item in enumerate(artifacts, 1):
            if not isinstance(item, dict):
                problems.append("artifacts[%d] не объект" % i)
                continue
            _check_file_field(item, "path", root, problems, "artifacts[%d]" % i)
    output = data.get("output")
    if output is not None:
        if not isinstance(output, dict):
            problems.append("output должен быть объектом")
        else:
            _check_file_field(output, "path", root, problems, "output")

    if role_id != "evaluator":
        return problems

    # Для записи оценщика требуется проверяемое доказательство независимости.
    author = data.get("author") if isinstance(data.get("author"), dict) else {}
    if not author:
        problems.append("evaluator: нужен блок author")
    author_model = author.get("model") if isinstance(author.get("model"), dict) else {}
    if not str(author.get("sessionId") or "").strip():
        problems.append("evaluator: author.sessionId пуст")
    if not str(author_model.get("family") or "").strip():
        problems.append("evaluator: author.model.family пуст")
    if author and author.get("sessionId") == actor.get("sessionId"):
        problems.append("evaluator: author и evaluator — одна сессия")

    context = data.get("context") if isinstance(data.get("context"), dict) else {}
    if context.get("origin") != "fresh":
        problems.append("evaluator: context.origin должен быть fresh")
    if context.get("sharesHistoryWithAuthor") is not False:
        problems.append("evaluator: context.sharesHistoryWithAuthor должен быть false")
    if not _iso(data.get("startedAt")):
        problems.append("evaluator: startedAt должен быть ISO-датой")

    criteria = data.get("criteria") if isinstance(data.get("criteria"), dict) else {}
    if not criteria:
        problems.append("evaluator: нужны замороженные criteria")
    else:
        _check_file_field(criteria, "path", root, problems, "criteria")
        if not _iso(criteria.get("frozenAt")):
            problems.append("evaluator: criteria.frozenAt должен быть ISO-датой")
        elif _iso(data.get("startedAt")):
            try:
                frozen = datetime.fromisoformat(str(criteria["frozenAt"]).replace("Z", "+00:00"))
                started = datetime.fromisoformat(str(data["startedAt"]).replace("Z", "+00:00"))
                if frozen > started:
                    problems.append("evaluator: criteria заморожены позже старта проверки")
            except (TypeError, ValueError):
                pass
    if not isinstance(artifacts, list) or not artifacts:
        problems.append("evaluator: нужен непустой artifacts[] проверяемого объекта")
    permissions = data.get("permissions") if isinstance(data.get("permissions"), dict) else {}
    if permissions.get("mode") != "read-only":
        problems.append("evaluator: permissions.mode должен быть read-only")
    allowed = permissions.get("allowedTools")
    if isinstance(allowed, list):
        mutating = {"write", "edit", "apply_patch", "bash", "shell", "exec", "delete"}
        if mutating & {str(x).lower() for x in allowed}:
            problems.append("evaluator: read-only назначение содержит мутирующий инструмент")

    claim = data.get("independenceClaim")
    if claim not in {"I1", "I2", "I3"}:
        problems.append("evaluator: independenceClaim должен быть I1, I2 или I3 (I0 не приёмка)")
    if claim == "I2":
        actor_model = actor.get("model") if isinstance(actor.get("model"), dict) else {}
        if str(actor_model.get("family") or "") == str(author_model.get("family") or "") or not actor_model.get("family"):
            problems.append("evaluator: I2 требует другое семейство моделей, чем у автора")
    if claim == "I3" and kind not in {"human", "external"}:
        problems.append("evaluator: I3 требует human или external")
    return problems


def scan_dir(root: Path, directory: Path) -> tuple[int, list[str]]:
    problems: list[str] = []
    count = 0
    if not directory.is_dir():
        return 0, problems
    for path in sorted(directory.glob("*.json")):
        count += 1
        try:
            data = json.loads(path.read_text(encoding="utf-8-sig").replace("\ufeff", ""))
        except Exception as error:
            problems.append("%s: не читается: %s" % (path, error))
            continue
        for item in validate_record(data, root):
            problems.append("%s: %s" % (path, item))
    return count, problems


def _selftest() -> int:
    failures: list[str] = []
    with tempfile.TemporaryDirectory(prefix="role-assignment-") as tmp:
        root = Path(tmp)
        (root / "workspace" / "task").mkdir(parents=True)
        (root / "kit" / "roles").mkdir(parents=True)
        (root / "kit" / "roles" / "contracts.json").write_text(
            CONTRACTS.read_text(encoding="utf-8"), encoding="utf-8")
        criteria = root / "workspace" / "task" / "criteria.md"
        artifact = root / "workspace" / "task" / "artifact.md"
        criteria.write_text("Критерии приёмки\n", encoding="utf-8")
        artifact.write_text("Результат\n", encoding="utf-8")
        good = {
            "schema": 1, "assignmentId": "A-001", "taskId": "T-001", "roleId": "evaluator",
            "recordedAt": "2026-12-22T02:00:00+03:00", "recordedBy": "runner",
            "startedAt": "2026-12-22T01:30:00+03:00",
            "actor": {"kind": "agent", "sessionId": "eval-session",
                      "model": {"provider": "p", "id": "m2", "family": "qwen"}},
            "context": {"origin": "fresh", "sharesHistoryWithAuthor": False},
            "author": {"sessionId": "author-session", "model": {"family": "deepseek"}},
            "criteria": {"path": "workspace/task/criteria.md",
                         "sha256": sha_file(criteria), "frozenAt": "2026-12-22T01:00:00+03:00"},
            "artifacts": [{"path": "workspace/task/artifact.md", "sha256": sha_file(artifact)}],
            "permissions": {"mode": "read-only", "allowedTools": ["read", "grep"]},
            "independenceClaim": "I2",
        }
        if validate_record(good, root):
            failures.append("валидная I2-запись отклонена: %s" % validate_record(good, root))
        for label, change in [
            ("I0", {"independenceClaim": "I0"}),
            ("та же сессия", {"actor": {**good["actor"], "sessionId": "author-session"}}),
            ("тот же контекст", {"context": {"origin": "same", "sharesHistoryWithAuthor": True}}),
            ("I2 с тем же семейством", {"independenceClaim": "I2", "actor": {**good["actor"],
                                                                    "model": {**good["actor"]["model"], "family": "deepseek"}}}),
            ("I3 для агента", {"independenceClaim": "I3"}),
            ("права на запись", {"permissions": {"mode": "read-write", "allowedTools": ["write"]}}),
        ]:
            bad = dict(good)
            bad.update(change)
            if not validate_record(bad, root):
                failures.append("не отклонено: %s" % label)
        bad = dict(good)
        bad["criteria"] = dict(good["criteria"], sha256="0" * 64)
        if not validate_record(bad, root):
            failures.append("не отклонён изменённый критерий")
        bad = dict(good)
        bad["criteria"] = dict(good["criteria"], frozenAt="2026-12-22T01:45:00+03:00")
        if not validate_record(bad, root):
            failures.append("не отклонено замораживание критериев после старта")
        bad = dict(good)
        bad["artifacts"] = [{"path": "../outside.txt", "sha256": "0" * 64}]
        if not validate_record(bad, root):
            failures.append("не отклонён путь за пределами корня")
    for line in failures:
        print("ПРОВАЛ: %s" % line)
    if failures:
        print("ИТОГ: 1 — самопроверка записей ролей не пройдена")
        return 1
    print("ИТОГ: 0 — самопроверка записей ролей пройдена")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Проверка записей о назначении ролей")
    parser.add_argument("cmd", nargs="?", choices=["check"])
    parser.add_argument("path", nargs="?")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args(argv)
    if args.self_test:
        return _selftest()
    if args.cmd != "check" or not args.path:
        parser.print_help()
        return 2
    target = Path(args.path)
    if not target.is_absolute():
        target = (ROOT / target).resolve()
    if target.is_dir():
        count, problems = scan_dir(ROOT, target)
        label = str(target)
    elif target.is_file():
        count = 1
        try:
            data = json.loads(target.read_text(encoding="utf-8-sig").replace("\ufeff", ""))
            problems = validate_record(data, ROOT)
        except Exception as error:
            problems = ["не читается: %s" % error]
        label = str(target)
    else:
        print("ОШИБКА: нет файла или каталога: %s" % target)
        return 2
    for line in problems:
        print("НАРУШЕНИЕ: %s" % line)
    if problems:
        print("ИТОГ: 1 — записей проверено: %d, нарушений: %d" % (count, len(problems)))
        return 1
    print("ИТОГ: 0 — записей о назначении ролей проверено: %d, нарушений нет" % count)
    return 0


if __name__ == "__main__":
    sys.exit(main())
