#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Извлечь текст PDF по страницам через PyMuPDF (fitz) в UTF-8 JSON.

Использование:
    python -X utf8 извлечь-pdf.py <файл.pdf> <результат.json>

Результат: {"ok": true, "method": "pymupdf", "version": "...", "pages": N,
            "pageTexts": ["..."], "metadata": {"title": "..."}}
или {"ok": false, "error": "..."} с кодом возврата 1/2.
"""
import json
import sys


def записать(путь, данные):
    with open(путь, "w", encoding="utf-8") as файл:
        json.dump(данные, файл, ensure_ascii=False)


def main():
    if len(sys.argv) != 3:
        print("нужны путь к PDF и путь к JSON", file=sys.stderr)
        return 2
    исходник, результат = sys.argv[1], sys.argv[2]
    try:
        try:
            import pymupdf as fitz
        except ImportError:
            import fitz
    except Exception as ошибка:
        записать(результат, {"ok": False, "error": f"PyMuPDF недоступен: {ошибка}"})
        return 1

    try:
        документ = fitz.open(исходник)
        try:
            страницы = [страница.get_text("text") or "" for страница in документ]
            метаданные = {}
            try:
                сведения = документ.metadata or {}
                метаданные = {
                    "title": (сведения.get("title") or "").strip() or None,
                    "author": (сведения.get("author") or "").strip() or None,
                    "producer": (сведения.get("producer") or "").strip() or None,
                }
            except Exception:
                метаданные = {}
        finally:
            документ.close()
        версия = (
            getattr(fitz, "__version__", None)
            or getattr(fitz, "VersionBind", None)
            or ""
        )
        записать(результат, {
            "ok": True,
            "method": "pymupdf",
            "version": str(версия or ""),
            "pages": len(страницы),
            "pageTexts": страницы,
            "metadata": метаданные,
        })
        return 0
    except Exception as ошибка:
        записать(результат, {"ok": False, "error": f"PyMuPDF не открыл PDF: {ошибка}"})
        return 1


if __name__ == "__main__":
    sys.exit(main())
