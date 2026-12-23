#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Eval покрытия: precision/recall/F1 на парных кейсах «покрыто / не покрыто».

Парные кейсы (pos — должен быть `покрыто (уверенно)`, neg — `не покрыто`) проверяют
калибровку `capability.py`: ложные отказы и ложные попытки считаются раздельно,
как в практике маршрутизации/abstention (см. F-039, F-040). `возможно` — отдельный
исход: не покрытие, но и не отказ.

    python kit/checks/tests/eval_capability.py
    python kit/checks/tests/eval_capability.py --strict   # код 1 при ложных срабатываниях

Только stdlib. Коды: 0 — eval выполнен; 1 — --strict и есть ошибки; 2 — сбой.
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve()
ROOT = HERE.parent.parent.parent.parent
SCRIPT = HERE.parent / "capability.py"

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

POS = [
    "распознать pdf в таблицу",
    "сделать excel отчёт",
    "посчитать RICE приоритеты",
    "поставить OKR на квартал",
    "сформулировать гипотезу HADI",
    "провести интервью с пользователем",
    "проверить запрос на предвалидацию",
    "выбрать поле по фильтру",
    "создать новый навык",
    "проверить отчёт судьи",
    "разобрать инбокс",
]
NEG = [
    "настроить капчу",
    "собрать лендинг",
    "найти инвестора",
    "настроить stripe",
    "сделать анимацию интерфейса",
    "написать музыку",
    "qwerty zxcvbn",
]
VERDICT = re.compile(r"решение:\s*(.+)")


def verdict(query: str) -> str:
    result = subprocess.run([sys.executable, str(SCRIPT), query], cwd=str(ROOT),
                            capture_output=True, text=True, encoding="utf-8", errors="replace")
    match = VERDICT.search(result.stdout or "")
    text = (match.group(1) if match else "не покрыто").strip()
    if text.startswith("покрыто"):
        return "covered"
    if text.startswith("возможно"):
        return "maybe"
    return "not"


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Eval покрытия capability.py")
    parser.add_argument("--strict", action="store_true", help="код 1 при ложных срабатываниях")
    args = parser.parse_args(argv)
    try:
        tp = fn = fp = tn = 0
        maybe_pos = maybe_neg = 0
        errors: list[str] = []
        for q in POS:
            v = verdict(q)
            if v == "covered":
                tp += 1
            elif v == "maybe":
                fn += 1
                maybe_pos += 1
                errors.append("ложный отказ (возможно): %s" % q)
            else:
                fn += 1
                errors.append("ложный отказ: %s" % q)
        for q in NEG:
            v = verdict(q)
            if v == "not":
                tn += 1
            elif v == "maybe":
                maybe_neg += 1
                errors.append("неопределённо на негативе: %s" % q)
            else:
                fp += 1
                errors.append("ложная попытка: %s" % q)
        precision = tp / (tp + fp) if (tp + fp) else 0.0
        recall = tp / (tp + fn) if (tp + fn) else 0.0
        f1 = 2 * precision * recall / (precision + recall) if (precision + recall) else 0.0
        print("кейсов: %d (pos %d, neg %d)" % (len(POS) + len(NEG), len(POS), len(NEG)))
        print("TP %d, FN %d, FP %d, TN %d | «возможно»: pos %d, neg %d" % (tp, fn, fp, tn, maybe_pos, maybe_neg))
        print("precision %.2f, recall %.2f, F1 %.2f" % (precision, recall, f1))
        for line in errors:
            print("  ошибка: %s" % line)
        if not errors:
            print("ошибок нет")
        if args.strict and (fp or fn):
            return 1
        return 0
    except Exception as error:
        print("ИТОГ: 2 — eval покрытия упал: %s" % error)
        return 2


if __name__ == "__main__":
    sys.exit(main())
