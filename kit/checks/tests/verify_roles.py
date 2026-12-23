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
import copy
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent.parent
ROLES_DIR = ROOT / "kit" / "roles"
ROLES_DOC = ROOT / "kit" / "ROLES.md"
SKILLS_DIR = ROOT / "kit" / "skills"
CONTRACTS = ROLES_DIR / "contracts.json"
ASSIGNMENTS = ROOT / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "role-assignments"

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
CONTRACT_TOP_FIELDS = {"schema", "description", "independence", "risk_min_independence", "roles"}
EXPECTED_ROLE_CONTRACTS = {
    "owner": ("human", False,
              {"decide", "approve", "sign", "grant_access", "change_canon", "accept_result"},
              {"delegate_signature", "impersonate_agent"},
              "owner_decisions", False, False),
    "operator": ("agent_or_human", True,
                 {"clarify", "route", "report_status", "request_approval"},
                 {"execute", "review", "audit", "test", "approve", "sign", "change_canon"},
                 "operator_state_only", False, False),
    "executor": ("agent", False, {"execute", "self_check"},
                 {"approve", "sign", "change_canon", "report_verdict", "research_external"},
                 "working_zones", True, False),
    "evaluator": ("agent_or_human", True,
                  {"review", "audit", "test", "request_revision", "report_verdict"},
                  {"execute", "approve", "sign", "change_canon", "change_criteria_after_freeze"},
                  "evaluation_reports_only", True, True),
    "methodologist": ("agent_or_human", True,
                      {"analyze", "propose", "research_external", "report_progress"},
                      {"execute", "approve", "sign", "change_canon", "review_own_proposal", "delete"},
                      "inbox_proposals_only", True, False),
    "external-validator": ("external", True,
                           {"research_external", "answer_with_sources"},
                           {"execute", "review", "audit", "test", "propose", "approve", "sign", "change_canon"},
                           "inbox_answers_only", False, False),
}
EXPECTED_RISK = {"low": "I1", "normal": "I2", "high": "I3"}


def check_contracts(problems: list[str], document: dict | None = None) -> None:
    """Проверить машиночитаемые полномочия и запреты ролей."""
    if document is None:
        if not CONTRACTS.is_file():
            problems.append("contracts.json: нет файла kit/roles/contracts.json")
            return
        try:
            document = json.loads(CONTRACTS.read_text(encoding="utf-8"))
        except Exception as error:
            problems.append("contracts.json: не читается: %s" % error)
            return
    doc = document
    if not isinstance(doc, dict):
        problems.append("contracts.json: корень должен быть объектом")
        return
    if set(doc) != CONTRACT_TOP_FIELDS:
        problems.append("contracts.json: поля верхнего уровня не совпадают: не хватает %s, лишние %s" % (
            sorted(CONTRACT_TOP_FIELDS - set(doc)) or "—", sorted(set(doc) - CONTRACT_TOP_FIELDS) or "—"))
    if not isinstance(doc.get("description"), str) or len(doc["description"].strip()) < 20:
        problems.append("contracts.json: описание пустое или слишком короткое")
    if (not isinstance(doc.get("schema"), int) or isinstance(doc.get("schema"), bool)
            or doc.get("schema") != 1):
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
            elif set(entry) != {"label", "acceptance_allowed", "meaning"}:
                problems.append("contracts.json: independence.%s имеет неверный набор полей" % key)
            elif not str(entry.get("label") or "").strip() or not str(entry.get("meaning") or "").strip():
                problems.append("contracts.json: independence.%s без label/meaning" % key)
    if doc.get("risk_min_independence") != EXPECTED_RISK:
        problems.append("contracts.json: risk_min_independence должен быть %s" % EXPECTED_RISK)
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
        if rid not in EXPECTED_ROLE_CONTRACTS:
            problems.append("%s: роль не входит в утверждённый набор" % where)
            continue
        exp_kind, exp_optional, exp_may, exp_forbids, exp_write, exp_no_self, exp_fresh = EXPECTED_ROLE_CONTRACTS[rid]
        if role.get("kind") != exp_kind:
            problems.append("%s: kind должен быть %r" % (where, exp_kind))
        if role.get("optional") is not exp_optional:
            problems.append("%s: optional должен быть %r" % (where, exp_optional))
        if not isinstance(role.get("question"), str) or len(role["question"].strip()) < 10:
            problems.append("%s: пустой или слишком короткий question" % where)
        may = role.get("may")
        forbids = role.get("forbids")
        if not isinstance(may, list) or not all(isinstance(x, str) for x in may):
            problems.append("%s: may должен быть списком строк" % where)
            may = []
        if not isinstance(forbids, list) or not all(isinstance(x, str) for x in forbids):
            problems.append("%s: forbids должен быть списком строк" % where)
            forbids = []
        if len(may) != len(set(may)):
            problems.append("%s: повтор в may" % where)
        if len(forbids) != len(set(forbids)):
            problems.append("%s: повтор в forbids" % where)
        may_set = set(may)
        forbids_set = set(forbids)
        if may_set != exp_may:
            problems.append("%s: may не совпадает с утверждённым набором; лишние %s, не хватает %s" % (
                where, sorted(may_set - exp_may) or "—", sorted(exp_may - may_set) or "—"))
        if forbids_set != exp_forbids:
            problems.append("%s: forbids не совпадает с утверждённым набором; лишние %s, не хватает %s" % (
                where, sorted(forbids_set - exp_forbids) or "—", sorted(exp_forbids - forbids_set) or "—"))
        if may_set & forbids_set:
            problems.append("%s: одно действие одновременно в may и forbids: %s" % (where, sorted(may_set & forbids_set)))
        if role.get("write_scope") != exp_write:
            problems.append("%s: write_scope должен быть %r" % (where, exp_write))
        if role.get("cannot_review_own") is not exp_no_self:
            problems.append("%s: cannot_review_own должен быть %r" % (where, exp_no_self))
        if role.get("requires_fresh_context_for_review") is not exp_fresh:
            problems.append("%s: requires_fresh_context_for_review должен быть %r" % (where, exp_fresh))
        role_md = ROLES_DIR / rid / "ROLE.md" if rid else None
        if role_md and role_md.is_file():
            first = next((line.lstrip("# ").strip() for line in role_md.read_text(encoding="utf-8").splitlines()
                          if line.startswith("# ")), "")
            if first != role.get("title"):
                problems.append("%s: title не совпадает с H1 ROLE.md (%r != %r)" % (where, role.get("title"), first))
    if seen != set(EXPECTED):
        problems.append("contracts.json: состав ролей не совпадает с EXPECTED: %s" % sorted(seen ^ set(EXPECTED)))


def _selftest_contracts() -> int:
    """Проверить, что опасные мутации контракта действительно отклоняются."""
    failures: list[str] = []
    base = json.loads(CONTRACTS.read_text(encoding="utf-8"))

    def roles(doc: dict) -> dict[str, dict]:
        return {r["id"]: r for r in doc["roles"]}

    mutations = [
        ("пустой forbids оценщика", lambda d: roles(d)["evaluator"].update(forbids=[])),
        ("review одновременно в may и forbids", lambda d: roles(d)["evaluator"]["forbids"].append("review")),
        ("удалён запрет research_external у исполнителя", lambda d: roles(d)["executor"]["forbids"].remove("research_external")),
        ("оператор получил approve", lambda d: roles(d)["operator"]["may"].append("approve")),
        ("оператор получил выдуманное действие", lambda d: roles(d)["operator"]["may"].append("modify_everything")),
        ("исполнитель получил write_scope владельца", lambda d: roles(d)["executor"].update(write_scope="owner_decisions")),
        ("исполнитель стал человеком", lambda d: roles(d)["executor"].update(kind="human")),
        ("внешний валидатор без may", lambda d: roles(d)["external-validator"].update(may=[])),
        ("неизвестное поле роли", lambda d: roles(d)["evaluator"].update(extra=True)),
        ("недопустимый минимум риска", lambda d: d["risk_min_independence"].update(normal="I1")),
    ]
    for name, mutate in mutations:
        doc = copy.deepcopy(base)
        try:
            mutate(doc)
        except (KeyError, ValueError) as error:
            failures.append("%s: мутация не применилась: %s" % (name, error))
            continue
        problems: list[str] = []
        check_contracts(problems, doc)
        if not problems:
            failures.append("%s: не отклонено" % name)
    for line in failures:
        print("ПРОВАЛ: %s" % line)
    if failures:
        print("ИТОГ: 1 — самопроверка контрактов ролей не пройдена")
        return 1
    print("ИТОГ: 0 — самопроверка контрактов ролей пройдена")
    return 0


def digest(text: str) -> str:
    return hashlib.sha256(text.strip().encode("utf-8")).hexdigest()


def main() -> int:
    if "--self-test" in sys.argv[1:]:
        return _selftest_contracts()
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
