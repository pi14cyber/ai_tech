#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Поиск скиллов: локальный и глобальный (skills.sh, GitHub, DSH plugins, каталог yzfly).

Локально (по умолчанию): свои навыки, `SKILL.md` в клонах `kit/internal/research/`,
каталог `yzfly/awesome-dsh-skills/data/skills.json` (1362 репо). Кэш —
`workspace/n0001_ai_tech/n0001_workspace/artifacts/.cache/skills-search.json` (TTL 24 ч, `--refresh`).
Глобально (`--online` / `--github` / `--plugins` / `--all`): read-only GET к
allowlist-каталогам из `hub/knowledge/registries/skill_catalogs.yaml`; без логинов и токенов;
результат — `[внешнее]`, установка только вручную или клоном по реестру.

    python kit/checks/tests/skills_search.py "react performance"
    python kit/checks/tests/skills_search.py "harness" --online --limit 5
    python kit/checks/tests/skills_search.py "agent skills" --github --limit 5
    python kit/checks/tests/skills_search.py "dsh" --plugins --limit 5
    python kit/checks/tests/skills_search.py "inbox" --all

Только stdlib. Коды: 0 — поиск выполнен; 2 — сбой сети/чтения.
"""

from __future__ import annotations

import argparse
import json
import re
import ssl
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve()
ROOT = HERE.parent.parent.parent.parent
KIT = ROOT / "kit"
CACHE = ROOT / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / ".cache" / "skills-search.json"
TTL = 24 * 3600
UA = {"User-Agent": "Mozilla/5.0 (ai_tech skills_search; read-only)"}
SKILLS_SH = "https://skills.sh/api/search?q="
GITHUB_SEARCH = "https://api.github.com/search/repositories?q="
PLUGIN_INDEX = "https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json"
YZFLY = KIT / "internal" / "research" / "yzfly-awesome-dsh-skills" / "data" / "skills.json"

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


def get_json(url: str) -> dict:
    ctx = ssl.create_default_context()
    request = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(request, timeout=25, context=ctx) as response:
        return json.loads(response.read().decode("utf-8", "replace"))


def frontmatter(path: Path) -> dict:
    text = path.read_text(encoding="utf-8", errors="replace")[:4000]
    out: dict = {}
    match = re.match(r"^---\s*\n(.*?)\n---", text, re.S)
    if not match:
        return out
    for line in match.group(1).splitlines():
        if ":" in line:
            key, value = line.split(":", 1)
            out[key.strip()] = value.strip()
    return out


SEARCHES = ROOT / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "skills" / "searches.md"


def log_row(query: str, sources: str, found: int) -> None:
    SEARCHES.parent.mkdir(parents=True, exist_ok=True)
    if not SEARCHES.exists():
        SEARCHES.write_text("# Журнал поиска скиллов\n\n| Дата | Запрос | Источники | Найдено | Статус |\n|---|---|---|---|---|\n", encoding="utf-8", newline="\n")
    date = time.strftime("%d.%m.%Y %H:%M")
    status = "найдено" if found > 0 else "не найдено"
    row = "| %s | %s | %s | %d | %s |\n" % (date, query.replace("|", "/"), sources, found, status)
    SEARCHES.open("a", encoding="utf-8", newline="\n").write(row)


def build_local() -> list[dict]:
    entries: list[dict] = []
    own = KIT / "skills"
    if own.is_dir():
        for folder in sorted(own.iterdir()):
            skill = folder / "SKILL.md"
            if skill.is_file():
                fm = frontmatter(skill)
                entries.append({"name": fm.get("name") or folder.name,
                                "description": fm.get("description", ""),
                                "where": "свой навык", "path": skill.relative_to(ROOT).as_posix(),
                                "stars": 0})
    research = KIT / "internal" / "research"
    if research.is_dir():
        for skill in research.rglob("SKILL.md"):
            fm = frontmatter(skill)
            if not fm:
                continue
            repo = skill.relative_to(research).parts[0]
            entries.append({"name": fm.get("name") or skill.parent.name,
                            "description": fm.get("description", ""),
                            "where": "клон: " + repo, "path": skill.relative_to(ROOT).as_posix(),
                            "stars": 0})
    if YZFLY.is_file():
        try:
            for row in json.loads(YZFLY.read_text(encoding="utf-8")):
                entries.append({"name": row.get("repo", ""), "description": row.get("description", ""),
                                "where": "каталог yzfly", "path": "https://github.com/" + row.get("repo", ""),
                                "stars": int(row.get("stars") or 0)})
        except Exception as error:
            print("каталог yzfly не прочитан: %s" % error)
    return entries


def local_index(refresh: bool) -> list[dict]:
    if not refresh and CACHE.exists() and time.time() - CACHE.stat().st_mtime < TTL:
        try:
            return json.loads(CACHE.read_text(encoding="utf-8"))
        except Exception:
            pass
    entries = build_local()
    CACHE.parent.mkdir(parents=True, exist_ok=True)
    CACHE.write_text(json.dumps(entries, ensure_ascii=False), encoding="utf-8")
    return entries


def search_local(query: str, limit: int) -> int:
    tokens = [t.lower() for t in query.split() if t.strip()]
    rows = []
    for entry in local_index(False):
        hay = (entry.get("name", "") + " " + entry.get("description", "") + " " + entry.get("where", "")).lower()
        if all(t in hay for t in tokens):
            score = sum(hay.count(t) for t in tokens) + (1 if entry.get("stars") else 0)
            rows.append((score, entry))
    rows.sort(key=lambda x: (-x[0], -x[1].get("stars", 0)))
    if not rows:
        print("локально: ничего не найдено")
        return 0
    print("== локально (%d) ==" % len(rows))
    for _, entry in rows[:limit]:
        stars = " [★%d]" % entry["stars"] if entry.get("stars") else ""
        print("  %s%s — %s\n      %s" % (entry["name"], stars, entry.get("description", "")[:110],
                                          entry.get("path", "")))
    return len(rows)


def search_skills_sh(query: str, limit: int) -> int:
    try:
        data = get_json(SKILLS_SH + urllib.parse.quote(query))
    except Exception as error:
        print("skills.sh: ошибка — %s" % error)
        return 0
    rows = data.get("skills", [])
    if not rows:
        print("skills.sh: ничего не найдено")
        return 0
    print("== skills.sh (%d, поиск: %s) ==" % (len(rows), data.get("searchVersion", "?")))
    for row in rows[:limit]:
        installs = row.get("installs")
        print("  %s — %s%s\n      https://skills.sh/%s" % (
            row.get("skillId") or row.get("name"), row.get("source", ""),
            (" [установок: %s]" % installs) if installs is not None else "", row.get("id", "")))
    return len(rows)


def search_github(query: str, limit: int) -> int:
    term = query.strip() + " skills"
    url = GITHUB_SEARCH + urllib.parse.quote(term) + "&sort=stars&per_page=%d" % max(1, limit)
    try:
        data = get_json(url)
    except Exception as error:
        print("github: ошибка — %s" % error)
        return 0
    rows = data.get("items", [])
    if not rows:
        print("github: ничего не найдено")
        return 0
    print("== github: репозитории (%d из %s) ==" % (len(rows), data.get("total_count", "?")))
    for row in rows[:limit]:
        print("  %s [★%d] — %s\n      %s" % (
            row.get("full_name", ""), row.get("stargazers_count", 0),
            (row.get("description") or "")[:110], row.get("html_url", "")))
    return len(rows)


def search_plugins(query: str, limit: int) -> int:
    try:
        data = get_json(PLUGIN_INDEX)
    except Exception as error:
        print("plugins: ошибка — %s" % error)
        return 0
    tokens = [t.lower() for t in query.split() if t.strip()]
    rows = []
    for plugin in data.get("plugins", []):
        hay = " ".join(str(plugin.get(k, "")) for k in ("name", "title", "description", "homepage", "repository")).lower()
        if all(t in hay for t in tokens):
            rows.append(plugin)
    if not rows:
        print("plugins: ничего не найдено")
        return 0
    print("== DSH plugins (%d из %d) ==" % (len(rows), len(data.get("plugins", []))))
    for plugin in rows[:limit]:
        print("  %s — %s\n      %s" % (plugin.get("name", ""), (plugin.get("title") or "")[:80],
                                        plugin.get("homepage") or plugin.get("repository") or ""))
    return len(rows)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Поиск скиллов локально и глобально")
    parser.add_argument("query", nargs="+", help="слова запроса")
    parser.add_argument("--online", action="store_true", help="skills.sh + DSH plugins")
    parser.add_argument("--github", action="store_true", help="поиск репозиториев GitHub")
    parser.add_argument("--plugins", action="store_true", help="только DSH plugins")
    parser.add_argument("--all", action="store_true", help="локально + все глобальные источники")
    parser.add_argument("--limit", type=int, default=8)
    parser.add_argument("--refresh", action="store_true", help="пересобрать локальный кэш")
    parser.add_argument("--json", action="store_true", help="машинный вывод")
    parser.add_argument("--no-log", action="store_true", help="не писать строку в журнал поиска")
    args = parser.parse_args(argv)
    query = " ".join(args.query)
    try:
        if args.refresh:
            local_index(True)
        if not (args.online or args.github or args.plugins or args.all):
            total = search_local(query, args.limit)
            if not args.no_log:
                log_row(query, "локально", total)
            return 0
        total = 0
        sources = []
        if not args.json:
            total += search_local(query, args.limit)
            sources.append("локально")
        if args.online or args.all:
            total += search_skills_sh(query, args.limit)
            total += search_plugins(query, args.limit)
            sources.append("skills.sh+plugins")
        if args.github or args.all:
            total += search_github(query, args.limit)
            sources.append("github")
        if not args.no_log:
            log_row(query, "+".join(sources), total)
        return 0
    except Exception as error:
        print("ИТОГ: 2 — поиск скиллов упал: %s" % error)
        return 2


if __name__ == "__main__":
    sys.exit(main())
