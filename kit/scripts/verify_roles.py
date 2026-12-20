#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Проверка компактных профилей ролей.

Структура: kit/roles/<роль>/ROLE.md. Общие навыки — в kit/skills/, не
копируются в роли. Проверяются только структура, обязательные разделы,
ссылки из ROLES.md и отсутствие копий общих SKILL.md. Поведение роли
(компетентность, soft skills) этим не доказывается: нужна сценарная оценка.

Коды: 0 — профили в порядке; 1 — расхождения; 2 — сломанная декларация.
"""

import hashlib
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
ROLES_DIR = ROOT / "kit" / "roles"
ROLES_DOC = ROOT / "kit" / "ROLES.md"
SKILLS_DIR = ROOT / "kit" / "skills"

EXPECTED = ["owner", "operator", "executor", "evaluator", "methodologist", "external-validator"]
REQUIRED = [
    "## Миссия и философия",
    "## Постоянный контекст",
    "## Hard skills",
    "## Soft skills",
    "## Права и запреты",
    "## Типичные ошибки",
    "## Метрики качества",
]


def digest(text: str) -> str:
    return hashlib.sha256(text.strip().encode("utf-8")).hexdigest()


def main() -> int:
    if not ROLES_DIR.is_dir() or not ROLES_DOC.is_file():
        print("ИТОГ: 2 — нет kit/roles или kit/ROLES.md")
        return 2
    problems = []
    role_doc = ROLES_DOC.read_text(encoding="utf-8")
    global_skills = {}
    for skill in SKILLS_DIR.glob("*/SKILL.md"):
        global_skills[digest(skill.read_text(encoding="utf-8"))] = skill.parent.name

    actual = sorted(p.name for p in ROLES_DIR.iterdir() if p.is_dir())
    for extra in sorted(set(actual) - set(EXPECTED)):
        problems.append("неизвестная директория роли: %s" % extra)
    for role in EXPECTED:
        folder = ROLES_DIR / role
        path = folder / "ROLE.md"
        if not path.is_file():
            problems.append("%s: нет ROLE.md" % role)
            continue
        text = path.read_text(encoding="utf-8")
        if len(text) > 20000:
            problems.append("%s: ROLE.md %d символов, предел 20000" % (role, len(text)))
        for index, heading in enumerate(REQUIRED):
            start = text.find(heading)
            if start < 0:
                problems.append("%s: нет раздела %s" % (role, heading))
                continue
            end = text.find("\n## ", start + len(heading))
            body = text[start + len(heading):end if end >= 0 else len(text)].strip()
            if len(body) < 40:
                problems.append("%s: раздел %s слишком короткий" % (role, heading))
        if ("kit/roles/%s/ROLE.md" % role) not in role_doc:
            problems.append("%s: нет ссылки на профиль из kit/ROLES.md" % role)
        for skill_file in folder.rglob("SKILL.md"):
            d = digest(skill_file.read_text(encoding="utf-8"))
            if d in global_skills:
                problems.append("%s: копия общего навыка %s запрещена" % (role, global_skills[d]))

    print("профилей ролей: %d; обязательных разделов: %d" % (len(actual), len(REQUIRED)))
    for line in problems:
        print("РОЛЬ: %s" % line)
    if problems:
        print("\nИТОГ: 1 — профили ролей расходятся (%d)" % len(problems))
        return 1
    print("\nИТОГ: 0 — структура профилей ролей и ссылки сходятся")
    return 0


if __name__ == "__main__":
    sys.exit(main())
