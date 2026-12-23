#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Оценка навыков: матрица прогона и проверка заполненного отчёта.

Зачем: машинная проверка `verify_skills.py` видит только шапку и размер навыка.
Срабатывает ли навык по своему триггеру и не грузится ли зря — не проверяет
ничего. После разбора promptfoo и lm-evaluation-harness взят главный приём:
случай = вход + ожидание + признак прохождения, а результат пишется файлом,
а не остаётся в чате.

Что делает (без сети и внешних API, только stdlib):

1. `--matrix` печатает матрицу прогона: на каждый навык из `kit/skills/INDEX.md`
   — имя, триггеры и три пронумерованных промпта-заготовки.
2. `--matrix-out ПУТЬ` пишет ту же матрицу в файл (по умолчанию
   `workspace/n0001_ai_tech/n0001_workspace/artifacts/eval/skills-matrix.md`; каталог создаётся).
3. `--check ПУТЬ` проверяет заполненный отчёт по форме
   `kit/templates/reviews/skill-eval.md`: имя навыка из набора, три промпта,
   результат по каждому, словарь вердиктов, счёт и дата.
4. `--json` выдаёт результат проверки машиночитаемо.

Чего не делает: не вызывает модели и не судит качество ответа. Прогон делает
человек или агент, инструмент готовит матрицу и проверяет форму отчёта.

Коды возврата: 0 — матрица собрана или отчёт полон; 1 — отчёт неполон;
2 — нечего проверять или ошибка запуска.
"""

import argparse
import json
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
INDEX = os.path.join(KIT, "skills", "INDEX.md")
VERDICTS = ("срабатывает", "срабатывает частично", "не срабатывает", "перегружает")
FIXES = ("триггер в шапке", "описание в реестре", "тело навыка", "ничего")
ROW_RE = re.compile(r"^\|\s*`([a-z0-9-]+)`\s*\|(.*)\|\s*$")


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


def parse_index():
    """Навыки из реестра: имя, «грузить когда», «не грузить когда»."""
    rows = []
    text = read(INDEX)
    for line in text.splitlines():
        match = ROW_RE.match(line.strip())
        if not match:
            continue
        cells = [cell.strip() for cell in match.group(2).split("|")]
        name = match.group(1)
        when = cells[0] if cells else ""
        when_not = cells[1] if len(cells) > 1 else ""
        rows.append({"name": name, "when": when, "when_not": when_not})
    return rows


def matrix_markdown(skills):
    lines = [
        "# Матрица прогона навыков",
        "",
        "**Как пользоваться.** По каждому навыку заполнить три промпта в отдельном файле",
        "формы `kit/templates/reviews/skill-eval.md` (копия в `workspace/n0001_ai_tech/n0001_workspace/artifacts/eval/skill-<имя>-<дата>.md`)",
        "и прогнать его человеком или агентом. Проверка формы:",
        "`python kit/checks/tests/eval_skills.py --check <файл>`.",
        "",
        "| Навык | Грузить, когда | Не грузить, когда | Промпт 1: срабатывание | Промпт 2: контекст | Промпт 3: отвлекающий |",
        "|---|---|---|---|---|---|",
    ]
    for skill in skills:
        lines.append("| `%s` | %s | %s | | | |" % (
            skill["name"], skill["when"], skill["when_not"]))
    lines.extend([
        "",
        "Правило: отвлекающий промпт обязателен. Навык, который грузится всегда,",
        "хуже отсутствующего: он тратит контекст и подменяет нужный навык.",
    ])
    return "\n".join(lines) + "\n"


def field(text, label):
    match = re.search(r"\*\*%s:?\*\*\s*(.*)" % re.escape(label), text)
    return match.group(1).strip() if match else ""


def check_report(text, skills):
    """Проверка заполненного отчёта. Возвращает (проблемы, сводка)."""
    problems = []
    names = {skill["name"] for skill in skills}
    name = field(text, "Имя")
    if not name:
        problems.append("нет поля «Имя»")
    elif name not in names:
        problems.append("навык «%s» не из kit/skills/INDEX.md" % name)
    prompts = re.findall(r"^\|\s*(\d)\s*\|", section(text, "## Три промпта"), re.MULTILINE)
    if not {"1", "2", "3"}.issubset(set(prompts)):
        problems.append("в таблице промптов нет всех трёх строк")
    rows = re.findall(r"^\|\s*(\d)\s*\|\s*([^|]*)\|\s*([^|]*)\|\s*([^|]*)\|",
                      section(text, "## Результат"), re.MULTILINE)
    worked, helped = 0, []
    for number, triggered, useful, _overload in rows:
        triggered = triggered.strip().lower()
        if triggered not in ("да", "нет"):
            problems.append("строка %s: «Сработал» должно быть «да» или «нет»" % number)
            continue
        if triggered == "да":
            worked += 1
        value = useful.strip()
        if value:
            try:
                score = int(value)
            except ValueError:
                score = 0
            if not 1 <= score <= 5:
                problems.append("строка %s: «Помогло» должно быть числом 1–5" % number)
            else:
                helped.append(score)
    if not rows:
        problems.append("нет таблицы результатов")
    verdict = field(text, "Вердикт")
    if verdict and verdict.split()[0].lower() not in [item.split()[0] for item in VERDICTS]:
        problems.append("вердикт «%s» не из словаря" % verdict)
    elif not verdict:
        problems.append("нет поля «Вердикт»")
    fix = field(text, "Что править")
    if fix and not any(item in fix.lower() for item in FIXES):
        problems.append("«Что править» — не из списка: триггер, описание, тело, ничего")
    summary = {
        "skill": name,
        "triggered": "%d из 3" % worked,
        "usefulness": round(sum(helped) / len(helped), 2) if helped else None,
        "verdict": verdict or None,
        "fix": fix or None,
    }
    return problems, summary


def main():
    parser = argparse.ArgumentParser(
        description="Офлайн-контур оценки навыков: матрица прогона и проверка отчёта.")
    parser.add_argument("--matrix", action="store_true", help="напечатать матрицу прогона")
    parser.add_argument("--matrix-out", metavar="PATH",
                        help="записать матрицу в файл (по умолчанию workspace/n0001_ai_tech/n0001_workspace/artifacts/eval/skills-matrix.md)")
    parser.add_argument("--check", metavar="PATH", help="проверить заполненный отчёт")
    parser.add_argument("--json", action="store_true", help="машиночитаемый вывод проверки")
    args = parser.parse_args()

    if not os.path.isfile(INDEX):
        print("ИТОГ: 2 — нет реестра kit/skills/INDEX.md")
        return 2
    skills = parse_index()
    if not skills:
        print("ИТОГ: 2 — в реестре нет ни одного навыка")
        return 2

    if args.check:
        if not os.path.isfile(args.check):
            print("ИТОГ: 2 — нет файла отчёта: %s" % args.check)
            return 2
        problems, summary = check_report(read(args.check), skills)
        if args.json:
            print(json.dumps({"problems": problems, "summary": summary},
                             ensure_ascii=False, indent=2))
        for line in problems:
            print("РАСХОЖДЕНИЕ: %s" % line)
        if problems:
            print("\nИТОГ: 1 — отчёт неполон (%d)" % len(problems))
            return 1
        print("навык: %s, срабатываний: %s, польза: %s, вердикт: %s"
              % (summary["skill"], summary["triggered"],
                 summary["usefulness"], summary["verdict"]))
        print("\nИТОГ: 0 — отчёт полон")
        return 0

    markdown = matrix_markdown(skills)
    if args.matrix_out:
        path = args.matrix_out
    elif args.matrix:
        path = None
    else:
        path = os.path.join(ROOT, "workspace", "n0001_ai_tech", "n0001_workspace", "artifacts", "eval", "skills-matrix.md")
    if path:
        folder = os.path.dirname(os.path.abspath(path))
        if folder and not os.path.isdir(folder):
            os.makedirs(folder, exist_ok=True)
        with open(path, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(markdown)
        print("матрица записана: %s (навыков %d)" % (path, len(skills)))
        print("ИТОГ: 0 — матрица готова")
        return 0
    print(markdown, end="")
    print("\nИТОГ: 0 — матрица готова, навыков %d" % len(skills))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        print("ИТОГ: 2 — прервано")
        sys.exit(2)
