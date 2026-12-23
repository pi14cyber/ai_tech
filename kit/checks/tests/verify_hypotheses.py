#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Проверка гипотез: YAML-реестр против канона целей objectives.json и реестра фактов.

Гипотеза — проверяемое утверждение (H-NNN) со ссылкой на цель O-NNN, статусом,
метрикой, сроком и ссылками на задачи/факты. Цели живут в `workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/objectives.json`
(модель ai_tech), факты — в `hub/knowledge/facts/facts.yaml`.

    python kit/checks/tests/verify_hypotheses.py [--корень <каталог>]

Коды: 0 — сходится; 1 — расхождения; 2 — сбой.
"""

from __future__ import annotations

import json
import pathlib
import re
import sys

HYP_STATUS = {"proposed", "testing", "confirmed", "refuted"}
TASK = re.compile(r"^w2a-\d{8}-\d{3}$")

try:
    sys.stdout.reconfigure(encoding="utf-8-sig", errors="replace")
except Exception:  # noqa: BLE001
    pass


def entries(path: pathlib.Path) -> list[dict]:
    items: list[dict] = []
    current: dict | None = None
    for line in path.read_text(encoding="utf-8-sig", errors="replace").splitlines():
        stripped = line.strip()
        if stripped.startswith("- id:"):
            current = {"id": stripped.split(":", 1)[1].strip().strip('"')}
            items.append(current)
            continue
        if current is None or not stripped or stripped.startswith("#"):
            continue
        if ":" in stripped:
            field, value = stripped.split(":", 1)
            field = field.strip()
            value = value.strip().strip('"')
            if field in ("statement", "status", "metric", "due", "goal_id",
                         "linked_tasks", "evidence_facts"):
                current[field] = value
    return items


def check(root: pathlib.Path) -> list[str]:
    problems: list[str] = []
    know = root / "hub" / "knowledge"
    hyp_file = know / "hypotheses" / "hypotheses.yaml"
    facts_file = know / "facts" / "facts.yaml"
    goals_file = root / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "strategy" / "objectives.json"
    if not hyp_file.exists():
        return ["нет hub/knowledge/hypotheses/hypotheses.yaml"]
    goal_ids: set[str] = set()
    if goals_file.exists():
        try:
            data = json.loads(goals_file.read_text(encoding="utf-8-sig", errors="replace"))
            goal_ids = {str(goal.get("id")) for goal in data.get("objectives", [])
                        if goal.get("id")}
        except ValueError as error:
            problems.append("objectives.json не разбирается: %s" % error)
    facts = set(re.findall(r"^\s*-\s*id:\s*(F-\d+)",
                           facts_file.read_text(encoding="utf-8-sig", errors="replace"), re.M)) \
        if facts_file.exists() else set()

    for hyp in entries(hyp_file):
        hid = hyp["id"]
        if hyp.get("status") not in HYP_STATUS:
            problems.append("%s: статус гипотезы %r вне набора %s"
                            % (hid, hyp.get("status"), sorted(HYP_STATUS)))
            continue
        if goal_ids and hyp.get("goal_id") not in goal_ids:
            problems.append("%s: goal_id %r нет в objectives.json" % (hid, hyp.get("goal_id")))
        if hyp["status"] == "testing" and not hyp.get("due"):
            problems.append("%s: у testing нет due" % hid)
        due = hyp.get("due", "")
        if due and not re.match(r"^\d{4}-\d{2}-\d{2}$", due):
            problems.append("%s: due %r не в формате ГГГГ-ММ-ДД" % (hid, due))
        for task in re.findall(r"w2a-\d{8}-\d{3}", hyp.get("linked_tasks", "")):
            if not TASK.match(task):
                problems.append("%s: task %r не в формате w2a-…" % (hid, task))
        for fact in re.findall(r"F-\d+", hyp.get("evidence_facts", "")):
            if fact not in facts:
                problems.append("%s: evidence_facts ссылается на отсутствующий %s"
                                % (hid, fact))
    return problems


def main() -> int:
    argv = sys.argv[1:]
    root = pathlib.Path(argv[argv.index("--корень") + 1]).resolve() \
        if "--корень" in argv else pathlib.Path(__file__).resolve().parent.parent.parent.parent
    try:
        problems = check(root)
    except Exception as error:  # noqa: BLE001
        print("ИТОГ: 2 — проверка гипотез упала: %s" % error)
        return 2
    for line in problems:
        print("НАРУШЕНИЕ: %s" % line)
    if problems:
        print("ИТОГ: 1 — гипотезы расходятся (%d)" % len(problems))
        return 1
    print("ИТОГ: 0 — гипотезы сходятся с целями и фактами")
    return 0


if __name__ == "__main__":
    sys.exit(main())
