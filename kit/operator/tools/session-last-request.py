#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Последнее реальное сообщение пользователя из журнала DSH (для повтора после сетевого сбоя)."""
from __future__ import annotations
import json
import sys
from pathlib import Path


def main() -> int:
    sid = str(sys.argv[1] if len(sys.argv) > 1 else "").strip()
    if not sid:
        return 2
    files = list((Path.home() / ".dsh" / "sessions").glob(f"*/{sid}/session.v4.jsonl.zstd"))
    if not files:
        return 1
    try:
        from compression import zstd
    except Exception:
        return 2
    last = None
    try:
        with zstd.open(max(files, key=lambda p: p.stat().st_mtime), "rt", encoding="utf-8") as stream:
            for line in stream:
                try:
                    event = json.loads(line)
                except Exception:
                    continue
                if event.get("type") != "user/message":
                    continue
                data = event.get("data") or {}
                if (data.get("source") or {}).get("kind") != "user":
                    continue
                content = data.get("content")
                if isinstance(content, list):
                    text = "\n".join(str(x.get("text") or "") for x in content if isinstance(x, dict) and x.get("type") == "text")
                else:
                    text = str(content or "")
                text = text.strip()
                if text:
                    last = {"text": text, "at": event.get("time")}
    except Exception:
        return 2
    if not last:
        return 1
    print(json.dumps(last, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
