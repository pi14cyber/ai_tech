#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Детерминированный движок хода по таблице m2-work-router.

`m2-work-router/SKILL.md` — спецификация таблицы переходов; `turn.py` — её исполняемый
движок: читает `workspace/n0001_ai_tech/n0001_workspace/artifacts/state.md` и файлы шагов, применяет правила сверху вниз и
отдаёт ровно один целевой навык. Если состояние не распознано — возвращает
`m2-work-router` (ручной разбор по таблице), а не выбирает наугад.

    python kit/checks/tests/turn.py
    python kit/checks/tests/turn.py --json

Коды: 0 — шаг выбран; 2 — сбой (нет состояния/не читается). Только stdlib.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve()
ROOT = HERE.parent.parent.parent.parent
STATE = ROOT / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "state.md"
WS = ROOT / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts"

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


def field(text: str, name: str) -> str:
    match = re.search(r"\*\*%s:\*\*\s*([^\n]*)" % re.escape(name), text)
    return (match.group(1) if match else "").strip()


def has_any(names: tuple[str, ...]) -> bool:
    return any((WS / n).exists() for n in names)


def decide(state: str) -> tuple[str, str]:
    contour = field(state, "Контур").lower()
    need = field(state, "Нужен навык").strip()
    if need and not need.startswith("(") and need.lower() not in ("нет", "—", "-", "(нет)"):
        return "m1-repo-search", "нужен навык: %s — сначала глобальный поиск скиллов" % need
    step = field(state, "Текущий шаг").lower()
    branch = field(state, "Нужен документ или готовое решение").lower()
    contour = "" if contour.startswith(("(", "вписывает")) else contour
    if not state.strip():
        return "00-onboarding-interview", "нет состояния"
    if "онбординг" in step:
        return "00-onboarding-interview", "состояние: шаг онбординг"
    if "документ" in branch and "нет" not in branch:
        return "08-documents", "ветка: нужен документ"
    if "готовое" in branch and "нет" not in branch:
        return "m1-repo-search", "ветка: нужно готовое решение"
    if not contour:
        return "00-onboarding-interview", "контур пуст — спросить человека"
    if not (WS / "profile.md").exists():
        return "00-onboarding-interview", "профиля нет"
    if "рутин" in step and ("нет" in step or "затрудн" in step):
        return "00b-telemetry-setup", "данных о рутине нет"
    if not has_any(("field-choice.md", "field.md")):
        return "01-field-filter", "профиль есть, поле не выбрано"
    if not has_any(("hypothesis.md", "hypotheses.md")):
        return "02-hadi-hypothesis", "поле есть, гипотезы с критерием нет"
    if "внутренн" in contour and not has_any(("runs.md", "metrics.md")):
        return "00b-telemetry-setup", "внутренний контур: метрик и прогонов нет"
    if "внешн" in contour and not has_any(("prevalidation.md", "prevalidation-report.md")):
        return "03-prevalidation", "внешний контур: отчёта предвалидации нет"
    if not has_any(("mvp.md", "artifact.md", "artifact-report.md")):
        return "04-mvp-artifact", "артефакта нет"
    if not has_any(("judge-report.md", "judge.md")):
        return "m3-judge", "артефакт собран, отчёта судьи нет"
    if not has_any(("gate-report.md", "gate.md")):
        return "05-validation-gate", "артефакт проверен, гейта нет"
    if not has_any(("access.md", "outreach.md")):
        return "06-access", "гейт пройден, доступа к людям нет"
    if not has_any(("conversation.md", "interview-log.md")):
        return "07-conversation", "разговор ещё не проведён"
    if field(state, "Решение человека"):
        return "02-hadi-hypothesis", "вердикт вынесен — новый цикл"
    return "m2-work-router", "состояние не распознано — ручной разбор по таблице m2"


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Детерминированный выбор следующего шага")
    parser.add_argument("--json", action="store_true", help="вывод в JSON")
    parser.add_argument("--state", default=str(STATE), help="путь к state.md (для проверки)")
    args = parser.parse_args(argv)
    try:
        path = Path(args.state)
        state = path.read_text(encoding="utf-8", errors="replace") if path.exists() else ""
        skill, reason = decide(state)
        result = {"skill": skill, "reason": reason, "file": "kit/skills/%s/SKILL.md" % skill}
        if args.json:
            print(json.dumps(result, ensure_ascii=False, indent=2))
        else:
            print("ход: %s" % result["skill"])
            print("причина: %s" % result["reason"])
            print("навык: %s" % result["file"])
        return 0
    except Exception as error:
        print("ИТОГ: 2 — движок хода упал: %s" % error)
        return 2


if __name__ == "__main__":
    sys.exit(main())
