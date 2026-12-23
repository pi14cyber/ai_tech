#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Стратегия: цели человека (O-NNN), планы исполнения (P) и сводки (B).

Одна зона `workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/`:
    objectives.json      — канон целей человека O-NNN (единственный источник истины)
    OBJECTIVES.md        — генерируемое представление для чтения
    method.md            — форма метода m5 (создаётся при планировании)
    plans/P-NNN.md       — планы исполнения: шаги, сроки, доказательства
    week-summaries/B-NNN.md — недельные сводки: прогресс, уверенность, риски, решение человека, следующий шаг

Важно: это цели ЧЕЛОВЕКА (стратегия). Цель агента в харнессе — `/goal` оболочки и
`workspace/n0001_ai_tech/n0001_workspace/artifacts/state.md`; проектные планы задач (task-master, BMAD, GSD, Spec Kit, beads) —
внешний слой. Не путать и не дублировать.

    python kit/checks/tests/strategy.py новая-цель "Название" --контур внутренний --критерий "..."
    python kit/checks/tests/strategy.py новый-план "Название" --цель O-001 --метод p2-okr
    python kit/checks/tests/strategy.py сводка --план P-001
    python kit/checks/tests/strategy.py проверить | статус

Только stdlib. Коды: 0 — сделано; 1 — отказ/расхождение; 2 — сбой.
"""

from __future__ import annotations

import argparse
import datetime
import importlib.util
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve()
ROOT = HERE.parent.parent.parent.parent
WS = ROOT / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts"
STRATEGY = WS / "strategy"
PLANS = STRATEGY / "plans"
WEEK_SUMMARIES = STRATEGY / "week-summaries"
OBJ_JSON = STRATEGY / "objectives.json"
OBJ_MD = STRATEGY / "OBJECTIVES.md"
TPL = ROOT / "kit" / "templates"

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

ZONE_README = """# Стратегия: цели, планы и сводки

Одна зона для целей **человека** (не путать с целью агента в харнессе):

| Слой | Где | Кто ведёт |
|---|---|---|
| Цели человека O-NNN | `objectives.json` (канон) + `OBJECTIVES.md` (генерируется) | агент по решению человека |
| Форма метода m5 | `method.md` | агент по шаблону `kit/templates/management/planning.md` |
| Планы исполнения P-NNN | `plans/P-NNN.md` + `plans/README.md` | агент и человек |
| Сводки B-NNN | `week-summaries/B-NNN.md` + `week-summaries/README.md` | агент генерирует; «Решение человека» — человек |

Не путать слои: `/goal` оболочки и `workspace/n0001_ai_tech/n0001_workspace/artifacts/state.md` — рантайм-цель агента на сессию
(одно исполнение, раунды, лимиты); O-NNN здесь — стратегическая цель человека на месяцы;
проектные планы задач (task-master, BMAD, GSD, Spec Kit, beads) — внешний слой, мы его не
копируем. В `/goal` ставится задача сессии, а не копия O-NNN.

Правила: один объект `objectives.json` — одна цель (ID `O-NNN`, поле `revision` растёт при
изменении); один план — файл `plans/P-NNN.md`; одна сводка — файл `week-summaries/B-NNN.md`.
`objectives.json` руками не правится: только `strategy.py`. «Решение человека» в сводке
заполняет только человек (агент может вписать дословную цитату с датой). Проверка —
`kit/checks/tests/verify_strategy.py`.

## Команды

- `python kit/checks/tests/strategy.py новая-цель "Название" --контур внутренний|внешний --критерий "..."`
- `python kit/checks/tests/strategy.py новый-план "Название" --цель O-001 --метод p2-okr`
- `python kit/checks/tests/strategy.py сводка [--план P-001] [--решение "..."] [--уверенность зелёная]`
- `python kit/checks/tests/strategy.py проверить | статус`
"""
PLAN_HEADER = "# Планы\n\nРеестр планов исполнения: один план — один файл `P-NNN.md` по шаблону `kit/templates/management/plan.md`.\n\n| ID | План | Цель | Статус | Метод | Файл |\n|---|---|---|---|---|---|\n"
WEEK_SUMMARY_HEADER = "# Сводки\n\nРеестр сводок исполнения: одна сводка — один файл `B-NNN.md` по шаблону `kit/templates/management/week-summary.md`.\n\n| ID | Дата | План | Статус | Файл |\n|---|---|---|---|---|\n"
ITEM_RE = re.compile(r"^- \[([ xX])\]\s+(.*)$")
CONFIDENCE = ("не оценена", "зелёная", "жёлтая", "красная")


def read(path: Path) -> str:
    return path.read_text(encoding="utf-8", errors="replace")


def write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8", newline="\n")


def ensure_dirs() -> None:
    STRATEGY.mkdir(parents=True, exist_ok=True)
    if not (STRATEGY / "README.md").exists():
        write(STRATEGY / "README.md", ZONE_README)
    for folder, header in ((PLANS, PLAN_HEADER), (WEEK_SUMMARIES, WEEK_SUMMARY_HEADER)):
        folder.mkdir(parents=True, exist_ok=True)
        if not (folder / "README.md").exists():
            write(folder / "README.md", header)


def load_objectives() -> list[dict]:
    if not OBJ_JSON.exists():
        return []
    data = json.loads(read(OBJ_JSON))
    return list(data.get("objectives", [])) if isinstance(data, dict) else []


def save_objectives(objectives: list[dict]) -> None:
    write(OBJ_JSON, json.dumps({"version": 1, "objectives": objectives}, ensure_ascii=False, indent=2) + "\n")
    write(OBJ_MD, render_objectives_md(objectives))


def render_objectives_md(objectives: list[dict]) -> str:
    lines = ["# Цели человека (сгенерировано)", "",
             "Источник — `workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/objectives.json`; руками не править. Это стратегические "
             "цели человека (O-NNN), а не `/goal` агента в харнессе. Проверка — "
             "`python kit/checks/tests/verify_strategy.py`.", "",
             "| ID | Цель | Контур | Статус | Горизонт | Критерий | Планы | Рев. |",
             "|---|---|---|---|---|---|---|---|"]
    for obj in objectives:
        plans = ", ".join((obj.get("links") or {}).get("plans", [])) or "—"
        lines.append("| %s | %s | %s | %s | %s | %s | %s | %s |" % (
            obj.get("id", "—"), obj.get("title", "—"), obj.get("contour", "—"),
            obj.get("status", "—"), obj.get("horizon", "—"), obj.get("criterion", "—"),
            plans, obj.get("revision", 1)))
    lines += ["", "Целей: %d." % len(objectives), ""]
    return "\n".join(lines)


def next_id(prefix: str, folder: Path) -> str:
    nums = [int(m.group(1)) for p in folder.glob(prefix + "-*.md") if (m := re.match(prefix + r"-(\d+)\.md$", p.name))]
    return "%s-%03d" % (prefix, (max(nums) + 1) if nums else 1)


def append_row(folder: Path, row: str) -> None:
    write(folder / "README.md", read(folder / "README.md").rstrip("\n") + "\n" + row + "\n")


def today() -> str:
    return datetime.date.today().strftime("%d.%m.%Y")


def cmd_new_objective(args) -> int:
    ensure_dirs()
    objectives = load_objectives()
    nums = [int(o["id"].split("-")[1]) for o in objectives if re.match(r"O-\d{3}$", str(o.get("id", "")))]
    oid = "O-%03d" % ((max(nums) + 1) if nums else 1)
    criterion = args.критерий or "(не задан — уточнить у человека)"
    objective = {"id": oid, "revision": 1, "title": args.название, "status": "активна",
                 "contour": args.контур, "horizon": args.горизонт or "—", "criterion": criterion,
                 "links": {"requests": args.связь.split(",") if args.связь else [], "plans": []},
                 "review": {"trigger": "—", "decision": ""}, "created": today(), "updated": today()}
    objectives.append(objective)
    save_objectives(objectives)
    print("цель человека создана: %s → workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/objectives.json (+ OBJECTIVES.md)" % oid)
    return 0


def cmd_new_plan(args) -> int:
    ensure_dirs()
    objectives = load_objectives()
    if not any(o.get("id") == args.цель for o in objectives):
        print("ИТОГ: 1 — цель %s не найдена в workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/objectives.json" % args.цель)
        return 1
    pid = next_id("P", PLANS)
    text = read(TPL / "plan.md")
    text = text.replace("# План P-NNN: название", "# План %s: %s" % (pid, args.название))
    text = text.replace("**ID:** P-NNN", "**ID:** %s" % pid)
    text = text.replace("**Цель:** O-NNN", "**Цель:** %s" % args.цель)
    text = text.replace("**Статус:** черновик / в работе / выполнен / остановлен", "**Статус:** в работе")
    text = text.replace("**Метод:** p1-five-whys / p2-okr / p3-rice / —", "**Метод:** %s" % args.метод)
    text = text.replace("**Дата создания:** ГГГГ-ММ-ДД", "**Дата создания:** %s" % today())
    text = text.replace("**Следующий пересмотр:** ГГГГ-ММ-ДД", "**Следующий пересмотр:** —")
    write(PLANS / (pid + ".md"), text)
    append_row(PLANS, "| %s | %s | %s | в работе | %s | `%s` |" % (pid, args.название.replace("|", "/"), args.цель, args.метод, "workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/plans/%s.md" % pid))
    for obj in objectives:
        if obj.get("id") == args.цель:
            obj.setdefault("links", {}).setdefault("plans", [])
            if pid not in obj["links"]["plans"]:
                obj["links"]["plans"].append(pid)
            obj["revision"] = int(obj.get("revision", 1)) + 1
            obj["updated"] = today()
    save_objectives(objectives)
    print("план создан: %s → workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/plans/%s.md" % (pid, pid))
    return 0


def plan_steps(text: str) -> list[dict]:
    steps = []
    for line in text.splitlines():
        match = ITEM_RE.match(line.strip())
        if match:
            done = match.group(1).lower() == "x"
            body = match.group(2).strip()
            title = re.split(r"\s+—\s+срок:", body)[0].strip()
            dm = re.search(r"срок:\s*(\d{2}\.\d{2}\.\d{4})", body)
            em = re.search(r"доказательство:\s*(.*)$", body)
            steps.append({"done": done, "title": title, "due": dm.group(1) if dm else "",
                          "evidence": em.group(1).strip() if em else ""})
    return steps


def plan_field(text: str, name: str) -> str:
    match = re.search(r"\*\*%s:\*\*\s*([^\n]*)" % re.escape(name), text)
    return (match.group(1) if match else "").strip()


def cmd_brief(args) -> int:
    ensure_dirs()
    plan_files = sorted(PLANS.glob("P-*.md"))
    if args.план:
        plan_files = [p for p in plan_files if p.stem == args.план]
    elif not plan_files:
        print("ИТОГ: 1 — планов нет: сначала `новый-план`")
        return 1
    if args.план and not plan_files:
        print("ИТОГ: 1 — план %s не найден" % args.план)
        return 1
    confidence = args.уверенность or "не оценена"
    created = []
    for plan_file in plan_files:
        ptext = read(plan_file)
        pid = plan_file.stem
        oid = plan_field(ptext, "Цель")
        steps = plan_steps(ptext)
        if not steps:
            print("ИТОГ: 1 — в %s нет шагов; сводку не собрать" % pid)
            return 1
        done = [s for s in steps if s["done"]]
        todo = [s for s in steps if not s["done"]]
        bid = next_id("B", WEEK_SUMMARIES)
        lines = ["# Сводка %s на %s" % (bid, today()), "",
                 "**ID:** %s" % bid, "**Дата:** %s" % today(), "**План:** %s" % pid,
                 "**Цель:** %s" % (oid or "—"), "**Статус:** черновик",
                 "**Уверенность:** %s" % confidence, "",
                 "## Прогресс", "", "- Выполнено %d из %d." % (len(done), len(steps))]
        for step in done:
            lines.append("  - [x] %s — доказательство: %s" % (step["title"], step["evidence"] or "—"))
        lines += ["", "## Что не сделано", ""]
        if todo:
            for step in todo:
                due = (" (срок: %s)" % step["due"]) if step["due"] else ""
                lines.append("- [ ] %s%s" % (step["title"], due))
        else:
            lines.append("- всё выполнено")
        risks = []
        in_risks = False
        for raw in ptext.splitlines():
            if raw.strip().startswith("## Риски и блокеры"):
                in_risks = True
                continue
            if in_risks and raw.strip().startswith("## "):
                break
            if in_risks and raw.strip().startswith("- "):
                value = raw.strip()[2:].strip()
                if value and not value.startswith("("):
                    risks.append(value)
        lines += ["", "## Риски и блокеры", ""] + (["- " + r for r in risks] or ["- нет"])
        lines += ["", "## Решение человека", ""]
        if args.решение:
            lines.append("- %s (записано агентом по словам человека, %s)" % (args.решение, today()))
        else:
            lines.append("(заполняет человек: продолжать / изменить / остановить; пусто — решения не было)")
        next_step = ("- " + todo[0]["title"]) if todo else "- план выполнен: передать человеку и закрыть цель"
        lines += ["", "## Следующий шаг", "", next_step, ""]
        write(WEEK_SUMMARIES / (bid + ".md"), "\n".join(lines))
        append_row(WEEK_SUMMARIES, "| %s | %s | %s | черновик | `%s` |" % (bid, today(), pid, "workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/week-summaries/%s.md" % bid))
        created.append("workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/week-summaries/%s.md" % bid)
    print("сводка создана: " + ", ".join(created))
    return 0


def cmd_check(_args) -> int:
    spec = importlib.util.spec_from_file_location("verify_strategy", HERE.parent / "verify_strategy.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.main()


def cmd_status(_args) -> int:
    objectives = load_objectives() if STRATEGY.is_dir() else []
    plans = sorted(PLANS.glob("P-*.md")) if PLANS.is_dir() else []
    summaries = sorted(WEEK_SUMMARIES.glob("B-*.md")) if WEEK_SUMMARIES.is_dir() else []
    print("целей человека: %d" % len(objectives))
    print("планов: %d" % len(plans))
    print("сводок: %d" % len(summaries))
    return 0


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Стратегия: цели человека, планы и сводки (workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/)")
    sub = parser.add_subparsers(dest="cmd", required=True)
    objective = sub.add_parser("новая-цель")
    objective.add_argument("название")
    objective.add_argument("--контур", choices=("внешний", "внутренний"), default="внешний")
    objective.add_argument("--горизонт", default="")
    objective.add_argument("--критерий", default="")
    objective.add_argument("--связь", default="", help="ID запросов через запятую, например R-009,R-025")
    objective.set_defaults(func=cmd_new_objective)
    plan = sub.add_parser("новый-план")
    plan.add_argument("название")
    plan.add_argument("--цель", required=True)
    plan.add_argument("--метод", default="—")
    plan.set_defaults(func=cmd_new_plan)
    brief = sub.add_parser("сводка")
    brief.add_argument("--план", default="")
    brief.add_argument("--решение", default="")
    brief.add_argument("--уверенность", choices=CONFIDENCE, default="")
    brief.set_defaults(func=cmd_brief)
    sub.add_parser("проверить").set_defaults(func=cmd_check)
    sub.add_parser("статус").set_defaults(func=cmd_status)
    args = parser.parse_args(argv)
    try:
        return args.func(args)
    except Exception as error:
        print("ИТОГ: 2 — команда strategy упала: %s" % error)
        return 2


if __name__ == "__main__":
    sys.exit(main())
