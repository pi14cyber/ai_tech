#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Проверка записей о назначении ролей и доказательств независимости.

Контракт роли — kit/roles/contracts.json. Запись назначения лежит в
workspace/n0001_ai_tech/n0001_workspace/artifacts/role-assignments/<assignmentId>.json (личная зона, вне git).
Это v1-проверка декларации: она ловит логические противоречия (тот же
автор и оценщик, один контекст, неверно заявленный I2/I3, изменённый
артефакт), но не заменяет доверенный раннер и техническую изоляцию прав.

Команды:
    python kit/checks/tests/role_assignments.py check workspace/n0001_ai_tech/n0001_workspace/artifacts/role-assignments/A-001.json
    python kit/checks/tests/role_assignments.py check workspace/n0001_ai_tech/n0001_workspace/artifacts/role-assignments
    python kit/checks/tests/role_assignments.py --self-test
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

HERE = Path(__file__).resolve()
ROOT = HERE.parent.parent.parent.parent
CONTRACTS = ROOT / "kit" / "roles" / "contracts.json"
ASSIGNMENTS_REL = Path("workspace/n0001_ai_tech/n0001_workspace/artifacts") / "role-assignments"
HEX = re.compile(r"^[0-9a-f]{64}$")
ID_RE = re.compile(r"^A-[A-Za-z0-9._-]+$")
TOP_REQUIRED = ("schema", "assignmentId", "taskId", "roleId", "recordedAt",
                "recordedBy", "actor")
ALLOWED_TOP = set(TOP_REQUIRED) | {
    "startedAt", "author", "context", "criteria", "artifacts", "permissions",
    "independenceClaim", "risk", "output", "runner",
}
READ_ONLY_TOOLS = {"read", "grep", "glob", "list", "search", "view", "read_file", "ls"}
RANKS = {"I1": 1, "I2": 2, "I3": 3}


def sha_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def sha_file_bytes(payload: bytes) -> str:
    return hashlib.sha256(payload).hexdigest()


def load_contract_doc(root: Path = ROOT) -> dict:
    return json.loads((root / "kit" / "roles" / "contracts.json").read_text(encoding="utf-8"))


def load_contracts(root: Path = ROOT) -> list[dict]:
    return load_contract_doc(root).get("roles") or []


def _dt(value: object) -> datetime | None:
    """Только полная ISO-дата со временем и часовым поясом."""
    if not isinstance(value, str) or "T" not in value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None
    return parsed if parsed.tzinfo is not None and parsed.utcoffset() is not None else None


def _norm(value: object) -> str:
    return value.strip().casefold() if isinstance(value, str) else ""


def _nonempty_str(value: object) -> bool:
    return isinstance(value, str) and bool(value.strip())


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
    value = item.get(key)
    if not _nonempty_str(value):
        problems.append("%s: %s должен быть непустой строкой" % (where, key))
        return
    path = _inside(root, value)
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
    extra = sorted(set(data) - ALLOWED_TOP)
    if extra:
        problems.append("неизвестные поля записи: %s" % extra)
    if not isinstance(data.get("schema"), int) or isinstance(data.get("schema"), bool) or data.get("schema") != 1:
        problems.append("schema должен быть 1")
    aid = data.get("assignmentId")
    if not _nonempty_str(aid) or not ID_RE.fullmatch(aid):
        problems.append("assignmentId должен иметь вид A-<...>")
    if not _nonempty_str(data.get("taskId")):
        problems.append("taskId пуст")
    recorded_dt = _dt(data.get("recordedAt"))
    if recorded_dt is None:
        problems.append("recordedAt должен быть ISO-датой со временем и часовым поясом")
    elif recorded_dt > datetime.now(timezone.utc) + timedelta(minutes=5):
        problems.append("recordedAt лежит в будущем")
    recorded_by = data.get("recordedBy")
    if recorded_by not in {"manual", "runner"}:
        problems.append("recordedBy должен быть manual или runner")
    elif recorded_by == "runner":
        runner = data.get("runner") if isinstance(data.get("runner"), dict) else {}
        binding = runner.get("binding") if isinstance(runner.get("binding"), dict) else {}
        if runner.get("tool") != "role_runner.py":
            problems.append("runner: tool должен быть role_runner.py")
        canonical = json.dumps(binding, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
        if not HEX.fullmatch(str(runner.get("bindingSha256") or "")) or sha_file_bytes(canonical) != runner.get("bindingSha256"):
            problems.append("runner: bindingSha256 не совпадает с встроенной привязкой")
        actor_for_runner = data.get("actor") if isinstance(data.get("actor"), dict) else {}
        if binding.get("sessionId") != actor_for_runner.get("sessionId"):
            problems.append("runner: binding.sessionId не совпадает с actor.sessionId")
        if binding.get("mode") != "read-only":
            problems.append("runner: binding.mode должен быть read-only")
        permissions_for_runner = data.get("permissions") if isinstance(data.get("permissions"), dict) else {}
        allowed_permissions = permissions_for_runner.get("allowedTools")
        if not isinstance(binding.get("allowedTools"), list) or binding.get("allowedTools") != allowed_permissions:
            problems.append("runner: binding.allowedTools должен совпадать с permissions.allowedTools")
        expires_dt = _dt(binding.get("expiresAt"))
        if expires_dt is None:
            problems.append("runner: binding.expiresAt должен быть ISO-датой со временем и часовым поясом")
        elif recorded_dt is not None and expires_dt <= recorded_dt:
            problems.append("runner: привязка уже истекла на момент записи")
    contract_doc = load_contract_doc(root)
    role_ids = {str(r.get("id")) for r in (contract_doc.get("roles") or []) if isinstance(r, dict)}
    role_id = data.get("roleId")
    if not _nonempty_str(role_id) or role_id not in role_ids:
        problems.append("неизвестная роль %r" % role_id)

    actor = data.get("actor") if isinstance(data.get("actor"), dict) else {}
    if not actor:
        problems.append("actor должен быть объектом")
    kind = actor.get("kind")
    if not isinstance(kind, str) or kind not in {"agent", "human", "external"}:
        problems.append("actor.kind должен быть agent, human или external")
        kind = ""
    if not _nonempty_str(actor.get("sessionId")):
        problems.append("actor.sessionId пуст")
    if kind == "agent":
        model = actor.get("model") if isinstance(actor.get("model"), dict) else {}
        for key in ("provider", "id", "family"):
            if not _nonempty_str(model.get(key)):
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
    if not _nonempty_str(author.get("sessionId")):
        problems.append("evaluator: author.sessionId пуст")
    if not _nonempty_str(author_model.get("family")):
        problems.append("evaluator: author.model.family пуст")
    if author and _norm(author.get("sessionId")) == _norm(actor.get("sessionId")):
        problems.append("evaluator: author и evaluator — одна сессия")

    context = data.get("context") if isinstance(data.get("context"), dict) else {}
    if context.get("origin") != "fresh":
        problems.append("evaluator: context.origin должен быть fresh")
    if context.get("sharesHistoryWithAuthor") is not False:
        problems.append("evaluator: context.sharesHistoryWithAuthor должен быть false")
    started_dt = _dt(data.get("startedAt"))
    if started_dt is None:
        problems.append("evaluator: startedAt должен быть ISO-датой со временем и часовым поясом")
    if recorded_dt is not None and started_dt is not None and recorded_dt < started_dt:
        problems.append("evaluator: recordedAt раньше startedAt")

    criteria = data.get("criteria") if isinstance(data.get("criteria"), dict) else {}
    if not criteria:
        problems.append("evaluator: нужны замороженные criteria")
    else:
        _check_file_field(criteria, "path", root, problems, "criteria")
        frozen_dt = _dt(criteria.get("frozenAt"))
        if frozen_dt is None:
            problems.append("evaluator: criteria.frozenAt должен быть ISO-датой со временем и часовым поясом")
        elif started_dt is not None and not frozen_dt < started_dt:
            problems.append("evaluator: criteria должны быть заморожены строго до старта проверки")
    if not isinstance(artifacts, list) or not artifacts:
        problems.append("evaluator: нужен непустой artifacts[] проверяемого объекта")
    permissions = data.get("permissions") if isinstance(data.get("permissions"), dict) else {}
    if permissions.get("mode") != "read-only":
        problems.append("evaluator: permissions.mode должен быть read-only")
    allowed = permissions.get("allowedTools")
    if kind == "agent":
        if not isinstance(allowed, list) or not allowed or not all(isinstance(x, str) for x in allowed):
            problems.append("evaluator: для агента нужен явный непустой allowedTools[]")
        elif any(_norm(x) not in READ_ONLY_TOOLS for x in allowed):
            problems.append("evaluator: allowedTools содержит не read-only инструмент: %s" % sorted(
                {str(x) for x in allowed if _norm(x) not in READ_ONLY_TOOLS}))
    elif allowed is not None and (not isinstance(allowed, list) or any(_norm(x) not in READ_ONLY_TOOLS for x in allowed)):
        problems.append("evaluator: allowedTools содержит неизвестный/не read-only инструмент")

    claim = data.get("independenceClaim")
    if not isinstance(claim, str) or claim not in {"I1", "I2", "I3"}:
        problems.append("evaluator: independenceClaim должен быть I1, I2 или I3 (I0 не приёмка)")
        claim = ""
    if claim in {"I1", "I2"}:
        if kind != "agent":
            problems.append("evaluator: %s возможен только для agent; человек/внешний — это I3" % claim)
        if claim == "I2":
            actor_model = actor.get("model") if isinstance(actor.get("model"), dict) else {}
            if not _norm(actor_model.get("family")) or _norm(actor_model.get("family")) == _norm(author_model.get("family")):
                problems.append("evaluator: I2 требует другое семейство моделей, чем у автора")
    if claim == "I3" and kind not in {"human", "external"}:
        problems.append("evaluator: I3 требует human или external")
    risk = data.get("risk")
    minimum = (contract_doc.get("risk_min_independence") or {}).get(risk) if isinstance(risk, str) else None
    if not minimum:
        problems.append("evaluator: risk должен быть low, normal или high")
    elif claim in RANKS and RANKS[claim] < RANKS.get(minimum, 99):
        problems.append("evaluator: риск %s требует независимость не ниже %s; заявлено %s" % (
            risk, minimum, claim))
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
        try:
            found = validate_record(data, root)
        except Exception as error:
            found = ["проверка упала на некорректной записи: %s" % error]
        for item in found:
            problems.append("%s: %s" % (path, item))
    return count, problems


def _selftest() -> int:
    failures: list[str] = []
    with tempfile.TemporaryDirectory(prefix="role-assignment-") as tmp:
        root = Path(tmp)
        (root / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "task").mkdir(parents=True)
        (root / "kit" / "roles").mkdir(parents=True)
        (root / "kit" / "roles" / "contracts.json").write_text(
            CONTRACTS.read_text(encoding="utf-8"), encoding="utf-8")
        criteria = root / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "task" / "criteria.md"
        artifact = root / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "task" / "artifact.md"
        criteria.write_text("Критерии приёмки\n", encoding="utf-8")
        artifact.write_text("Результат\n", encoding="utf-8")
        good = {
            "schema": 1, "assignmentId": "A-001", "taskId": "T-001", "roleId": "evaluator",
            "recordedAt": "2026-12-22T02:00:00+03:00", "recordedBy": "manual",
            "startedAt": "2026-12-22T01:30:00+03:00",
            "actor": {"kind": "agent", "sessionId": "eval-session",
                      "model": {"provider": "p", "id": "m2", "family": "qwen"}},
            "context": {"origin": "fresh", "sharesHistoryWithAuthor": False},
            "author": {"sessionId": "author-session", "model": {"family": "deepseek"}},
            "criteria": {"path": "workspace/n0001_ai_tech/n0001_workspace/artifacts/task/criteria.md",
                         "sha256": sha_file(criteria), "frozenAt": "2026-12-22T01:00:00+03:00"},
            "artifacts": [{"path": "workspace/n0001_ai_tech/n0001_workspace/artifacts/task/artifact.md", "sha256": sha_file(artifact)}],
            "permissions": {"mode": "read-only", "allowedTools": ["read", "grep"]},
            "independenceClaim": "I2",
            "risk": "normal",
        }
        if validate_record(good, root):
            failures.append("валидная I2-запись отклонена: %s" % validate_record(good, root))
        good_i1 = dict(good)
        good_i1.update(risk="low", independenceClaim="I1",
                       actor={**good["actor"], "model": {**good["actor"]["model"], "family": "deepseek"}})
        if validate_record(good_i1, root):
            failures.append("валидная I1 для low-риска отклонена: %s" % validate_record(good_i1, root))
        good_i3 = dict(good, risk="high", independenceClaim="I3",
                       actor={"kind": "human", "sessionId": "owner-human"},
                       permissions={"mode": "read-only"})
        if validate_record(good_i3, root):
            failures.append("валидный I3 человека без allowedTools отклонён: %s" % validate_record(good_i3, root))
        for label, change in [
            ("I0", {"independenceClaim": "I0"}),
            ("та же сессия", {"actor": {**good["actor"], "sessionId": "author-session"}}),
            ("та же сессия с пробелом", {"author": {**good["author"], "sessionId": "eval-session "}}),
            ("тот же контекст", {"context": {"origin": "same", "sharesHistoryWithAuthor": True}}),
            ("I2 с тем же семейством", {"independenceClaim": "I2", "actor": {**good["actor"],
                                                                    "model": {**good["actor"]["model"], "family": "deepseek"}}}),
            ("I2 с другим регистром семейства", {"actor": {**good["actor"],
                                                          "model": {**good["actor"]["model"], "family": "DeepSeek "}}}),
            ("I3 для агента", {"independenceClaim": "I3"}),
            ("I2 для человека", {"actor": {"kind": "human", "sessionId": "human-session"}}),
            ("права на запись", {"permissions": {"mode": "read-write", "allowedTools": ["write"]}}),
            ("неизвестный инструмент", {"permissions": {"mode": "read-only", "allowedTools": ["terminal"]}}),
            ("звёздочка в инструментах", {"permissions": {"mode": "read-only", "allowedTools": ["*"]}}),
            ("нет allowedTools", {"permissions": {"mode": "read-only"}}),
            ("allowedTools строкой", {"permissions": {"mode": "read-only", "allowedTools": "write"}}),
            ("risk normal с I1", {"independenceClaim": "I1"}),
            ("risk high с I2", {"risk": "high"}),
            ("risk неизвестен", {"risk": "extreme"}),
            ("recordedBy runner", {"recordedBy": "runner"}),
            ("recordedAt раньше старта", {"recordedAt": "2026-12-22T01:00:00+03:00"}),
            ("frozenAt без времени", {"criteria": {**good["criteria"], "frozenAt": "2099-01-01"}}),
            ("frozenAt равен старту", {"criteria": {**good["criteria"], "frozenAt": good["startedAt"]}}),
            ("лишнее поле", {"unknown": True}),
            ("schema=true", {"schema": True}),
            ("taskId числом", {"taskId": 5}),
            ("sessionId списком", {"actor": {**good["actor"], "sessionId": ["author-session"]}}),
            ("family списком", {"actor": {**good["actor"],
                                          "model": {**good["actor"]["model"], "family": ["deepseek"]}}}),
            ("independenceClaim списком", {"independenceClaim": []}),
            ("risk списком", {"risk": []}),
            ("kind списком", {"actor": {**good["actor"], "kind": []}}),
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
