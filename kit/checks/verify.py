#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Единый вход проверок репозитория.

Запускает проверки по очереди и возвращает худший из кодов:
0 — в перечисленных проверках расхождений нет, 1 — расхождения,
2 — сломана декларация или упал сам проверяльщик.

Зачем один вход: много команд забываются, а одна запоминается. Агент обязан
прогнать её перед тем, как объявить работу законченной (AGENTS.md, раздел 13).

Ноль означает «в проверенном расхождений нет», а не «всё проверено»: у каждой
проверки свой список того, что она не ловит, и он записан в её шапке.

Раскладка: скрипты лежат в `kit/checks/tests/`, поэтому `KIT` — папка набора,
`ROOT` — корень репозитория (там `workspace/n0001_ai_tech/n0001_workspace/artifacts/` человека, `runs/`, `README.md`).
Пути к проверкам в CHECKS записаны от `ROOT` — так их видит канон.
"""

import importlib.util
import os
import sys

try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass

HERE = os.path.dirname(os.path.abspath(__file__))
KIT = os.path.dirname(HERE)
ROOT = os.path.dirname(KIT)
CHECKS = (
    ("Заметки по источникам", "kit/checks/tests/verify_harness.py"),
    ("База знаний", "kit/checks/tests/verify_knowledge.py"),
    ("Внешнее исследование", "kit/checks/tests/verify_research.py"),
    ("Импакт ответов", "kit/checks/tests/verify_impact.py"),
    ("Роли: профили", "kit/checks/tests/verify_roles.py"),
    ("Управление: законы, стандарты, практики", "kit/checks/tests/verify_governance.py"),
    ("Структура запросов", "kit/checks/tests/verify_requests.py"),
    ("Состояние запросов", "kit/checks/tests/verify_state.py"),
    ("Навыки: шапка и имена", "kit/checks/tests/verify_skills.py"),
    ("Документация и пути", "kit/checks/tests/verify_docs.py"),
    ("Разделение слоёв", "kit/checks/tests/verify_layers.py"),
    ("Ссылки в заметках", "kit/checks/tests/verify_notes.py"),
    ("Адаптеры навыков", "kit/checks/tests/verify_adapters.py"),
    ("Числа и формы", "kit/checks/tests/verify_consistency.py"),
    ("Канон: числа и статусы", "kit/checks/tests/verify_canon.py"),
    ("Артефакты workspace", "kit/checks/tests/check_workspace.py"),
    ("Песочница", "kit/checks/tests/verify_sandbox.py"),
    ("Структура узла по контракту", "kit/checks/structure/verify_node_structure.py"),
    ("Форма плана", "kit/checks/tests/verify_planning.py"),
    ("Текст: типографика", "kit/checks/tests/verify_ru_text.py"),
    ("Инбокс: зоны, журнал, пары, выезды", "kit/checks/tests/verify_inbox.py"),
    ("Цикл: e2e инбокса", "kit/checks/tests/selftest_inbox.py"),
    ("Правила пары: selftest", "kit/checks/tests/pair_rules.py"),
    ("Вопросы владельцу", "kit/checks/tests/verify_questions.py"),
    ("Стратегия: цели, планы, сводки", "kit/checks/tests/verify_strategy.py"),
    ("Первоисточники hub: архив и снимок", "kit/checks/tests/verify_hub_archive.py"),
    ("Гипотезы: H-реестр ↔ цели и факты", "kit/checks/tests/verify_hypotheses.py"),
)
ARGS = {"kit/checks/tests/pair_rules.py": ["--selftest"]}


def load(name, filename):
    path = os.path.join(ROOT, *filename.split("/"))
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def main():
    if len(sys.argv) > 1:
        print("ИТОГ: 2 — verify.py не принимает аргументов; --root есть только у отдельных проверок "
              "(check_workspace.py, verify_canon.py)")
        return 2
    codes = []
    crashed = set()
    for index, (title, filename) in enumerate(CHECKS):
        print("=" * 60)
        print("ПРОВЕРКА: %s" % title)
        print("=" * 60)
        try:
            module = load(os.path.basename(filename)[:-3], filename)
            code = module.main(ARGS[filename]) if filename in ARGS else module.main()
        except Exception as error:  # сломанный проверяльщик — это код 2, не 0
            print("ПРОВЕРЯЛЬЩИК УПАЛ: %s" % error)
            crashed.add(index)
            code = 2
        codes.append(code)
        print("")

    worst = max(codes)
    marker = os.path.join(ROOT, "workspace", "n0001_ai_tech", "n0001_workspace", "artifacts", "LOCAL-ONLY")
    mode = "только локально" if os.path.exists(marker) else "обычный (внешние запросы разрешены)"
    print("=" * 60)
    print("РЕЖИМ: %s" % mode)
    if os.path.exists(marker):
        print("  Файл workspace/n0001_ai_tech/n0001_workspace/artifacts/LOCAL-ONLY на месте: запросы наружу не отправляются,")
        print("  предвалидация помечается [допущение], задания копятся в очереди.")
    print("=" * 60)
    print("ИТОГ ПО ВСЕМ ПРОВЕРКАМ: %d" % worst)
    print("=" * 60)
    for index, ((title, _), code) in enumerate(zip(CHECKS, codes)):
        if index in crashed:
            state = "проверяльщик упал"
        else:
            state = {0: "сходится", 1: "расхождения", 2: "сломана декларация"}.get(code, "?")
        print("  %-24s %d (%s)" % (title, code, state))
    return worst


if __name__ == "__main__":
    sys.exit(main())
