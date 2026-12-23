#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Импакт ответов на реестры фактов и источников (парность с 77K).

Правило: каждый новый содержательный ответ обязан объявить вклад в реестры:
`**Импакт:** F-xxx, S-xxx` или `**Импакт:** нет — причина`. Ссылки F-xxx
сверяются с `hub/knowledge/facts/facts.yaml`, S-xxx — с `hub/collection/sources/sources.yaml`.

Ответы до CUTOFF не проверяются, чтобы не переписывать историю. Заготовки и
ответы «в очереди» пропускаются. Коды: 0 — сходится; 1 — расхождение; 2 — сбой.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve()
ROOT = HERE.parent.parent.parent.parent
FACTS = ROOT / "hub" / "knowledge" / "facts" / "facts.yaml"
SOURCES = ROOT / "hub" / "collection" / "sources" / "sources.yaml"
if str(HERE.parent) not in sys.path:
    sys.path.insert(0, str(HERE.parent))
import review_claims
CUTOFF = "2026-12-15"
IMPACT = re.compile(r"\*\*Импакт[^*]*:\*\*\s*(.+)")
DATE = re.compile(r"\*\*(?:Дата получения|Дата ответа|Дата):\*\*\s*(\d{2}\.\d{2}\.\d{4}|\d{4}-\d{2}-\d{2})")
STATUS = re.compile(r"\*\*Статус обработки:?\*\*\s*([^\n]*)")
FACT = re.compile(r"\bF-\d+\b")
SOURCE = re.compile(r"\bS-\d+\b")
NONE = ("нет", "без", "none", "no impact")

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


def iso_date(value: str) -> str:
    if re.match(r"\d{4}-\d{2}-\d{2}", value):
        return value
    day, month, year = value.split(".")
    return "%s-%s-%s" % (year, month, day)


def answer_files():
    for base in (ROOT / "inbox" / "answers", ROOT / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "cases", ROOT / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "responses"):
        if not base.is_dir():
            continue
        for path in base.rglob("*.answer.md"):
            yield path


def check() -> list[str]:
    problems: list[str] = []
    if not FACTS.exists() or not SOURCES.exists():
        return ["нет реестров facts.yaml/sources.yaml — импакт проверить не с чем"]
    fact_ids = set(re.findall(r"^\s*-\s*id:\s*(F-\d+)", FACTS.read_text(encoding="utf-8", errors="replace"), re.M))
    source_ids = set(re.findall(r"^\s*-\s*id:\s*(S-\d+)", SOURCES.read_text(encoding="utf-8", errors="replace"), re.M))
    for path in sorted(answer_files()):
        text = path.read_text(encoding="utf-8", errors="replace")
        rel = path.relative_to(ROOT).as_posix()
        if "Заготовка ответа" in text[:400] or "в очереди" in text[:600].lower():
            continue
        status_match = STATUS.search(text[:1200])
        status = status_match.group(1).strip().lower() if status_match else ""
        if status and any(word in status for word in ("в работе", "ждёт", "ожидает", "получен", "на проверке")):
            # Пока ответ в работе/на проверке, импакт ещё не может быть объявлен.
            # Проверяем его только у принятого или отклонённого ответа.
            continue
        rid = path.name[:-len(".answer.md")]
        manifest = review_claims.manifest_path(ROOT, rid)
        if review_claims.review_required(ROOT, rid) or manifest.exists():
            # Новый контракт: импакт сверяется не только с существованием ID,
            # но и с разбором всех утверждений и решений по ссылкам.
            review_problems, _ = review_claims.validate_review(
                ROOT, rid, answer=path, manifest=manifest)
            problems.extend("%s: %s" % (rel, item) for item in review_problems)
            continue
        dates = DATE.findall(text[:1500])
        if dates and iso_date(dates[0]) < CUTOFF:
            continue
        match = IMPACT.search(text)
        if not match:
            problems.append("%s: нет строки «**Импакт:** F-…/S-…» или «нет — причина»" % rel)
            continue
        impact = match.group(1).strip().lower()
        if any(impact.startswith(word) for word in NONE):
            continue
        bad_facts = [fid for fid in FACT.findall(match.group(1)) if fid not in fact_ids]
        bad_sources = [sid for sid in SOURCE.findall(match.group(1)) if sid not in source_ids]
        for fid in bad_facts:
            problems.append("%s: импакт ссылается на отсутствующий факт %s" % (rel, fid))
        for sid in bad_sources:
            problems.append("%s: импакт ссылается на отсутствующий источник %s" % (rel, sid))
        if not FACT.findall(match.group(1)) and not SOURCE.findall(match.group(1)):
            problems.append("%s: в импакте нет ни F-…, ни S-…" % rel)
    return problems


def main() -> int:
    try:
        problems = check()
    except Exception as error:
        print("ИТОГ: 2 — проверка импакта упала: %s" % error)
        return 2
    for line in problems:
        print("НАРУШЕНИЕ: %s" % line)
    if problems:
        print("ИТОГ: 1 — импакт ответов расходится (%d)" % len(problems))
        return 1
    print("ИТОГ: 0 — импакт ответов сходится с реестрами F/S")
    return 0


if __name__ == "__main__":
    sys.exit(main())
