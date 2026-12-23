#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Покрытие операции: есть ли навык/инструмент под задачу (с калибровкой).

Сверяет `вход → операция → выход` с триггерами и описаниями навыков, именами и
шапками скриптов, именами шаблонов. Общие слова («настроить», «найти», «сделать»,
«интерфейс») покрытием не считаются — иначе «настроить капчу» ложно попадает в
`00b-telemetry-setup`. Отрицательная часть описания («НЕ для …») в сверке не участвует.

    python kit/checks/tests/capability.py "распознать pdf в таблицу"
    python kit/checks/tests/capability.py "сделать excel отчёт" --json

Коды и вердикты:
  0  `покрыто (уверенно)`  — совпадение по имени/триггеру или ≥2 содержательным словам;
  1  `возможно (прочитать)` — слабое совпадение: прочитать кандидатов и проверить шаги;
  1  `не покрыто`           — совпадений нет: поле «Нужен навык» с причиной
                              «не покрыто проверкой» → `skills_search.py --all`.
Совпадение — повод проверить, не доказательство. Две неудачи подряд → «две неудачи».
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve()
ROOT = HERE.parent.parent.parent.parent
KIT = ROOT / "kit"
INDEX = KIT / "skills" / "INDEX.md"
SCRIPTS = KIT / "checks" / "tests"
TEMPLATES = KIT / "templates"

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

STOP = {"для", "как", "что", "это", "или", "под", "при", "без", "если", "надо", "нужно", "сделать",
        "чтобы", "через", "после", "перед", "него", "нее", "меня", "тебя", "который", "которая"}
GENERIC = {"настроить", "настраива", "найти", "собрать", "проверить", "создать", "поставить",
           "написать", "провести", "выбрать", "сделать", "получить", "интерфейс", "интерфейса",
           "система", "системы", "работа", "работы", "данные", "данных", "задача", "задачи",
           "процесс", "процесса", "вариант", "варианта"}
WORD = re.compile(r"[a-zа-яё0-9]+")
SYNONYMS = {
    "pdf": ["pdf", "документ"], "docx": ["docx", "word", "документ"],
    "word": ["word", "docx", "документ"], "excel": ["excel", "xlsx", "таблиц"],
    "xlsx": ["xlsx", "excel", "таблиц"], "таблиц": ["таблиц", "xlsx", "excel"],
    "презентац": ["презентац", "pptx", "слайд"], "pptx": ["pptx", "презентац", "слайд"],
    "распозна": ["распозна", "ocr", "извлеч", "текст"], "ocr": ["ocr", "распозна", "скан"],
    "скан": ["скан", "ocr", "распозна"], "сайт": ["сайт", "web", "браузер", "страниц"],
    "браузер": ["браузер", "browser", "web", "страниц"], "поиск": ["поиск", "find", "search"],
    "найти": ["найти", "find", "search", "поиск"], "скилл": ["скилл", "навык", "skill"],
    "навык": ["навык", "скилл", "skill"], "инбокс": ["инбокс", "inbox"],
    "inbox": ["inbox", "инбокс"], "письмо": ["письмо", "email", "рассылк"],
    "отчет": ["отчет", "отчёт", "report"], "отчёт": ["отчёт", "отчет", "report"],
    "план": ["план", "plan", "okr", "rice"], "гипотез": ["гипотез", "hadi"],
    "интервью": ["интервью", "разговор", "interview"],
    "разговор": ["разговор", "интервью", "conversation"], "судь": ["судь", "judge"],
    "предвалидац": ["предвалидац", "prevalidation"], "фильтр": ["фильтр", "field-filter"],
}


def tokens(text: str) -> list[str]:
    return [w for w in WORD.findall(text.lower()) if len(w) >= 3 and w not in STOP]


def stem(word: str) -> str:
    return word[:5] if len(word) >= 5 else word


def variants(word: str) -> list[str]:
    out = [word]
    for key, values in SYNONYMS.items():
        if stem(key) == stem(word) or key == word:
            for value in values:
                if value not in out:
                    out.append(value)
    return out


def is_generic(word: str) -> bool:
    return word in GENERIC


def load_entries() -> list[dict]:
    entries: list[dict] = []
    index_rows: dict[str, str] = {}
    if INDEX.is_file():
        for line in INDEX.read_text(encoding="utf-8", errors="replace").splitlines():
            if not line.strip().startswith("|") or "`" not in line:
                continue
            cells = [c.strip() for c in line.strip().strip("|").split("|")]
            name = cells[0].strip("`")
            if name in ("", "Навык") or "навык" in name.lower():
                continue
            index_rows[name] = " ".join(cells)
    skills = KIT / "skills"
    if skills.is_dir():
        for folder in sorted(skills.iterdir()):
            skill = folder / "SKILL.md"
            if not skill.is_file():
                continue
            head = skill.read_text(encoding="utf-8", errors="replace")[:2500]
            match = re.search(r"description:\s*(.+)", head)
            desc = match.group(1).strip().strip('"') if match else ""
            positive = re.split(r"\bНЕ\s+для\b|\bне\s+для\b", desc)[0]
            entries.append({"kind": "навык", "name": folder.name,
                            "core": folder.name + " " + index_rows.get(folder.name, ""),
                            "text": positive, "path": skill.relative_to(ROOT).as_posix()})
    if SCRIPTS.is_dir():
        for script in sorted(SCRIPTS.glob("*.py")):
            doc = ""
            text = script.read_text(encoding="utf-8", errors="replace")[:1200]
            match = re.search(r'"""(.*?)"""', text, re.S)
            if match:
                doc = match.group(1).strip().splitlines()[0]
            entries.append({"kind": "скрипт", "name": script.stem,
                            "core": script.stem, "text": doc,
                            "path": script.relative_to(ROOT).as_posix()})
    if TEMPLATES.is_dir():
        for template in sorted(TEMPLATES.glob("*.md")):
            entries.append({"kind": "шаблон", "name": template.stem,
                            "core": template.stem, "text": "",
                            "path": template.relative_to(ROOT).as_posix()})
    return entries


def score(query: list[str], core: str, text: str) -> dict:
    core_hay = {stem(w) for w in tokens(core)}
    desc_hay = {stem(w) for w in tokens(text)}
    out = {"strong_core": [], "strong_desc": [], "weak": []}
    for word in query:
        in_core = stem(word) in core_hay
        in_desc = stem(word) in desc_hay
        syn_core = any(stem(v) in core_hay for v in variants(word)[1:])
        syn_desc = any(stem(v) in desc_hay for v in variants(word)[1:])
        if not is_generic(word) and (in_core or syn_core):
            out["strong_core"].append(word)
        elif not is_generic(word) and (in_desc or syn_desc):
            out["strong_desc"].append(word)
        elif in_core or in_desc:
            out["weak"].append(word)
    return out


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Покрытие операции навыком или инструментом")
    parser.add_argument("operation", nargs="+", help="описание операции словами")
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--limit", type=int, default=5)
    args = parser.parse_args(argv)
    try:
        query = tokens(" ".join(args.operation))
        if not query:
            print("решение: не покрыто — в описании нет слов для сверки")
            return 1
        rows = []
        for entry in load_entries():
            scored = score(query, entry["core"], entry["text"])
            if scored["strong_core"] or scored["strong_desc"] or scored["weak"]:
                rows.append({"kind": entry["kind"], "name": entry["name"], "path": entry["path"],
                             "strong": scored["strong_core"] + scored["strong_desc"],
                             "core": scored["strong_core"], "weak": scored["weak"]})
        covered = [r for r in rows if r["core"] or len(r["strong"]) >= 2]
        # «возможно» — только при содержательном (не общем) совпадении; общие слова покрытием не считаются
        possible = [r for r in rows if r not in covered and r["strong"]]
        rows = [r for r in rows if r["strong"]]
        verdict = "покрыто (уверенно)" if covered else ("возможно (прочитать)" if possible else "не покрыто")
        rows.sort(key=lambda r: (-len(r["core"]), -len(r["strong"]), -len(r["weak"]), r["kind"] != "навык"))
        if args.json:
            print(json.dumps({"verdict": verdict, "query": query, "matches": rows[:args.limit]},
                             ensure_ascii=False, indent=2))
            return 0 if covered else 1
        print("решение: %s" % verdict)
        for row in rows[:args.limit]:
            matched = ", ".join(row["strong"] + row["weak"])
            print("  %s %s — %s (совпало: %s)" % (row["kind"], row["name"], row["path"], matched))
        if covered:
            print("  читай навык и работай по нему; если шаги не дают нужного выхода — «не покрыто»")
        elif possible:
            print("  «возможно» — не доказательство: прочитай кандидатов; шаги не дают нужного выхода →")
            print("  «Нужен навык: <операция> — причина: не покрыто проверкой»")
        else:
            print("  «Нужен навык: <операция> — причина: не покрыто проверкой»")
            print("  затем: python kit/checks/tests/skills_search.py \"<операция>\" --all")
        return 0 if covered else 1
    except Exception as error:
        print("ИТОГ: 2 — проверка покрытия упала: %s" % error)
        return 2


if __name__ == "__main__":
    sys.exit(main())
