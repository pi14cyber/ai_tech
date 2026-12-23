#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Проверка реестра фактов и источников — главного итогового артефакта.

Проверяет: уникальность F-ID и S-ID, каждое поле факта, ссылку факта на
существующий источник, существование локального файла источника, словарь
уровней/статусов, отсутствие дублей утверждений. Если реестров нет — код 1.

Коды: 0 — сходится; 1 — расхождение; 2 — сбой. Только stdlib.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve()
ROOT = HERE.parent.parent.parent.parent
KNOWLEDGE = ROOT / "hub" / "knowledge"
FACTS = KNOWLEDGE / "facts" / "facts.yaml"
SOURCES = ROOT / "hub" / "collection" / "sources" / "sources.yaml"
LEVELS = {"база", "внешнее", "рынок", "допущение"}
FACT_STATUSES = {"подтверждён", "частично", "открыт", "опровергнут"}
SOURCE_STATUSES = {"найдено", "напарсено", "разобрано", "проверено"}

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


def parse(path: Path) -> list[dict]:
    items: list[dict] = []
    current: dict | None = None
    allowed = {"claim", "source", "level", "status", "verified", "tags",
               "kind", "title", "url", "local", "author", "date", "license"}
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        stripped = line.strip()
        if stripped.startswith("- id:"):
            current = {"id": stripped.split(":", 1)[1].strip().strip('"')}
            items.append(current)
            continue
        if current is None or not stripped or stripped.startswith("#"):
            continue
        if ":" in stripped and not stripped.startswith("- "):
            field, value = stripped.split(":", 1)
            field = field.strip()
            value = value.strip().strip('"')
            if field in allowed:
                current[field] = value
    return items


def normalized(claim: str) -> str:
    return re.sub(r"\W+", " ", claim.lower()).strip()


def check() -> list[str]:
    problems: list[str] = []
    if not FACTS.exists():
        return ["нет реестра фактов: hub/knowledge/facts/facts.yaml"]
    if not SOURCES.exists():
        return ["нет реестра источников: hub/collection/sources/sources.yaml"]
    sources = parse(SOURCES)
    facts = parse(FACTS)
    source_ids: set[str] = set()
    for source in sources:
        sid = source.get("id", "")
        if not sid:
            problems.append("источник без ID")
        elif sid in source_ids:
            problems.append("%s: дубль ID источника" % sid)
        source_ids.add(sid)
        for field in ("kind", "title", "url", "status"):
            if not source.get(field):
                problems.append("%s: нет поля %s" % (sid, field))
        if source.get("status") and source["status"] not in SOURCE_STATUSES:
            problems.append("%s: неизвестный статус источника %r" % (sid, source["status"]))
        local = source.get("local", "")
        if local and not (ROOT / local).exists():
            problems.append("%s: локальный путь не существует: %s" % (sid, local))
    fact_ids: set[str] = set()
    claims: dict[str, str] = {}
    for fact in facts:
        fid = fact.get("id", "")
        if not fid:
            problems.append("факт без ID")
        elif fid in fact_ids:
            problems.append("%s: дубль ID факта" % fid)
        fact_ids.add(fid)
        for field in ("claim", "source", "level", "status", "verified"):
            if not fact.get(field):
                problems.append("%s: нет поля %s" % (fid, field))
        if fact.get("source") and fact["source"] not in source_ids:
            problems.append("%s: источник %s отсутствует в реестре источников" % (fid, fact["source"]))
        if fact.get("level") and fact["level"] not in LEVELS:
            problems.append("%s: неизвестный уровень %r" % (fid, fact["level"]))
        if fact.get("status") and fact["status"] not in FACT_STATUSES:
            problems.append("%s: неизвестный статус факта %r" % (fid, fact["status"]))
        claim = normalized(fact.get("claim", ""))
        if claim:
            if claim in claims:
                problems.append("%s: дубль утверждения с %s" % (fid, claims[claim]))
            claims[claim] = fid
    return problems


def main() -> int:
    try:
        problems = check()
    except Exception as error:
        print("ИТОГ: 2 — проверка фактов упала: %s" % error)
        return 2
    for line in problems:
        print("НАРУШЕНИЕ: %s" % line)
    if problems:
        print("ИТОГ: 1 — реестр фактов и источников расходится (%d)" % len(problems))
        return 1
    print("ИТОГ: 0 — реестр фактов и источников согласован")
    return 0


if __name__ == "__main__":
    sys.exit(main())
