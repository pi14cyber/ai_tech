#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""RICE: локальный расчёт порядка вариантов.

Зачем: формула RICE = (Reach × Impact × Confidence) / Effort простая, но модель
ошибается в арифметике и сортировке, а таблица из десяти строк руками считается
долго. Скрипт считает то, что должно считаться машиной, и не ходит в сеть:
запускается локально, зависимостей нет.

Что делает:
 1. Принимает варианты из CSV (заголовок `feature,reach,impact,confidence,effort`)
    или по одной строке флагом `--item "имя,reach,impact,confidence,effort"`.
 2. Проверяет оценки: Reach > 0, Impact из шкалы 0.25/0.5/1/2/3, Confidence
    50/80/100 процентов (или 0.5/0.8/1.0), Effort > 0.
 3. Считает RICE, сортирует по убыванию и печатает таблицу.
 4. `--sensitivity` пересчитывает порядок при Confidence ±20 процентов и
    показывает, у каких строк порядок неустойчив: разница меньше десяти
    процентов — это шум, а не сигнал.
 5. `--json` выдаёт машиночитаемый результат для записи в файл.

Чего не делает: не выбирает за человека, не оценивает Reach и Impact за него,
не сравнивает несравнимые типы работ. Порядок — вход в разговор, а не решение.

Коды возврата: 0 — посчитано; 1 — есть строки с неверными оценками;
2 — нечего считать или ошибка запуска.
"""

import argparse
import csv
import json
import os
import sys

try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass

IMPACT_SCALE = (0.25, 0.5, 1.0, 2.0, 3.0)
CONFIDENCE_SCALE = (50.0, 80.0, 100.0)
COLUMNS = ("feature", "reach", "impact", "confidence", "effort")


def parse_number(text, field):
    """Число из строки; ValueError с человеческим текстом, а не трейсбек."""
    value = (text or "").strip().replace(",", ".")
    if value in ("", "—", "-"):
        raise ValueError("%s: пустое значение" % field)
    try:
        return float(value)
    except ValueError:
        raise ValueError("%s: «%s» — не число" % (field, text))


def normalize_confidence(value):
    """Confidence в процентах: 0.5/0.8/1.0 принимаются как 50/80/100."""
    if value <= 1.0:
        value = value * 100.0
    return value


def validate(row):
    """Проверка одной строки. Возвращает (оценки, список замечаний)."""
    notes = []
    reach = parse_number(row["reach"], "reach")
    impact = parse_number(row["impact"], "impact")
    confidence = normalize_confidence(parse_number(row["confidence"], "confidence"))
    effort = parse_number(row["effort"], "effort")
    if reach <= 0:
        notes.append("reach должен быть больше нуля")
    if impact not in IMPACT_SCALE:
        notes.append("impact вне шкалы 0.25/0.5/1/2/3")
    if confidence not in CONFIDENCE_SCALE:
        notes.append("confidence вне шкалы 50/80/100 процентов")
    if effort <= 0:
        notes.append("effort должен быть больше нуля")
    return (reach, impact, confidence, effort), notes


def rice(reach, impact, confidence, effort):
    return reach * impact * (confidence / 100.0) / effort


def score(rows):
    """Считает RICE. Возвращает (результаты, ошибки)."""
    results, errors = [], []
    for row in rows:
        try:
            numbers, notes = validate(row)
        except ValueError as error:
            errors.append("%s: %s" % (row["feature"], error))
            continue
        if notes:
            errors.append("%s: %s" % (row["feature"], "; ".join(notes)))
            continue
        reach, impact, confidence, effort = numbers
        results.append({
            "feature": row["feature"],
            "reach": reach,
            "impact": impact,
            "confidence": confidence,
            "effort": effort,
            "rice": round(rice(reach, impact, confidence, effort), 2),
        })
    results.sort(key=lambda item: (-item["rice"], item["feature"].lower()))
    return results, errors


def ranks(results):
    """Место каждой строки в отсортированном списке."""
    return {item["feature"]: index + 1 for index, item in enumerate(results)}


def sensitivity(results):
    """Порядок при Confidence ±20 процентов: у каких строк он держится.

    Возвращает список словарей: имя, нижняя и верхняя граница RICE, границы
    порядка. Если интервал порядка шире одной позиции — вывод неустойчив.
    """
    low, high = [], []
    for item in results:
        base = item["confidence"]
        low.append(dict(item, rice=round(rice(item["reach"], item["impact"],
                                              max(0.0, base - 20.0), item["effort"]), 2)))
        high.append(dict(item, rice=round(rice(item["reach"], item["impact"],
                                               min(100.0, base + 20.0), item["effort"]), 2)))
    low.sort(key=lambda item: (-item["rice"], item["feature"].lower()))
    high.sort(key=lambda item: (-item["rice"], item["feature"].lower()))
    low_ranks, high_ranks = ranks(low), ranks(high)
    out = []
    for item in results:
        name = item["feature"]
        out.append({
            "feature": name,
            "rice": item["rice"],
            "rice_low": round(rice(item["reach"], item["impact"],
                                   max(0.0, item["confidence"] - 20.0), item["effort"]), 2),
            "rice_high": round(rice(item["reach"], item["impact"],
                                    min(100.0, item["confidence"] + 20.0), item["effort"]), 2),
            "rank_best": min(low_ranks[name], high_ranks[name]),
            "rank_worst": max(low_ranks[name], high_ranks[name]),
            "stable": min(low_ranks[name], high_ranks[name]) == max(low_ranks[name], high_ranks[name]),
        })
    return out


def read_csv(path):
    if not os.path.isfile(path):
        raise SystemExit("ИТОГ: 2 — нет файла %s" % path)
    with open(path, "r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        header = [name.strip().lower() for name in (reader.fieldnames or [])]
        missing = [name for name in COLUMNS if name not in header]
        if missing:
            raise SystemExit("ИТОГ: 2 — в CSV нет колонок: %s (нужны %s)"
                             % (", ".join(missing), ", ".join(COLUMNS)))
        rows = []
        for raw in reader:
            rows.append({name: (raw.get(name) or "").strip() for name in COLUMNS})
    return rows


def read_items(items):
    rows = []
    for item in items:
        parts = [part.strip() for part in item.split(",")]
        if len(parts) != 5:
            raise SystemExit("ИТОГ: 2 — строка --item должна быть "
                             "«имя,reach,impact,confidence,effort»: %s" % item)
        rows.append(dict(zip(COLUMNS, parts)))
    return rows


def print_table(results, unstable):
    width = max([len(item["feature"]) for item in results] + [len("вариант")])
    print("%-*s %8s %7s %10s %7s %10s" % (width, "вариант", "reach", "impact",
                                          "confidence", "effort", "RICE"))
    print("-" * (width + 45))
    for item in results:
        print("%-*s %8.1f %7.2f %10.0f %7.2f %10.2f" % (
            width, item["feature"], item["reach"], item["impact"],
            item["confidence"], item["effort"], item["rice"]))
    if unstable is not None:
        print("")
        print("чувствительность (Confidence ±20):")
        for item in unstable:
            mark = "" if item["stable"] else "  ← порядок держится не на счёте"
            print("  %-*s RICE %8.2f…%8.2f, место %d…%d%s" % (
                width, item["feature"], item["rice_low"], item["rice_high"],
                item["rank_best"], item["rank_worst"], mark))


def main():
    parser = argparse.ArgumentParser(
        description="Локальный расчёт RICE: порядок вариантов при нехватке ресурса.")
    parser.add_argument("--csv", help="CSV с заголовком feature,reach,impact,confidence,effort")
    parser.add_argument("--item", action="append", default=[],
                        help="строка «имя,reach,impact,confidence,effort»; можно повторять")
    parser.add_argument("--sensitivity", action="store_true",
                        help="пересчитать порядок при Confidence ±20 процентов")
    parser.add_argument("--json", action="store_true", help="выдать результат в JSON")
    args = parser.parse_args()

    if not args.csv and not args.item:
        print("ИТОГ: 2 — нечего считать: передайте --csv или --item")
        return 2
    try:
        rows = (read_csv(args.csv) if args.csv else []) + read_items(args.item)
    except SystemExit as error:
        print(error)
        return 2
    if not rows:
        print("ИТОГ: 2 — после чтения не осталось ни одной строки")
        return 2

    results, errors = score(rows)
    unstable = sensitivity(results) if args.sensitivity and results else None
    if args.json:
        payload = {"results": results}
        if unstable is not None:
            payload["sensitivity"] = unstable
        print(json.dumps(payload, ensure_ascii=False, indent=2))
    elif results:
        print_table(results, unstable)

    for line in errors:
        print("ЗАМЕЧАНИЕ: %s" % line)
    if errors:
        print("\nИТОГ: 1 — строк с ошибками: %d, посчитано: %d" % (len(errors), len(results)))
        return 1
    if not results:
        print("\nИТОГ: 2 — ни одной корректной строки")
        return 2
    weak = [item["feature"] for item in (unstable or []) if not item["stable"]]
    if weak:
        print("\nИТОГ: 0 — посчитано строк: %d; порядок неустойчив у: %s"
              % (len(results), ", ".join(weak)))
    else:
        print("\nИТОГ: 0 — посчитано строк: %d" % len(results))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        print("ИТОГ: 2 — прервано")
        sys.exit(2)
