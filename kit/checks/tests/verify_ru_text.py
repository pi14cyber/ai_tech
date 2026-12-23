#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Проверка русского текста публичного слоя: типографика и грубые ошибки.

Зачем: набор пишет человеку по-русски, и тексты видны в каждом сообщении и
документе. Машинно ловится то, что не зависит от вкуса: прямые кавычки вместо
«ёлочек», три точки вместо многоточия, дефис вместо тире, двойные пробелы и
пробел перед знаком препинания. Смысл, стиль и голос проверяет человек или
процесс «судья не автор» — здесь их нет.

Откуда правила: разбор шести наборов навыков по русской редактуре
(`kit/internal/draft/research-notes/tooling-editorial-ru.md`), приёмы
`talkstream/ru-text` (MIT) и `smixs/humanizer-ru` (MIT). Формулировки и код
свои, чужие скрипты не переносились.

Что проверяет (каждая строка — одна находка):

1. Прямая двойная кавычка в прозе: должны быть «ёлочки», внутри — „лапки“.
2. Три точки подряд: должно быть многоточие `…`.
3. Дефис с пробелами вместо тире: `слово - слово` → `слово — слово`.
4. Двойной пробел внутри строки.
5. Пробел перед знаком препинания.
6. Пропущенный пробел после запятой или точки с запятой.

Где проверяет: публичный слой — `README.md`, корневой `AGENTS.md`,
`kit/AGENTS.md`, `kit/START.md`, `kit/METHODOLOGY.md`, `kit/GLOSSARY.md`,
`kit/STRUCTURE.md`, `kit/CHANGELOG.md`, навыки, шаблоны и карточки базы знаний.

Чего не проверяет:
  - код в блоках ``` и в `инлайн-коде` — там прямые кавычки норма;
  - фронтматтер (паспорт карточки, шапка навыка) — это данные, а не проза;
  - карточку `hub/knowledge/organization/practices/russian_text.md`: это справочник, где
    дурные примеры приведены намеренно, иначе правило не объяснить;
  - смысл, стиль, канцелярит и голос — это человеческая проверка.

Коды: 0 — находок нет; 1 — есть находки; 2 — нечего проверять.
"""

import os
import re
import sys

try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass

HERE = os.path.dirname(os.path.abspath(__file__))
KIT = os.path.dirname(os.path.dirname(HERE))
ROOT = os.path.dirname(KIT)
EXCLUDED = ("hub/knowledge/organization/practices/russian_text.md",)
TARGET_FILES = (
    "README.md",
    "AGENTS.md",
    "kit/AGENTS.md",
    "kit/START.md",
    "kit/METHODOLOGY.md",
    "kit/GLOSSARY.md",
    "kit/STRUCTURE.md",
    "kit/CHANGELOG.md",
    "kit/skills/INDEX.md",
    "kit/templates/README.md",
)
TARGET_DIRS = ("skills", "templates")

RULES = (
    ("прямая кавычка", re.compile(r'"[^"\n]{1,160}"')),
    ("три точки вместо многоточия", re.compile(r"\.\.\.")),
    ("дефис вместо тире", re.compile(r"(?<=\S) - (?=\S)")),
    ("двойной пробел", re.compile(r"\S  +\S")),
    ("пробел перед знаком препинания", re.compile(r"\s+[,.;:!?](?!\s)")),
    ("нет пробела после запятой или точки с запятой", re.compile(r"[,;][а-яА-ЯёЁa-zA-Z]")),
)
CODE_RE = re.compile(r"`[^`]*`")


def public_files():
    files = []
    for rel in TARGET_FILES:
        if os.path.exists(os.path.join(ROOT, *rel.split("/"))):
            files.append(rel)
    for sub in TARGET_DIRS:
        base = os.path.join(KIT, sub)
        if not os.path.isdir(base):
            continue
        for dirpath, _dirnames, filenames in os.walk(base):
            for filename in sorted(filenames):
                if not filename.endswith(".md"):
                    continue
                rel = os.path.relpath(os.path.join(dirpath, filename), ROOT).replace("\\", "/")
                if rel not in EXCLUDED:
                    files.append(rel)
    for hub_sub in ("knowledge/organization/canon", "knowledge/organization/practices",
                    "knowledge/organization/artifacts", "knowledge/research/external",
                    "knowledge/facts", "knowledge/hypotheses", "collection/sources"):
        base = os.path.join(ROOT, "hub", *hub_sub.split("/"))
        if not os.path.isdir(base):
            continue
        for dirpath, _dirnames, filenames in os.walk(base):
            for filename in sorted(filenames):
                if not filename.endswith(".md"):
                    continue
                rel = os.path.relpath(os.path.join(dirpath, filename), ROOT).replace("\\", "/")
                if rel not in EXCLUDED:
                    files.append(rel)
    return sorted(set(files))


def prose_lines(path):
    """Строки прозы: без фронтматтера, блоков кода и инлайн-кода."""
    try:
        text = open(path, encoding="utf-8", errors="replace").read()
    except OSError:
        return
    lines = text.splitlines()
    in_code = False
    in_front = False
    for number, line in enumerate(lines, 1):
        stripped = line.strip()
        if stripped.startswith("```"):
            in_code = not in_code
            continue
        if in_code:
            continue
        if number == 1 and stripped == "---":
            in_front = True
            continue
        if in_front:
            if stripped == "---":
                in_front = False
            continue
        yield number, CODE_RE.sub("К", line)


def main():
    files = public_files()
    if not files:
        print("ИТОГ: 2 — не найдено ни одного публичного текста для проверки")
        return 2

    findings = []
    checked = 0
    for rel in files:
        path = os.path.join(ROOT, *rel.split("/"))
        for number, line in prose_lines(path):
            checked += 1
            for title, rule in RULES:
                for match in rule.finditer(line):
                    fragment = " ".join(match.group(0).split())[:70]
                    findings.append("%s:%d — %s: «%s»" % (rel, number, title, fragment))

    print("проверено строк: %d в %d файлах" % (checked, len(files)))
    for line in findings:
        print("ТЕКСТ: %s" % line)

    if findings:
        print("\nИТОГ: 1 — %d находок по типографике русского текста" % len(findings))
        return 1
    print("\nИТОГ: 0 — типографика публичного слоя в порядке")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except SystemExit:
        raise
    except Exception as error:
        print("ИТОГ: 2 — проверка текста упала: %s" % error)
        sys.exit(2)
