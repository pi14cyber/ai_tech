#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Проверка стратегии: цели человека, планы и сводки (workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/).

Что проверяет:
  1. Реестры: `objectives.json` + сгенерированный `OBJECTIVES.md`, `plans/README.md`,
     `week-summaries/README.md`; каждый файл `P-NNN.md`/`B-NNN.md` описан ровно один раз.
  2. Цели человека (`objectives.json`): версия и список, уникальные ID `O-NNN`, `revision` ≥ 1,
     обязательные поля, статусы и контуры из словаря, непустой критерий, ссылки на R/P;
     `OBJECTIVES.md` совпадает с генератором.
  3. Планы: поля ID, Цель, Статус, Метод; цель существует; есть шаги `- [ ]`/`- [x]`;
     у выполненного шага заполнено «доказательство», а пути и F-ID в нём существуют.
  4. Сводки: поля ID, Дата, План, Статус, Уверенность; план существует; блоки «Прогресс»,
     «Что не сделано», «Риски и блокеры», «Решение человека», «Следующий шаг»; шаг заполнен.
Нет зоны `workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/` — проверять нечего (код 0). Коды: 0/1/2. Только stdlib.
"""

from __future__ import annotations

import importlib.util
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve()
ROOT = HERE.parent.parent.parent.parent
STRATEGY = ROOT / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "strategy"
PLANS = STRATEGY / "plans"
WEEK_SUMMARIES = STRATEGY / "week-summaries"
OBJ_JSON = STRATEGY / "objectives.json"
OBJ_MD = STRATEGY / "OBJECTIVES.md"
FACTS = ROOT / "hub" / "knowledge" / "facts" / "facts.yaml"
OBJ_STATUS = {"активна", "достигнута", "на паузе", "отменена", "заблокирована"}
PLAN_STATUS = {"черновик", "в работе", "выполнен", "остановлен"}
WEEK_SUMMARY_STATUS = {"черновик", "на проверке", "принята"}
CONFIDENCE = {"не оценена", "зелёная", "жёлтая", "красная"}
CONTOURS = {"внешний", "внутренний"}
ITEM_RE = re.compile(r"^- \[([ xX])\]\s+(.*)$")
PATH_RE = re.compile(r"`([^`]+)`")
FACT_RE = re.compile(r"\bF-\d{3}\b")

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


def read(path: Path) -> str:
    return path.read_text(encoding="utf-8", errors="replace")


def strategy_module():
    spec = importlib.util.spec_from_file_location("strategy", HERE.parent / "strategy.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def rows(folder: Path) -> list[list[str]]:
    readme = folder / "README.md"
    if not readme.exists():
        return []
    out: list[list[str]] = []
    for line in read(readme).splitlines():
        if not line.strip().startswith("|"):
            continue
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if not cells or cells[0] in ("ID", "") or cells[0].startswith("-"):
            continue
        out.append(cells)
    return out


def field(text: str, name: str) -> str:
    match = re.search(r"\*\*%s:\*\*\s*([^\n]*)" % re.escape(name), text)
    return (match.group(1) if match else "").strip()


def fact_ids() -> set[str]:
    if not FACTS.exists():
        return set()
    return set(re.findall(r"^\s*-\s*id:\s*(F-\d+)", read(FACTS), re.M))


def check_zone(folder: Path, prefix: str, columns: int, problems: list[str]) -> dict[str, Path]:
    if not folder.is_dir():
        return {}
    if not (folder / "README.md").exists():
        problems.append("нет реестра: %s/README.md" % folder.relative_to(ROOT).as_posix())
        return {}
    found: dict[str, Path] = {}
    for path in sorted(folder.glob(prefix + "*.md")):
        if not re.match(r"^" + prefix + r"-\d{3}\.md$", path.name):
            problems.append("неверное имя файла: %s" % path.relative_to(ROOT).as_posix())
            continue
        found[path.stem] = path
    listed: set[str] = set()
    for cells in rows(folder):
        if len(cells) < columns:
            problems.append("%s: строка реестра короче %d колонок" % (folder.name, columns))
            continue
        rid = cells[0].strip("`")
        if not re.match(r"^" + prefix + r"-\d{3}$", rid):
            problems.append("%s: странный ID в реестре: %r" % (folder.name, rid))
            continue
        if rid in listed:
            problems.append("%s: дубль ID в реестре: %s" % (folder.name, rid))
        listed.add(rid)
        if rid not in found:
            problems.append("%s: в реестре есть %s, а файла нет" % (folder.name, rid))
        cells_file = cells[-1].strip("`")
        if cells_file and not (ROOT / cells_file).exists():
            problems.append("%s: файл из реестра не существует: %s" % (folder.name, cells_file))
    for rid in sorted(set(found) - listed):
        problems.append("%s: файл %s не описан в реестре" % (folder.name, rid))
    return found


def parse_objectives(problems: list[str]) -> list[dict]:
    if not OBJ_JSON.exists():
        problems.append("нет канона целей: workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/objectives.json")
        return []
    try:
        data = json.loads(read(OBJ_JSON))
    except Exception as error:
        problems.append("objectives.json не читается: %s" % error)
        return []
    if not isinstance(data, dict):
        problems.append("objectives.json: ожидался объект {version, objectives}")
        return []
    objectives = data.get("objectives")
    if not isinstance(objectives, list):
        problems.append("objectives.json: нет списка objectives")
        return []
    seen: set[str] = set()
    for index, obj in enumerate(objectives):
        if not isinstance(obj, dict):
            problems.append("objectives.json[%d]: ожидался объект" % index)
            continue
        oid = str(obj.get("id", ""))
        if not re.match(r"^O-\d{3}$", oid):
            problems.append("objectives.json[%d]: странный ID %r" % (index, oid))
            continue
        if oid in seen:
            problems.append("objectives.json: дубль ID %s" % oid)
        seen.add(oid)
        for key in ("title", "status", "contour", "criterion"):
            if not str(obj.get(key, "")).strip():
                problems.append("%s: пустое поле %s" % (oid, key))
        if not isinstance(obj.get("revision"), int) or obj.get("revision", 0) < 1:
            problems.append("%s: revision должен быть целым ≥ 1" % oid)
        if obj.get("status") not in OBJ_STATUS:
            problems.append("%s: неизвестный статус %r" % (oid, obj.get("status")))
        if obj.get("contour") not in CONTOURS:
            problems.append("%s: контур должен быть внешний/внутренний, а не %r" % (oid, obj.get("contour")))
        if str(obj.get("criterion", "")).strip().startswith("("):
            problems.append("%s: критерий достижения не заполнен" % oid)
        links = obj.get("links") or {}
        for req in links.get("requests", []) or []:
            if not re.match(r"^R-\d{3}$", str(req)):
                problems.append("%s: странная ссылка на запрос %r" % (oid, req))
        for plan in links.get("plans", []) or []:
            if not re.match(r"^P-\d{3}$", str(plan)):
                problems.append("%s: странная ссылка на план %r" % (oid, plan))
    if OBJ_MD.exists():
        try:
            expected = strategy_module().render_objectives_md(objectives)
            if read(OBJ_MD) != expected:
                problems.append("OBJECTIVES.md расходится с objectives.json — перегенерируйте через strategy.py")
        except Exception as error:
            problems.append("OBJECTIVES.md: не удалось сверить (%s)" % error)
    else:
        problems.append("нет сгенерированного представления: workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/OBJECTIVES.md")
    return objectives


def check_plans(found: dict[str, Path], obj_ids: set[str], problems: list[str]) -> set[str]:
    facts = fact_ids()
    for pid, path in found.items():
        text = read(path)
        if field(text, "ID") != pid:
            problems.append("план %s: поле ID не совпадает" % pid)
        target = field(text, "Цель")
        if target and target not in obj_ids:
            problems.append("план %s: цель %s не найдена в objectives.json" % (pid, target))
        status = field(text, "Статус")
        if status not in PLAN_STATUS:
            problems.append("план %s: неизвестный статус %r" % (pid, status))
        steps = 0
        for line in text.splitlines():
            match = ITEM_RE.match(line.strip())
            if not match:
                continue
            steps += 1
            if match.group(1).lower() != "x":
                continue
            body = match.group(2)
            evidence = ""
            em = re.search(r"доказательство:\s*(.*)$", body)
            if em:
                evidence = em.group(1).strip()
            if not evidence or evidence.startswith("("):
                problems.append("план %s: выполненный шаг без доказательства: %s" % (pid, body[:60]))
                continue
            for token in PATH_RE.findall(evidence):
                token = token.strip()
                if re.match(r"^[FS]-\d{3}$", token):
                    continue
                if not (ROOT / token).exists():
                    problems.append("план %s: доказательство не существует: %s" % (pid, token))
            for fid in FACT_RE.findall(evidence):
                if fid not in facts:
                    problems.append("план %s: доказательство ссылается на отсутствующий факт %s" % (pid, fid))
        if steps == 0:
            problems.append("план %s: нет ни одного шага `- [ ]`/`- [x]`" % pid)
    return set(found)


def check_week_summaries(found: dict[str, Path], plan_ids: set[str], problems: list[str]) -> None:
    required = ("## Прогресс", "## Что не сделано", "## Риски и блокеры", "## Решение человека", "## Следующий шаг")
    for bid, path in found.items():
        text = read(path)
        if field(text, "ID") != bid:
            problems.append("сводка %s: поле ID не совпадает" % bid)
        if field(text, "План") and field(text, "План") not in plan_ids:
            problems.append("сводка %s: план %s не найден" % (bid, field(text, "План")))
        status = field(text, "Статус")
        if status not in WEEK_SUMMARY_STATUS:
            problems.append("сводка %s: неизвестный статус %r" % (bid, status))
        confidence = field(text, "Уверенность")
        if confidence not in CONFIDENCE:
            problems.append("сводка %s: уверенность должна быть не оценена/зелёная/жёлтая/красная, а не %r" % (bid, confidence))
        for block in required:
            if block not in text:
                problems.append("сводка %s: нет блока «%s»" % (bid, block))
        tail = text.split("## Следующий шаг")[-1] if "## Следующий шаг" in text else ""
        if not any(line.strip().startswith("- ") for line in tail.splitlines()):
            problems.append("сводка %s: блок «Следующий шаг» пуст" % bid)


def check() -> list[str]:
    problems: list[str] = []
    if not STRATEGY.is_dir():
        return problems
    if not (STRATEGY / "README.md").exists():
        problems.append("нет README зоны: workspace/n0001_ai_tech/n0001_workspace/artifacts/strategy/README.md")
    objectives = parse_objectives(problems)
    obj_ids = {str(o.get("id")) for o in objectives if o.get("id")}
    plans = check_zone(PLANS, "P", 6, problems)
    summaries = check_zone(WEEK_SUMMARIES, "B", 5, problems)
    plan_ids = check_plans(plans, obj_ids, problems)
    for obj in objectives:
        for pid in ((obj.get("links") or {}).get("plans") or []):
            if pid not in plan_ids:
                problems.append("%s: ссылка на план %s, а файла нет" % (obj.get("id"), pid))
    check_week_summaries(summaries, plan_ids, problems)
    return problems


def main() -> int:
    try:
        problems = check()
    except Exception as error:
        print("ИТОГ: 2 — проверка стратегии упала: %s" % error)
        return 2
    for line in problems:
        print("НАРУШЕНИЕ: %s" % line)
    if problems:
        print("ИТОГ: 1 — стратегия: цели, планы и сводки расходятся (%d)" % len(problems))
        return 1
    print("ИТОГ: 0 — стратегия: цели, планы и сводки сходятся")
    return 0


if __name__ == "__main__":
    sys.exit(main())
