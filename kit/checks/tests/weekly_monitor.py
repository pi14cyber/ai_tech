#!/usr/bin/env python3
"""Дешёвый недельный монитор методолога: только локальные детерминированные сигналы.

Не вызывает LLM и не ходит в сеть. Пишет агрегат в workspace/n0001_ai_tech/n0001_workspace/artifacts/metrics/weekly-signal.json;
тексты сессий/заголовки не печатает. Сигнал — повод для решения владельца о LLM-разборе.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]

# Сигнал допустим, только если он указывает на возможную проблему в работе.
# Изменения репозитория и достаточный объём сессий — контекст и условие для
# анализа, а не повод запускать LLM. Кэш браузерного профиля — не мусор.
ANALYSIS_SIGNALS = {"high_tool_error_rate", "many_retries"}
DATA_QUALITY_SIGNALS = {"summary_parse_errors", "many_unknown_processes"}
HYGIENE_SIGNALS = {"temporary_files"}
CONTEXT_SIGNALS = {"recent_repo_changes", "enough_real_sessions"}
RUNTIME_CACHE_PARTS = {".git", "node_modules", ".hub-profile", ".cache", "__pycache__"}


def iso_now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat()


def parse_dt(value: str) -> dt.datetime:
    parsed = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=dt.timezone.utc)


def scan(metrics_dir: Path, now: dt.datetime, days: int, changed_files: list[str]) -> dict:
    summary_path = metrics_dir / "summary.json"
    summary = {}
    if summary_path.exists():
        try:
            summary = json.loads(summary_path.read_text(encoding="utf-8"))
        except Exception:
            summary = {}
    since_ms = (now - dt.timedelta(days=days)).timestamp() * 1000
    recent = []
    for row in summary.get("perSession", []):
        created = float(row.get("createdAt") or 0)
        span = float(row.get("spanMs") or 0)
        if created + span >= since_ms:
            recent.append(row)
    sessions_week = len(recent)
    signals: list[str] = []
    if int(summary.get("parseErrors") or 0) > 0:
        signals.append("summary_parse_errors")
    # Сигналы считаем только по сессиям, активным в окне, а не по всей истории.
    steps = sum(int(row.get("steps") or 0) for row in recent)
    errors = sum(int(row.get("toolErrors") or 0) for row in recent)
    retries = sum(int(row.get("retries") or 0) for row in recent)
    if steps and errors / steps > 0.05 and errors > 10:
        signals.append("high_tool_error_rate")
    if retries >= 10:
        signals.append("many_retries")
    unknown = sum(1 for row in summary.get("perSession", []) if row.get("process") == "unknown")
    if unknown > 2 and unknown / max(1, len(summary.get("perSession", []))) > 0.2:
        signals.append("many_unknown_processes")
    temp_files = []
    for pattern in ("*.tmp", "*.part", "*.bak"):
        temp_files.extend(metrics_dir.parent.rglob(pattern))
    temp_files = sorted({
        rel
        for p in temp_files
        if p.is_file()
        for rel in [p.relative_to(ROOT).as_posix() if p.is_relative_to(ROOT) else p.as_posix()]
        if not any(part in RUNTIME_CACHE_PARTS for part in Path(rel).parts)
    })
    if temp_files:
        signals.append("temporary_files")
    if changed_files:
        signals.append("recent_repo_changes")
    if sessions_week >= 5:
        signals.append("enough_real_sessions")
    review_reasons = [s for s in signals if s in ANALYSIS_SIGNALS]
    signal_groups = {
        "analysis": review_reasons,
        "data_quality": [s for s in signals if s in DATA_QUALITY_SIGNALS],
        "hygiene": [s for s in signals if s in HYGIENE_SIGNALS],
        "context": [s for s in signals if s in CONTEXT_SIGNALS],
    }
    return {
        "schema": "ai-tech-weekly-signal-1",
        "generatedAt": now.astimezone(dt.timezone.utc).isoformat(),
        "week_id": f"{now.isocalendar().year}-W{now.isocalendar().week:02d}",
        "window_days": days,
        "summary_generated_at": summary.get("generatedAt"),
        "signals": signals,
        "review_reasons": review_reasons,
        "signal_groups": signal_groups,
        "needs_llm_review": bool(review_reasons),
        "sessions_week": sessions_week,
        "unknown_processes": unknown,
        "changed_files_count": len(changed_files),
        "changed_files_sample": changed_files[:30],
        "temporary_files_sample": temp_files[:20],
        "note": "детерминированный сигнал; не заключение и не повод для трат без решения владельца",
    }


def changed_since(root: Path, days: int) -> list[str]:
    since = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=days)).isoformat()
    try:
        out = subprocess.check_output(
            ["git", "-C", str(root), "log", "--since=" + since, "--name-only", "--pretty=format:"],
            text=True, encoding="utf-8", errors="replace", stderr=subprocess.DEVNULL,
        )
        return sorted({line.strip() for line in out.splitlines() if line.strip()})
    except Exception:
        return []


def self_test() -> int:
    now = dt.datetime(2026, 12, 20, tzinfo=dt.timezone.utc)
    import tempfile
    with tempfile.TemporaryDirectory() as tmp:
        metrics = Path(tmp) / "metrics"
        metrics.mkdir()
        (metrics / "summary.json").write_text(json.dumps({
            "generatedAt": now.isoformat(), "parseErrors": 0,
            "totals": {"counts": {"steps": 100, "toolErrors": 0, "retries": 0}},
            "perSession": [{"createdAt": int(now.timestamp() * 1000), "spanMs": 1000, "process": "other",
                            "steps": 100, "toolErrors": 0, "retries": 0}],
        }), encoding="utf-8")
        quiet = scan(metrics, now, 7, [])
        if quiet["needs_llm_review"]:
            print("FAIL: quiet snapshot should be no-op")
            return 1
        noisy = scan(metrics, now, 7, ["kit/example.md"])
        if "recent_repo_changes" not in noisy["signals"]:
            print("FAIL: changed files signal missing")
            return 1
        if noisy["needs_llm_review"]:
            print("FAIL: repo changes are context, not an analysis trigger")
            return 1
        cache = Path(tmp) / ".hub-profile"
        cache.mkdir()
        (cache / "browser.tmp").write_text("cache", encoding="utf-8")
        if "temporary_files" in scan(metrics, now, 7, [])["signals"]:
            print("FAIL: browser profile cache must not trigger temporary_files")
            return 1
        work_tmp = Path(tmp) / "unfinished.tmp"
        work_tmp.write_text("work in progress", encoding="utf-8")
        if "temporary_files" not in scan(metrics, now, 7, [])["signals"]:
            print("FAIL: real temporary file was not detected")
            return 1
        work_tmp.unlink()
        (metrics / "summary.json").write_text(json.dumps({
            "generatedAt": now.isoformat(), "parseErrors": 0,
            "perSession": [{"createdAt": int(now.timestamp() * 1000), "spanMs": 1000,
                            "process": "other", "steps": 100, "toolErrors": 20, "retries": 0}],
        }), encoding="utf-8")
        hot = scan(metrics, now, 7, [])
        if "high_tool_error_rate" not in hot["signals"] or not hot["needs_llm_review"]:
            print("FAIL: high tool error rate must remain an analysis trigger")
            return 1
        (metrics / "summary.json").write_text(json.dumps({
            "generatedAt": now.isoformat(), "parseErrors": 0,
            "perSession": [{"createdAt": int(now.timestamp() * 1000), "spanMs": 1000,
                            "process": "other", "steps": 100, "toolErrors": 0, "retries": 10}],
        }), encoding="utf-8")
        retry_heavy = scan(metrics, now, 7, [])
        if "many_retries" not in retry_heavy["signals"] or not retry_heavy["needs_llm_review"]:
            print("FAIL: many retries must remain an analysis trigger")
            return 1
    print("weekly_monitor self-test OK")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--metrics-dir", default=str(ROOT / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "metrics"))
    parser.add_argument("--days", type=int, default=7)
    parser.add_argument("--now", default="")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args(argv)
    if args.self_test:
        return self_test()
    now = parse_dt(args.now) if args.now else dt.datetime.now(dt.timezone.utc)
    metrics_dir = Path(args.metrics_dir)
    snapshot = scan(metrics_dir, now, args.days, changed_since(ROOT, args.days))
    out = metrics_dir / "weekly-signal.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(snapshot, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    if not snapshot["needs_llm_review"]:
        print("weekly_monitor: no-op — кандидатов на анализ нет, LLM-разбор не нужен")
    else:
        print("weekly_monitor: сигналы — " + ", ".join(snapshot["signals"]))
    print("snapshot: " + str(out))
    return 0


if __name__ == "__main__":
    sys.exit(main())
