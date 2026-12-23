#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Проверка формы плана: шаблон и заполненный `workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/method.md`.

Зачем: слой планирования (`m5-planning-router`, `p1-five-whys`, `p2-okr`,
`p3-rice`) пишет план в файл, а не в чат. Пока форму сверял только агент
глазами, поэтому пропущенный метод, пустая корневая причина или арифметика
RICE, посчитанная в голове, оставались незамеченными.

Что проверяет:

1. `kit/templates/management/planning.md` существует и содержит обязательные блоки:
   задача, метод, корневая причина, цель и результаты, приоритеты,
   план проверки, обратимость и пересмотр.
2. `workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/method.md` нет — проверять нечего, код 0.
3. Заполненный план: есть поля «Следствие или цель», «Метод», «Обратимость»,
   «Триггер пересмотра»; метод выбран один.
4. Метод «пять почему»: минимум два непустых «Почему N», заполнены
   «Корневая причина» и «Что проверим».
5. Метод OKR: в таблице результатов есть строка с текущим значением и целью
   (число или `[допущение]`).
6. Метод RICE: в таблице приоритетов у каждой строки пересчитывается
   `RICE = Reach × Impact × Confidence / Effort`; расхождение больше 0.01 —
   план расходится с арифметикой.
7. «План проверки»: у каждой строки заполнено «как поймём, что сработало».

Чего не проверяет: качество выбранного метода, честность оценок и Reach —
это работа человека и судьи; смысл плана не оценивается.

Коды возврата: 0 — форма сходится или плана нет; 1 — расхождения;
2 — нет шаблона или проверка не может прочитать файл.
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
TEMPLATE = os.path.join(KIT, "templates", "management", "planning.md")
PLAN = os.path.join(ROOT, "workspace", "n0001_ai_tech", "n0001_workspace", "artifacts", "planning.md")
REQUIRED_BLOCKS = ("## Что за задача", "## Метод", "## Корневая причина",
                   "## Цель и результаты", "## Приоритеты", "## План проверки",
                   "## Обратимость и пересмотр")
REQUIRED_FIELDS = ("Следствие или цель", "Метод", "Обратимость", "Триггер пересмотра")
METHODS = (("five_whys", ("5 Whys", "пять почему", "пять почему?")),
           ("okr", ("OKR",)),
           ("rice", ("RICE",)))
NUMBER_RE = re.compile(r"-?\d+(?:[.,]\d+)?")


def read(path):
    with open(path, "r", encoding="utf-8", errors="replace") as handle:
        return handle.read()


def section(text, title):
    """Текст раздела от заголовка `title` до следующего заголовка уровня 2."""
    lines = text.splitlines()
    start = None
    for index, line in enumerate(lines):
        if line.strip().startswith(title):
            start = index + 1
            continue
        if start is not None and line.startswith("## "):
            return "\n".join(lines[start:index])
    if start is None:
        return ""
    return "\n".join(lines[start:])


def table_rows(text):
    """Строки markdown-таблицы как списки ячеек; разделители пропускаются."""
    rows = []
    for line in text.splitlines():
        line = line.strip()
        if not line.startswith("|"):
            continue
        cells = [cell.strip() for cell in line.strip("|").split("|")]
        if all(re.fullmatch(r":?-{2,}:?", cell) for cell in cells if cell):
            continue
        rows.append(cells)
    return rows


def cell_number(value):
    """Число из ячейки: «1 500», «80%», «0,8»; None, если числа нет."""
    match = NUMBER_RE.search((value or "").replace("\u00a0", " "))
    if not match:
        return None
    try:
        return float(match.group(0).replace(",", "."))
    except ValueError:
        return None


def opened(value):
    """Ячейка заполнена: не пустая и не заглушка шаблона."""
    text = (value or "").strip()
    return bool(text) and text not in ("—", "-", "…", "...") and "выбран" not in text


def method_of(plan):
    """Выбранный метод из блока «Метод»: (ключ, запись) или (None, None)."""
    for row in table_rows(section(plan, "## Метод")):
        joined = " ".join(row)
        for key, markers in METHODS:
            if any(marker in joined for marker in markers):
                # Строка шаблона перечисляет все методы — это не выбор.
                if sum(1 for _k, names in METHODS for name in names if name in joined) > 1:
                    continue
                if any(opened(cell) for cell in row):
                    return key, joined
    return None, None


def check_template():
    problems = []
    if not os.path.isfile(TEMPLATE):
        return ["нет шаблона kit/templates/management/planning.md"], True
    text = read(TEMPLATE)
    for block in REQUIRED_BLOCKS:
        if block not in text:
            problems.append("kit/templates/management/planning.md — нет блока «%s»" % block)
    return problems, False


def check_plan(text):
    problems = []
    for field in REQUIRED_FIELDS:
        if field not in text:
            problems.append("workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/method.md — нет поля «%s»" % field)
    key, name = method_of(text)
    if key is None:
        problems.append("workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/method.md — метод не выбран в блоке «Метод»")
        return problems
    if key == "five_whys":
        problems.extend(check_five_whys(text))
    elif key == "okr":
        problems.extend(check_okr(text))
    else:
        problems.extend(check_rice(text))
    problems.extend(check_steps(text))
    return problems


def check_five_whys(text):
    problems = []
    block = section(text, "## Корневая причина")
    answers = re.findall(r"Почему\s*\d\s*:?\s*(.*)", block)
    filled = [answer for answer in answers if opened(answer)]
    if len(filled) < 2:
        problems.append("workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/method.md — у пяти почему меньше двух заполненных «Почему N»")
    for field in ("Корневая причина", "Что проверим"):
        match = re.search(field + r"\s*:?\s*(.*)", block)
        if not match or not opened(match.group(1)):
            problems.append("workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/method.md — не заполнено «%s»" % field)
    return problems


def check_okr(text):
    problems = []
    rows = table_rows(section(text, "## Цель и результаты"))
    data = [row for row in rows[1:] if len(row) >= 3 and opened(row[0])]
    good = []
    for row in data:
        baseline = cell_number(row[1]) if len(row) > 1 else None
        target = cell_number(row[2]) if len(row) > 2 else None
        if (baseline is not None and target is not None) or "[допущение]" in " ".join(row):
            good.append(row)
    if not good:
        problems.append("workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/method.md — у OKR нет ни одного результата с текущим значением и целью")
    return problems


def check_rice(text):
    problems = []
    rows = table_rows(section(text, "## Приоритеты"))
    data = [row for row in rows[1:] if len(row) >= 6 and opened(row[0])]
    if not data:
        problems.append("workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/method.md — у RICE нет ни одной заполненной строки")
        return problems
    for row in data:
        numbers = [cell_number(cell) for cell in row[1:5]]
        stated = cell_number(row[5]) if len(row) > 5 else None
        if any(number is None or number <= 0 for number in numbers[:3]) or numbers[3] is None or numbers[3] <= 0:
            if "[допущение]" not in " ".join(row):
                problems.append("workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/method.md — в строке «%s» RICE не хватает числа оценок"
                                % row[0])
            continue
        reach, impact, confidence, effort = numbers
        expected = reach * impact * (confidence / 100.0) / effort
        if stated is None:
            problems.append("workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/method.md — в строке «%s» не записан RICE" % row[0])
        elif abs(expected - stated) > 0.01:
            problems.append("workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/method.md — строка «%s»: записано %.2f, по формуле %.2f"
                            % (row[0], stated, expected))
    return problems


def check_steps(text):
    problems = []
    rows = table_rows(section(text, "## План проверки"))
    data = [row for row in rows[1:] if len(row) >= 3 and opened(row[0])]
    if not data:
        problems.append("workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/method.md — нет ни одного шага в «План проверки»")
        return problems
    for row in data:
        if not opened(row[2]):
            problems.append("workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/method.md — у шага «%s» не сказано, как поймём, что сработало"
                            % row[0])
    return problems


def main():
    problems, broken = check_template()
    if broken:
        print("ИТОГ: 2 — нет шаблона формы плана")
        return 2
    checked = "шаблон"
    if os.path.isfile(PLAN):
        try:
            text = read(PLAN)
        except OSError as error:
            print("ИТОГ: 2 — не читается workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/method.md: %s" % error)
            return 2
        checked = "шаблон и workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/method.md"
        problems.extend(check_plan(text))
    print("проверено: %s" % checked)
    for line in problems:
        print("РАСХОЖДЕНИЕ: %s" % line)
    if problems:
        print("\nИТОГ: 1 — форма плана расходится (%d)" % len(problems))
        return 1
    print("\nИТОГ: 0 — форма плана сходится")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except SystemExit:
        raise
    except Exception as error:
        print("ИТОГ: 2 — проверка упала: %s" % error)
        sys.exit(2)
