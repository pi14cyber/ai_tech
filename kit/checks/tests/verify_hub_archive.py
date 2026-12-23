#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Строгая проверка архива первоисточников hub и снимка реестров watcher.

Что проверяет:
1. Архив `workspace/n0001_ai_tech/n0001_workspace/artifacts/hub/хранилище/первоисточники/` (если есть):
   - манифест `<docId>.json`: docId = первые 16 hex sha256 PDF-файла,
     sha256 и размер PDF совпадают с файлом, статус из {ok, no-text, failed};
   - статус ok: есть text.sha256, проекция TXT существует и совпадает по sha256;
   - каждая запись captures[] указывает на существующий указатель проекта,
     указатель совпадает по docId/sha256Pdf/статусу;
   - `index.jsonl` соответствует манифестам (нет пропусков и лишних строк),
     sha256Pdf/статус совпадают;
   - нет «сирот» (файлов без манифеста) и проекций без манифеста.
2. Снимок `hub/knowledge/registries/watcher-snapshot/` (если есть):
   facts.yaml/sources.yaml — уникальные F-/S-ID, обязательные поля,
   ссылка факта на существующий S-ID, допустимые статусы и уровни.

Коды: 0 — сходится (или данных ещё нет); 1 — расхождения; 2 — сбой.
Только stdlib. Запуск: python kit/checks/tests/verify_hub_archive.py [--root <папка>].
"""
from __future__ import annotations

import hashlib
import json
import re
import sys
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve()
ROOT = HERE.parent.parent.parent.parent

# Словарь снимка watcher: в facts.yaml донора встречаются «локальное» (уровень)
# и «проверено» (статус) сверх словаря шаблона ai_tech — это его данные, не наш реестр.
FACT_LEVELS = {"база", "внешнее", "локальное", "рынок", "допущение"}
FACT_STATUSES = {"подтверждён", "частично", "открыт", "опровергнут", "проверено"}
SOURCE_STATUSES = {"напарсено", "разобрано", "проверено"}


def sha_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fp:
        for chunk in iter(lambda: fp.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8", errors="replace").replace("\ufeff", ""))


def iso_ok(value) -> bool:
    try:
        datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return True
    except ValueError:
        return False


def read_index(path: Path):
    rows = {}
    bad = []
    if not path.exists():
        return rows, bad
    for n, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
        if not line.strip():
            continue
        try:
            row = json.loads(line)
            doc = str(row.get("docId") or "")
            if not doc:
                bad.append("index.jsonl:%d — нет docId" % n)
                continue
            if doc in rows:
                bad.append("index.jsonl:%d — повтор docId %s" % (n, doc))
            rows[doc] = row
        except Exception as error:  # noqa: BLE001
            bad.append("index.jsonl:%d — не JSON: %s" % (n, error))
    return rows, bad


def check_archive(root: Path) -> tuple[list[str], dict]:
    problems: list[str] = []
    archive = root / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "hub" / "хранилище" / "первоисточники"
    projects = root / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "hub" / "проекты"
    stats = {"манифестов": 0, "pdf_ok": 0, "txt_ok": 0, "проекций": 0}
    if not archive.is_dir():
        return problems, stats

    manifests = {}
    for mf in sorted(archive.glob("*.json")):
        if mf.name.startswith("ошиб"):
            continue
        stem = mf.stem
        try:
            m = read_json(mf)
        except Exception as error:  # noqa: BLE001
            problems.append("%s — манифест не читается: %s" % (mf.name, error))
            continue
        manifests[stem] = m
        stats["манифестов"] += 1
        doc = str(m.get("docId") or "")
        if doc != stem:
            problems.append("%s — docId %r не совпадает с именем файла" % (mf.name, doc))
        pdf = m.get("pdf") if isinstance(m.get("pdf"), dict) else {}
        pdf_file = archive / (stem + ".pdf")
        if not pdf_file.is_file():
            problems.append("%s — нет PDF %s" % (mf.name, pdf_file.name))
        else:
            digest = sha_file(pdf_file)
            if digest != pdf.get("sha256"):
                problems.append("%s — sha256 PDF не совпадает с манифестом" % mf.name)
            if pdf.get("bytes") is not None and int(pdf.get("bytes")) != pdf_file.stat().st_size:
                problems.append("%s — размер PDF не совпадает с манифестом" % mf.name)
            if doc != digest[:16]:
                problems.append("%s — docId не равен первым 16 hex sha256 PDF" % mf.name)
            else:
                stats["pdf_ok"] += 1

        status = m.get("status")
        if status not in {"ok", "no-text", "failed"}:
            problems.append("%s — недопустимый статус %r" % (mf.name, status))
        text = m.get("text") if isinstance(m.get("text"), dict) else None
        if status == "ok" and not (text and text.get("sha256")):
            problems.append("%s — статус ok без text.sha256" % mf.name)
        if status in {"no-text", "failed"} and not m.get("reason"):
            problems.append("%s — статус %s без причины" % (mf.name, status))
        for date_field in ("createdAt", "updatedAt"):
            if m.get(date_field) and not iso_ok(m[date_field]):
                problems.append("%s — %s не ISO-дата" % (mf.name, date_field))
        if (text and text.get("pages") is not None and pdf.get("pages") is not None
                and text.get("pages") != pdf.get("pages")):
            problems.append("%s — text.pages != pdf.pages" % mf.name)

        captures = m.get("captures")
        if not isinstance(captures, list) or not captures:
            problems.append("%s — пустые captures[]" % mf.name)
            captures = []
        for i, cap in enumerate(captures):
            if not isinstance(cap, dict):
                problems.append("%s — captures[%d] не объект" % (mf.name, i))
                continue
            proj = str(cap.get("project") or "")
            src = str(cap.get("source") or "")
            if not proj or not src:
                problems.append("%s — captures[%d] без project/source" % (mf.name, i))
                continue
            for url_field in ("url", "finalUrl"):
                значение = str(cap.get(url_field) or "")
                if url_field == "finalUrl" and status == "failed":
                    # У отклонённой страницы-ошибки Chrome законно бывает
                    # chrome-error://…: это свидетельство сбоя, а не источник.
                    if not значение:
                        problems.append("%s — captures[%d].finalUrl пуст" % (mf.name, i))
                    continue
                if not значение.startswith("https://"):
                    problems.append("%s — captures[%d].%s не https" % (mf.name, i, url_field))
            if cap.get("capturedAt") and not iso_ok(cap["capturedAt"]):
                problems.append("%s — captures[%d].capturedAt не ISO-дата" % (mf.name, i))
            pdir = projects / proj / "стор" / src / "первоисточники"
            pfile = pdir / (stem + ".json")
            stats["проекций"] += 1
            if not pfile.is_file():
                problems.append("%s — нет указателя проекции %s" % (mf.name, pfile))
                continue
            try:
                p = read_json(pfile)
            except Exception as error:  # noqa: BLE001
                problems.append("%s — указатель не читается: %s" % (pfile.name, error))
                continue
            if p.get("docId") != doc:
                problems.append("%s — указатель: docId не совпадает" % pfile)
            if p.get("sha256Pdf") != pdf.get("sha256"):
                problems.append("%s — указатель: sha256Pdf не совпадает" % pfile)
            if p.get("status") != status:
                problems.append("%s — указатель: статус не совпадает" % pfile)
            txt_sha = (text or {}).get("sha256")
            if status == "ok":
                if p.get("sha256Txt") != txt_sha:
                    problems.append("%s — указатель: sha256Txt не совпадает" % pfile)
                tfile = pdir / (stem + ".txt")
                if not tfile.is_file():
                    problems.append("%s — нет TXT проекции %s" % (mf.name, tfile))
                else:
                    if sha_file(tfile) != txt_sha:
                        problems.append("%s — sha256 TXT не совпадает с манифестом" % tfile)
                    else:
                        stats["txt_ok"] += 1
                        if text.get("chars") is not None:
                            # Читаем байты как есть: read_text() нормализует CRLF→LF и
                            # занижает длину относительно JS-строки, из которой считался chars.
                            # JS .length считает UTF-16 code units — повторяем это.
                            raw_text = tfile.read_bytes().decode("utf-8", errors="replace")
                            actual_chars = len(raw_text.encode("utf-16-le", errors="surrogatepass")) // 2
                            if int(text["chars"]) != actual_chars:
                                problems.append("%s — text.chars=%s, а в TXT %d символов"
                                                % (tfile, text["chars"], actual_chars))
            else:
                if p.get("txtFile"):
                    problems.append("%s — статус %s, но указатель ссылается на TXT" % (mf.name, status))

    # индекс архива
    index_rows, index_bad = read_index(archive / "index.jsonl")
    problems.extend(index_bad)
    if manifests:
        for doc in sorted(set(manifests) - set(index_rows)):
            problems.append("index.jsonl — нет строки для %s" % doc)
    for doc in sorted(set(index_rows) - set(manifests)):
        problems.append("index.jsonl — лишняя строка %s" % doc)
    for doc, row in index_rows.items():
        m = manifests.get(doc)
        if not m:
            continue
        if row.get("sha256Pdf") != (m.get("pdf") or {}).get("sha256"):
            problems.append("index.jsonl — %s: sha256Pdf не совпадает" % doc)
        if row.get("status") != m.get("status"):
            problems.append("index.jsonl — %s: статус не совпадает" % doc)

    # сироты в архиве
    allowed = {"index.jsonl", "ошибки.jsonl"}
    for p in archive.iterdir():
        if p.name in allowed:
            continue
        if p.suffix == ".json" and p.stem in manifests:
            continue
        if p.suffix == ".pdf" and p.stem in manifests:
            continue
        problems.append("архив — файл-сирота: %s" % p.name)

    # указатели проектов без манифеста
    if projects.is_dir():
        for pfile in projects.glob("*/стор/*/первоисточники/*.json"):
            try:
                p = read_json(pfile)
            except Exception:  # noqa: BLE001
                problems.append("указатель не читается: %s" % pfile)
                continue
            if p.get("docId") not in manifests:
                problems.append("указатель без манифеста в архиве: %s" % pfile)

    return problems, stats


def parse_registry(path: Path) -> list[dict]:
    """Минимальный разбор плоского списка YAML: `- id: ...` и поля под ним."""
    items: list[dict] = []
    cur = None
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        m = re.match(r"^\s*-\s+id:\s*[\"']?([A-Za-z]+-\d+)[\"']?\s*$", line)
        if m:
            cur = {"id": m.group(1)}
            items.append(cur)
            continue
        m = re.match(r"^\s+([A-Za-z_][\w]*):\s*(.*)$", line)
        if cur is not None and m:
            cur[m.group(1)] = m.group(2).strip().strip("\"'")
    return items


def check_snapshot(root: Path) -> tuple[list[str], dict]:
    problems: list[str] = []
    stats = {"фактов": 0, "источников": 0}
    base = root / "hub" / "knowledge" / "watcher-snapshot"
    facts_file = base / "facts.yaml"
    sources_file = base / "sources.yaml"
    if not facts_file.exists() and not sources_file.exists():
        return problems, stats
    if not facts_file.exists() or not sources_file.exists():
        return ["watcher-snapshot: нет одного из файлов facts.yaml/sources.yaml"], stats
    facts = parse_registry(facts_file)
    sources = parse_registry(sources_file)
    stats["фактов"] = len(facts)
    stats["источников"] = len(sources)

    src_ids: set[str] = set()
    for s in sources:
        sid = s.get("id")
        if sid in src_ids:
            problems.append("watcher-snapshot: повтор S-ID %s" % sid)
        src_ids.add(sid)
        for field in ("kind", "title", "status"):
            if not s.get(field):
                problems.append("watcher-snapshot: %s без поля %s" % (sid, field))
        if s.get("status") and s["status"] not in SOURCE_STATUSES:
            problems.append("watcher-snapshot: %s — неизвестный статус источника %r" % (sid, s["status"]))

    fact_ids: set[str] = set()
    claims: dict[str, str] = {}
    for f in facts:
        fid = f.get("id")
        if fid in fact_ids:
            problems.append("watcher-snapshot: повтор F-ID %s" % fid)
        fact_ids.add(fid)
        for field in ("claim", "source", "level", "status"):
            if not f.get(field):
                problems.append("watcher-snapshot: %s без поля %s" % (fid, field))
        if f.get("source") and f["source"] not in src_ids:
            problems.append("watcher-snapshot: %s ссылается на неизвестный источник %s" % (fid, f["source"]))
        if f.get("level") and f["level"] not in FACT_LEVELS:
            problems.append("watcher-snapshot: %s — неизвестный уровень %r" % (fid, f["level"]))
        if f.get("status") and f["status"] not in FACT_STATUSES:
            problems.append("watcher-snapshot: %s — неизвестный статус %r" % (fid, f["status"]))
        claim = (f.get("claim") or "").strip()
        if claim in claims:
            problems.append("watcher-snapshot: дубль claim у %s и %s" % (claims[claim], fid))
        elif claim:
            claims[claim] = fid
    return problems, stats


def main(argv=None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    root = ROOT
    if "--root" in argv:
        i = argv.index("--root")
        root = Path(argv[i + 1]).resolve()
    elif "--корень" in argv:
        i = argv.index("--корень")
        root = Path(argv[i + 1]).resolve()

    try:
        ap, astats = check_archive(root)
        sp, sstats = check_snapshot(root)
    except Exception as error:  # noqa: BLE001
        print("ПРОВЕРЯЛЬЩИК УПАЛ: %s" % error)
        print("ИТОГ: 2 — проверка hub не выполнена")
        return 2

    problems = ap + sp
    print("архив hub: манифестов %d, PDF сверено %d, TXT сверено %d, проекций %d"
          % (astats["манифестов"], astats["pdf_ok"], astats["txt_ok"], astats["проекций"]))
    print("watcher-snapshot: фактов %d, источников %d" % (sstats["фактов"], sstats["источников"]))
    if not astats["манифестов"] and not sstats["фактов"]:
        print("данных hub ещё нет: проверять нечего (пропуск)")
    if problems:
        for p in problems[:200]:
            print("РАСХОЖДЕНИЕ: %s" % p)
        if len(problems) > 200:
            print("... ещё %d" % (len(problems) - 200))
        print("ИТОГ: 1 — первоисточники hub расходятся (%d)" % len(problems))
        return 1
    print("ИТОГ: 0 — архив первоисточников hub и снимок реестров сходятся")
    return 0


if __name__ == "__main__":
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:  # noqa: BLE001
        pass
    sys.exit(main())
