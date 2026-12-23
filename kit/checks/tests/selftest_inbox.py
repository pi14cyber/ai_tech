#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""E2E-самопроверка цикла инбокса на песочнице: приём → блокировка → ответ → закрытие → приёмка.

Механика из 77K (kit/checks/tests/selftest_inbox.py): реальный репозиторий не трогается,
собирается временная копия `inbox.py` и `pair_rules.py`, пустой журнал и зоны, затем
прогоняется цикл и сверяется с правилами пайплайна.

    python kit/checks/tests/selftest_inbox.py

Код: 0 — цикл проходит все шаги; 1 — расхождение с пайплайном.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import hashlib
import json
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

HERE = Path(__file__).resolve()
KIT = HERE.parent.parent.parent
ROOT = KIT.parent
INBOX_SCRIPT = HERE.parent / "inbox.py"
PAIR_SCRIPT = HERE.parent / "pair_rules.py"
CASE_TEMPLATE = KIT / "templates" / "inbox" / "case.md"

JOURNAL = """# Входящие файлы

## Журнал разбора

| Дата | Файл | Что взято | Депозит | Кейс | Куда выехал | Статус |
|---|---|---|---|---|---|---|
"""


def write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8", newline="\n")


def build(box: Path) -> None:
    write(box / "kit" / "checks" / "tests" / "inbox.py", INBOX_SCRIPT.read_text(encoding="utf-8"))
    write(box / "kit" / "checks" / "tests" / "pair_rules.py", PAIR_SCRIPT.read_text(encoding="utf-8"))
    write(box / "kit" / "checks" / "tests" / "review_claims.py",
          (HERE.parent / "review_claims.py").read_text(encoding="utf-8"))
    write(box / "kit" / "checks" / "tests" / "inbox_owner.py",
          (HERE.parent / "inbox_owner.py").read_text(encoding="utf-8"))
    write(box / "kit" / "templates" / "inbox" / "case.md", CASE_TEMPLATE.read_text(encoding="utf-8"))
    write(box / "hub" / "knowledge" / "facts" / "facts.yaml", "facts:\n")
    write(box / "hub" / "collection" / "sources" / "sources.yaml", "sources:\n")
    for zone in ("questions", "requests", "answers"):
        write(box / "inbox" / zone / "README.md", "# зона %s\n" % zone)
    write(box / "inbox" / "README.md", JOURNAL)
    write(box / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / ".keep", "")


def run_out(box: Path, *args: str) -> tuple[int, str]:
    result = subprocess.run(
        [sys.executable, str(box / "kit" / "checks" / "tests" / "inbox.py"), *args],
        cwd=str(box), capture_output=True, text=True,
        encoding="utf-8", errors="replace",
        env={**os.environ, "PYTHONIOENCODING": "utf-8"},
    )
    if result.stdout:
        print(result.stdout.strip())
    if result.stderr:
        print(result.stderr.strip())
    output = "\n".join(part for part in (result.stdout.strip(), result.stderr.strip()) if part)
    return result.returncode, output


def run(box: Path, *args: str) -> int:
    return run_out(box, *args)[0]


def set_row(box: Path, name: str, case: str, deposit: str) -> None:
    """Заполнить у строки журнала колонки «Депозит» и «Кейс» (проверка их требует)."""
    journal = box / "inbox" / "README.md"
    lines = journal.read_text(encoding="utf-8").splitlines()
    for i, line in enumerate(lines):
        if line.startswith("|") and ("| %s |" % name) in line:
            cells = [c.strip() for c in line.strip().strip("|").split("|")]
            while len(cells) < 7:
                cells.append("")
            cells[3] = "`%s`" % deposit
            cells[4] = "`%s`" % case
            lines[i] = "| " + " | ".join(cells) + " |"
            break
    write(journal, "\n".join(lines) + "\n")


def main() -> int:
    base = ROOT / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / ".selftest"
    base.mkdir(parents=True, exist_ok=True)
    box = base / ("selftest-inbox-%d" % os.getpid())
    if box.exists():
        shutil.rmtree(box, ignore_errors=True)
    box.mkdir(parents=True)
    problems: list[str] = []
    try:
        build(box)
        if run(box, "проверить") != 0:
            problems.append("пустой инбокс должен проходить проверку")

        # Жёсткий контур 77K: неизвестный файл и тяжёлый без TXT красные.
        heavy = box / "inbox" / "тяжёлый.pdf"
        heavy.write_bytes(b"%PDF-1.4\n")
        code, out = run_out(box, "проверить")
        if not (code == 1 and "без записи в журнале" in out and "нет TXT-копии" in out):
            problems.append("неизвестный тяжёлый файл не покрасил приёмку")
        write(box / "inbox" / "README.md",
              JOURNAL + "| 20.12.2026 | тяжёлый.pdf | тест | | | | непрочитано |\n")
        code, out = run_out(box, "проверить")
        if not (code == 1 and "нет TXT-копии" in out and "без записи в журнале" not in out):
            problems.append("тяжёлый файл без TXT не покрасил приёмку")
        heavy_txt = box / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "inbox-txt" / "тяжёлый.pdf.txt"
        write(heavy_txt, "текст\n" * 20)
        if run(box, "проверить") != 0:
            problems.append("тяжёлый файл с TXT и строкой журнала должен проходить")
        heavy.unlink()
        heavy_txt.unlink()
        write(box / "inbox" / "README.md", JOURNAL)

        write(box / "inbox" / "входящее.txt", "задание\n")
        code, out = run_out(box, "проверить")
        if not (code == 1 and "без записи в журнале" in out):
            problems.append("файл без строки журнала не покрасил приёмку")
        if run(box, "новая", "входящее.txt", "--тема", "тест") != 0:
            problems.append("новая единица не принята")
        case = box / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "cases" / "2026-12" / "входящее.md"
        if not (box / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "cases").is_dir():
            problems.append("кейс единицы не создан")
        code, out = run_out(box, "проверить")
        if not (code == 1 and "в работе" in out):
            problems.append("единица в работе не покрасила приёмку")
        write(box / "inbox" / "второе.txt", "второе\n")
        if run(box, "новая", "второе.txt", "--тема", "тест-2") != 1:
            problems.append("вторая единица принята, пока первая в работе: ворот нет")
        (box / "inbox" / "второе.txt").unlink()
        # закрываем первую единицу, чтобы снять «в работе»
        archive = box / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "inbox-archive" / "входящее"
        archive.mkdir(parents=True, exist_ok=True)
        if run(box, "закрыть", "входящее.txt", "--выехал", "workspace/n0001_ai_tech/n0001_workspace/artifacts/inbox-archive/входящее") != 0:
            problems.append("единица не закрылась")
        set_row(box, "входящее.txt", case.relative_to(box).as_posix(),
                archive.relative_to(box).as_posix())
        if run(box, "проверить") != 0:
            problems.append("приёмка не позеленела после закрытия единицы")
        # пара запрос→ответ
        request = box / "inbox" / "requests" / "req_01_test.md"
        answer = box / "inbox" / "answers" / "req_01_test.answer.md"
        request.write_text("# Запрос\n\n### Q1.1. Вопрос\n\n- тест\n", encoding="utf-8")
        answer.write_text("# Ответ\n\n### Q1.1. Вопрос\n\n- тест\n\n"
                          "**Статус обработки:** принят\n\n"
                          "**Импакт:** нет — новое знание не добавлено.\n\n"
                          "Чего найти не удалось: нет\n", encoding="utf-8")
        write(box / "inbox" / "README.md",
              (box / "inbox" / "README.md").read_text(encoding="utf-8") +
              "| 14.12.2026 | req_01_test.md | внешний запрос | | | | ждёт-ответа |\n")
        code, out = run_out(box, "проверить")
        if not (code == 1 and "ждёт-ответа" in out):
            problems.append("статус ждёт-ответа не покрасил приёмку")
        pair_case = box / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "cases" / "2026-12" / "req_01_test"
        pair_case.mkdir(parents=True, exist_ok=True)
        code, out = run_out(box, "закрыть", "req_01_test", "--выехал", "workspace/n0001_ai_tech/n0001_workspace/artifacts/cases/2026-12/req_01_test")
        if not (code == 1 and "разбор ответа не принят" in out):
            problems.append("пара без разбора ответа закрылась")
        review = box / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "research" / "req_01_test" / "разбор-ответа.json"
        write(review, json.dumps({
            "schema": 1, "requestId": "req_01_test",
            "answerSha256": hashlib.sha256(answer.read_bytes()).hexdigest(),
            "reviewedAt": "2026-12-14T18:00:00Z",
            "claims": [{"id": "C-01", "quote": "новое знание не добавлено",
                        "decision": "no_change", "reason": "Синтетический ответ без нового знания."}],
            "links": [],
        }, ensure_ascii=False))
        if run(box, "закрыть", "req_01_test", "--выехал", "workspace/n0001_ai_tech/n0001_workspace/artifacts/cases/2026-12/req_01_test") != 0:
            problems.append("принятая пара не закрылась")
        set_row(box, "req_01_test.md", pair_case.relative_to(box).as_posix(),
                pair_case.relative_to(box).as_posix())
        if run(box, "проверить") != 0:
            problems.append("инбокс не сходится после закрытия пары")

        # Отклонённый ответ закрывается только с явным решением о повторе.
        rej_id = "req_02_test"
        new_id = "req_03_test"
        for rid in (rej_id, new_id):
            write(box / "inbox" / "requests" / (rid + ".md"),
                  "# Запрос\n\n### Q1.1. Вопрос\n\n- тест\n")
        answer = box / "inbox" / "answers" / (rej_id + ".answer.md")
        write(answer, "# Ответ\n\n### Q1.1. Вопрос\n\n- тест\n\n"
                      "**Статус обработки:** отклонён — синтетическая проверка\n\n"
                      "**Импакт:** нет — ответ отклонён как доказательство.\n\n"
                      "Чего найти не удалось: подтверждений нет\n")
        write(box / "inbox" / "answers" / (new_id + ".answer.md"),
              "# Заготовка ответа\n\n**Статус обработки:** в очереди\n")
        for rid in (rej_id, new_id):
            write(box / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "inbox-claims" / (rid + ".json"), json.dumps({
                "requestId": rid, "sessionId": "session-test", "status": "waiting",
                "claimedAt": "2026-12-22T10:00:00Z", "reviewContract": 1,
            }, ensure_ascii=False))
        write(box / "inbox" / "README.md",
              (box / "inbox" / "README.md").read_text(encoding="utf-8") +
              "| 22.12.2026 | req_02_test.md | внешний запрос | | | | ждёт-ответа |\n" +
              "| 22.12.2026 | req_03_test.md | внешний запрос | | | | ждёт-ответа |\n")
        write(box / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "research" / rej_id / "разбор-ответа.json", json.dumps({
            "schema": 1, "requestId": rej_id,
            "answerSha256": hashlib.sha256(answer.read_bytes()).hexdigest(),
            "reviewedAt": "2026-12-22T10:01:00Z",
            "claims": [{"id": "C-01", "quote": "Чего найти не удалось",
                        "decision": "unverified", "reason": "Синтетический отклонённый ответ."}],
            "links": [],
        }, ensure_ascii=False))
        owner = str(box / "kit" / "checks" / "tests" / "inbox_owner.py")
        out = subprocess.run([sys.executable, owner, "закрыть", rej_id, "--session", "session-test"],
                             cwd=str(box), capture_output=True, text=True, encoding="utf-8", errors="replace")
        if out.returncode != 1 or "--повторить-запросом" not in (out.stdout + out.stderr):
            problems.append("отклонённый ответ закрылся без решения о повторе")
        out = subprocess.run([sys.executable, owner, "закрыть", rej_id, "--session", "session-test",
                              "--повторить-запросом", new_id],
                             cwd=str(box), capture_output=True, text=True, encoding="utf-8", errors="replace")
        claim_after = json.loads((box / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "inbox-claims" / (rej_id + ".json")).read_text(encoding="utf-8"))
        new_claim = json.loads((box / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "inbox-claims" / (new_id + ".json")).read_text(encoding="utf-8"))
        decision = box / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "cases" / "2026-12" / rej_id / "решение.json"
        if (out.returncode != 0 or claim_after.get("resolution", {}).get("requestDisposition") != "retry_refined"
                or rej_id not in (new_claim.get("derivedFrom") or []) or not decision.exists()):
            problems.append("отклонённый ответ с --повторить-запросом не закрылся корректно")
    finally:
        shutil.rmtree(box, ignore_errors=True)
    for line in problems:
        print("НАРУШЕНИЕ: %s" % line)
    if problems:
        print("\nИТОГ: 1 — самопроверка цикла инбокса не пройдена")
        return 1
    print("\nИТОГ: 0 — цикл инбокса пройден: приём → блокировка → ответ → закрытие → приёмка")
    return 0


if __name__ == "__main__":
    sys.exit(main())
