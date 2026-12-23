#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Read-only агрегатор траекторий DSH для методолога.

Читает session.v4.jsonl.zstd (не изменяет исходники) и пишет только
агрегаты в workspace/n0001_ai_tech/n0001_workspace/artifacts/metrics/summary.json. Тексты сообщений, tool/result,
заголовки сессий и промпты в выход не попадают.

Типизация процессов: workspace/n0001_ai_tech/n0001_workspace/artifacts/metrics/session-map.json, словарь
{"sessions": {"session-...": "тип"}}. Неизвестные получают unknown.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent.parent
USAGE_KEYS = ("inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "totalTokens")
METRIC_KEYS = (
    "turns", "steps", "assistantMessages", "userMessages", "toolCalls", "toolErrors",
    "retries", "approvalAsked", "approvalDecided", "compactions", "prunedTokens",
    "activeMs", "spanMs", "events",
)


def usage_zero() -> dict:
    return {key: 0 for key in USAGE_KEYS}


def add_usage(total: dict, usage: dict) -> None:
    if not isinstance(usage, dict):
        return
    for key, value in usage.items():
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            total[key] = total.get(key, 0) + value


def make_counts() -> dict:
    return {key: 0 for key in METRIC_KEYS}


def merge_counts(total: dict, item: dict) -> None:
    for key in METRIC_KEYS:
        total[key] = total.get(key, 0) + item.get(key, 0)


def parse_session(path: Path) -> dict:
    try:
        import compression.zstd as zstd
    except ImportError as exc:  # pragma: no cover
        raise RuntimeError("нужен Python 3.14 с compression.zstd") from exc

    record = {
        "sessionId": path.parent.name,
        "agentPreset": "",
        "delegationDepth": None,
        "createdAt": None,
        "events": 0,
        "badLines": 0,
        "parseError": "",
        "models": [],
        "usage": usage_zero(),
        "usageByModel": {},
        "turnEndReasons": {},
        "approvalOutcomes": {},
    }
    record.update(make_counts())
    first_time = None
    last_time = None
    model = "unknown"
    turn_starts: dict = {}
    per_model: dict[str, dict] = defaultdict(usage_zero)

    try:
        with zstd.open(path, "rb") as stream:
            for raw in stream:
                if not raw.strip():
                    continue
                try:
                    event = json.loads(raw)
                except Exception:
                    record["badLines"] += 1
                    continue
                if not isinstance(event, dict):
                    record["badLines"] += 1
                    continue
                record["events"] += 1
                typ = event.get("type", "")
                data = event.get("data") if isinstance(event.get("data"), dict) else {}
                timestamp = event.get("time")
                if isinstance(timestamp, (int, float)):
                    first_time = timestamp if first_time is None else min(first_time, timestamp)
                    last_time = timestamp if last_time is None else max(last_time, timestamp)

                if typ == "session":
                    record["sessionId"] = str(event.get("id") or record["sessionId"])
                    record["agentPreset"] = str(event.get("agentPreset") or "")
                    record["delegationDepth"] = event.get("delegationDepth")
                    record["createdAt"] = event.get("createdAt")
                elif typ == "request/context":
                    provider = str(data.get("provider") or "")
                    name = str(data.get("model") or "unknown")
                    model = ("%s/%s" % (provider, name)) if provider else name
                    if model not in record["models"]:
                        record["models"].append(model)
                elif typ == "assistant/message":
                    record["assistantMessages"] += 1
                    usage = data.get("usage")
                    if isinstance(usage, dict):
                        add_usage(record["usage"], usage)
                        add_usage(per_model[model], usage)
                elif typ == "user/message":
                    record["userMessages"] += 1
                elif typ == "step/start":
                    record["steps"] += 1
                elif typ == "turn/start":
                    record["turns"] += 1
                    turn_no = data.get("turn")
                    if isinstance(timestamp, (int, float)):
                        turn_starts[turn_no] = timestamp
                elif typ == "turn/end":
                    reason = data.get("reason")
                    kind = reason.get("kind") if isinstance(reason, dict) else str(reason)
                    kind = kind or "unknown"
                    record["turnEndReasons"][kind] = record["turnEndReasons"].get(kind, 0) + 1
                    turn_no = data.get("turn")
                    if isinstance(timestamp, (int, float)) and turn_no in turn_starts:
                        record["activeMs"] += max(0, int(timestamp - turn_starts.pop(turn_no)))
                elif typ == "tool/call":
                    record["toolCalls"] += 1
                elif typ == "tool/result":
                    message = data.get("message") if isinstance(data.get("message"), dict) else {}
                    if bool(data.get("isError")) or bool(message.get("isError")):
                        record["toolErrors"] += 1
                elif typ == "llm/retry":
                    record["retries"] += 1
                elif typ == "approval/asked":
                    record["approvalAsked"] += 1
                elif typ == "approval/decided":
                    record["approvalDecided"] += 1
                    outcome = str(data.get("outcome") or "unknown")
                    record["approvalOutcomes"][outcome] = record["approvalOutcomes"].get(outcome, 0) + 1
                elif typ == "compaction/start":
                    record["compactions"] += 1
                elif typ == "compaction/prune":
                    value = data.get("shadowedTokenCount")
                    if isinstance(value, (int, float)) and not isinstance(value, bool):
                        record["prunedTokens"] += value
    except Exception as exc:
        record["parseError"] = "%s: %s" % (type(exc).__name__, exc)

    if first_time is not None and last_time is not None:
        record["spanMs"] = int(last_time - first_time)
    record["usageByModel"] = {key: value for key, value in per_model.items()}
    record["models"] = sorted(record["models"]) or ["unknown"]
    return record


def summarize(records: list[dict], process_map: dict) -> dict:
    counts = make_counts()
    usage = usage_zero()
    by_model: dict[str, dict] = defaultdict(usage_zero)
    by_process: dict[str, dict] = {}
    for record in records:
        merge_counts(counts, record)
        add_usage(usage, record["usage"])
        for model, values in record["usageByModel"].items():
            add_usage(by_model[model], values)
        process = str(process_map.get(record["sessionId"], "unknown")) or "unknown"
        record["process"] = process
        bucket = by_process.setdefault(process, {"sessions": 0, "counts": make_counts(), "usage": usage_zero()})
        bucket["sessions"] += 1
        merge_counts(bucket["counts"], record)
        add_usage(bucket["usage"], record["usage"])
    return {
        "schema": "ai-tech-trajectories-1",
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "sessions": len(records),
        "parseErrors": sum(1 for r in records if r["parseError"] or r["badLines"]),
        "totals": {"sessions": len(records), "counts": counts, "usage": usage},
        "byProcess": by_process,
        "byModel": dict(by_model),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Read-only агрегатор траекторий DSH; пишет только агрегаты.")
    parser.add_argument("--dsh-home", default=os.environ.get("DSH_HOME", str(Path.home() / ".dsh")))
    parser.add_argument("--cwd", default=str(ROOT), help="рабочий корень сессий (по умолчанию ai_tech)")
    parser.add_argument("--all-cwds", action="store_true", help="не фильтровать по cwd")
    parser.add_argument("--metrics-dir", default=str(ROOT / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "metrics"))
    parser.add_argument("--limit", type=int, default=0, help="только N последних файлов (0 — все)")
    args = parser.parse_args(argv)
    try:
        import compression.zstd  # noqa: F401
    except ImportError:
        print("ИТОГ: 2 — нужен Python 3.14 с compression.zstd")
        return 2

    metrics_dir = Path(args.metrics_dir)
    sessions_root = Path(args.dsh_home) / "sessions"
    files = sorted(sessions_root.rglob("session.v4.jsonl.zstd"), key=lambda p: p.stat().st_mtime, reverse=True)
    if args.limit > 0:
        files = files[:args.limit]
    wanted_cwd = os.path.normcase(os.path.normpath(os.path.abspath(args.cwd)))
    records = []
    for path in files:
        record = parse_session(path)
        # cwd проверяем по событию session, не по имени закодированной папки.
        try:
            import compression.zstd as zstd
            with zstd.open(path, "rb") as stream:
                first = json.loads(next(stream))
            if first.get("type") == "session":
                cwd = str(first.get("cwd") or "")
                if not args.all_cwds and os.path.normcase(os.path.normpath(cwd)) != wanted_cwd:
                    continue
        except Exception:
            if not args.all_cwds:
                continue
        records.append(record)

    metrics_dir.mkdir(parents=True, exist_ok=True)
    map_path = metrics_dir / "session-map.json"
    existing = {}
    if map_path.exists():
        try:
            map_data = json.loads(map_path.read_text(encoding="utf-8"))
            existing = map_data.get("sessions", map_data) if isinstance(map_data, dict) else {}
        except Exception as exc:
            print("ИТОГ: 2 — не читается session-map.json: %s" % exc)
            return 2
    process_map = {}
    for record in records:
        process_map[record["sessionId"]] = str(existing.get(record["sessionId"], "unknown")) or "unknown"
    map_path.write_text(json.dumps({"sessions": process_map}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    summary = summarize(records, process_map)
    for record in records:
        # perSession — только технические агрегаты, без текстов и заголовков.
        record.pop("usageByModel", None)
        summary.setdefault("perSession", []).append(record)
    out_path = metrics_dir / "summary.json"
    out_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    u = summary["totals"]["usage"]
    print("sessions=%d events=%d input=%s output=%s cache_read=%s cache_write=%s total=%s"
          % (summary["sessions"], summary["totals"]["counts"]["events"], u.get("inputTokens", 0),
             u.get("outputTokens", 0), u.get("cacheReadTokens", 0), u.get("cacheWriteTokens", 0),
             u.get("totalTokens", 0)))
    print("byProcess:", ", ".join("%s=%d" % (k, v["sessions"]) for k, v in sorted(summary["byProcess"].items())))
    print("записано: %s" % out_path)
    return 0


if __name__ == "__main__":
    sys.exit(main())
