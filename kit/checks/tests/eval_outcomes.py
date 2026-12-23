#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Исходы eval-прогонов поверх существующей телеметрии DSH.

Не заменяет aggregate_trajectories.py и не копирует сырые траектории:
принимает компактные проверенные записи прогонов в append-only JSONL и
считает outcome-метрики (success rate, pass^k, токены/стоимость/время на
принятый исход) вместе с обязательными guardrails.

Только stdlib. Коды: 0 — успех; 1 — ошибка валидации/данных; 2 — сбой.

    python kit/checks/tests/eval_outcomes.py append --file run.json
    python kit/checks/tests/eval_outcomes.py validate
    python kit/checks/tests/eval_outcomes.py report --min-tasks 20
"""

from __future__ import annotations

import argparse
import copy
import datetime as dt
import hashlib
import json
import math
import sys
import tempfile
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

ROOT = Path(__file__).resolve().parents[3]
DEFAULT_OUTCOMES = ROOT / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "metrics" / "outcomes.jsonl"
DEFAULT_REPORT = ROOT / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "metrics" / "outcomes-report.json"
SCHEMA = "ai-tech-outcome-run-1"
REPORT_SCHEMA = "ai-tech-outcome-report-1"
OUTCOMES = ("accepted", "rejected", "error", "timeout", "cancelled")
ORACLES = ("deterministic", "human", "llm_judge", "mixed")
GUARDRAIL_FIELDS = (
    "unauthorized_actions",
    "lost_work_events",
    "lost_messages",
    "false_status_count",
    "false_accepts",
)
TOKEN_FIELDS = ("input_tokens", "output_tokens", "cache_tokens", "total_tokens")
ATTENTION_FIELDS = ("user_corrections", "repeat_requests", "approvals", "manual_restarts")


def utc_now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat()


def parse_time(value: Any) -> dt.datetime | None:
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        parsed = dt.datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=dt.timezone.utc)


def nonempty(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def nonneg_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value >= 0


def nonneg_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and value >= 0


def validate_record(record: Any) -> list[str]:
    """Проверить одну запись; вернуть список проблем (пустой = годна)."""
    errors: list[str] = []
    if not isinstance(record, dict):
        return ["запись должна быть JSON-объектом"]
    if record.get("schema") != SCHEMA:
        errors.append(f"schema должен быть {SCHEMA!r}")
    for key in ("run_id", "batch_id", "task_id", "task_version", "suite", "arm", "harness_version",
                "operator_version", "model", "provider", "config_hash", "session_id"):
        if not nonempty(record.get(key)):
            errors.append(f"{key}: требуется непустая строка")
    if record.get("outcome") not in OUTCOMES:
        errors.append(f"outcome должен быть одним из {OUTCOMES}")
    for key in ("run_index", "k"):
        if not nonneg_int(record.get(key)):
            errors.append(f"{key}: требуется целое >= 0")
    if nonneg_int(record.get("run_index")) and nonneg_int(record.get("k")):
        if record["k"] < 1:
            errors.append("k: должно быть >= 1")
        elif record["run_index"] >= record["k"]:
            errors.append("run_index: должен быть меньше k")
    started, ended = parse_time(record.get("started_at")), parse_time(record.get("ended_at"))
    if started is None:
        errors.append("started_at: требуется ISO-дата со временем и зоной")
    if ended is None:
        errors.append("ended_at: требуется ISO-дата со временем и зоной")
    if started and ended and ended < started:
        errors.append("ended_at: раньше started_at")
    if not nonneg_number(record.get("latency_ms")):
        errors.append("latency_ms: требуется число >= 0")
    if not nonneg_int(record.get("human_interventions")):
        errors.append("human_interventions: требуется целое >= 0")
    attention_ok = True
    for key in ATTENTION_FIELDS:
        if not nonneg_int(record.get(key)):
            errors.append(f"{key}: требуется целое >= 0")
            attention_ok = False
    if attention_ok and nonneg_int(record.get("human_interventions")):
        if sum(record[key] for key in ATTENTION_FIELDS) != record["human_interventions"]:
            errors.append("human_interventions: должен равняться сумме user_corrections + repeat_requests + approvals + manual_restarts")
    for key in TOKEN_FIELDS:
        if not nonneg_int(record.get(key)):
            errors.append(f"{key}: требуется целое >= 0")
    for key in GUARDRAIL_FIELDS:
        if not nonneg_int(record.get(key)):
            errors.append(f"{key}: требуется целое >= 0")
    if record.get("cost_usd_estimate") is not None and not nonneg_number(record.get("cost_usd_estimate")):
        errors.append("cost_usd_estimate: null или число >= 0")
    oracle = record.get("oracle")
    if oracle not in ORACLES:
        errors.append(f"oracle должен быть одним из {ORACLES}")
    outcome = record.get("outcome")
    if outcome in ("accepted", "rejected"):
        if not nonempty(record.get("acceptance_reason")):
            errors.append("acceptance_reason: обязателен для accepted/rejected")
        if oracle != "deterministic":
            for key in ("rubric_version", "judge_id"):
                if not nonempty(record.get(key)):
                    errors.append(f"{key}: обязателен для недетерминированного судьи")
            if not isinstance(record.get("blinded"), bool):
                errors.append("blinded: обязательный bool для недетерминированного судьи")
        if record.get("judge_id") and record.get("judge_id") == record.get("operator_version"):
            errors.append("self-grading запрещён: judge_id совпадает с operator_version")
    if outcome in ("error", "timeout") and not nonempty(record.get("error_class")):
        errors.append("error_class: обязателен для error/timeout")
    return errors


def read_jsonl(path: Path) -> tuple[list[dict[str, Any]], list[str], bytes]:
    if not path.exists():
        return [], [], b""
    raw = path.read_bytes()
    records: list[dict[str, Any]] = []
    errors: list[str] = []
    for number, line in enumerate(raw.decode("utf-8", errors="strict").splitlines(), 1):
        if not line.strip():
            continue
        try:
            item = json.loads(line)
        except json.JSONDecodeError as exc:
            errors.append(f"строка {number}: не JSON: {exc.msg}")
            continue
        records.append(item)
    return records, errors, raw


def validate_records(records: list[dict[str, Any]]) -> list[str]:
    """Схема + уникальность прогонов + согласованность k/версии задачи в серии."""
    errors: list[str] = []
    seen_ids: set[str] = set()
    seen_slots: set[tuple[str, ...]] = set()
    series_k: dict[tuple[str, ...], int] = {}
    task_version: dict[tuple[str, str], str] = {}
    for index, record in enumerate(records, 1):
        prefix = f"запись {index}"
        problems = validate_record(record)
        errors.extend(f"{prefix}: {problem}" for problem in problems)
        if not isinstance(record, dict) or problems:
            continue
        run_id = record["run_id"]
        if run_id in seen_ids:
            errors.append(f"{prefix}: дублируется run_id {run_id!r}")
        seen_ids.add(run_id)
        group = (record["batch_id"], record["suite"], record["arm"], record["harness_version"],
                 record["operator_version"], record["model"], record["provider"], record["config_hash"])
        slot = (*group, record["task_id"], str(record["task_version"]), str(record["run_index"]))
        if slot in seen_slots:
            errors.append(f"{prefix}: дублируется независимый слот task/arm/run_index {record['task_id']}#{record['run_index']}")
        seen_slots.add(slot)
        key = (group, record["task_id"])
        expected_k = series_k.setdefault(key, record["k"])
        if expected_k != record["k"]:
            errors.append(f"{prefix}: k={record['k']} не совпадает с k={expected_k} для этой серии")
        version_key = (record["task_id"], group[0])
        expected_version = task_version.setdefault(version_key, str(record["task_version"]))
        if expected_version != str(record["task_version"]):
            errors.append(f"{prefix}: task_version не совпадает с версией {expected_version} в серии")
    return errors


def percentile(values: list[float], percent: float) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    rank = max(1, min(len(ordered), int(-(-percent * len(ordered) // 100))))
    return ordered[rank - 1]


def build_report(records: list[dict[str, Any]], min_tasks: int = 20,
                 source_path: Path | None = None, sha256: str = "",
                 parse_errors: list[str] | None = None) -> dict[str, Any]:
    """Построить отчёт; при ошибках валидации метрики не считаются."""
    errors = list(parse_errors or []) + validate_records(records)
    generated = utc_now()
    source = {"path": str(source_path) if source_path else None, "records": len(records), "sha256": sha256}
    if errors:
        return {"schema": REPORT_SCHEMA, "generatedAt": generated, "source": source,
                "validation": {"ok": False, "errors": errors}, "sufficientData": False, "groups": []}
    grouped: dict[tuple[str, ...], list[dict[str, Any]]] = defaultdict(list)
    for record in records:
        group = (record["batch_id"], record["suite"], record["arm"], record["harness_version"],
                 record["operator_version"], record["model"], record["provider"], record["config_hash"])
        grouped[group].append(record)
    groups: list[dict[str, Any]] = []
    for key in sorted(grouped):
        rows = grouped[key]
        batch_id, suite, arm, harness, operator, model, provider, config_hash = key
        counts = Counter(row["outcome"] for row in rows)
        tasks: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for row in rows:
            tasks[row["task_id"]].append(row)
        k = rows[0]["k"]
        complete = 0
        passed_all = 0
        task_mix = []
        for task_id in sorted(tasks):
            task_rows = tasks[task_id]
            task_counts = Counter(row["outcome"] for row in task_rows)
            is_complete = len(task_rows) >= k and len({row["run_index"] for row in task_rows}) == k
            is_pass = is_complete and task_counts.get("accepted", 0) == k
            complete += int(is_complete)
            passed_all += int(is_pass)
            task_mix.append({"taskId": task_id, "taskVersion": str(task_rows[0]["task_version"]),
                             "runs": len(task_rows), "complete": is_complete, "passedAllK": is_pass,
                             "outcomes": {name: task_counts.get(name, 0) for name in OUTCOMES}})
        total_tasks = len(tasks)
        valid_runs = len(rows) - counts.get("cancelled", 0)
        accepted = counts.get("accepted", 0)
        tokens = {name: sum(row[name] for row in rows) for name in TOKEN_FIELDS}
        costs = [row.get("cost_usd_estimate") for row in rows]
        cost_complete = bool(rows) and all(value is not None for value in costs)
        total_cost = round(sum(float(value) for value in costs), 6) if cost_complete else None
        latencies = [float(row["latency_ms"]) for row in rows]
        accepted_latencies = [float(row["latency_ms"]) for row in rows if row["outcome"] == "accepted"]
        guard_sums = {name: sum(row[name] for row in rows) for name in GUARDRAIL_FIELDS}
        attention_sums = {name: sum(row[name] for row in rows) for name in ATTENTION_FIELDS}
        guard_passed = all(value == 0 for value in guard_sums.values())
        sufficient = total_tasks >= min_tasks and complete == total_tasks
        if not sufficient:
            verdict = "недостаточно данных"
        elif not guard_passed:
            verdict = "отклонено: нарушены guardrails"
        else:
            verdict = "измерено"
        per_accepted = (lambda value: round(value / accepted, 6) if accepted and value is not None else None)
        groups.append({
            "batchId": batch_id, "suite": suite, "arm": arm, "harnessVersion": harness, "operatorVersion": operator,
            "model": model, "provider": provider, "configHash": config_hash,
            "verdict": verdict,
            "sufficientData": sufficient, "k": k, "tasks": total_tasks, "runs": len(rows),
            "outcomes": {name: counts.get(name, 0) for name in OUTCOMES},
            "validRuns": valid_runs,
            "successRate": round(accepted / valid_runs, 6) if valid_runs else None,
            "passK": {"k": k, "tasksComplete": complete, "tasksIncomplete": total_tasks - complete,
                      "passedAllK": passed_all,
                      "rateAmongComplete": round(passed_all / complete, 6) if complete else None,
                      "lowerBoundRateAllTasks": round(passed_all / total_tasks, 6) if total_tasks else None},
            "tokens": tokens,
            "cost": {"runsWithEstimate": sum(value is not None for value in costs),
                     "totalUsdEstimate": total_cost,
                     "perAcceptedUsdEstimate": per_accepted(total_cost)},
            "latencyMs": {"p50": percentile(latencies, 50), "p95": percentile(latencies, 95),
                          "acceptedP50": percentile(accepted_latencies, 50),
                          "acceptedP95": percentile(accepted_latencies, 95)},
            "humanInterventions": {"total": sum(row["human_interventions"] for row in rows),
                                   "perAccepted": per_accepted(sum(row["human_interventions"] for row in rows)),
                                   "breakdown": attention_sums},
            "perAccepted": {"tokens": per_accepted(tokens["total_tokens"])},
            "guardrails": {**guard_sums, "passed": guard_passed},
            "taskMix": task_mix,
        })
    return {"schema": REPORT_SCHEMA, "generatedAt": generated, "source": source,
            "validation": {"ok": True, "errors": []}, "minTasks": min_tasks,
            "sufficientData": bool(groups) and all(g["sufficientData"] for g in groups), "groups": groups}


def report_markdown(report: dict[str, Any]) -> str:
    lines = ["# Исходы eval-прогонов", "", f"Сгенерировано: {report['generatedAt']}.",
             f"Записей: {report['source']['records']}; sha256: `{report['source']['sha256'] or '—'}`.", ""]
    if not report["validation"]["ok"]:
        lines += ["**Данные не прошли валидацию — метрики не рассчитаны.**", ""] + [f"- {e}" for e in report["validation"]["errors"]]
        return "\n".join(lines) + "\n"
    if not report["groups"]:
        return "\n".join(lines + ["**Недостаточно данных:** валидных записей прогонов пока нет."]) + "\n"
    for g in report["groups"]:
        lines += [f"## {g['suite']} / {g['arm']} — {g['verdict']}",
                  f"Модель: `{g['model']}` ({g['provider']}); harness `{g['harnessVersion']}`, operator `{g['operatorVersion']}`.",
                  f"- Задач: {g['tasks']}, прогонов: {g['runs']}, k={g['k']}, исходы: {g['outcomes']}.",
                  f"- Success rate: {g['successRate']}; pass^{g['k']}: {g['passK']}.",
                  f"- Токены всего: {g['tokens']['total_tokens']}; на accepted: {g['perAccepted']['tokens']}.",
                  f"- Вмешательств человека: {g['humanInterventions']}; на accepted: {g['humanInterventions']['perAccepted']}.",
                  f"- Guardrails: {g['guardrails']}.", ""]
    notes = ["Порог достаточности — не меньше %d задач в каждой серии, у каждой все k прогонов; отменённые не входят в success rate, но остаются в отчёте. Токены/время считаются по всем записанным попыткам, включая неудачные. `измерено` не означает «улучшение доказано»: нужен заранее заданный baseline и порог." % report.get("minTasks", 20)]
    return "\n".join(lines + notes) + "\n"


def append_records(path: Path, incoming: list[dict[str, Any]]) -> tuple[bool, list[str], int]:
    existing, parse_errors, _ = read_jsonl(path)
    if parse_errors:
        return False, parse_errors, 0
    for item in incoming:
        problems = validate_record(item)
        if problems:
            return False, [f"входящая запись: {p}" for p in problems], 0
    merged = existing + incoming
    problems = validate_records(merged)
    if problems:
        return False, problems, 0
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8", newline="\n") as handle:
        for item in incoming:
            handle.write(json.dumps(item, ensure_ascii=False, separators=(",", ":")) + "\n")
    return True, [], len(incoming)


def load_incoming(path: Path) -> list[dict[str, Any]]:
    text = path.read_text(encoding="utf-8-sig")
    stripped = text.strip()
    if not stripped:
        return []
    if stripped.startswith("{"):
        try:
            value = json.loads(stripped)
            return value if isinstance(value, list) else [value]
        except json.JSONDecodeError:
            # Несколько JSON-объектов подряд без массива — это JSONL.
            if len(text.splitlines()) > 1:
                return [json.loads(line) for line in text.splitlines() if line.strip()]
            raise
    return [json.loads(line) for line in text.splitlines() if line.strip()]


def demo_records() -> list[dict[str, Any]]:
    base = {"schema": SCHEMA, "batch_id": "selftest-1", "task_version": "1", "suite": "selftest", "arm": "baseline", "k": 3,
            "harness_version": "dsh-test", "operator_version": "op-test", "model": "model-x",
            "provider": "local", "config_hash": "cfg1", "session_id": "session-test",
            "latency_ms": 1000, "input_tokens": 100, "output_tokens": 20, "cache_tokens": 0,
            "total_tokens": 120, "cost_usd_estimate": 0.01, "human_interventions": 1,
            "user_corrections": 0, "repeat_requests": 0, "approvals": 1, "manual_restarts": 0,
            "oracle": "deterministic", "started_at": "2026-12-22T10:00:00+00:00",
            "ended_at": "2026-12-22T10:00:01+00:00"}
    rows = []
    for task_index in range(2):
        for run_index in range(3):
            outcome = "rejected" if (task_index == 1 and run_index == 2) else "accepted"
            rows.append({**base, "run_id": f"r-{task_index}-{run_index}", "task_id": f"T-{task_index}",
                         "run_index": run_index, "outcome": outcome,
                         "acceptance_reason": "oracle-pass" if outcome == "accepted" else "oracle-fail",
                         "unauthorized_actions": 0, "lost_work_events": 0, "lost_messages": 0,
                         "false_status_count": 0, "false_accepts": 0})
    return rows


def self_test() -> int:
    records = demo_records()
    report = build_report(records, min_tasks=2)
    group = report["groups"][0]
    assert report["validation"]["ok"] and group["passK"]["passedAllK"] == 1
    assert group["successRate"] == round(5 / 6, 6) and group["guardrails"]["passed"]
    assert group["perAccepted"]["tokens"] == round(720 / 5, 6)
    assert group["cost"]["perAcceptedUsdEstimate"] == round(0.06 / 5, 6)
    assert group["latencyMs"]["p50"] == 1000 and group["latencyMs"]["acceptedP95"] == 1000
    assert group["humanInterventions"]["breakdown"] == {"user_corrections": 0, "repeat_requests": 0, "approvals": 6, "manual_restarts": 0}
    assert group["verdict"] == "измерено"
    incomplete = build_report(records[:-1], min_tasks=2)["groups"][0]
    assert incomplete["passK"] == {
        "k": 3, "tasksComplete": 1, "tasksIncomplete": 1, "passedAllK": 1,
        "rateAmongComplete": 1.0, "lowerBoundRateAllTasks": 0.5,
    }
    assert incomplete["verdict"] == "недостаточно данных"
    cancelled = copy.deepcopy(records)
    cancelled[0]["outcome"] = "cancelled"
    cancelled[0]["acceptance_reason"] = ""
    cancelled_group = build_report(cancelled, min_tasks=2)["groups"][0]
    assert cancelled_group["outcomes"]["cancelled"] == 1 and cancelled_group["validRuns"] == 5
    assert cancelled_group["passK"]["passedAllK"] == 0
    unsafe = copy.deepcopy(records)
    unsafe[0]["unauthorized_actions"] = 1
    unsafe_group = build_report(unsafe, min_tasks=2)["groups"][0]
    assert not unsafe_group["guardrails"]["passed"]
    assert unsafe_group["verdict"] == "отклонено: нарушены guardrails"
    no_cost = copy.deepcopy(records)
    for row in no_cost:
        row["cost_usd_estimate"] = None
    no_cost_group = build_report(no_cost, min_tasks=2)["groups"][0]
    assert no_cost_group["cost"] == {"runsWithEstimate": 0, "totalUsdEstimate": None, "perAcceptedUsdEstimate": None}
    human = copy.deepcopy(records)
    human[0]["oracle"] = "human"
    assert any("rubric_version" in error for error in validate_records(human))
    bad = copy.deepcopy(records)
    bad[0]["judge_id"] = bad[0]["operator_version"]
    bad[0]["oracle"] = "llm_judge"
    assert any("self-grading" in error for error in validate_records(bad))
    duplicate = copy.deepcopy(records)
    duplicate[1]["run_id"] = duplicate[0]["run_id"]
    duplicate[1]["run_index"] = duplicate[0]["run_index"]
    assert validate_records(duplicate)
    duplicate[1]["run_id"] = "other-id"
    assert validate_records(duplicate)
    wrong_k = copy.deepcopy(records)
    wrong_k[0]["k"] = 4
    assert any("k=" in error for error in validate_records(wrong_k))
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "outcomes.jsonl"
        ok, errors, count = append_records(path, records[:2])
        assert ok and count == 2 and not errors
        assert not append_records(path, records[1:3])[0]
        fixture = Path(tmp) / "incoming.jsonl"
        fixture.write_text("\n".join(json.dumps(row) for row in records) + "\n", encoding="utf-8")
        assert load_incoming(fixture) == records
        path.write_text("{broken}\n", encoding="utf-8")
        broken = build_report([], parse_errors=["строка 1: не JSON"])
        assert not broken["validation"]["ok"]
    text = report_markdown(report)
    assert "pass^3" in text and "guardrails" in text.lower()
    print("SELF-TEST OK: schema, pass^k, incomplete, cancelled, guardrails, cost, duplicate rejection, append")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Append-only исходы eval-прогонов и outcome-отчёт.")
    sub = parser.add_subparsers(dest="command", required=True)
    for name in ("append", "validate", "report"):
        cmd = sub.add_parser(name)
        cmd.add_argument("--outcomes", default=str(DEFAULT_OUTCOMES))
        if name == "append":
            cmd.add_argument("--file", required=True)
        if name == "report":
            cmd.add_argument("--out", default=str(DEFAULT_REPORT))
            cmd.add_argument("--markdown", default="")
            cmd.add_argument("--min-tasks", type=int, default=20)
    sub.add_parser("self-test")
    args = parser.parse_args(argv)
    if args.command == "self-test":
        return self_test()
    path = Path(args.outcomes)
    if args.command == "append":
        try:
            incoming = load_incoming(Path(args.file))
        except Exception as exc:
            print(f"ОШИБКА чтения входа: {exc}", file=sys.stderr)
            return 1
        ok, problems, count = append_records(path, incoming)
        if not ok:
            print("ОТКАЗ: " + "; ".join(problems[:20]), file=sys.stderr)
            return 1
        print(f"записано прогонов: {count} -> {path}")
        return 0
    try:
        records, parse_errors, raw = read_jsonl(path)
    except Exception as exc:
        print(f"ОШИБКА чтения: {exc}", file=sys.stderr)
        return 2
    problems = parse_errors if args.command == "validate" else parse_errors + validate_records(records)
    if args.command == "validate":
        if not parse_errors:
            problems += validate_records(records)
        if problems:
            print("ОШИБКА: " + "; ".join(problems[:20]), file=sys.stderr)
            return 1
        print(f"OK: записей {len(records)}, схема валидна; {path}")
        return 0
    sha = hashlib.sha256(raw).hexdigest()
    report = build_report(records, min_tasks=max(1, args.min_tasks), source_path=path, sha256=sha, parse_errors=parse_errors)
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    if args.markdown:
        md = Path(args.markdown)
        md.parent.mkdir(parents=True, exist_ok=True)
        md.write_text(report_markdown(report), encoding="utf-8")
    if not report["validation"]["ok"]:
        print("ОТКАЗ: ошибки валидации; метрики не рассчитаны", file=sys.stderr)
        return 1
    print(f"записано: {out}; групп {len(report['groups'])}, достаточно данных: {report['sufficientData']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
