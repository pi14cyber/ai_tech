#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Ворота результата: агент не закрывает работу, пока проверка не прошла.

Агент открывает договор до начала содержательной работы:

  python kit/checks/tests/result_gate.py открыть --цель "что сделать" \
    --результат "какой конкретный результат" --проверка "команда-проверки"

Для служебных/информационных проверок, ошибка в которых не означает дефект
продукта, добавь --без-автозаявки: провал оставит ворота active и не создаст
заявку ремонтнику. По умолчанию провал проверки по-прежнему создаёт заявку.

Если нужна внешняя проверка, добавляется --внешний req_ID; агент ждёт ответ
и не считает работу завершённой. Если проверка падает, создаётся заявка в
отдельную службу ремонта, а ворота переходят в waiting_repair. Внешний
наблюдатель kit/operator/tools/result-gate-service.mjs будит сессию, когда
зависимость готова, и не даёт ей молча остановиться с активным договором.

Состояния: active → verified → done; active → waiting_repair; active →
waiting_external. Хранилище: hub/.state/result-gate/gates/<session>.json.
Коды: 0 — операция прошла; 1 — ворота не пропускают; 2 — ошибка входа.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

ROOT = Path(os.environ.get("AI_TECH_ROOT") or Path(__file__).resolve().parents[3]).resolve()
STATE_REL = Path("hub") / ".state" / "result-gate"
JOURNAL_REL = STATE_REL / "journal.jsonl"
GATES_REL = STATE_REL / "gates"
SESSION_RE = re.compile(r"^[A-Za-z0-9_.-]+$")
STATUSES = {"active", "verified", "waiting_external", "waiting_repair", "waiting_user", "waiting_acceptance", "done", "cancelled"}
DEFAULT_MAX_ACCEPTANCE_ROUNDS = 3
SERVICE_NOTICE_PREFIXES = ("Независимый судья принял результат:", "Независимый судья вернул результат на доработку:", "[inbox] ", "Работа не завершена: result gate", "Автоматическая проверка прошла", "Ремонт по заявке", "Судья вернул needs_owner", "# Типовой промт независимого судьи приёмки")


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def gates_dir(root: Path) -> Path:
    return root / STATE_REL / "gates"


def journal(root: Path, event: str, **data) -> None:
    p = root / STATE_REL / "journal.jsonl"
    p.parent.mkdir(parents=True, exist_ok=True)
    with p.open("a", encoding="utf-8", newline="\n") as f:
        f.write(json.dumps({"at": now(), "event": event, **data}, ensure_ascii=False) + "\n")


def write_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + f".tmp-{os.getpid()}-{uuid.uuid4().hex[:6]}")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    os.replace(tmp, path)


def gate_path(root: Path, session_id: str) -> Path:
    if not session_id or not SESSION_RE.fullmatch(session_id):
        raise ValueError("недопустимый id сессии")
    return gates_dir(root) / f"{session_id}.json"


def load_gate(root: Path, session_id: str) -> dict | None:
    try:
        d = json.loads(gate_path(root, session_id).read_text(encoding="utf-8-sig"))
        return d if isinstance(d, dict) else None
    except Exception:
        return None


def save_gate(root: Path, gate: dict) -> None:
    gate["updatedAt"] = now()
    write_json(gate_path(root, gate["sessionId"]), gate)


def list_gates(root: Path) -> list[dict]:
    out = []
    d = gates_dir(root)
    if d.is_dir():
        for p in sorted(d.glob("*.json")):
            try:
                x = json.loads(p.read_text(encoding="utf-8-sig"))
                if isinstance(x, dict):
                    out.append(x)
            except Exception:
                continue
    return out


def recent_user_messages(session_id: str, limit: int = 4) -> list[dict]:
    """Дословные сообщения пользователя из журнала DSH — вход независимой приёмки."""
    if not SESSION_RE.fullmatch(str(session_id or "")):
        return []
    try:
        found = list((Path.home() / ".dsh" / "sessions").glob(f"*/{session_id}/session.v4.jsonl.zstd"))
    except Exception:
        return []
    if not found:
        return []
    try:
        from compression import zstd
        messages = []
        now_ms = datetime.now(timezone.utc).timestamp() * 1000
        with zstd.open(max(found, key=lambda p: p.stat().st_mtime), "rt", encoding="utf-8") as stream:
            for line in stream:
                try:
                    event = json.loads(line)
                except Exception:
                    continue
                if event.get("type") != "user/message":
                    continue
                data = event.get("data") or {}
                if (data.get("source") or {}).get("kind") != "user":
                    continue
                if event.get("time") and event["time"] > now_ms + 2000:
                    continue
                content = data.get("content")
                if isinstance(content, list):
                    text = "\n".join(str(x.get("text") or "") for x in content if isinstance(x, dict) and x.get("type") == "text")
                else:
                    text = str(content or "")
                text = text.strip()
                # Служебные уведомления приходят как user-role; в дословные слова человека их не включаем.
                if text.startswith(SERVICE_NOTICE_PREFIXES):
                    continue
                if text:
                    messages.append({"at": event.get("time"), "text": text[:20000]})
        return messages[-max(1, int(limit)):]
    except Exception:
        return []


def canonical_sha256(value) -> str:
    payload = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def acceptance_criteria(gate: dict) -> list[str]:
    """Только очищенные слова человека; служебные уведомления не критерий."""
    out = []
    for m in gate.get("originalUserMessages") or []:
        text = str((m or {}).get("text") or "").strip() if isinstance(m, dict) else str(m or "").strip()
        if text and not text.startswith(SERVICE_NOTICE_PREFIXES):
            out.append(text)
    return out


def acceptance_rubric_hash(gate: dict) -> str:
    return canonical_sha256({"criteria": acceptance_criteria(gate)})


def artifact_record(root: Path, raw: str) -> dict:
    p = Path(str(raw)).expanduser()
    if not p.is_absolute():
        p = (root / p).resolve()
    if not p.is_file():
        raise ValueError(f"артефакт не найден или не является файлом: {raw}")
    h = hashlib.sha256()
    size = 0
    with p.open("rb") as fh:
        for block in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(block); size += len(block)
    return {"path": str(p), "sha256": h.hexdigest(), "bytes": size}


def acceptance_submission(root: Path, gate: dict, summary: str, artifacts: list[str] | None = None) -> tuple[dict, str, str]:
    rubric_hash = acceptance_rubric_hash(gate)
    checks = gate.get("lastCheck") or {}
    records = [artifact_record(root, a) for a in (artifacts or [])]
    submission = {
        "summary": summary,
        "artifacts": records,
        "check": {"ok": bool(checks.get("ok")), "exitCode": checks.get("exitCode"),
                  "stdout": checks.get("stdout") or "", "stderr": checks.get("stderr") or ""},
    }
    return {"rubricHash": rubric_hash, "submission": submission}, rubric_hash, canonical_sha256({"rubricHash": rubric_hash, "submission": submission})


def new_gate(root: Path, *, session_id: str, goal: str, expected: str, check: str,
             timeout_sec: int = 300, external: str = "", repair: str = "",
             auto_repair: bool = True, acceptance_required: bool | None = None) -> dict:
    goal, expected, check = [str(x or "").strip() for x in (goal, expected, check)]
    if min(len(goal), len(expected), len(check)) < 3:
        raise ValueError("нужны непустые --цель, --результат и --проверка")
    if not SESSION_RE.fullmatch(str(session_id or "")):
        raise ValueError("не указан корректный id сессии (DSH_SESSION_ID или --сессия)")
    existing = load_gate(root, session_id)
    if existing and existing.get("status") not in {"done", "cancelled", None}:
        raise ValueError(f"у сессии уже есть открытые ворота {existing.get('status')}; сначала завершите их")
    original_messages = recent_user_messages(session_id) if acceptance_required is not False else []
    if acceptance_required is None:
        acceptance_required = bool(original_messages)
    g = {
        "schema": 1, "gateId": uuid.uuid4().hex, "sessionId": session_id, "goal": goal, "expectedResult": expected,
        "checkCommand": check, "checkTimeoutSec": max(10, int(timeout_sec or 300)),
        "status": "active", "waiting": None, "createdAt": now(), "updatedAt": now(),
        "lastCheck": None, "result": None, "notifyCount": 0, "lastNotifyAt": None,
        "lastCheckAt": None, "repairIds": [], "autoRepair": bool(auto_repair),
        "acceptanceRequired": bool(acceptance_required),
        "acceptanceMaxRounds": DEFAULT_MAX_ACCEPTANCE_ROUNDS,
        "originalUserMessages": original_messages,
        "acceptance": None,
    }
    if external:
        g["status"] = "waiting_external"
        g["waiting"] = {"kind": "external", "requestId": external, "since": now()}
    elif repair:
        g["status"] = "waiting_repair"
        g["waiting"] = {"kind": "repair", "ticketId": repair, "since": now()}
    save_gate(root, g)
    journal(root, "gate_opened", sessionId=session_id, status=g["status"], goal=goal)
    return g


def _tail(text: str, n: int = 4000) -> str:
    return str(text or "")[-n:]


def run_check(root: Path, gate: dict) -> dict:
    timeout = int(gate.get("checkTimeoutSec") or 300)
    try:
        r = subprocess.run(gate["checkCommand"], cwd=str(root), shell=True, capture_output=True,
                           text=True, encoding="utf-8", errors="replace", timeout=timeout)
        return {"at": now(), "ok": r.returncode == 0, "exitCode": r.returncode,
                "stdout": _tail(r.stdout), "stderr": _tail(r.stderr), "timedOut": False}
    except subprocess.TimeoutExpired as e:
        return {"at": now(), "ok": False, "exitCode": None,
                "stdout": _tail(e.stdout if isinstance(e.stdout, str) else ""),
                "stderr": _tail(e.stderr if isinstance(e.stderr, str) else "") + f"\nтаймаут {timeout}s",
                "timedOut": True}
    except Exception as e:
        return {"at": now(), "ok": False, "exitCode": None, "stdout": "", "stderr": f"ошибка запуска проверки: {e}", "timedOut": False}


def check_gate(root: Path, session_id: str) -> tuple[int, dict | None, str]:
    gate = load_gate(root, session_id)
    if not gate:
        return 1, None, "ворота не открыты"
    if gate.get("status") in {"done", "cancelled", "waiting_external", "waiting_acceptance"}:
        return 1, gate, f"ворота в состоянии {gate.get('status')} — проверка сейчас не выполняется"
    res = run_check(root, gate)
    gate["lastCheck"] = res
    gate["lastCheckAt"] = res["at"]
    if res["ok"]:
        if gate.get("status") != "verified":
            gate["status"] = "verified"
            journal(root, "gate_verified", sessionId=session_id)
        save_gate(root, gate)
        return 0, gate, "проверка прошла: ворота verified; заверши работу итогом"
    if gate.get("autoRepair") is False:
        # Информационные/конспективные проверки могут падать из-за опечатки
        # или устаревшего условия. Это не дефект продукта и не повод для
        # заявки ремонтнику: возвращаем ворота в работу, чтобы автор починил
        # саму проверку и повторил её.
        gate["status"] = "active"
        gate["waiting"] = None
        save_gate(root, gate)
        journal(root, "gate_check_failed", sessionId=session_id, exitCode=res.get("exitCode"), autoRepair=False)
        return 1, gate, "проверка не прошла; автотикет отключён (--без-автозаявки): исправь проверку или результат и повтори `проверить`"
    # Проверка провалилась — гарантированно заводим или находим активную заявку ремонта.
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import repair as repair_mod  # noqa: E402
    old_wait = gate.get("waiting") or {}
    tid = old_wait.get("ticketId") if old_wait.get("kind") == "repair" else None
    t = repair_mod.load_ticket(root, tid) if tid else None
    if not t or t.get("status") not in repair_mod.ACTIVE:
        out = (res.get("stderr") or "") + "\n" + (res.get("stdout") or "")
        t = repair_mod.create_ticket(
            root, title=f"Проверка не прошла: {gate.get('goal','')}"[:180],
            symptom=f"Команда проверки завершилась с кодом {res.get('exitCode')}.\n{_tail(out, 3500)}",
            expected=gate.get("expectedResult", ""), verification=gate.get("checkCommand", ""),
            evidence=f"result-gate {session_id}: {gate.get('checkCommand')}\n{_tail(out, 3500)}",
            scope=[], service=f"result-gate:{session_id}", requested_by=session_id,
        )
        tid = t["id"]
        if tid not in gate.setdefault("repairIds", []):
            gate["repairIds"].append(tid)
    gate["status"] = "waiting_repair"
    gate["waiting"] = {"kind": "repair", "ticketId": tid, "since": old_wait.get("since") if old_wait.get("kind") == "repair" else now()}
    save_gate(root, gate)
    journal(root, "gate_check_failed", sessionId=session_id, ticketId=tid, exitCode=res.get("exitCode"))
    return 1, gate, f"проверка не прошла; заявка на ремонт {tid}; ворота waiting_repair"


def finish_gate(root: Path, session_id: str, summary: str, artifacts: list[str] | None = None) -> tuple[int, str, dict | None]:
    summary = str(summary or "").strip()
    if len(summary) < 3:
        return 2, "нужен непустой --итог (что конкретно получено)", None
    gate = load_gate(root, session_id)
    if not gate:
        return 1, "ворота не открыты — нечего завершать", None
    st = gate.get("status")
    if st == "waiting_acceptance":
        return 1, "ворота ждут вердикт независимого судьи; завершить до приёмки нельзя", gate
    if st == "active" or st == "waiting_external":
        if st == "waiting_external":
            return 1, "ворота ждут внешний ответ; завершить до его получения нельзя", gate
        code, gate, msg = check_gate(root, session_id)
        if code != 0:
            return 1, msg, gate
        st = gate.get("status")
    if st != "verified":
        return 1, f"нельзя завершить: ворота {st}; нужна пройденная проверка (verified)", gate
    if not (gate.get("lastCheck") or {}).get("ok"):
        return 1, "нельзя завершить: нет успешной проверки", gate
    if gate.get("acceptanceRequired") and (gate.get("acceptance") or {}).get("status") != "accepted":
        previous = gate.get("acceptance") or {}
        prev_status = previous.get("status")
        prev_round = int(previous.get("round") or 0)
        max_rounds = max(1, int(previous.get("maxRounds") or gate.get("acceptanceMaxRounds") or DEFAULT_MAX_ACCEPTANCE_ROUNDS))
        try:
            snapshot, rubric_hash, submission_hash = acceptance_submission(root, gate, summary, artifacts or [])
        except ValueError as e:
            return 2, str(e), gate
        pending = {"summary": summary, "at": now(), "artifacts": snapshot["submission"]["artifacts"], "submissionHash": submission_hash}
        gate["pendingResult"] = pending
        # Повторный finish после возврата с тем же снимком не имеет права будить нового судью.
        if prev_status == "returned" and previous.get("submissionHash") == submission_hash:
            gate["acceptance"] = {**previous, "status": "escalated", "escalatedAt": now(), "escalationReason": "no_progress"}
            gate["status"] = "waiting_user"
            gate["waiting"] = {"kind": "user", "since": now(), "reason": "no_progress", "question": "Судья уже вернул этот же результат: submissionHash не изменился. Новый судья не запущен; нужен человек или новое изменение результата."}
            save_gate(root, gate)
            journal(root, "gate_acceptance_no_progress", sessionId=session_id, round=prev_round, submissionHash=submission_hash, waiting_user_reason="no_progress")
            return 1, "результат не изменился после возврата (тот же submissionHash): новый судья не запущен, ворота waiting_user", gate
        if prev_status == "returned" and prev_round >= max_rounds:
            gate["acceptance"] = {**previous, "status": "escalated", "escalatedAt": now(), "escalationReason": "max_rounds"}
            gate["status"] = "waiting_user"
            gate["waiting"] = {"kind": "user", "since": now(), "reason": "max_rounds", "question": f"Исчерпан бюджет приёмки: {prev_round} раунд(ов). Новый судья не запущен; нужно решение человека."}
            save_gate(root, gate)
            journal(root, "gate_acceptance_max_rounds", sessionId=session_id, round=prev_round, maxRounds=max_rounds, submissionHash=submission_hash, waiting_user_reason="max_rounds")
            return 1, f"исчерпан лимит раундов приёмки ({max_rounds}): новый судья не запущен, ворота waiting_user", gate
        next_round = (prev_round + 1) if prev_round else 1
        gate["acceptance"] = {"version": 2, "status": "pending", "round": next_round, "maxRounds": max_rounds,
                              "requestedAt": now(), "rubricHash": rubric_hash, "submissionHash": submission_hash}
        gate["status"] = "waiting_acceptance"
        gate["waiting"] = {"kind": "acceptance", "since": now()}
        save_gate(root, gate)
        journal(root, "gate_waiting_acceptance", sessionId=session_id, round=next_round, submissionHash=submission_hash)
        return 2, "результат прошёл самопроверку и передан независимому судье; ворота waiting_acceptance", gate
    gate["status"] = "done"
    gate["result"] = {"at": now(), "summary": summary, "checkExitCode": gate.get("lastCheck", {}).get("exitCode")}
    gate["waiting"] = None
    save_gate(root, gate)
    journal(root, "gate_done", sessionId=session_id, summary=summary[:500])
    return 0, "ворота закрыты: результат зафиксирован", gate


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Ворота результата агента: нельзя закрыть работу без проверенного результата")
    sub = ap.add_subparsers(dest="cmd", required=True)
    o = sub.add_parser("открыть", help="открыть договор на результат")
    o.add_argument("--цель", required=True); o.add_argument("--результат", required=True)
    o.add_argument("--проверка", required=True); o.add_argument("--таймаут-с", type=int, default=300)
    o.add_argument("--внешний", default="", help="ждать ответ инбокса req_ID"); o.add_argument("--ремонт", default="", help="ждать заявку rep_ID")
    o.add_argument("--без-автозаявки", dest="auto_repair", action="store_false", default=True,
                   help="не создавать заявку ремонта при провале проверки (для служебных/конспективных проверок)")
    o.add_argument("--сессия", default=os.environ.get("DSH_SESSION_ID", ""))
    c = sub.add_parser("проверить", help="запустить проверку; при провале завести заявку ремонта"); c.add_argument("--сессия", default=os.environ.get("DSH_SESSION_ID", ""))
    f = sub.add_parser("завершить", help="закрыть ворота только после успешной проверки")
    f.add_argument("--итог", required=True); f.add_argument("--сессия", default=os.environ.get("DSH_SESSION_ID", ""))
    f.add_argument("--артефакт", dest="artifacts", action="append", default=[], help="путь к файлу результата; хеш входит в submissionHash (можно повторять)")
    w = sub.add_parser("ждать-владельца", help="остановиться в ожидании ответа/решения человека; это не завершение")
    w.add_argument("--вопрос", required=True); w.add_argument("--сессия", default=os.environ.get("DSH_SESSION_ID", ""))
    rr = sub.add_parser("возобновить", help="продолжить после ответа владельца")
    rr.add_argument("--сессия", default=os.environ.get("DSH_SESSION_ID", ""))
    s = sub.add_parser("статус", help="показать свои ворота или все")
    s.add_argument("--сессия", default=os.environ.get("DSH_SESSION_ID", "")); s.add_argument("--все", action="store_true"); s.add_argument("--json", action="store_true")
    x = sub.add_parser("отменить", help="отменить только по прямому решению владельца")
    x.add_argument("--причина", required=True); x.add_argument("--сессия", default=os.environ.get("DSH_SESSION_ID", ""))
    a = ap.parse_args(argv)
    try:
        if a.cmd == "открыть":
            g = new_gate(ROOT, session_id=a.сессия, goal=a.цель, expected=a.результат, check=a.проверка,
                         timeout_sec=a.таймаут_с, external=a.внешний, repair=a.ремонт,
                         auto_repair=a.auto_repair, acceptance_required=None)
            print(f"ворота открыты: {g['status']}; сессия {g['sessionId']}")
            if g["status"] == "active":
                print("результат не готов: после работы выполни `проверить` и `завершить --итог ...`")
            return 0
        if a.cmd == "проверить":
            code, g, msg = check_gate(ROOT, a.сессия)
            print(msg)
            if g and not g.get("lastCheck", {}).get("ok") and g.get("lastCheck"):
                c = g["lastCheck"]
                print(f"код проверки: {c.get('exitCode')}; stderr: {str(c.get('stderr',''))[-600:]}")
            return code
        if a.cmd == "завершить":
            code, msg, g = finish_gate(ROOT, a.сессия, a.итог, a.artifacts)
            print(msg); return code
        if a.cmd == "ждать-владельца":
            g = load_gate(ROOT, a.сессия)
            if not g: print("ворота не открыты", file=sys.stderr); return 1
            if g.get("status") in {"done", "cancelled"}: print("ворота уже закрыты", file=sys.stderr); return 1
            g["status"] = "waiting_user"; g["waiting"] = {"kind": "user", "question": a.вопрос, "since": now()}; g["autoCheckDueAt"] = None
            save_gate(ROOT, g); journal(ROOT, "gate_waiting_user", sessionId=a.сессия, question=a.вопрос[:500])
            print("ворота waiting_user: ждём ответа/решения владельца; работа не завершена"); return 0
        if a.cmd == "возобновить":
            g = load_gate(ROOT, a.сессия)
            if not g: print("ворота не открыты", file=sys.stderr); return 1
            if g.get("status") != "waiting_user": print(f"ворота не в waiting_user: {g.get('status')}", file=sys.stderr); return 1
            if (g.get("acceptance") or {}).get("status") == "escalated":
                g["acceptance"]["status"] = "returned"; g["acceptance"]["maxRounds"] = max(int(g["acceptance"].get("round") or 0) + 1, int(g["acceptance"].get("maxRounds") or 0)); g["acceptance"]["resumedByOwnerAt"] = now()
            g["status"] = "active"; g["waiting"] = None; g["autoCheckDueAt"] = None; g["lastResumeAt"] = now()
            save_gate(ROOT, g); journal(ROOT, "gate_resumed", sessionId=a.сессия)
            print("ворота active: продолжай работу"); return 0
        if a.cmd == "статус":
            gs = list_gates(ROOT) if a.все else ([load_gate(ROOT, a.сессия)] if a.сессия and load_gate(ROOT, a.сессия) else [])
            if a.json:
                print(json.dumps(gs, ensure_ascii=False)); return 0
            if not gs:
                print("ворот нет"); return 1
            for g in gs:
                print(f"{g.get('sessionId')} [{g.get('status')}] {g.get('goal')} → {g.get('expectedResult')}")
                if g.get("waiting"): print("  ждёт:", json.dumps(g["waiting"], ensure_ascii=False))
                if g.get("lastCheck"): print("  проверка:", "ok" if g["lastCheck"].get("ok") else f"FAIL {g['lastCheck'].get('exitCode')}")
                if g.get("result"): print("  итог:", g["result"].get("summary"))
            return 0
        if a.cmd == "отменить":
            g = load_gate(ROOT, a.сессия)
            if not g: print("ворот нет"); return 1
            acc_status = (g.get("acceptance") or {}).get("status")
            if g.get("status") == "waiting_acceptance" or acc_status in {"pending", "dispatching", "judging", "dispatch_retry"}:
                journal(ROOT, "gate_cancel_refused", sessionId=a.сессия, acceptanceStatus=acc_status)
                print("ОТКАЗ: ворота ждут вердикт независимого судьи; отменять или заменять их до применения вердикта нельзя", file=sys.stderr)
                return 1
            g["status"] = "cancelled"; g["cancelReason"] = a.причина; save_gate(ROOT, g)
            journal(ROOT, "gate_cancelled", sessionId=a.сессия, reason=a.причина)
            print("ворота отменены"); return 0
    except ValueError as e:
        print(f"ОШИБКА: {e}", file=sys.stderr); return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
