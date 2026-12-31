#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Машинный разбор ответа: утверждения → решение → источник → реестр.

`**Импакт:**` проверяет только ссылки. Этот модуль добавляет обязательный
артефакт до закрытия пары: `hub/knowledge/research/<id>/разбор-ответа.json`.
В нём аналитик фиксирует все существенные утверждения ответа, решение по
каждому (депонировать / знание не меняется / не проверено), причину решения,
номера F/S и решение по каждой ссылке-кандидату.

Проверка структурная: она доказывает, что цитата есть в ответе, разбор
относится к неизменённому ответу, ID существуют, у F есть его S, а строка
импакта совпадает со следом в разборе. Она не доказывает правильность анализа.

Команды:
    python kit/checks/tests/review_claims.py init req_22_name
    python kit/checks/tests/review_claims.py refresh req_22_name --причина "дописан импакт"
    python kit/checks/tests/review_claims.py check req_22_name
    python kit/checks/tests/review_claims.py --self-test
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import tempfile
from datetime import datetime
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

HERE = Path(__file__).resolve()
ROOT = HERE.parent.parent.parent.parent
RESEARCH_REL = Path("hub/knowledge/research")
CLAIMS_REL = Path("hub/.state/inbox-claims")
MANIFEST_NAME = "разбор-ответа.json"
SCHEMA = 1
DECISIONS = {"deposit", "no_change", "unverified"}
OUTCOMES = {"added", "confirmed", "refined", "refuted", "used"}
LINK_DECISIONS = {"selected", "reserve", "rejected"}
FACT = re.compile(r"\bF-\d+\b")
SOURCE = re.compile(r"\bS-\d+\b")
CANDIDATE = re.compile(r"C-\d+")
URL = re.compile(r"https?://[^\s<>\"'`]+", re.I)
ARXIV_ID = re.compile(r"\barXiv:\s*(\d{4}\.\d{4,5}(?:v\d+)?)", re.I)
# The AI-search UI linkifies these labels, while its saved markdown keeps only
# the caption (no href). Accept only common real TLDs and optional /path so
# source filenames such as server-task.cpp or agent.py are not mistaken for URLs.
BARE_URL = re.compile(
    r"(?<![\w@/])((?:[a-z0-9-]+\.)+(?:org|com|net|edu|gov|io|ai|dev|uk|ru|de|info)"
    r"(?::\d+)?/[^\s<>\"'`]+)", re.I)
IMPACT = re.compile(r"\*\*Импакт[^*]*:\*\*\s*(.+)")
NONE = ("нет", "без", "none", "no impact")
PLACEHOLDERS = {"", "-", "—", "–", "...", "todo", "заполнить", "позже", "не проверял"}


def _meaningful(value: object, minimum: int = 6) -> bool:
    text = re.sub(r"\s+", " ", str(value or "")).strip()
    return len(text) >= minimum and text.lower() not in PLACEHOLDERS


def _normalized(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def answer_path(root: Path, rid: str) -> Path | None:
    """Найти ответ пары в инбоксе или в уже разобранном кейсе."""
    opened = root / "inbox" / "answers" / (rid + ".answer.md")
    if opened.is_file():
        return opened
    cases = root / "hub" / "knowledge" / "research" / "cases"
    if cases.is_dir():
        for path in sorted(cases.rglob(rid + ".answer.md")):
            return path
    return None


def manifest_path(root: Path, rid: str) -> Path:
    return root / RESEARCH_REL / rid / MANIFEST_NAME


def review_required(root: Path, rid: str) -> bool:
    """Новые заявки получают контракт разбора; старые ответы не переписываем."""
    path = root / CLAIMS_REL / (rid + ".json")
    try:
        claim = json.loads(path.read_text(encoding="utf-8-sig"))
    except Exception:
        return False
    return isinstance(claim, dict) and int(claim.get("reviewContract") or 0) >= 1


def urls_in(text: str) -> set[str]:
    result: set[str] = set()
    for match in URL.finditer(text):
        value = match.group(0).rstrip(".,;:!?)]}>")
        if value:
            result.add(value)
    for match in ARXIV_ID.finditer(text):
        result.add(f"https://arxiv.org/abs/{match.group(1)}")
    for match in BARE_URL.finditer(text):
        value = "https://" + match.group(1).rstrip(".,;:!?)]}>")
        result.add(value)
    return result


def candidate_urls(root: Path, rid: str, answer_text: str) -> list[str]:
    """Все ссылки ответа плюс сохранённые hub кандидаты — без выбора важных."""
    result: list[str] = []
    seen: set[str] = set()
    queue = root / RESEARCH_REL / rid / "источники.jsonl"
    if queue.is_file():
        for line in queue.read_text(encoding="utf-8-sig").splitlines():
            try:
                item = json.loads(line)
            except Exception:
                continue
            url = str(item.get("url") or "").strip() if isinstance(item, dict) else ""
            if url and url not in seen:
                result.append(url)
                seen.add(url)
    for url in sorted(urls_in(answer_text)):
        if url not in seen:
            result.append(url)
            seen.add(url)
    return result


def _records(path: Path) -> list[dict]:
    """Достать id/status/source из плоских записей facts/sources.yaml."""
    items: list[dict] = []
    current: dict | None = None
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        stripped = line.strip()
        if stripped.startswith("- id:"):
            current = {"id": stripped.split(":", 1)[1].strip().strip('"')}
            items.append(current)
            continue
        if current is None or not stripped or stripped.startswith("#"):
            continue
        if ":" in stripped and not stripped.startswith("- "):
            field, value = stripped.split(":", 1)
            if field.strip() in {"id", "source", "status"}:
                current[field.strip()] = value.strip().strip('"')
    return items


def _string_list(value: object) -> list[str] | None:
    if value is None:
        return []
    if not isinstance(value, list) or any(not isinstance(item, str) for item in value):
        return None
    return [item.strip() for item in value if item.strip()]


def validate_review(
    root: Path,
    rid: str,
    *,
    answer: Path | None = None,
    manifest: Path | None = None,
) -> tuple[list[str], dict]:
    """Проверить разбор; вернуть список нарушений и краткую сводку."""
    problems: list[str] = []
    summary = {"claims": 0, "deposit": 0, "noChange": 0, "unverified": 0,
               "selected": 0, "links": 0}
    answer = answer or answer_path(root, rid)
    if answer is None or not answer.is_file():
        return ["нет файла ответа для %s" % rid], summary
    try:
        answer_text = answer.read_text(encoding="utf-8-sig")
    except Exception as error:
        return ["ответ не читается: %s" % error], summary

    manifest = manifest or manifest_path(root, rid)
    if not manifest.is_file():
        return ["нет разбора ответа: %s (создать: review_claims.py init %s)" % (
            manifest.relative_to(root).as_posix() if manifest.is_relative_to(root) else manifest, rid)], summary
    try:
        data = json.loads(manifest.read_text(encoding="utf-8-sig").replace("\ufeff", ""))
    except Exception as error:
        return ["разбор ответа не читается: %s" % error], summary
    if not isinstance(data, dict):
        return ["разбор ответа должен быть JSON-объектом"], summary

    if data.get("schema") != SCHEMA:
        problems.append("разбор: schema должна быть %s" % SCHEMA)
    if data.get("requestId") != rid:
        problems.append("разбор: requestId не совпадает с %s" % rid)
    if not _meaningful(data.get("reviewedAt"), 8):
        problems.append("разбор: не заполнено reviewedAt")
    else:
        try:
            datetime.fromisoformat(str(data["reviewedAt"]).replace("Z", "+00:00"))
        except ValueError:
            problems.append("разбор: reviewedAt не дата ISO 8601")
    if str(data.get("answerSha256") or "") != _sha256(answer):
        problems.append("разбор относится к другой версии ответа (answerSha256 не совпадает)")

    facts_path = root / "hub" / "knowledge" / "facts" / "facts.yaml"
    sources_path = root / "hub" / "collection" / "sources" / "sources.yaml"
    if not facts_path.is_file() or not sources_path.is_file():
        return problems + ["нет facts.yaml или sources.yaml — сверять разбор не с чем"], summary
    facts = {item["id"]: item for item in _records(facts_path) if item.get("id")}
    sources = {item["id"]: item for item in _records(sources_path) if item.get("id")}

    raw_claims = data.get("claims")
    if not isinstance(raw_claims, list) or not raw_claims:
        problems.append("разбор: claims пуст — ответ нельзя считать разобранным")
        raw_claims = []
    claim_ids: set[str] = set()
    impact_facts: set[str] = set()
    impact_sources: set[str] = set()
    for index, item in enumerate(raw_claims, 1):
        where = "claim[%d]" % index
        if not isinstance(item, dict):
            problems.append("%s: должна быть объектом" % where)
            continue
        cid = str(item.get("id") or "").strip()
        where = cid or where
        if not CANDIDATE.fullmatch(cid):
            problems.append("%s: id должен иметь вид C-01" % where)
        elif cid in claim_ids:
            problems.append("%s: дубль id" % where)
        claim_ids.add(cid)
        quote = str(item.get("quote") or "")
        if not _meaningful(quote, 3):
            problems.append("%s: нет цитаты из ответа" % where)
        elif _normalized(quote) not in _normalized(answer_text):
            problems.append("%s: цитата дословно не найдена в ответе" % where)
        decision = item.get("decision")
        if decision not in DECISIONS:
            problems.append("%s: decision должен быть одним из %s" % (where, ", ".join(sorted(DECISIONS))))
        if not _meaningful(item.get("reason")):
            problems.append("%s: нет причины решения" % where)
        fids = _string_list(item.get("factIds"))
        sids = _string_list(item.get("sourceIds"))
        if fids is None:
            problems.append("%s: factIds должен быть списком строк" % where)
            fids = []
        if sids is None:
            problems.append("%s: sourceIds должен быть списком строк" % where)
            sids = []
        for fid in fids:
            if not FACT.fullmatch(fid):
                problems.append("%s: %r не F-ID" % (where, fid))
            elif fid not in facts:
                problems.append("%s: факт %s отсутствует в реестре" % (where, fid))
        for sid in sids:
            if not SOURCE.fullmatch(sid):
                problems.append("%s: %r не S-ID" % (where, sid))
            elif sid not in sources:
                problems.append("%s: источник %s отсутствует в реестре" % (where, sid))

        if decision == "deposit":
            summary["deposit"] += 1
            outcome = item.get("outcome")
            if outcome not in OUTCOMES:
                problems.append("%s: для deposit нужен outcome из %s" % (where, ", ".join(sorted(OUTCOMES))))
            if not fids:
                problems.append("%s: deposit без F-ID — знание не депонировано" % where)
            if not sids:
                problems.append("%s: deposit без S-ID — происхождение не записано" % where)
            for fid in fids:
                fact = facts.get(fid)
                if fact and fact.get("source") and fact["source"] not in sids:
                    problems.append("%s: у факта %s источник %s, но он не указан в sourceIds" % (
                        where, fid, fact["source"]))
            if outcome == "refuted" and fids and not any(
                    (facts.get(fid) or {}).get("status") == "опровергнут" for fid in fids):
                problems.append("%s: outcome refuted, но среди F нет опровергнутого факта" % where)
            impact_facts.update(fid for fid in fids if fid in facts)
            impact_sources.update(sid for sid in sids if sid in sources)
        elif decision == "no_change":
            summary["noChange"] += 1
        elif decision == "unverified":
            summary["unverified"] += 1
            if fids:
                problems.append("%s: unverified не может ссылаться на F-ID как на подтверждённый факт" % where)
            # Сохранённый, но не подтвердивший утверждение источник — тоже вклад в S-реестр.
            impact_sources.update(sid for sid in sids if sid in sources)
    summary["claims"] = len(raw_claims)

    candidates = candidate_urls(root, rid, answer_text)
    raw_links = data.get("links")
    if not isinstance(raw_links, list):
        problems.append("разбор: links должен быть списком")
        raw_links = []
    seen_links: set[str] = set()
    candidate_set = set(candidates)
    for index, item in enumerate(raw_links, 1):
        where = "link[%d]" % index
        if not isinstance(item, dict):
            problems.append("%s: должен быть объектом" % where)
            continue
        url = str(item.get("url") or "").strip()
        if not url:
            problems.append("%s: пустой url" % where)
            continue
        if url in seen_links:
            problems.append("%s: дубль ссылки" % url)
        seen_links.add(url)
        if url not in candidate_set:
            problems.append("%s: ссылки нет среди кандидатов ответа/очереди" % url)
        decision = item.get("decision")
        if decision not in LINK_DECISIONS:
            problems.append("%s: decision должен быть selected, reserve или rejected" % url)
        if not _meaningful(item.get("reason")):
            problems.append("%s: нет причины решения по ссылке" % url)
        cids = _string_list(item.get("claimIds"))
        if cids is None:
            problems.append("%s: claimIds должен быть списком строк" % url)
            cids = []
        for cid in cids:
            if cid not in claim_ids:
                problems.append("%s: ссылается на неизвестное утверждение %s" % (url, cid))
        if decision == "selected":
            summary["selected"] += 1
            if not cids:
                problems.append("%s: selected без claimIds — неясно, что проверяем" % url)
    summary["links"] = len(raw_links)
    for url in candidates:
        if url not in seen_links:
            problems.append("%s: ссылка-кандидат не получила решения (selected/reserve/rejected)" % url)

    match = IMPACT.search(answer_text)
    if not match:
        problems.append("в ответе нет строки **Импакт:**")
    else:
        value = match.group(1).strip()
        lowered = value.lower()
        if any(lowered.startswith(word) for word in NONE):
            if impact_facts or impact_sources:
                problems.append("импакт «нет», но разбор отмечает вклад в реестры: %s" % (
                    ", ".join(sorted(impact_facts | impact_sources))))
            if not re.search(r"(?:нет|без|none|no impact)\s*(?:—|–|-|:)\s*\S", lowered):
                problems.append("импакт «нет» без причины")
        else:
            declared_facts = set(FACT.findall(value))
            declared_sources = set(SOURCE.findall(value))
            if declared_facts != impact_facts:
                missing = sorted(impact_facts - declared_facts)
                extra = sorted(declared_facts - impact_facts)
                problems.append("импакт не совпадает с разбором по F: не названы %s; лишние %s" % (
                    missing or "—", extra or "—"))
            if declared_sources != impact_sources:
                missing = sorted(impact_sources - declared_sources)
                extra = sorted(declared_sources - impact_sources)
                problems.append("импакт не совпадает с разбором по S: не названы %s; лишние %s" % (
                    missing or "—", extra or "—"))
    return problems, summary


def cmd_init(args) -> int:
    rid = args.id
    answer = answer_path(ROOT, rid)
    if answer is None:
        print("ОШИБКА: нет ответа %s — разбор создавать не для чего" % rid)
        return 2
    target = manifest_path(ROOT, rid)
    if target.exists():
        print("ОШИБКА: разбор уже существует: %s (не перезаписываю)" % target.relative_to(ROOT).as_posix())
        return 1
    text = answer.read_text(encoding="utf-8-sig")
    data = {
        "schema": SCHEMA,
        "requestId": rid,
        "answerSha256": _sha256(answer),
        "reviewedAt": "",
        "claims": [],
        "links": [
            {"url": url, "decision": "", "claimIds": [], "reason": ""}
            for url in candidate_urls(ROOT, rid, text)
        ],
    }
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_name(target.name + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    os.replace(tmp, target)
    print("создан: %s" % target.relative_to(ROOT).as_posix())
    print("  ссылок-кандидатов: %s" % len(data["links"]))
    print("  заполнить claims (цитата, decision, outcome, reason, factIds, sourceIds)")
    print("  каждой ссылке поставить decision: selected / reserve / rejected и причину")
    print("  затем: python kit/checks/tests/review_claims.py check %s" % rid)
    return 0


def cmd_refresh(args) -> int:
    """Перепривязать разбор к ответу после осознанной правки шапки/текста."""
    if not _meaningful(args.причина, 8):
        print("ОШИБКА: укажите причину правки: --причина \"…\"")
        return 2
    rid = args.id
    answer = answer_path(ROOT, rid)
    target = manifest_path(ROOT, rid)
    if answer is None or not target.is_file():
        print("ОШИБКА: нет ответа или разбора для %s" % rid)
        return 2
    try:
        data = json.loads(target.read_text(encoding="utf-8-sig").replace("\ufeff", ""))
    except Exception as error:
        print("ОШИБКА: разбор не читается: %s" % error)
        return 2
    old = str(data.get("answerSha256") or "")
    new = _sha256(answer)
    if old == new:
        print("ответ не менялся, answerSha256 прежний")
        return 0
    history = data.get("shaHistory")
    if not isinstance(history, list):
        history = []
    history.append({"at": datetime.now().astimezone().isoformat(timespec="seconds"),
                    "previous": old, "current": new, "reason": args.причина.strip()})
    data["shaHistory"] = history
    data["answerSha256"] = new
    tmp = target.with_name(target.name + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    os.replace(tmp, target)
    print("разбор перепривязан к новой версии ответа; причина записана в shaHistory")
    print("  проверить: python kit/checks/tests/review_claims.py check %s" % rid)
    return 0


def cmd_check(args) -> int:
    problems, summary = validate_review(ROOT, args.id)
    for line in problems:
        print("НАРУШЕНИЕ: %s" % line)
    if problems:
        print("ИТОГ: 1 — разбор ответа не принят (%d)" % len(problems))
        return 1
    print("ИТОГ: 0 — разбор ответа сходится: утверждений %(claims)s, deposit %(deposit)s, "
          "без изменений %(noChange)s, не проверено %(unverified)s; "
          "ссылок %(links)s, выбрано %(selected)s" % summary)
    return 0


def audit_answers(root: Path, answer_files: list[Path]) -> list[str]:
    """Проверка для verify_impact: новые ответы закрыты по контракту разбора."""
    problems: list[str] = []
    for path in answer_files:
        name = path.name
        if not name.endswith(".answer.md"):
            continue
        rid = name[:-len(".answer.md")]
        manifest = manifest_path(root, rid)
        if not review_required(root, rid) and not manifest.exists():
            continue
        review_problems, _ = validate_review(root, rid, answer=path, manifest=manifest)
        problems.extend("%s: %s" % (path.relative_to(root).as_posix(), item) for item in review_problems)
    return problems


def _selftest() -> int:
    """Проверить сам валидатор на синтетическом минимальном репозитории."""
    failures: list[str] = []

    def case(answer_text: str, manifest_data: dict) -> list[str]:
        with tempfile.TemporaryDirectory(prefix="review-claims-") as temp:
            root = Path(temp)
            (root / "hub" / "knowledge" / "facts").mkdir(parents=True)
            (root / "hub" / "collection" / "sources").mkdir(parents=True)
            (root / "inbox" / "answers").mkdir(parents=True)
            (root / "hub" / "knowledge" / "facts" / "facts.yaml").write_text(
                "facts:\n  - id: F-001\n    claim: \"Старый факт.\"\n    source: S-001\n"
                "    level: внешнее\n    status: подтверждён\n    verified: 2026-12-21\n",
                encoding="utf-8")
            (root / "hub" / "collection" / "sources" / "sources.yaml").write_text(
                "sources:\n  - id: S-001\n    kind: статья\n    title: Тест\n"
                "    url: https://example.org/doc\n    status: проверено\n",
                encoding="utf-8")
            answer = root / "inbox" / "answers" / "req_test.answer.md"
            answer.write_text(answer_text, encoding="utf-8")
            data = {"schema": 1, "requestId": "req_test",
                    "answerSha256": _sha256(answer), "reviewedAt": "2026-12-21T18:00:00Z",
                    "claims": [], "links": []}
            data.update(manifest_data)
            manifest = root / "hub" / "knowledge" / "research" / "req_test" / MANIFEST_NAME
            manifest.parent.mkdir(parents=True)
            manifest.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
            return validate_review(root, "req_test")[0]

    base_answer = ("# Ответ\n\nСтарый факт.\n\n"
                   "**Импакт:** F-001, S-001 — подтверждено.\n")
    good_claim = {"id": "C-01", "quote": "Старый факт.", "decision": "deposit",
                  "outcome": "confirmed", "reason": "Сверено с сохранённым источником.",
                  "factIds": ["F-001"], "sourceIds": ["S-001"]}
    failures += [] if not case(base_answer, {"claims": [good_claim]}) else ["валидный разбор отклонён"]

    no_change_answer = "# Ответ\n\nСтарый факт.\n\n**Импакт:** нет — знание уже в реестре.\n"
    no_change_claim = {"id": "C-01", "quote": "Старый факт.", "decision": "no_change",
                       "reason": "Это уже есть в F-001 без изменений."}
    failures += [] if not case(no_change_answer, {"claims": [no_change_claim]}) else [
        "честный no_change отклонён"]

    bad_quote = dict(good_claim, quote="Такой фразы в ответе нет.")
    failures += ["принят выдуманный quote"] if not case(base_answer, {"claims": [bad_quote]}) else []

    bad_fact = dict(good_claim, factIds=["F-999"])
    failures += ["принят несуществующий F-ID"] if not case(base_answer, {"claims": [bad_fact]}) else []

    no_impact = "# Ответ\n\nСтарый факт.\n\n**Импакт:** нет — не проверял.\n"
    failures += ["принят deposit с импакт «нет»"] if not case(no_impact, {"claims": [good_claim]}) else []

    wrong_source = dict(good_claim, sourceIds=["S-999"])
    failures += ["принят deposit с несуществующим S-ID"] if not case(base_answer, {"claims": [wrong_source]}) else []

    with tempfile.TemporaryDirectory(prefix="review-claims-sha-") as temp:
        root = Path(temp)
        (root / "hub" / "knowledge" / "facts").mkdir(parents=True)
        (root / "hub" / "collection" / "sources").mkdir(parents=True)
        (root / "inbox" / "answers").mkdir(parents=True)
        (root / "hub" / "knowledge" / "facts" / "facts.yaml").write_text("facts:\n", encoding="utf-8")
        (root / "hub" / "collection" / "sources" / "sources.yaml").write_text("sources:\n", encoding="utf-8")
        answer = root / "inbox" / "answers" / "req_test.answer.md"
        answer.write_text("# Ответ\n\nЕдинственное утверждение.\n\n**Импакт:** нет — не добавляет знания.\n", encoding="utf-8")
        manifest = manifest_path(root, "req_test")
        manifest.parent.mkdir(parents=True)
        manifest.write_text(json.dumps({
            "schema": 1, "requestId": "req_test", "answerSha256": "0" * 64,
            "reviewedAt": "2026-12-21T18:00:00Z",
            "claims": [{"id": "C-01", "quote": "Единственное утверждение.", "decision": "no_change",
                        "reason": "Новое знание не добавлено."}],
            "links": []}, ensure_ascii=False), encoding="utf-8")
        if "answerSha256" not in "\n".join(validate_review(root, "req_test")[0]):
            failures.append("не пойман изменившийся ответ")

    with tempfile.TemporaryDirectory(prefix="review-claims-links-") as temp:
        root = Path(temp)
        (root / "hub" / "knowledge" / "facts").mkdir(parents=True)
        (root / "hub" / "collection" / "sources").mkdir(parents=True)
        (root / "inbox" / "answers").mkdir(parents=True)
        (root / "hub" / "knowledge" / "facts" / "facts.yaml").write_text("facts:\n", encoding="utf-8")
        (root / "hub" / "collection" / "sources" / "sources.yaml").write_text("sources:\n", encoding="utf-8")
        answer = root / "inbox" / "answers" / "req_test.answer.md"
        answer.write_text("# Ответ\n\nУтверждение https://example.org/a и https://example.org/b.\n\n"
                          "**Импакт:** нет — ссылки не изменили знание.\n", encoding="utf-8")
        manifest = manifest_path(root, "req_test")
        manifest.parent.mkdir(parents=True)
        item = {"id": "C-01", "quote": "Утверждение https://example.org/a и https://example.org/b.",
                "decision": "no_change", "reason": "Ссылки оставлены как контекст."}
        manifest.write_text(json.dumps({
            "schema": 1, "requestId": "req_test", "answerSha256": _sha256(answer),
            "reviewedAt": "2026-12-21T18:00:00Z", "claims": [item],
            "links": [{"url": "https://example.org/a", "decision": "rejected",
                       "claimIds": [], "reason": "Пересказ, не первоисточник."}]}, ensure_ascii=False),
            encoding="utf-8")
        text = "\n".join(validate_review(root, "req_test")[0])
        if "ссыл" not in text or "b" not in text:
            failures.append("не поймана ссылка без решения")

    for line in failures:
        print("ПРОВАЛ: %s" % line)
    if failures:
        print("ИТОГ: 1 — самопроверка разбора ответа провалена")
        return 1
    print("ИТОГ: 0 — самопроверка разбора ответа пройдена")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Машинный разбор ответа: утверждения, источники, импакт")
    sub = parser.add_subparsers(dest="cmd")
    p = sub.add_parser("init", help="создать шаблон разбора для ответа")
    p.add_argument("id")
    p.set_defaults(func=cmd_init)
    p = sub.add_parser("check", help="проверить разбор ответа")
    p.add_argument("id")
    p.set_defaults(func=cmd_check)
    p = sub.add_parser("refresh", help="перепривязать разбор после правки ответа")
    p.add_argument("id")
    p.add_argument("--причина", default="")
    p.set_defaults(func=cmd_refresh)
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args(argv)
    if args.self_test:
        return _selftest()
    if not getattr(args, "func", None):
        parser.print_help()
        return 2
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
