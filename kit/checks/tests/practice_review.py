#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Короткий обзор практик перед задачей.

Ищет по `hub/knowledge/organization/practices/registry.json`, показывает кандидатов и
подсказывает, что проверить на применимость. Это не приказ применять всё:
агент обязан рассмотреть кандидатов и записать выбор или причину отказа.

    python kit/checks/tests/practice_review.py "агентная оценка и надёжность"
    python kit/checks/tests/practice_review.py "роли" --task T-001 --record
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

HERE = Path(__file__).resolve()
ROOT = HERE.parent.parent.parent.parent
REGISTRY = ROOT / "hub" / "knowledge" / "organization" / "practices" / "registry.json"
LOG = ROOT / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "metrics" / "practice-reviews.jsonl"
STOP = {"как", "что", "для", "без", "при", "или", "это", "надо", "нужно", "перед", "после", "агент", "агента"}


def load_practices() -> list[dict]:
    data = json.loads(REGISTRY.read_text(encoding="utf-8"))
    return [p for p in data.get("practices", []) if isinstance(p, dict)]


def words(text: str) -> set[str]:
    return {w for w in re.findall(r"[a-zа-яё0-9^-]{3,}", text.lower()) if w not in STOP}


def candidate_score(practice: dict, query: str) -> tuple[int, list[str]]:
    hay_parts = [practice.get("name", ""), practice.get("summary", ""),
                 practice.get("when_to_use", ""), practice.get("not_for", "")]
    hay_parts += practice.get("triggers", [])
    hay = " ".join(str(x) for x in hay_parts).lower()
    matched = []
    for token in words(query):
        if token in hay or (len(token) >= 5 and token[:5] in hay):
            matched.append(token)
    return len(matched), sorted(matched)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Короткий обзор практик перед задачей")
    parser.add_argument("query", nargs="+", help="тема или ключевые слова задачи")
    parser.add_argument("--limit", type=int, default=5)
    parser.add_argument("--task", default="", help="идентификатор задачи для журнала")
    parser.add_argument("--record", action="store_true", help="записать факт обзора в metrics/practice-reviews.jsonl")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)
    query = " ".join(args.query)
    scored = []
    for p in load_practices():
        n, matched = candidate_score(p, query)
        if n:
            scored.append((n, p.get("id", ""), matched, p))
    scored.sort(key=lambda x: (-x[0], x[1]))
    chosen = [x[3] for x in scored[:max(0, args.limit)]]
    if args.json:
        print(json.dumps({"query": query, "taskId": args.task,
                          "candidates": [{"id": p.get("id"), "name": p.get("name"),
                                          "status": p.get("status"), "summary": p.get("summary")}
                                         for p in chosen]}, ensure_ascii=False, indent=2))
    elif not chosen:
        print("ПРАКТИКИ: релевантных кандидатов не найдено.")
        print("Запиши в отчёт: «релевантных практик в реестре не найдено» и не выдумывай практику.")
    else:
        print("ПРАКТИКИ-КАНДИДАТЫ (рассмотреть до работы, не применять вслепую):")
        for p in chosen:
            print("\n%s [%s] — %s" % (p.get("id"), p.get("status"), p.get("name")))
            print("  суть: %s" % p.get("summary", ""))
            print("  когда: %s" % p.get("when_to_use", ""))
            print("  не для: %s" % p.get("not_for", ""))
        print("\nПо каждому кандидату прими решение: применимо (с причиной) / не применимо (с причиной).")
        print("В отчёте перечисли P-ID или «релевантных практик нет»; выбранное проверь в задаче.")
    if args.record:
        LOG.parent.mkdir(parents=True, exist_ok=True)
        entry = {"at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                 "taskId": args.task.strip(), "query": query,
                 "candidateIds": [p.get("id") for p in chosen],
                 "note": "обзор кандидатов; решение и применение фиксирует автор задачи"}
        with LOG.open("a", encoding="utf-8", newline="\n") as fh:
            fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
        print("записано в %s" % LOG.relative_to(ROOT).as_posix())
    return 0


if __name__ == "__main__":
    sys.exit(main())
