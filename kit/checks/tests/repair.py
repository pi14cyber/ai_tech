#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Заявки в службу ремонта ai_tech.

Агент кладёт заявку без прямых правок чужой зоны и получает ID. Отдельный
внешний воркер (kit/operator/tools/repair-service.mjs) разбирает заявку в
изолированном git-worktree и возвращает проверенный результат в ветке.

Хранилище: hub/.state/repair/tickets/<id>.json, журнал — .../journal.jsonl.
Коды: 0 — операция выполнена; 1 — нарушение/нельзя закрыть; 2 — ошибка входа.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(os.environ.get("AI_TECH_ROOT") or Path(__file__).resolve().parents[3]).resolve()
STATE = ROOT / "hub" / ".state" / "repair"
TICKETS = STATE / "tickets"
JOURNAL = STATE / "journal.jsonl"
STATUSES = {"queued", "triaged", "working", "verifying", "fixed", "failed", "needs_owner", "closed", "cancelled"}
ACTIVE = {"queued", "triaged", "working", "verifying"}


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def write_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + f".tmp-{os.getpid()}-{uuid.uuid4().hex[:6]}")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    os.replace(tmp, path)


def append_journal(event: dict, root: Path = ROOT) -> None:
    path = root / "hub" / ".state" / "repair" / "journal.jsonl"
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8", newline="\n") as f:
        f.write(json.dumps({"at": now(), **event}, ensure_ascii=False) + "\n")


def next_id(root: Path = ROOT) -> str:
    d = root / "hub" / ".state" / "repair" / "tickets"
    d.mkdir(parents=True, exist_ok=True)
    nums = []
    for p in d.glob("rep_*.json"):
        m = re.fullmatch(r"rep_(\d+)\.json", p.name)
        if m:
            nums.append(int(m.group(1)))
    return f"rep_{max(nums, default=0) + 1:04d}"


def create_ticket(root: Path, *, title: str, symptom: str, expected: str, verification: str,
                  evidence: str = "", scope: list[str] | None = None, service: str = "",
                  requested_by: str = "", deduplicate: bool = True) -> dict:
    title, symptom, expected, verification = [str(x or "").strip() for x in (title, symptom, expected, verification)]
    if min(len(title), len(symptom), len(expected), len(verification)) < 3:
        raise ValueError("нужны непустые title, symptom, expected и verification (проверка)")
    tdir = root / "hub" / ".state" / "repair" / "tickets"
    if deduplicate:
        key = hashlib.sha256("\n".join([requested_by, title, symptom, expected, verification]).encode("utf-8")).hexdigest()[:16]
        for p in sorted(tdir.glob("rep_*.json")):
            try:
                old = json.loads(p.read_text(encoding="utf-8-sig"))
            except Exception:
                continue
            if old.get("dedupeKey") == key and old.get("status") in ACTIVE:
                return old
    else:
        key = uuid.uuid4().hex[:16]
    tid = next_id(root)
    ticket = {
        "schema": 1, "id": tid, "title": title, "symptom": symptom, "expected": expected,
        "verification": verification, "evidence": str(evidence or "").strip(),
        "scope": [str(x).strip() for x in (scope or []) if str(x).strip()],
        "service": str(service or "").strip(), "requestedBy": str(requested_by or "").strip(),
        "dedupeKey": key, "status": "queued", "createdAt": now(), "updatedAt": now(),
        "attempt": 0, "history": [{"at": now(), "status": "queued", "note": "заявка создана"}],
    }
    (root / "hub" / ".state" / "repair").mkdir(parents=True, exist_ok=True)
    # allocate atomically: exclusive create; retry on race
    for _ in range(50):
        path = tdir / f"{tid}.json"
        try:
            fd = os.open(str(path), os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        except FileExistsError:
            tid = next_id(root); ticket["id"] = tid; continue
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
            f.write(json.dumps(ticket, ensure_ascii=False, indent=2) + "\n")
        append_journal({"event": "ticket_created", "id": tid, "by": ticket["requestedBy"]}, root)
        return ticket
    raise RuntimeError("не удалось выделить номер заявки")


def load_ticket(root: Path, tid: str) -> dict | None:
    p = root / "hub" / ".state" / "repair" / "tickets" / f"{tid}.json"
    try:
        d = json.loads(p.read_text(encoding="utf-8-sig"))
        return d if isinstance(d, dict) else None
    except Exception:
        return None


def save_ticket(root: Path, ticket: dict) -> None:
    write_json(root / "hub" / ".state" / "repair" / "tickets" / f"{ticket['id']}.json", ticket)


def list_tickets(root: Path, status: str | None = None) -> list[dict]:
    out = []
    for p in sorted((root / "hub" / ".state" / "repair" / "tickets").glob("rep_*.json")):
        try:
            d = json.loads(p.read_text(encoding="utf-8-sig"))
        except Exception:
            continue
        if isinstance(d, dict) and (status is None or d.get("status") == status):
            out.append(d)
    return out


def set_status(root: Path, tid: str, status: str, note: str = "", **fields) -> dict:
    if status not in STATUSES:
        raise ValueError(f"неизвестный статус {status}")
    t = load_ticket(root, tid)
    if not t:
        raise ValueError(f"заявка {tid} не найдена")
    t["status"] = status
    t["updatedAt"] = now()
    t.update(fields)
    t.setdefault("history", []).append({"at": now(), "status": status, "note": str(note or "").strip()})
    save_ticket(root, t)
    append_journal({"event": "ticket_status", "id": tid, "status": status, "note": note}, root)
    return t


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Очередь заявок в отдельную службу ремонта")
    sub = ap.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("подать", help="создать заявку")
    c.add_argument("--заголовок", required=True); c.add_argument("--симптом", required=True)
    c.add_argument("--ожидание", required=True); c.add_argument("--проверка", required=True,
        help="команда воспроизведения/приёмки, обязательна для автоматической проверки")
    c.add_argument("--доказательство", default=""); c.add_argument("--область", action="append", default=[])
    c.add_argument("--сервис", default=""); c.add_argument("--сессия", default=os.environ.get("DSH_SESSION_ID", ""))
    c.add_argument("--json", action="store_true")
    acc = sub.add_parser("принять", help="ремонтник взял заявку в работу")
    acc.add_argument("id"); acc.add_argument("--сессия", default=os.environ.get("DSH_SESSION_ID", ""))
    res = sub.add_parser("результат", help="ремонтник сообщил результат")
    res.add_argument("id"); res.add_argument("--статус", required=True, choices=["fixed", "failed", "needs_owner"])
    res.add_argument("--сообщение", required=True); res.add_argument("--ветка", default=""); res.add_argument("--коммит", default="")
    res.add_argument("--проверка-вывод", default=""); res.add_argument("--сессия", default=os.environ.get("DSH_SESSION_ID", ""))
    for name in ("список", "показать", "закрыть"):
        q = sub.add_parser(name)
        if name != "список":
            q.add_argument("id")
        if name == "закрыть":
            q.add_argument("--итог", required=True)
            q.add_argument("--сессия", default=os.environ.get("DSH_SESSION_ID", ""))
        q.add_argument("--json", action="store_true")
    a = ap.parse_args(argv)
    try:
        if a.cmd == "подать":
            t = create_ticket(ROOT, title=a.заголовок, symptom=a.симптом, expected=a.ожидание,
                              verification=a.проверка, evidence=a.доказательство, scope=a.область,
                              service=a.сервис, requested_by=a.сессия)
            print(json.dumps(t, ensure_ascii=False) if a.json else f"заявка создана: {t['id']} ({t['status']})")
            return 0
        if a.cmd == "принять":
            old = load_ticket(ROOT, a.id)
            if not old:
                print("заявка не найдена", file=sys.stderr); return 1
            if old.get("status") not in {"queued", "triaged"}:
                print("заявка уже принята или закрыта", file=sys.stderr); return 1
            if old.get("dispatchedTo") and a.сессия and old["dispatchedTo"] != a.сессия:
                print("заявка передана другой сессии-ремонтнику", file=sys.stderr); return 1
            t = set_status(ROOT, a.id, "working", note="ремонтник принял заявку", startedAt=now(), workerSession=a.сессия)
            print(f"принята: {t['id']} → working"); return 0
        if a.cmd == "результат":
            old = load_ticket(ROOT, a.id)
            if not old:
                print("заявка не найдена", file=sys.stderr); return 1
            if old.get("status") not in {"working", "verifying"}:
                print("результат можно сообщить только по взятой в работу заявке", file=sys.stderr); return 1
            if a.статус == "fixed" and (not a.сообщение.strip() or not a.ветка.strip() or not a.коммит.strip()):
                print("fixed требует --сообщение, --ветка и --коммит", file=sys.stderr); return 1
            t = set_status(ROOT, a.id, a.статус, note=a.сообщение, resultSummary=a.сообщение,
                           branch=a.ветка.strip(), commit=a.коммит.strip(), verificationSummary=a.проверка_вывод.strip(),
                           finishedAt=now(), finishedBy=a.сессия)
            print(f"результат: {t['id']} [{t['status']}]"); return 0
        if a.cmd == "список":
            ts = list_tickets(ROOT)
            if a.json:
                print(json.dumps(ts, ensure_ascii=False))
            elif not ts:
                print("заявок нет")
            else:
                for t in ts:
                    print(f"{t['id']} [{t['status']}] {t.get('title','')} — {t.get('resultSummary','')}")
            return 0
        if a.cmd == "показать":
            t = load_ticket(ROOT, a.id)
            if not t:
                print("заявка не найдена", file=sys.stderr); return 1
            print(json.dumps(t, ensure_ascii=False, indent=2) if a.json else json.dumps(t, ensure_ascii=False, indent=2))
            return 0
        if a.cmd == "закрыть":
            t = load_ticket(ROOT, a.id)
            if not t:
                print("заявка не найдена", file=sys.stderr); return 1
            if t.get("status") not in {"fixed", "failed", "needs_owner"}:
                print("закрыть можно только после результата службы (fixed/failed/needs_owner)", file=sys.stderr); return 1
            t = set_status(ROOT, a.id, "closed", note=a.итог, closedAt=now(), closedBy=a.сессия, resultSummary=a.итог)
            print(f"закрыта: {t['id']} [{t['status']}]")
            return 0
    except ValueError as e:
        print(f"ОШИБКА: {e}", file=sys.stderr); return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
