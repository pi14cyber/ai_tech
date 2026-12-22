#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Структура узла по пятизонному контракту (единый вход для verify.py).

Совместимый вход: сам проверяльщик и его мутационный самотест живут в
kit/checks/structure/verify_node_structure.py. Запуск напрямую:
    python kit/checks/structure/verify_node_structure.py --self-test
"""
from __future__ import annotations
import importlib.util
import sys
from pathlib import Path

HERE = Path(__file__).resolve()
ROOT = HERE.parents[2]
TARGET = ROOT / "kit" / "checks" / "structure" / "verify_node_structure.py"


def main(argv=None):
    if not TARGET.is_file():
        print("ОШИБКА: нет проверяльщика %s" % TARGET)
        print("ИТОГ: 2 — структура не проверена")
        return 2
    spec = importlib.util.spec_from_file_location("verify_node_structure", TARGET)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.main(sys.argv[1:] if argv is None else list(argv))


if __name__ == "__main__":
    sys.exit(main())
