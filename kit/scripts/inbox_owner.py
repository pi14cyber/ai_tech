#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Владелец запроса: закрепить за сессией, дождаться полной отработки, закрыть только своё.

Сессия, которая оставила запрос, закрепляет его за собой (DSH_SESSION_ID или
--session): workspace/inbox-claims/<id>.json. Она же запускает фоновое ожидание:

    python kit/scripts/inbox_owner.py взять req_19_voice_hud_design
    python kit/scripts/inbox_owner.py ждать req_19_voice_hud_design --таймаут 3600
    python kit/scripts/inbox_owner.py закрыть req_19_voice_hud_design

`ждать` завершается с кодом 0 и печатает итог только после полной отработки:
манифест workspace/research/<id>/манифест.json имеет статус «ответ записан»
(после обоих проходов и автосохранения первоисточников). После этого
запрашивающая сессия читает ответ, заполняет импакт и статус «принят» /
«отклонён», депонирует F/S и запускает `закрыть`.

`закрыть` проверяет, что запрос закреплён именно за этой сессией, и только
тогда вызывает `inbox.py закрыть <id>`; чужие запросы не закрываются.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
INBOX = ROOT / "inbox"
REQUEST_DIR = INBOX / "requests"
ANSWER_DIR = INBOX / "answers"
RESEARCH_DIR = ROOT / "workspace" / "research"
CLAIMS_DIR = ROOT / "workspace" / "inbox-claims"


def now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def claim_path(rid: str) -> Path:
    return CLAIMS_DIR / (rid + ".json")


def load_claim(rid: str) -> dict | None:
    try:
        return json.loads(claim_path(rid).read_text(encoding="utf-8"))
    except Exception:
        return None


def write_claim(claim: dict) -> None:
    CLAIMS_DIR.mkdir(parents=True, exist_ok=True)
    path = claim_path(claim["requestId"])
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(claim, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def claim_request(rid: str, session_id: str) -> dict:
    """Закрепить запрос за сессией. Идемпотентно; чужую заявку не перехватывает."""
    req = REQUEST_DIR / (rid + ".md")
    if not req.exists():
        raise ValueError("нет файла запроса: %s" % req.relative_to(ROOT).as_posix())
    cur = load_claim(rid)
    if cur and cur.get("sessionId") != session_id:
        raise PermissionError("запрос %s уже закреплён за другой сессией (%s)" % (rid, cur.get("sessionId")))
    if cur:
        return cur
    title = ""
    for line in req.read_text(encoding="utf-8", errors="replace").splitlines():
        if line.startswith("#"):
            title = line.lstrip("# ").strip()
            break
    claim = {"requestId": rid, "sessionId": session_id, "title": title,
             "claimedAt": now_iso(), "status": "waiting"}
    write_claim(claim)
    return claim


def answer_status(answer: Path) -> str:
    try:
        text = answer.read_text(encoding="utf-8", errors="replace")[:3000]
    except Exception:
        return ""
    m = re.search(r"\*\*Статус обработки:?\*\*\s*([^\n]*)", text)
    return m.group(1).strip() if m else ""


def source_followup(rid: str) -> dict:
    """Что известно о первоисточниках: отчёт автосохранения, очередь и список на докачку."""
    base = RESEARCH_DIR / rid
    out = {"queue": None, "queueCount": 0, "report": None, "saved": 0,
           "needOcr": 0, "blocked": 0, "failed": 0, "retry": []}
    queue = base / "очередь-первоисточников.jsonl"
    links = []
    if queue.exists():
        out["queue"] = str(queue.relative_to(ROOT)).replace("\\", "/")
        for line in queue.read_text(encoding="utf-8", errors="replace").splitlines():
            if not line.strip():
                continue
            try:
                item = json.loads(line)
                url = str(item.get("url") or "")
                if url:
                    links.append(url)
            except Exception:
                pass
        out["queueCount"] = len(links)
    report = base / "первоисточники-отчёт.json"
    if report.exists():
        out["report"] = str(report.relative_to(ROOT)).replace("\\", "/")
        try:
            data = json.loads(report.read_text(encoding="utf-8", errors="replace").replace("\ufeff", ""))
        except Exception as error:
            out["reportError"] = str(error)
            return out
        for field in ("saved", "needOcr", "blocked", "failed"):
            try:
                out[field] = int(data.get(field) or 0)
            except Exception:
                pass
        for r in data.get("results") or []:
            if not isinstance(r, dict):
                continue
            if r.get("status") in ("failed", "no-text", "blocked") or r.get("ocrNeeded") or r.get("ok") is False:
                out["retry"].append({
                    "url": r.get("url"), "status": r.get("status") or "failed",
                    "reason": r.get("reason") or "", "docId": r.get("docId") or None,
                    "kind": r.get("kind") or None,
                })
    elif links:
        # Автосохранение не запускалось: все ссылки очереди — кандидаты на докачку.
        for url in links:
            out["retry"].append({"url": url, "status": "не запускалось",
                                 "reason": "автосохранение первоисточников не запускалось"})
    return out


def describe(rid: str) -> dict:
    """Текущее состояние запроса: waiting / working / done / failed / closed + что делать дальше."""
    req = REQUEST_DIR / (rid + ".md")
    answer = ANSWER_DIR / (rid + ".answer.md")
    out = {"id": rid, "state": "waiting"}
    if not req.exists() and not answer.exists():
        out["state"] = "closed"
        return out
    if answer.exists():
        out["answerStatus"] = answer_status(answer)
        out["answer"] = str(answer.relative_to(ROOT)).replace("\\", "/")
        try:
            text = answer.read_text(encoding="utf-8", errors="replace")
            m = re.search(r"\*\*Импакт[^*]*:\*\*\s*(.+)", text)
            out["impact"] = m.group(1).strip() if m else None
            out["impactFilled"] = bool(m and "заготовка" not in out["impact"].lower())
        except Exception:
            out["impact"] = None
            out["impactFilled"] = False
    manifest = RESEARCH_DIR / rid / "манифест.json"
    if manifest.exists():
        try:
            data = json.loads(manifest.read_text(encoding="utf-8", errors="replace").replace("\ufeff", ""))
        except Exception as error:
            out.update(state="error", detail="манифест не читается: %s" % error)
            return out
        mstatus = str(data.get("статус") or "")
        out["manifestStatus"] = mstatus
        out["manifest"] = str(manifest.relative_to(ROOT)).replace("\\", "/")
        if mstatus == "ответ записан":
            out["state"] = "done"
        elif mstatus in ("сбой", "отложен"):
            out["state"] = "failed"
            out["detail"] = str(data.get("ошибка") or mstatus)
        else:
            out["state"] = "working"
    elif answer.exists():
        st = out.get("answerStatus", "")
        if st.startswith("получен") or st.startswith("принят") or st.startswith("отклон"):
            out["state"] = "done"
        elif not st or st.startswith("в очереди"):
            out["state"] = "waiting"
        else:
            out["state"] = "working"
    out["primary"] = source_followup(rid)
    return out


def require_owner(rid: str, session_id: str, quiet: bool = False) -> dict | None:
    claim = load_claim(rid)
    if not claim:
        if not quiet:
            print("ОШИБКА: %s не закреплён ни за одной сессией. Сначала: python kit/scripts/inbox_owner.py взять %s" % (rid, rid))
        return None
    if claim.get("sessionId") != session_id:
        if not quiet:
            print("ОШИБКА: %s закреплён за другой сессией, не за этой (%s)" % (rid, claim.get("sessionId")))
        return None
    return claim


def cmd_claim(args) -> int:
    sid = args.session_id or os.environ.get("DSH_SESSION_ID", "").strip()
    if not sid:
        print("ОШИБКА: нет DSH_SESSION_ID (или --session): нечем закрепить запрос.")
        return 2
    bad = 0
    for rid in args.ids:
        try:
            existed = load_claim(rid) is not None
            claim_request(rid, sid)
            print(("уже закреплён: %s ← %s" if existed else "закреплён: %s ← %s") % (rid, sid))
        except Exception as error:
            print("ОШИБКА: %s" % error)
            bad += 1
    return 1 if bad else 0


def report_done(rid: str) -> None:
    st = describe(rid)
    print("ЗАВЕРШЕНО: %s" % rid)
    answer = ANSWER_DIR / (rid + ".answer.md")
    if answer.exists():
        print("  ответ: %s" % answer.relative_to(ROOT).as_posix())
        text = answer_status(answer)
        if text:
            print("  статус ответа: %s" % text)
    if st.get("manifest"):
        print("  манифест: %s (статус: ответ записан)" % st["manifest"])
    prim = st.get("primary") or {}
    print("  первоисточники: в очереди %s, сохранено %s, нужен OCR %s, отказов %s, ошибок %s" % (
        prim.get("queueCount", 0), prim.get("saved", 0), prim.get("needOcr", 0),
        prim.get("blocked", 0), prim.get("failed", 0)))
    if prim.get("report"):
        print("  отчёт по первоисточникам: %s" % prim["report"])
    retry = prim.get("retry") or []
    if retry:
        print("  ДОКАЧКА (%d):" % len(retry))
        for item in retry:
            tail = ""
            if item.get("docId"):
                tail += ", docId %s" % item["docId"]
            print("    - %s — %s%s" % (item.get("url"), item.get("status"), tail))
            if item.get("reason"):
                print("      причина: %s" % item["reason"])
    elif prim.get("queueCount"):
        print("  ДОКАЧКА: не требуется")
    else:
        print("  ДОКАЧКА: первоисточников нет — в ответе не найдено разрешённых HTTPS-ссылок")
    if st.get("impactFilled"):
        print("  импакт: заполнен — %s" % st.get("impact"))
    else:
        print("  импакт: НЕ заполнен — разобрать ответ и заполнить **Импакт:**")
    print("  дальше: разобрать ответ, заполнить импакт и депозит, затем")
    print("    python kit/scripts/inbox_owner.py закрыть %s" % rid)


def cmd_wait(args) -> int:
    sid = args.session_id or os.environ.get("DSH_SESSION_ID", "").strip()
    if not sid:
        print("ОШИБКА: нет DSH_SESSION_ID (или --session).")
        return 2
    bad = [rid for rid in args.ids if require_owner(rid, sid, quiet=True) is None]
    if bad:
        for rid in bad:
            require_owner(rid, sid)
        return 2
    deadline = time.monotonic() + args.timeout if args.timeout > 0 else None
    last = {}
    if not args.json:
        print("жду завершения: %s" % ", ".join(args.ids), flush=True)
    while True:
        states = {rid: describe(rid) for rid in args.ids}
        failed = {rid: st for rid, st in states.items() if st["state"] in ("failed", "error")}
        if failed:
            for rid, st in failed.items():
                print("ОШИБКА: %s — %s" % (rid, st.get("detail") or st.get("manifestStatus") or "ошибка"))
            return 1
        if all(st["state"] in ("done", "closed") for st in states.values()):
            for rid in args.ids:
                claim = load_claim(rid)
                if claim and claim.get("status") != "completed":
                    claim["status"] = "completed"
                    claim["completedAt"] = now_iso()
                    write_claim(claim)
            if args.json:
                print(json.dumps({"sessionId": sid, "requests": states}, ensure_ascii=False, indent=2))
            else:
                for rid in args.ids:
                    report_done(rid)
            return 0
        changed = {rid: st["state"] for rid, st in states.items() if last.get(rid) != st["state"]}
        if changed and not args.json:
            for rid, state in changed.items():
                print("%s: %s" % (rid, state), flush=True)
        last = {rid: st["state"] for rid, st in states.items()}
        if deadline is not None and time.monotonic() >= deadline:
            print("ИТОГ: 1 — не дождался завершения за %s с: %s" % (args.timeout, ", ".join(
                "%s (%s)" % (r, states[r]["state"]) for r in args.ids)))
            return 1
        nap = args.interval
        if deadline is not None:
            nap = min(nap, max(0.2, deadline - time.monotonic()))
        time.sleep(nap)


def cmd_close(args) -> int:
    sid = args.session_id or os.environ.get("DSH_SESSION_ID", "").strip()
    if not sid:
        print("ОШИБКА: нет DSH_SESSION_ID (или --session).")
        return 2
    claims = {}
    bad = 0
    for rid in args.ids:
        claim = require_owner(rid, sid)
        if claim is None:
            bad += 1
            continue
        st = describe(rid)
        if st["state"] in ("waiting", "working"):
            print("ОШИБКА: %s ещё не отработан (%s) — закрывать рано" % (rid, st["state"]))
            bad += 1
            continue
        if st["state"] in ("failed", "error"):
            print("ОШИБКА: %s завершился с ошибкой — сначала разобраться" % rid)
            bad += 1
            continue
        claims[rid] = claim
    if bad:
        return 1
    for rid in args.ids:
        claim = claims[rid]
        if claim.get("status") == "closed" or not (REQUEST_DIR / (rid + ".md")).exists():
            print("уже закрыт: %s" % rid)
            continue
        cmd = [sys.executable, str(ROOT / "kit" / "scripts" / "inbox.py"), "закрыть", rid]
        if args.выехал:
            cmd += ["--выехал", args.выехал]
        done = subprocess.run(cmd)
        if done.returncode != 0:
            print("ИТОГ: 1 — inbox.py закрыть вернул %s для %s" % (done.returncode, rid))
            return 1
        claim["status"] = "closed"
        claim["closedAt"] = now_iso()
        claim["caseDir"] = args.выехал or str(Path("workspace") / "cases" / datetime.now().strftime("%Y-%m") / rid).replace("\\", "/")
        write_claim(claim)
    return 0


def cmd_status(args) -> int:
    sid = args.session_id or os.environ.get("DSH_SESSION_ID", "").strip()
    rows = []
    if CLAIMS_DIR.is_dir():
        for p in sorted(CLAIMS_DIR.glob("*.json")):
            try:
                c = json.loads(p.read_text(encoding="utf-8"))
            except Exception:
                continue
            if not sid or c.get("sessionId") == sid:
                st = describe(c.get("requestId", p.stem))
                c = {**c, **st}
                c["requestId"] = st.get("id") or c.get("requestId") or p.stem
                rows.append(c)
    if args.json:
        print(json.dumps({"sessionId": sid, "claims": rows}, ensure_ascii=False, indent=2))
    else:
        for c in rows:
            print("%s — %s (state: %s, session: %s)" % (c.get("requestId"), c.get("title") or "", c.get("state"), c.get("sessionId")))
            if c.get("state") == "done":
                prim = c.get("primary") or {}
                print("  докачка: %s; импакт: %s" % (
                    len(prim.get("retry") or []),
                    "заполнен" if c.get("impactFilled") else "НЕ заполнен"))
        if not rows:
            print("запросов, закреплённых за этой сессией, нет")
    return 0


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Владелец запроса: закрепить, ждать, закрыть только свои")
    sub = parser.add_subparsers(dest="cmd", required=True)

    def add_common(p):
        p.add_argument("--session", dest="session_id", default="", help="id сессии (по умолчанию DSH_SESSION_ID)")

    p = sub.add_parser("взять", help="закрепить запросы за этой сессией")
    p.add_argument("ids", nargs="+")
    add_common(p)
    p.set_defaults(func=cmd_claim)

    p = sub.add_parser("ждать", help="ждать полную отработку (манифест: ответ записан)")
    p.add_argument("ids", nargs="+")
    p.add_argument("--таймаут", dest="timeout", type=float, default=3600, help="секунд; 0 — без ограничения")
    p.add_argument("--интервал", dest="interval", type=float, default=5.0)
    p.add_argument("--json", action="store_true")
    add_common(p)
    p.set_defaults(func=cmd_wait)

    p = sub.add_parser("закрыть", help="закрыть только свои закреплённые запросы")
    p.add_argument("ids", nargs="+")
    p.add_argument("--выехал", default="")
    add_common(p)
    p.set_defaults(func=cmd_close)

    p = sub.add_parser("статус", help="показать свои закреплённые запросы")
    p.add_argument("--json", action="store_true")
    add_common(p)
    p.set_defaults(func=cmd_status)

    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    sys.exit(main())
