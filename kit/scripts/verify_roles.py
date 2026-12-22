#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Проверка профилей и машиночитаемых контрактов ролей.

Структура: kit/roles/<роль>/ROLE.md. Общие навыки — в kit/skills/, не
копируются в роли. Проверяются структура, обязательные разделы, ссылки из
ROLES.md, отсутствие копий общих SKILL.md, полномочия в contracts.json и
записи назначения ролей (если есть). Поведение роли (компетентность, soft
skills) этим не доказывается: нужна сценарная оценка.

Коды: 0 — профили в порядке; 1 — расхождения; 2 — сломанная декларация.
"""

import hashlib
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
ROLES_DIR = ROOT / "kit" / "roles"
ROLES_DOC = ROOT / "kit" / "ROLES.md"
SKILLS_DIR = ROOT / "kit" / "skills"
CONTRACTS = ROLES_DIR / "contracts.json"
ASSIGNMENTS = ROOT / "workspace" / "role-assignments"

EXPECTED = ["owner", "operator", "executor", "evaluator", "methodologist", "external-validator"]
REQUIRED = [
    "## Миссия и философия",
    "## Постоянный контекст",
    "## Hard skills",
    "## Soft skills",
    "## Права и запреты",
    "## Типичные ошибки",
    "## Метрики качества",
]
KINDS = {"human", "agent", "agent_or_human", "external"}
CONTRACT_FIELDS = {
    "id", "title", "kind", "optional", "question", "may", "forbids",
    "write_scope", "cannot_review_own", "requires_fresh_context_for_review",
}


def check_contracts(problems: list[str]) -> None:
    """Проверить машиночитаемые полномочия и запреты ролей."""
    if not CONTRACTS.is_file():
        problems.append("contracts.json: нет файла kit/roles/contracts.json")
        return
    try:
        doc = json.loads(CONTRACTS.read_text(encoding="utf-8"))
    except Exception as error:
        problems.append("contracts.json: не читается: %s" % error)
        return
    if doc.get("schema") != 1:
        problems.append("contracts.json: schema должен быть 1")
    independence = doc.get("independence")
    if not isinstance(independence, dict) or set(independence) != {"I0", "I1", "I2", "I3"}:
        problems.append("contracts.json: independence должен содержать I0–I3")
    else:
        for key in ("I0", "I1", "I2", "I3"):
            entry = independence.get(key)
            if not isinstance(entry, dict):
                problems.append("contracts.json: independence.%s не объект" % key)
            elif entry.get("acceptance_allowed") is not (key != "I0"):
                problems.append("contracts.json: independence.%s acceptance_allowed должны быть %s" % (
                    key, "false" if key == "I0" else "true"))
    roles = doc.get("roles")
    if not isinstance(roles, list):
        problems.append("contracts.json: roles должен быть списком")
        return
    seen: set[str] = set()
    for role in roles:
        if not isinstance(role, dict):
            problems.append("contracts.json: роль должна быть объектом")
            continue
        rid = str(role.get("id") or "")
        where = "contracts.json:%s" % (rid or "?")
        if set(role) != CONTRACT_FIELDS:
            missing = sorted(CONTRACT_FIELDS - set(role))
            extra = sorted(set(role) - CONTRACT_FIELDS)
            problems.append("%s: поля не совпадают; не хватает %s, лишние %s" % (
                where, missing or "—", extra or "—"))
        if rid in seen:
            problems.append("%s: дубль id" % where)
        seen.add(rid)
        if role.get("kind") not in KINDS:
            problems.append("%s: неизвестный kind" % where)
        if not isinstance(role.get("optional"), bool):
            problems.append("%s: optional должен быть bool" % where)
        if not isinstance(role.get("question"), str) or len(role["question"].strip()) < 10:
            problems.append("%s: пустой или слишком короткий question" % where)
        may = role.get("may")
        forbids = role.get("forbids")
        if not isinstance(may, list) or not all(isinstance(x, str) for x in may):
            problems.append("%s: may должен быть списком строк" % where)
            may = []
        if not isinstance(forbids, list) or not all(isinstance(x, str) for x in forbids):
            problems.append("%s: forbids должен быть списком строк" % where)
        if len(may) != len(set(may)):
            problems.append("%s: повтор в may" % where)
        if not role.get("write_scope"):
            problems.append("%s: пустой write_scope" % where)
        if not isinstance(role.get("cannot_review_own"), bool):
            problems.append("%s: cannot_review_own должен быть bool" % where)
        if not isinstance(role.get("requires_fresh_context_for_review"), bool):
            problems.append("%s: requires_fresh_context_for_review должен быть bool" % where)
        may_set = set(may)
        if rid != "owner":
            illegal = may_set & {"decide", "approve", "sign", "grant_access", "change_canon", "accept_result"}
            if illegal:
                problems.append("%s: не-владелец не может иметь %s" % (where, sorted(illegal)))
        else:
            if role.get("kind") != "human" or role.get("optional") is not False:
                problems.append("%s: владелец — обязательный человек" % where)
            missing = {"decide", "approve", "sign", "grant_access", "change_canon"} - may_set
            if missing:
                problems.append("%s: у владельца нет %s" % (where, sorted(missing)))
            if may_set & {"execute", "review", "audit", "test", "propose"}:
                problems.append("%s: владелец не исполняет и не оценивает как агент" % where)
        if rid == "operator":
            if role.get("optional") is not True:
                problems.append("%s: оператор необязателен" % where)
            if may_set & {"execute", "review", "audit", "test", "approve", "sign"}:
                problems.append("%s: оператор вышел за границы интерфейса" % where)
        if rid == "executor":
            if "execute" not in may_set or role.get("cannot_review_own") is not True:
                problems.append("%s: исполнитель исполняет и не проверяет себя независимо" % where)
            if may_set & {"review", "audit", "test", "report_verdict", "approve", "sign"}:
                problems.append("%s: исполнитель не может быть независимым оценщиком" % where)
        if rid == "evaluator":
            if not {"review", "audit", "test", "report_verdict"} <= may_set:
                problems.append("%s: у оценщика нет полного набора review/audit/test/report_verdict" % where)
            if role.get("cannot_review_own") is not True or role.get("requires_fresh_context_for_review") is not True:
                problems.append("%s: оценщик обязан быть не автором и в свежем контексте" % where)
            if may_set & {"execute", "approve", "sign"} or role.get("write_scope") != "evaluation_reports_only":
                problems.append("%s: оценщик не исполняет, не пишет в объект и не утверждает" % where)
        if rid == "methodologist":
            if not {"analyze", "propose", "research_external", "report_progress"} <= may_set:
                problems.append("%s: у методолога неполный набор функций" % where)
            if role.get("cannot_review_own") is not True or role.get("write_scope") != "inbox_proposals_only":
                problems.append("%s: методолог не оценивает свои предложения и пишет только в inbox" % where)
            if may_set & {"execute", "review", "audit", "test", "report_verdict", "approve", "sign"}:
                problems.append("%s: методолог вышел за границы read-only предложения" % where)
        if rid == "external-validator":
            if role.get("kind") != "external" or role.get("optional") is not True:
                problems.append("%s: внешний валидатор — внешний и необязательный" % where)
            if role.get("write_scope") != "inbox_answers_only":
                problems.append("%s: внешний валидатор пишет только в ответ инбокса" % where)
            if may_set & {"execute", "review", "audit", "test", "propose", "approve", "sign"}:
                problems.append("%s: внешний валидатор вышел за границы сбора источников" % where)
        role_md = ROLES_DIR / rid / "ROLE.md" if rid else None
        if role_md and role_md.is_file():
            first = next((line.lstrip("# ").strip() for line in role_md.read_text(encoding="utf-8").splitlines()
                          if line.startswith("# ")), "")
            if first != role.get("title"):
                problems.append("%s: title не совпадает с H1 ROLE.md (%r != %r)" % (where, role.get("title"), first))
    if seen != set(EXPECTED):
        problems.append("contracts.json: состав ролей не совпадает с EXPECTED: %s" % sorted(seen ^ set(EXPECTED)))


def digest(text: str) -> str:
    return hashlib.sha256(text.strip().encode("utf-8")).hexdigest()


def main() -> int:
    if not ROLES_DIR.is_dir() or not ROLES_DOC.is_file():
        print("ИТОГ: 2 — нет kit/roles или kit/ROLES.md")
        return 2
    problems = []
    role_doc = ROLES_DOC.read_text(encoding="utf-8")
    global_skills = {}
    for skill in SKILLS_DIR.glob("*/SKILL.md"):
        global_skills[digest(skill.read_text(encoding="utf-8"))] = skill.parent.name

    actual = sorted(p.name for p in ROLES_DIR.iterdir() if p.is_dir())
    for extra in sorted(set(actual) - set(EXPECTED)):
        problems.append("неизвестная директория роли: %s" % extra)
    for role in EXPECTED:
        folder = ROLES_DIR / role
        path = folder / "ROLE.md"
        if not path.is_file():
            problems.append("%s: нет ROLE.md" % role)
            continue
        text = path.read_text(encoding="utf-8")
        if len(text) > 20000:
            problems.append("%s: ROLE.md %d символов, предел 20000" % (role, len(text)))
        for index, heading in enumerate(REQUIRED):
            start = text.find(heading)
            if start < 0:
                problems.append("%s: нет раздела %s" % (role, heading))
                continue
            end = text.find("\n## ", start + len(heading))
            body = text[start + len(heading):end if end >= 0 else len(text)].strip()
            if len(body) < 40:
                problems.append("%s: раздел %s слишком короткий" % (role, heading))
        if ("kit/roles/%s/ROLE.md" % role) not in role_doc:
            problems.append("%s: нет ссылки на профиль из kit/ROLES.md" % role)
        for skill_file in folder.rglob("SKILL.md"):
            d = digest(skill_file.read_text(encoding="utf-8"))
            if d in global_skills:
                problems.append("%s: копия общего навыка %s запрещена" % (role, global_skills[d]))

    check_contracts(problems)
    assignment_count = 0
    if ASSIGNMENTS.is_dir():
        script_dir = str(Path(__file__).resolve().parent)
        if script_dir not in sys.path:
            sys.path.insert(0, script_dir)
        import role_assignments
        assignment_count, assignment_problems = role_assignments.scan_dir(ROOT, ASSIGNMENTS)
        problems.extend("назначение роли: %s" % item for item in assignment_problems)

    print("профилей ролей: %d; обязательных разделов: %d; ролевых контрактов: %d; назначений проверено: %d" % (
        len(actual), len(REQUIRED), len(EXPECTED), assignment_count))
    for line in problems:
        print("РОЛЬ: %s" % line)
    if problems:
        print("\nИТОГ: 1 — профили ролей расходятся (%d)" % len(problems))
        return 1
    print("\nИТОГ: 0 — структура профилей ролей и ссылки сходятся")
    return 0


if __name__ == "__main__":
    sys.exit(main())
