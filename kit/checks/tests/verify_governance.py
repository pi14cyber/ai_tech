#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Проверка трёх уровней управления: законы, стандарты качества, практики.

Проверяется связность и честность реестров, а не добродетели агента:
- законы в laws.json совпадают с ID в agent-laws.md, у механизмов есть пути;
- статус enforced невозможен без runtime/gate, неисполненные законы имеют gap;
- стандарты имеют определение измерения, источник, владельца и цель (active);
- практики имеют применимость, происхождение, дату обзора и статус зрелости.

Семантическую истинность и фактическое соблюдение законов скрипт не доказывает.

    python kit/checks/tests/verify_governance.py
    python kit/checks/tests/verify_governance.py --strict-laws
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import date
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

HERE = Path(__file__).resolve()
ROOT = HERE.parent.parent.parent.parent
LAWS = ROOT / "kit" / "rules" / "policies" / "laws.json"
LAW_TEXT = ROOT / "kit" / "rules" / "policies" / "agent-laws.md"
STANDARDS = ROOT / "kit" / "rules" / "policies" / "standards.json"
PRACTICES = ROOT / "hub" / "knowledge" / "organization" / "practices" / "registry.json"
PRINCIPLES = ROOT / "kit" / "rules" / "policies" / "principles.json"
PRINCIPLES_MD = ROOT / "kit" / "rules" / "policies" / "principles.md"
FACTS = ROOT / "hub" / "knowledge" / "facts" / "facts.yaml"
START = ROOT / "kit" / "START.md"


def read_json(path: Path, problems: list[str]):
    try:
        return json.loads(path.read_text(encoding="utf-8").replace("\ufeff", ""))
    except Exception as error:
        problems.append("%s: не читается: %s" % (path.relative_to(ROOT).as_posix(), error))
        return {}


def nonempty(value: object) -> bool:
    return isinstance(value, str) and bool(value.strip())


def path_exists(value: object) -> bool:
    return nonempty(value) and (ROOT / str(value)).exists()


def check_laws(problems: list[str]) -> dict:
    doc = read_json(LAWS, problems)
    stats = {"total": 0, "enforced": 0, "partial": 0, "declared": 0}
    if not isinstance(doc, dict) or not doc:
        return stats
    if doc.get("schema") != 1:
        problems.append("laws.json: schema должен быть 1")
    if not path_exists(doc.get("source")) or not nonempty(doc.get("rule")):
        problems.append("laws.json: source/rule не заполнены")
    statuses = doc.get("statuses")
    expected_statuses = {"enforced", "partial", "declared"}
    if not isinstance(statuses, dict) or set(statuses) != expected_statuses:
        problems.append("laws.json: statuses должен содержать enforced/partial/declared")
    laws = doc.get("laws")
    if not isinstance(laws, list) or not laws:
        problems.append("laws.json: laws пуст")
        return stats
    try:
        text = LAW_TEXT.read_text(encoding="utf-8")
    except Exception as error:
        problems.append("agent-laws.md: не читается: %s" % error)
        text = ""
    declared_ids = set("L-%s" % n for n in re.findall(r"\*\*L-(\d{2})\.", text))
    seen: set[str] = set()
    required = {"id", "title", "scope", "status", "enforcement", "gap"}
    for law in laws:
        if not isinstance(law, dict):
            problems.append("laws.json: закон должен быть объектом")
            continue
        lid = str(law.get("id") or "")
        where = "laws.json:%s" % (lid or "?")
        if set(law) != required:
            problems.append("%s: поля должны быть ровно %s" % (where, sorted(required)))
        if lid in seen:
            problems.append("%s: дубль id" % where)
        seen.add(lid)
        if not nonempty(law.get("title")) or not nonempty(law.get("scope")):
            problems.append("%s: пустой title/scope" % where)
        status = law.get("status")
        if status not in expected_statuses:
            problems.append("%s: неизвестный статус %r" % (where, status))
        else:
            stats[status] += 1
        enforcement = law.get("enforcement")
        if not isinstance(enforcement, list):
            problems.append("%s: enforcement должен быть списком" % where)
            enforcement = []
        hard = False
        for i, item in enumerate(enforcement, 1):
            if not isinstance(item, dict) or set(item) != {"kind", "mechanism", "what"}:
                problems.append("%s: enforcement[%d] должен иметь kind/mechanism/what" % (where, i))
                continue
            if item.get("kind") not in {"runtime", "gate", "owner_gate", "instruction"}:
                problems.append("%s: неизвестный kind механизма" % where)
            if not path_exists(item.get("mechanism")):
                problems.append("%s: механизм не найден: %r" % (where, item.get("mechanism")))
            if not nonempty(item.get("what")):
                problems.append("%s: у механизма нет описания what" % where)
            if item.get("kind") in {"runtime", "gate"}:
                hard = True
        if status == "enforced" and not hard:
            problems.append("%s: enforced без runtime/gate — это ложное обещание" % where)
        if status == "partial" and not enforcement:
            problems.append("%s: partial без механизма" % where)
        if status in {"partial", "declared"} and not nonempty(law.get("gap")):
            problems.append("%s: %s без gap" % (where, status))
        if status in {"partial", "declared"} and hard:
            # Механизм есть, но не покрывает закон целиком; gap обязателен и это не ошибка.
            pass
    if seen != declared_ids:
        problems.append("laws.json: ID не совпадают с agent-laws.md; только в реестре %s, только в тексте %s" % (
            sorted(seen - declared_ids), sorted(declared_ids - seen)))
    stats["total"] = len(laws)
    return stats


def check_standards(problems: list[str]) -> dict:
    doc = read_json(STANDARDS, problems)
    stats = {"total": 0, "active": 0, "draft": 0, "retired": 0}
    if not isinstance(doc, dict) or not doc:
        return stats
    if doc.get("schema") != 1:
        problems.append("standards.json: schema должен быть 1")
    allowed_statuses = {"draft", "active", "retired"}
    if set(doc.get("statuses") or []) != allowed_statuses:
        problems.append("standards.json: statuses должны быть draft/active/retired")
    required = {"id", "name", "dimension", "definition", "metric", "unit", "direction",
                "baseline", "target", "measurement_source", "evidence_facts", "owner",
                "review_every_days", "status"}
    fact_ids = set(re.findall(r"^\s*-\s*id:\s*(F-\d+)", FACTS.read_text(encoding="utf-8"), re.M))
    seen = set()
    items = doc.get("standards")
    if not isinstance(items, list) or not items:
        problems.append("standards.json: standards пуст")
        return stats
    for item in items:
        if not isinstance(item, dict):
            problems.append("standards.json: стандарт должен быть объектом")
            continue
        sid = str(item.get("id") or "")
        where = "standards.json:%s" % (sid or "?")
        if not re.fullmatch(r"STD-\d{3}", sid) or sid in seen:
            problems.append("%s: id должен быть уникальным STD-NNN" % where)
        seen.add(sid)
        if set(item) != required:
            problems.append("%s: поля не совпадают; не хватает %s, лишние %s" % (
                where, sorted(required - set(item)) or "—", sorted(set(item) - required) or "—"))
        for key in ("name", "dimension", "definition", "metric", "unit", "owner"):
            if not nonempty(item.get(key)):
                problems.append("%s: пустое поле %s" % (where, key))
        status = item.get("status")
        if status not in allowed_statuses:
            problems.append("%s: неизвестный статус %r" % (where, status))
        else:
            stats[status] += 1
        if item.get("direction") not in {"higher", "lower", "zero", "exact"}:
            problems.append("%s: direction вне словаря" % where)
        if not isinstance(item.get("review_every_days"), int) or item.get("review_every_days") <= 0:
            problems.append("%s: review_every_days должен быть положительным целым" % where)
        sources = item.get("measurement_source")
        if not isinstance(sources, list) or not sources or any(not path_exists(x) for x in sources):
            problems.append("%s: measurement_source пуст или путь не существует" % where)
        facts = item.get("evidence_facts")
        if not isinstance(facts, list) or any(x not in fact_ids for x in facts):
            problems.append("%s: evidence_facts должны быть списком существующих F-ID" % where)
        if status == "active":
            if not item.get("target") or item.get("baseline") is None:
                problems.append("%s: active-стандарту нужны baseline и target" % where)
    stats["total"] = len(items)
    return stats


def check_practices(problems: list[str]) -> dict:
    doc = read_json(PRACTICES, problems)
    stats = {"total": 0, "candidate": 0, "trial": 0, "adopted": 0, "deprecated": 0}
    if not isinstance(doc, dict) or not doc:
        return stats
    if doc.get("schema") != 1:
        problems.append("practices registry: schema должен быть 1")
    allowed = {"candidate", "trial", "adopted", "deprecated"}
    if set(doc.get("statuses") or []) != allowed:
        problems.append("practices registry: статусы должны быть candidate/trial/adopted/deprecated")
    required = {"id", "name", "summary", "triggers", "when_to_use", "not_for", "status",
                "evidence_facts", "sources", "reviewed_at"}
    fact_ids = set(re.findall(r"^\s*-\s*id:\s*(F-\d+)", FACTS.read_text(encoding="utf-8"), re.M))
    items = doc.get("practices")
    if not isinstance(items, list) or not items:
        problems.append("practices registry: practices пуст")
        return stats
    seen = set()
    for item in items:
        if not isinstance(item, dict):
            problems.append("practices registry: практика должна быть объектом")
            continue
        pid = str(item.get("id") or "")
        where = "practices registry:%s" % (pid or "?")
        if not re.fullmatch(r"P-\d{3}", pid) or pid in seen:
            problems.append("%s: id должен быть уникальным P-NNN" % where)
        seen.add(pid)
        if set(item) != required:
            problems.append("%s: поля не совпадают; не хватает %s, лишние %s" % (
                where, sorted(required - set(item)) or "—", sorted(set(item) - required) or "—"))
        for key in ("name", "summary", "when_to_use", "not_for"):
            if not nonempty(item.get(key)):
                problems.append("%s: пустое поле %s" % (where, key))
        triggers = item.get("triggers")
        if not isinstance(triggers, list) or not triggers or not all(nonempty(x) for x in triggers):
            problems.append("%s: triggers должен быть непустым списком строк" % where)
        status = item.get("status")
        if status not in allowed:
            problems.append("%s: неизвестный статус %r" % (where, status))
        else:
            stats[status] += 1
        facts = item.get("evidence_facts")
        if not isinstance(facts, list) or any(x not in fact_ids for x in facts):
            problems.append("%s: evidence_facts должны ссылаться на существующие F-ID" % where)
        sources = item.get("sources")
        if not isinstance(sources, list) or not sources or any(not path_exists(x) for x in sources):
            problems.append("%s: sources пуст или путь не существует" % where)
        try:
            date.fromisoformat(str(item.get("reviewed_at")))
        except ValueError:
            problems.append("%s: reviewed_at не дата ISO" % where)
        if status == "adopted" and not facts and not any(
                path_exists(x) and str(x).endswith(".md") for x in sources if isinstance(x, str)):
            problems.append("%s: adopted без F-ID и без локальной карточки практики" % where)
    stats["total"] = len(items)
    return stats


def check_principles(problems: list[str]) -> int:
    doc = read_json(PRINCIPLES, problems)
    if not isinstance(doc, dict) or not doc:
        return 0
    if doc.get("schema") != 1:
        problems.append("principles.json: schema должен быть 1")
    if not nonempty(doc.get("about")):
        problems.append("principles.json: нет about")
    items = doc.get("principles")
    if not isinstance(items, list) or not items:
        problems.append("principles.json: principles пуст")
        return 0
    try:
        text = PRINCIPLES_MD.read_text(encoding="utf-8")
    except Exception as error:
        problems.append("principles.md: не читается: %s" % error)
        text = ""
    declared = set(re.findall(r"^##\s+(PR-\d{2})\.", text, re.M))
    seen: set[str] = set()
    for item in items:
        if not isinstance(item, dict) or set(item) != {"id", "title", "statement", "boundary"}:
            problems.append("principles.json: принцип должен иметь id/title/statement/boundary")
            continue
        pid = str(item.get("id") or "")
        where = "principles.json:%s" % (pid or "?")
        if not re.fullmatch(r"PR-\d{2}", pid) or pid in seen:
            problems.append("%s: id должен быть уникальным PR-NN" % where)
        seen.add(pid)
        for key in ("title", "statement", "boundary"):
            if not nonempty(item.get(key)):
                problems.append("%s: пустое поле %s" % (where, key))
    if seen != declared:
        problems.append("principles: ID не совпадают с principles.md; только в JSON %s, только в MD %s" % (
            sorted(seen - declared), sorted(declared - seen)))
    return len(items)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Проверка реестров законов, стандартов и практик")
    parser.add_argument("--strict-laws", action="store_true",
                        help="вернуть 1, если не все законы имеют статус enforced")
    args = parser.parse_args(argv)
    try:
        problems: list[str] = []
        laws = check_laws(problems)
        standards = check_standards(problems)
        practices = check_practices(problems)
        principles = check_principles(problems)
        try:
            start_text = START.read_text(encoding="utf-8")
            if "practice_review.py" not in start_text:
                problems.append("START.md: нет обязательного обзора практик через practice_review.py")
        except Exception as error:
            problems.append("START.md: не читается: %s" % error)
        for line in problems:
            print("НАРУШЕНИЕ: %s" % line)
        print("Законы: %(total)d; enforced %(enforced)d, partial %(partial)d, declared %(declared)d." % laws)
        print("Стандарты качества: %(total)d; active %(active)d, draft %(draft)d, retired %(retired)d." % standards)
        print("Практики: %(total)d; candidate %(candidate)d, trial %(trial)d, adopted %(adopted)d, deprecated %(deprecated)d." % practices)
        print("Принципы: %d." % principles)
        if laws["total"] and laws["enforced"] < laws["total"]:
            print("ПРОБЕЛ: строго исполнительных законов %d из %d; остальные имеют статус partial/declared и gap в laws.json." % (
                laws["enforced"], laws["total"]))
        if problems:
            print("ИТОГ: 1 — реестры управления расходятся (%d)" % len(problems))
            return 1
        if args.strict_laws and laws["enforced"] < laws["total"]:
            print("ИТОГ: 1 — не все законы строго исполнительны")
            return 1
        print("ИТОГ: 0 — реестры управления согласованы; зрелость отражена статусами")
        return 0
    except Exception as error:
        print("ИТОГ: 2 — проверка управления упала: %s" % error)
        return 2


if __name__ == "__main__":
    sys.exit(main())
