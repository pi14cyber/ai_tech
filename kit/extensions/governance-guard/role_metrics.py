#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Фактический счёт записей назначений для STD-005, без подгонки цели.

    python kit/extensions/governance-guard/role_metrics.py --write

Пока нет замороженного списка существенных результатов, скрипт честно
выводит insufficient_data и не выдаёт число за представительный baseline.
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

ROOT = Path(__file__).resolve().parents[3]
TESTS = ROOT / "kit" / "checks" / "tests"
sys.path.insert(0, str(TESTS))
import role_assignments  # noqa: E402

ARTIFACTS = ROOT / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts"
ASSIGNMENTS = ARTIFACTS / "role-assignments"
SAMPLE = ARTIFACTS / "metrics" / "std-005-sample.json"
REPORT = ARTIFACTS / "metrics" / "standards-role-metrics.json"


def measure() -> dict:
    total = 0
    valid = 0
    by_risk = Counter()
    valid_by_risk = Counter()
    valid_claims = Counter()
    problems: list[str] = []
    valid_records: list[dict] = []
    if ASSIGNMENTS.is_dir():
        for path in sorted(ASSIGNMENTS.glob("*.json")):
            total += 1
            try:
                data = json.loads(path.read_text(encoding="utf-8-sig").replace("\ufeff", ""))
            except Exception as error:
                problems.append("%s: %s" % (path.name, error))
                continue
            found = role_assignments.validate_record(data, ROOT)
            risk = str(data.get("risk", "unknown"))
            by_risk[risk] += 1
            if found:
                problems.extend("%s: %s" % (path.name, x) for x in found)
            else:
                valid += 1
                valid_records.append(data)
                valid_by_risk[risk] += 1
                valid_claims[str(data.get("independenceClaim", "?"))] += 1
    sample_size = None
    sample_valid = False
    sample_items: list = []
    minimum = 20
    if SAMPLE.is_file():
        try:
            sample = json.loads(SAMPLE.read_text(encoding="utf-8-sig"))
            items = sample.get("tasks") if isinstance(sample, dict) else sample
            if isinstance(items, list) and items:
                sample_size = len(items)
                sample_items = items
                sample_valid = bool(sample.get("frozenAt")) if isinstance(sample, dict) else False
                minimum = int(sample.get("minimumTasks", 20)) if isinstance(sample, dict) else 20
        except Exception as error:
            problems.append("sample: %s" % error)
    coverage = None
    missing_ids: list[str] = []
    contract = role_assignments.load_contract_doc(ROOT)
    minimums = contract.get("risk_min_independence") or {}
    ranks = role_assignments.RANKS
    if sample_valid and sample_items:
        matched = 0
        for item in sample_items:
            if not isinstance(item, dict):
                continue
            task_id = item.get("taskId")
            risk = item.get("risk")
            required = item.get("requiredIndependence") or minimums.get(risk)
            if risk not in {"normal", "high"} or required not in ranks:
                problems.append("sample: недопустимая задача %r" % task_id)
                continue
            ok = any(
                a.get("taskId") == task_id and a.get("risk") == risk
                and ranks.get(str(a.get("independenceClaim")), 0) >= ranks[required]
                for a in valid_records)
            if ok:
                matched += 1
            else:
                missing_ids.append(str(task_id))
        coverage = round(matched / len(sample_items), 4) if sample_items else None
    if sample_valid and sample_size and sample_size >= minimum:
        status = "measured"
    elif sample_size and sample_valid and sample_size < minimum:
        status = "insufficient_sample"
    else:
        status = "insufficient_data"
    return {
        "standard": "STD-005",
        "measuredAt": datetime.now(timezone.utc).isoformat(),
        "status": status,
        "totalAssignments": total,
        "validAssignments": valid,
        "byRisk": dict(sorted(by_risk.items())),
        "validByRisk": dict(sorted(valid_by_risk.items())),
        "validClaims": dict(sorted(valid_claims.items())),
        "eligibleNormalOrHighValid": valid_by_risk.get("normal", 0) + valid_by_risk.get("high", 0),
        "representativeSampleSize": sample_size,
        "minimumTasks": minimum,
        "sampleFrozen": sample_valid,
        "sampleCoverage": coverage,
        "missingTaskIds": missing_ids,
        "problems": problems,
    }


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description="STD-005 role assignment metrics")
    p.add_argument("--write", action="store_true")
    args = p.parse_args(argv)
    result = measure()
    text = json.dumps(result, ensure_ascii=False, indent=2) + "\n"
    if args.write:
        REPORT.parent.mkdir(parents=True, exist_ok=True)
        REPORT.write_text(text, encoding="utf-8", newline="\n")
    print(text, end="")
    return 0 if result["status"] == "measured" else 3


if __name__ == "__main__":
    sys.exit(main())
