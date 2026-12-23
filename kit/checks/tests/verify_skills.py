#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Проверка навыков: шапка, имя, размер.

Зачем: агент находит навык по полям `name` и `description` из шапки, а мы ссылаемся
на навык путём к папке. Когда имя папки и имя навыка расходятся, ссылки живут сами
по себе, а активация — сама по себе, и разобраться в этом глазами нельзя.

Что проверяет каждый `skills/*/SKILL.md`:

1. Есть шапка с полями `name` и `description`.
2. `name` из строчных латинских букв, цифр и одиночных дефисов, до 64 символов.
3. `name` совпадает с именем папки — наше правило, введено ради ссылок.
4. `description` есть и не длиннее 500 символов: это рабочий предел каталога
   DSH по умолчанию; официальный Agent Skills допускает 1024, но наш навык
   должен помещаться в видимую оболочке строку целиком.
5. Тело навыка не длиннее 20 000 символов (ориентир — до 5 000 токенов).
6. В теле есть раздел `## Когда не запускать`: граница применения навыка видна
   агенту, а не только человеку в реестре.
7. Шапка разбирается как YAML: значение без кавычек не содержит `: ` и ` #`, значение
   в кавычках закрыто и не содержит незаэкранированной кавычки того же вида.
   Иначе оболочка молча выкидывает навык из каталога, и агент его не видит.
   Инцидент 03.11.2026: так выпали шестнадцать навыков из двадцати.
8. В `SKILL.md` и соседних Markdown нет невидимых Unicode-управляющих
   (zero-width, bidi) и HTML-комментариев: ими можно спрятать инструкцию от
   человека, читающего навык, но не от модели.

Внешняя спецификация навыков (`agentskills.io/specification`) на момент проверки
была недоступна из окружения, поэтому её требования здесь не выдаются за источник:
правила 3 и 5 введены нами. Правило 7 — следствие инцидента, а не спецификации.

Коды возврата: 0 — навыки в порядке; 1 — есть отступления; 2 — нечего проверять.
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
SKILLS_DIR = os.path.join(KIT, "skills")
NAME_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
MAX_NAME = 64
MAX_DESC = 500
MAX_BODY = 20000
SCALAR_RE = re.compile(r"^([A-Za-z0-9_-]+):[ \t]+(.*)$")
UNQUOTED_HAZARD_RE = re.compile(r":\s| #")
HIDDEN_UNICODE_RE = re.compile(r"[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]")


def unquote(value):
    """Снимает парные кавычки YAML, чтобы длина считалась по тексту, а не по записи."""
    value = value.strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
        return value[1:-1].strip()
    return value


def yaml_hazards(block):
    """Проблемы YAML в шапке: без кавычек `: ` и ` #` ломают разбор в оболочке.

    Наивный построчный разбор ниже (`split(':', 1)`) такие значения принимает, а
    YAML-парсер оболочки — нет: он видит начало вложенного словаря и падает, после
    чего навык молча исчезает из каталога. Поэтому проверяем отдельно.
    """
    problems = []
    for line in block.splitlines():
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        match = SCALAR_RE.match(line)
        if not match:
            continue
        key, value = match.group(1), match.group(2).strip()
        if not value:
            continue
        if value[0] in "\"'":
            quote = value[0]
            if len(value) < 2 or value[-1] != quote:
                problems.append("%s: кавычка не закрыта — YAML прочитает шапку "
                                "как обрывок и оболочка выкинет навык из каталога" % key)
                continue
            inner = value[1:-1]
            if quote == '"' and re.search(r'(?<!\\)"', inner):
                problems.append("%s: незаэкранированная кавычка внутри значения — "
                                "YAML-разбор упадёт, навык выпадет из каталога" % key)
            continue
        problem = UNQUOTED_HAZARD_RE.search(value)
        if problem:
            problems.append("%s без кавычек: %r — YAML прочитает как структуру, "
                            "оболочка выкинет навык из каталога"
                            % (key, problem.group(0).strip()))
    return problems


def parse_frontmatter(text):
    if not text.startswith("---"):
        return None, text, ""
    end = text.find("\n---", 3)
    if end < 0:
        return None, text, ""
    block = text[3:end]
    body = text[end + 4:]
    data = {}
    for line in block.splitlines():
        if ":" in line and not line.strip().startswith("#"):
            key, value = line.split(":", 1)
            data[key.strip()] = unquote(value)
    return data, body, block


def main():
    if not os.path.isdir(SKILLS_DIR):
        print("ИТОГ: 2 — нет папки навыков: %s" % SKILLS_DIR)
        return 2

    folders = [d for d in sorted(os.listdir(SKILLS_DIR)) if os.path.isdir(os.path.join(SKILLS_DIR, d))]
    if not folders:
        print("ИТОГ: 2 — в папке навыков нет ни одной папки")
        return 2

    problems = []
    for folder in folders:
        path = os.path.join(SKILLS_DIR, folder, "SKILL.md")
        if not os.path.exists(path):
            problems.append("%s: нет файла SKILL.md" % folder)
            continue
        with open(path, "r", encoding="utf-8", errors="replace") as f:
            text = f.read()
        skill_dir = os.path.join(SKILLS_DIR, folder)
        for root, _dirs, files in os.walk(skill_dir):
            for filename in sorted(files):
                if not filename.lower().endswith(".md"):
                    continue
                md_path = os.path.join(root, filename)
                with open(md_path, "r", encoding="utf-8", errors="replace") as md:
                    md_text = md.read()
                relative = os.path.relpath(md_path, skill_dir).replace("\\", "/")
                hidden = HIDDEN_UNICODE_RE.findall(md_text)
                if hidden:
                    codes = ", ".join("U+%04X" % ord(char) for char in sorted(set(hidden)))
                    problems.append("%s: %s — невидимые Unicode-символы (%s)" % (folder, relative, codes))
                if "<!--" in md_text or "-->" in md_text:
                    problems.append("%s: %s — HTML-комментарий может скрыть инструкцию от читателя" % (folder, relative))
        meta, body, block = parse_frontmatter(text)
        if meta is None:
            problems.append("%s: нет шапки с полями" % folder)
            continue
        for hazard in yaml_hazards(block):
            problems.append("%s: %s" % (folder, hazard))
        name = meta.get("name", "")
        desc = meta.get("description", "")
        if not name:
            problems.append("%s: нет поля name" % folder)
        else:
            if len(name) > MAX_NAME:
                problems.append("%s: name длиной %d, предел %d" % (folder, len(name), MAX_NAME))
            if not NAME_RE.match(name):
                problems.append("%s: name «%s» не из строчных букв, цифр и одиночных дефисов" % (folder, name))
            if name != folder:
                problems.append("%s: name «%s» не совпадает с именем папки" % (folder, name))
        if not desc:
            problems.append("%s: нет поля description" % folder)
        elif len(desc) > MAX_DESC:
            problems.append("%s: description длиной %d, предел %d" % (folder, len(desc), MAX_DESC))
        if len(body) > MAX_BODY:
            problems.append("%s: тело %d символов, ориентир — до %d" % (folder, len(body), MAX_BODY))
        if "## Когда не запускать" not in body:
            problems.append("%s: нет раздела «Когда не запускать»" % folder)

    print("проверено навыков: %d" % len(folders))
    for line in problems:
        print("НАВЫК: %s" % line)

    if problems:
        print("\nИТОГ: 1 — %d отступлений" % len(problems))
        return 1
    print("\nИТОГ: 0 — шапки и имена навыков в порядке")
    return 0


if __name__ == "__main__":
    sys.exit(main())
