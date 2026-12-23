#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Локальный поиск по знаниям, навыкам и клонам (без сети).

Ищет по: реестру фактов и источников (F-ID/S-ID), карточкам знаний, реестру навыков и
`SKILL.md`, а также по `SKILL.md` в клонах `kit/internal/research/`. Кэш —
`workspace/n0001_ai_tech/n0001_workspace/artifacts/.cache/find-index.json` (TTL 24 ч, пересборка `--refresh`).

    python kit/checks/tests/find.py "harness"
    python kit/checks/tests/find.py "реестр" --only facts,skills
    python kit/checks/tests/find.py "инбокс" --refresh --limit 5

Только stdlib. Коды: 0 — поиск выполнен; 2 — сбой.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve()
ROOT = HERE.parent.parent.parent.parent
KIT = ROOT / "kit"
CACHE = ROOT / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / ".cache" / "find-index.json"
TTL = 24 * 3600
CATS = ("facts", "sources", "cards", "skills", "clones", "laws", "standards", "principles", "practices")

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


def parse_yaml_items(path: Path) -> list[dict]:
    items: list[dict] = []
    cur: dict | None = None
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        s = line.strip()
        if s.startswith("- id:"):
            cur = {"id": s.split(":", 1)[1].strip().strip('"')}
            items.append(cur)
        elif cur is not None and ":" in s and not s.startswith("#"):
            k, v = s.split(":", 1)
            cur[k.strip()] = v.strip().strip('"')
    return items


def frontmatter(path: Path) -> dict:
    text = path.read_text(encoding="utf-8", errors="replace")[:4000]
    out: dict = {}
    m = re.match(r"^---\s*\n(.*?)\n---", text, re.S)
    if not m:
        return out
    for line in m.group(1).splitlines():
        if ":" in line:
            k, v = line.split(":", 1)
            out[k.strip()] = v.strip()
    return out


def build_index() -> list[dict]:
    entries: list[dict] = []
    facts = ROOT / "hub" / "knowledge" / "facts" / "facts.yaml"
    if facts.exists():
        for f in parse_yaml_items(facts):
            entries.append({"cat": "facts", "id": f.get("id", ""), "title": f.get("claim", "")[:160],
                            "text": f.get("claim", "") + " " + f.get("tags", "") + " " + f.get("source", ""),
                            "path": "hub/knowledge/facts/facts.yaml"})
    sources = ROOT / "hub" / "collection" / "sources" / "sources.yaml"
    if sources.exists():
        for s in parse_yaml_items(sources):
            entries.append({"cat": "sources", "id": s.get("id", ""), "title": s.get("title", "")[:160],
                            "text": s.get("title", "") + " " + s.get("kind", "") + " " + s.get("url", "") + " " + s.get("license", ""),
                            "path": "hub/collection/sources/sources.yaml"})
    index = ROOT / "hub" / "knowledge" / "INDEX.md"
    if index.exists():
        for line in index.read_text(encoding="utf-8", errors="replace").splitlines():
            if line.strip().startswith("|") and "`" in line:
                cells = [c.strip() for c in line.strip().strip("|").split("|")]
                if len(cells) >= 3:
                    path = cells[0].strip("`")
                    entries.append({"cat": "cards", "id": path, "title": cells[2][:160],
                                    "text": cells[1] + " " + cells[2], "path": "hub/knowledge/" + path})
    skills_index = KIT / "skills" / "INDEX.md"
    skill_rows: list[tuple[str, str]] = []
    if skills_index.exists():
        for line in skills_index.read_text(encoding="utf-8", errors="replace").splitlines():
            if line.strip().startswith("|") and "`" in line:
                cells = [c.strip() for c in line.strip().strip("|").split("|")]
                if len(cells) >= 2:
                    skill_rows.append((cells[0].strip("`"), " ".join(cells[1:])))
    skills_dir = KIT / "skills"
    if skills_dir.is_dir():
        for folder in sorted(skills_dir.iterdir()):
            skill = folder / "SKILL.md"
            if not skill.is_file():
                continue
            fm = frontmatter(skill)
            desc = fm.get("description", "")
            if not desc:
                desc = next((d for n, d in skill_rows if n == folder.name), "")
            entries.append({"cat": "skills", "id": folder.name, "title": (fm.get("name") or folder.name)[:80],
                            "text": folder.name + " " + desc + " " + fm.get("triggers", ""),
                            "path": skill.relative_to(ROOT).as_posix()})
    research = KIT / "internal" / "research"
    if research.is_dir():
        for skill in research.rglob("SKILL.md"):
            fm = frontmatter(skill)
            name = fm.get("name") or skill.parent.name
            desc = fm.get("description", "")
            entries.append({"cat": "clones", "id": name, "title": (str(name) + ": " + str(desc))[:140],
                            "text": str(name) + " " + str(desc),
                            "path": skill.relative_to(ROOT).as_posix()})
    for cat, rel, key, fields in (
        ("laws", "rules/policies/laws.json", "laws", ("id", "title", "scope", "gap")),
        ("standards", "rules/policies/standards.json", "standards", ("id", "name", "dimension", "definition", "metric")),
        ("principles", "rules/policies/principles.json", "principles", ("id", "title", "statement", "boundary")),
        ("practices", "hub/knowledge/organization/practices/registry.json", "practices", ("id", "name", "summary", "triggers", "when_to_use")),
    ):
        path = (ROOT / rel) if rel.startswith("hub/") else (KIT / rel)
        if not path.is_file():
            continue
        try:
            doc = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            continue
        for item in doc.get(key) or []:
            if not isinstance(item, dict):
                continue
            title = item.get("title") or item.get("name") or ""
            entries.append({"cat": cat, "id": str(item.get("id") or ""),
                            "title": str(title)[:160],
                            "text": " ".join(str(item.get(f, "")) for f in fields),
                            "path": path.relative_to(ROOT).as_posix()})
    return entries


def load_index(refresh: bool) -> list[dict]:
    if not refresh and CACHE.exists() and time.time() - CACHE.stat().st_mtime < TTL:
        try:
            return json.loads(CACHE.read_text(encoding="utf-8"))
        except Exception:
            pass
    entries = build_index()
    CACHE.parent.mkdir(parents=True, exist_ok=True)
    CACHE.write_text(json.dumps(entries, ensure_ascii=False), encoding="utf-8")
    return entries


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Поиск по реестрам, карточкам, навыкам и клонам")
    parser.add_argument("query", nargs="+", help="слова запроса (все должны встретиться)")
    parser.add_argument("--only", default="", help="категории через запятую: " + ",".join(CATS))
    parser.add_argument("--limit", type=int, default=8, help="сколько показывать в категории")
    parser.add_argument("--refresh", action="store_true", help="пересобрать индекс")
    args = parser.parse_args(argv)
    try:
        entries = load_index(args.refresh)
        tokens = [t.lower() for t in " ".join(args.query).split() if t.strip()]
        only = {c.strip() for c in args.only.split(",") if c.strip()} or set(CATS)
        hits: dict[str, list[tuple[int, dict]]] = {c: [] for c in CATS}
        for e in entries:
            if e["cat"] not in only:
                continue
            hay = (e.get("title", "") + " " + e.get("text", "") + " " + e.get("id", "")).lower()
            if all(t in hay for t in tokens):
                score = sum(hay.count(t) for t in tokens)
                hits[e["cat"]].append((score, e))
        total = 0
        for cat in CATS:
            if cat not in only:
                continue
            rows = sorted(hits[cat], key=lambda x: -x[0])[:args.limit]
            if not rows:
                continue
            print("== %s (%d) ==" % (cat, len(hits[cat])))
            for _, e in rows:
                total += 1
                print("  [%s] %s — %s" % (e.get("id", ""), e.get("title", "")[:120], e.get("path", "")))
        if total == 0:
            print("ничего не найдено по: %s" % " ".join(tokens))
        else:
            print("\nнайдено показано: %d; всего записей в индексе: %d" % (total, len(entries)))
        return 0
    except Exception as error:
        print("ИТОГ: 2 — поиск упал: %s" % error)
        return 2


if __name__ == "__main__":
    sys.exit(main())
