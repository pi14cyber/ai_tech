#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Реальный детерминированный baseline оператора: k запусков node --test.

Каждый тест — отдельная задача с версией по хэшу файлов. Исход ставит
детерминированный оракул (код возврата и TAP-статус node:test), а не модель.
Это регрессионный guardrail, НЕ оценка пользовательской продуктивности:
токены/стоимость нулевые, pass^k здесь проверяет воспроизводимость/отсутствие
флейков, а не вероятностную надёжность агента.

Записи идут только через eval_outcomes.append_records с валидацией схемы.
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve()
ROOT = HERE.parents[3]
sys.path.insert(0, str(HERE.parent))
import eval_outcomes as outcomes  # noqa: E402

OPERATOR = ROOT / "kit" / "operator"
TESTS = OPERATOR / "tests"
SUITES = ROOT / "hub" / ".state" / "metrics" / "task-suites"
TAP_LINE = re.compile(r"^(ok|not ok) (\d+) - (.+?)\s*$")
TAP_DURATION = re.compile(r"^\s+duration_ms:\s*([0-9.]+)\s*$")


def iso_now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat()


def tree_hash(root: Path, paths: list[Path]) -> str:
    digest = hashlib.sha256()
    for path in sorted(paths):
        if path.is_file() and "__pycache__" not in path.parts:
            digest.update(path.relative_to(root).as_posix().encode("utf-8") + b"\0")
            digest.update(path.read_bytes())
    return digest.hexdigest()


def parse_tap(text: str) -> list[dict]:
    results: list[dict] = []
    for line in text.splitlines():
        match = TAP_LINE.match(line)
        if match:
            status, _number, raw_name = match.groups()
            directive = ""
            name = raw_name
            if " # " in raw_name:
                name, directive = raw_name.rsplit(" # ", 1)
            results.append({"ok": status == "ok", "name": name.strip(), "directive": directive.strip().upper(), "duration_ms": 0.0})
            continue
        duration = TAP_DURATION.match(line)
        if duration and results:
            results[-1]["duration_ms"] = float(duration.group(1))
    names = [item["name"] for item in results]
    if len(names) != len(set(names)):
        raise RuntimeError("TAP содержит повторяющиеся имена тестов — task_id были бы неоднозначны")
    return results


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Запустить operator regression eval и записать реальные исходы.")
    parser.add_argument("--k", type=int, default=3)
    parser.add_argument("--batch", default="")
    parser.add_argument("--arm", default="current")
    parser.add_argument("--suite", default="operator-regression-unit")
    parser.add_argument("--outcomes", default=str(outcomes.DEFAULT_OUTCOMES))
    parser.add_argument("--report", default=str(outcomes.DEFAULT_REPORT))
    parser.add_argument("--markdown", default=str(outcomes.DEFAULT_REPORT.with_suffix(".md")))
    parser.add_argument("--min-tasks", type=int, default=20)
    parser.add_argument("--timeout", type=int, default=120)
    parser.add_argument("--skip-report", action="store_true")
    args = parser.parse_args(argv)
    if args.k < 1 or not (OPERATOR / "package.json").exists():
        print("ОШИБКА: k>=1 и наличие kit/operator обязательны", file=sys.stderr)
        return 1
    node = shutil.which("node")
    if not node:
        print("ОШИБКА: node не найден", file=sys.stderr)
        return 1
    test_files = sorted([*TESTS.glob("*.test.js"), *TESTS.glob("*.test.mjs")])
    if not test_files:
        print("ОШИБКА: нет tests/*.test.js или tests/*.test.mjs", file=sys.stderr)
        return 1
    operator_version = str(json.loads((OPERATOR / "package.json").read_text(encoding="utf-8")).get("version") or "0")
    task_version = tree_hash(OPERATOR, test_files)[:16]
    source_paths = [OPERATOR / "package.json", *test_files,
                    *(p for p in (OPERATOR / "lib").rglob("*") if p.is_file() and "__pycache__" not in p.parts)]
    config_hash = tree_hash(OPERATOR, source_paths)[:20]
    node_version = subprocess.run([node, "--version"], capture_output=True, text=True, timeout=15).stdout.strip() or "node"
    stamp = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    batch_id = args.batch.strip() or f"{args.suite}-{stamp}-{secrets.token_hex(3)}"
    env = {**os.environ, "NO_COLOR": "1", "FORCE_COLOR": "0"}
    command = [node, "--test", "--test-reporter=tap", *[str(path) for path in test_files]]
    run_outputs: list[tuple[str, str, list[dict], float]] = []
    for run_index in range(args.k):
        started = iso_now()
        tick = time.perf_counter()
        try:
            proc = subprocess.run(command, cwd=ROOT, env=env, capture_output=True, text=True,
                                  encoding="utf-8", errors="replace", timeout=args.timeout)
            stdout, stderr, code = proc.stdout, proc.stderr, proc.returncode
        except subprocess.TimeoutExpired as exc:
            stdout, stderr, code = str(exc.stdout or ""), str(exc.stderr or "timeout"), 124
        elapsed_ms = round((time.perf_counter() - tick) * 1000, 3)
        try:
            parsed = parse_tap(stdout)
        except RuntimeError as exc:
            print(f"ОШИБКА разбора TAP в запуске {run_index}: {exc}", file=sys.stderr)
            return 1
        if not parsed:
            print(f"ОШИБКА: запуск {run_index} не дал результатов TAP (код {code}): {stderr[-500:]}", file=sys.stderr)
            return 1
        run_outputs.append((started, iso_now(), parsed, elapsed_ms))
    all_names = sorted({item["name"] for _s, _e, parsed, _ms in run_outputs for item in parsed})
    task_ids = {"opreg-" + hashlib.sha256(name.encode("utf-8")).hexdigest()[:12]: name for name in all_names}
    if len(task_ids) != len(all_names):
        print("ОШИБКА: коллизия task_id", file=sys.stderr)
        return 1
    records: list[dict] = []
    for task_id, name in sorted(task_ids.items()):
        for run_index, (started, ended, parsed, elapsed_ms) in enumerate(run_outputs):
            found = next((item for item in parsed if item["name"] == name), None)
            if found is None:
                outcome, reason, error_class, latency, oracle_ok = "error", "", "missing_test_result", elapsed_ms, False
            elif found["ok"] and not found["directive"]:
                outcome, reason, error_class, latency, oracle_ok = "accepted", "node:test TAP PASS; no skip/todo", "", float(found["duration_ms"]), True
            else:
                outcome = "rejected"
                reason = f"node:test TAP {found['directive'] or 'FAIL'}"
                error_class = ""
                latency = float(found["duration_ms"])
            records.append({
                "schema": outcomes.SCHEMA, "batch_id": batch_id, "run_id": f"{batch_id}-{task_id}-r{run_index}",
                "task_id": task_id, "task_version": task_version, "suite": args.suite, "arm": args.arm,
                "run_index": run_index, "k": args.k, "harness_version": f"node-{node_version.lstrip('v')}",
                "operator_version": operator_version, "model": "deterministic-node-test", "provider": "local-process",
                "config_hash": config_hash, "session_id": f"local-eval:{batch_id}:r{run_index}",
                "started_at": started, "ended_at": ended, "latency_ms": max(0.0, round(latency, 3)),
                "outcome": outcome, "acceptance_reason": reason, "error_class": error_class,
                "oracle": "deterministic", "rubric_version": "", "judge_id": "", "blinded": False,
                "input_tokens": 0, "output_tokens": 0, "cache_tokens": 0, "total_tokens": 0,
                "cost_usd_estimate": 0.0, "human_interventions": 0, "user_corrections": 0,
                "repeat_requests": 0, "approvals": 0, "manual_restarts": 0,
                "unauthorized_actions": 0, "lost_work_events": 0, "lost_messages": 0,
                "false_status_count": 0, "false_accepts": 0,
            })
    path = Path(args.outcomes)
    ok, problems, count = outcomes.append_records(path, records)
    if not ok:
        print("ОТКАЗ записи: " + "; ".join(problems[:20]), file=sys.stderr)
        return 1
    SUITES.mkdir(parents=True, exist_ok=True)
    catalog = {
        "schema": "ai-tech-task-catalog-1", "generatedAt": iso_now(), "taskVersion": task_version,
        "suite": args.suite, "oracle": "node:test TAP: ok without SKIP/TODO", "tasks": [
            {"taskId": task_id, "name": name} for task_id, name in sorted(task_ids.items())
        ],
    }
    (SUITES / f"operator-regression-{task_version}.json").write_text(json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    accepted = sum(row["outcome"] == "accepted" for row in records)
    print(f"batch={batch_id}; tests={len(all_names)}; k={args.k}; records={count}; accepted={accepted}; rejected_or_error={count - accepted}")
    if args.skip_report:
        return 0
    return outcomes.main(["report", "--outcomes", str(path), "--out", args.report, "--markdown", args.markdown,
                          "--min-tasks", str(max(1, args.min_tasks))])


if __name__ == "__main__":
    raise SystemExit(main())
