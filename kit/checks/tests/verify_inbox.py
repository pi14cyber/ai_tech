#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Проверка инбокса как блок приёмки: зоны, журнал, пары, выезды.

Входит в `kit/checks/verify.py` восемнадцатой проверкой. Механика — в
`kit/checks/tests/inbox.py` (команда `проверить`); здесь контракт приёмки плюс
дешёвые проверки самого хранилища, чтобы падение логики было видно отдельно.

Коды: 0 — расхождений нет; 1 — есть; 2 — проверяльщик упал (принимать нельзя).
Только stdlib.
"""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

HERE = Path(__file__).resolve()
INBOX_SCRIPT = HERE.parent / "inbox.py"
MIN_JOURNAL_ROWS = 0


def read(path: Path) -> str:
    with open(path, "r", encoding="utf-8", errors="replace") as handle:
        return handle.read()


def load():
    spec = importlib.util.spec_from_file_location("kit_inbox", INBOX_SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def ownership_problems(module) -> list[str]:
    """Запросы в ждут-ответа должны быть закреплены за сессией-заказчиком."""
    problems: list[str] = []
    claims = module.ROOT / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "inbox-claims"
    for row in module.journal_rows():
        cells = row.get("cells") or []
        if len(cells) < 2 or str(cells[-1]).strip() != "ждёт-ответа":
            continue
        rid = Path(cells[1]).stem
        if not (claims / (rid + ".json")).exists():
            problems.append("ждёт-ответа без владельца: %s — закрепите: python kit/checks/tests/inbox_owner.py взять %s" % (rid, rid))
            continue
        try:
            claim = json.loads((claims / (rid + ".json")).read_text(encoding="utf-8"))
        except Exception as error:
            problems.append("заявка владельца не читается: %s (%s)" % (rid, error))
            continue
        if not str(claim.get("sessionId") or "").strip():
            problems.append("заявка владельца без sessionId: %s" % rid)
    return problems


def main() -> int:
    problems: list[str] = []
    try:
        module = load()
        inbox = module.INBOX
        if not inbox.is_dir():
            problems.append("нет папки инбокса: inbox/")
        else:
            journal = module.JOURNAL
            if not journal.exists():
                problems.append("нет журнала: inbox/README.md")
            elif "| Дата |" not in read(journal):
                problems.append("в inbox/README.md нет таблицы журнала разбора")
            for zone in module.ZONES:
                if not (inbox / zone).is_dir():
                    problems.append("нет зоны: inbox/%s" % zone)
                elif not (inbox / zone / "README.md").exists():
                    problems.append("зона без README: inbox/%s" % zone)
            for item in inbox.iterdir():
                if item.is_dir() and item.name not in module.ZONES:
                    problems.append("лишняя папка в инбоксе: %s" % item.name)
        problems.extend(module.check())
        problems.extend(ownership_problems(module))
        extra = (
            ("verify_txt_pairs.py", "пары «тяжёлый файл → TXT»"),
            ("sources_status.py", "список первоисточников"),
            ("verify_facts.py", "реестр фактов"),
            ("gen_registry_md.py", "реестры фактов и источников"),
            ("verify_skill_search.py", "триггер «не хватает умения»"),
            ("verify_impact.py", "импакт ответов на реестры"),
            ("check_application_packs.py", "пакеты заявок"),
            ("gen_answers_index.py", "индекс ответов"),
        )
        for script, label in extra:
            try:
                spec = importlib.util.spec_from_file_location("parity_" + script.replace(".py", ""),
                                                              HERE.parent / script)
                extra_module = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(extra_module)
                problems.extend(extra_module.check())
            except Exception as error:
                problems.append("%s: проверка не выполнена: %s" % (label, error))
    except Exception as error:  # упавший проверяльщик — код 2
        print("ПРОВЕРЯЛЬЩИК УПАЛ: %s" % error)
        print("ИТОГ: 2 — проверка инбокса не выполнена")
        return 2
    for line in problems:
        print("НАРУШЕНИЕ: %s" % line)
    if problems:
        print("ИТОГ: 1 — инбокс нарушает правила (%d)" % len(problems))
        return 1
    print("ИТОГ: 0 — инбокс сходится: зоны, журнал, пары и выезды на месте")
    return 0


if __name__ == "__main__":
    sys.exit(main())
