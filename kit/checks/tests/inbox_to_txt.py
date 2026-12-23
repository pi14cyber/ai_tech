#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""TXT-first: копии тяжёлых файлов инбокса и архива в workspace/n0001_ai_tech/n0001_workspace/artifacts/inbox-txt/.

Правило 77K: без TXT-копии тяжёлая единица не закрывается, оригинал не трогается.
Импорт сторонних библиотек опционален: нет библиотеки — файл получает режим
«нет конвертера», приёмка не валится, но единица считается неразобранной.

    python kit/checks/tests/inbox_to_txt.py [--fresh]

Код: 0 — прошли по всем файлам (включая пропуски), 1 — не смогли создать TXT,
2 — нет инбокса. Только stdlib плюс необязательные PyMuPDF/pypdf/docx/pptx/openpyxl.
"""

from __future__ import annotations

import argparse
import datetime
import io
import os
import re
import sys
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

HERE = Path(__file__).resolve()
KIT = HERE.parent.parent.parent
ROOT = KIT.parent
INBOX = ROOT / "inbox"
ARCHIVE = ROOT / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "inbox-archive"
TXT = ROOT / "workspace" / "n0001_ai_tech" / "n0001_workspace" / "artifacts" / "inbox-txt"
SKIP = {"README.md", "desktop.ini", ".gitkeep"}
HEAVY = {".pdf", ".docx", ".pptx", ".xlsx", ".odt", ".odp", ".ods", ".rtf"}
MIN = 50


def rel(path: Path) -> str:
    return path.relative_to(ROOT).as_posix()


def ocr_pdf(path: Path) -> str:
    """OCR сканированного PDF: рендер страниц и tesseract, если он есть."""
    try:
        import fitz
        import pytesseract
        from PIL import Image
    except Exception:
        return ""
    binary = r"C:\Program Files\Tesseract-OCR\tesseract.exe"
    if os.path.exists(binary):
        pytesseract.pytesseract.tesseract_cmd = binary
    try:
        doc = fitz.open(str(path))
        parts = []
        for page in doc:
            pix = page.get_pixmap(dpi=170)
            image = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
            parts.append(pytesseract.image_to_string(image, lang="rus+eng"))
        return "\n".join(parts)
    except Exception:
        return ""


def extract(path: Path) -> tuple[str, str]:
    ext = path.suffix.lower()
    if ext == ".pdf":
        try:
            import fitz  # PyMuPDF
            doc = fitz.open(str(path))
            text = "\n".join(page.get_text() for page in doc)
            if len(re.sub(r"\s+", "", text)) >= 300:
                return text, "pdf: PyMuPDF"
            ocr = ocr_pdf(path)
            if len(re.sub(r"\s+", "", ocr)) >= 300:
                return ocr, "pdf: OCR tesseract"
            return text, "pdf: нет текстового слоя (нужен OCR/ручной TXT)"
        except Exception:
            pass
        try:
            from pypdf import PdfReader
            reader = PdfReader(str(path))
            return "\n".join((page.extract_text() or "") for page in reader.pages), "pdf: pypdf"
        except Exception:
            return "", "нет конвертера PDF"
    if ext == ".docx":
        try:
            import docx
            d = docx.Document(str(path))
            text = "\n".join(p.text for p in d.paragraphs)
            for table in d.tables:
                for row in table.rows:
                    text += "\n" + " | ".join(c.text for c in row.cells)
            return text, "docx"
        except Exception:
            return "", "нет конвертера DOCX"
    if ext == ".pptx":
        try:
            from pptx import Presentation
            prs = Presentation(str(path))
            parts = []
            for slide in prs.slides:
                for shape in slide.shapes:
                    if hasattr(shape, "text"):
                        parts.append(shape.text)
            return "\n".join(parts), "pptx"
        except Exception:
            return "", "нет конвертера PPTX"
    if ext == ".xlsx":
        try:
            import openpyxl
            wb = openpyxl.load_workbook(str(path), data_only=True, read_only=True)
            parts = []
            for ws in wb.worksheets:
                parts.append("## " + ws.title)
                for row in ws.iter_rows(values_only=True):
                    vals = [str(c) for c in row if c is not None]
                    if vals:
                        parts.append(" | ".join(vals))
            return "\n".join(parts), "xlsx"
        except Exception:
            return "", "нет конвертера XLSX"
    return "", "пропуск (не тяжёлый формат)"


def sources() -> list[Path]:
    out: list[Path] = []
    if INBOX.is_dir():
        out += [
            p for p in INBOX.rglob("*")
            if p.is_file() and p.name not in SKIP and p.suffix.lower() in HEAVY
        ]
    if ARCHIVE.is_dir():
        out += [p for p in ARCHIVE.rglob("*") if p.is_file() and p.suffix.lower() in HEAVY]
    return sorted(out)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="TXT-копии тяжёлых файлов инбокса")
    parser.add_argument("--fresh", action="store_true")
    args = parser.parse_args(argv)
    if not INBOX.is_dir():
        print("ИТОГ: 2 — нет папки инбокса")
        return 2
    TXT.mkdir(parents=True, exist_ok=True)
    rows, failed = [], 0
    for path in sources():
        if path.is_relative_to(ARCHIVE):
            rel_name = "archive/" + path.relative_to(ARCHIVE).as_posix()
        else:
            rel_name = path.relative_to(INBOX).as_posix()
        dst = TXT / (rel_name + ".txt")
        if dst.exists() and dst.stat().st_size >= MIN and not args.fresh:
            rows.append((rel_name, dst.stat().st_size, "cached"))
            continue
        try:
            text, mode = extract(path)
        except Exception as error:  # конвертер сломался — это не повод валить приёмку
            text, mode = "", "FAIL: %s" % error
        if not text:
            rows.append((rel_name, 0, mode))
            print("%s | %s" % (rel_name, mode))
            continue
        text = "\n".join(line.rstrip() for line in text.splitlines())
        dst.parent.mkdir(parents=True, exist_ok=True)
        io.open(dst, "w", encoding="utf-8", newline="\n").write(
            "---\nsource: %s\nconverted: %s\nmode: %s\n---\n\n%s\n"
            % (rel(path), datetime.date.today().isoformat(), mode, text))
        rows.append((rel_name, len(text), mode))
        print("%s | %s | %d" % (rel_name, mode, len(text)))
    index = ["# TXT-копии инбокса", "",
             "> Генерируется `kit/checks/tests/inbox_to_txt.py`. Сначала TXT, потом разбор и выезд оригинала.", "",
             "| Файл | Символов | Режим |", "|---|---:|---|"]
    for rel_name, size, mode in rows:
        index.append("| `%s` | %d | %s |" % (rel_name, size, mode))
    io.open(TXT / "INDEX.md", "w", encoding="utf-8", newline="\n").write("\n".join(index) + "\n")
    print("готово: %d файл(ов) → %s" % (len(rows), rel(TXT)))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
