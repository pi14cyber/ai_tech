#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Стоп-кран L-12: не пропустить секрет в staged-коммит.

Высокочувствительный, а не эвристический ИИ-сканер: ищет только явные
форматы ключей/токенов, файлы секретов и явные присваивания секретных
значений. Запускается git-хуком `kit/hooks/pre-commit`.

    python kit/checks/tests/verify_secrets.py --staged
    python kit/checks/tests/verify_secrets.py --self-test

Код 0 — подозрительных секретов нет; 1 — есть, коммит остановить.
Это не проверка всех каналов утечки и не замена приватности L-04.
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

HERE = Path(__file__).resolve()
ROOT = HERE.parent.parent.parent.parent

PATTERNS = (
    ("private-key", re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----")),
    ("aws-access-key", re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b")),
    ("github-token", re.compile(r"\bgh[pousr]_[A-Za-z0-9]{30,}\b")),
    ("slack-token", re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{10,}\b")),
    ("openai-style-key", re.compile(r"\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b")),
    ("google-api-key", re.compile(r"\bAIza[0-9A-Za-z_-]{30,}\b")),
)
ASSIGN = re.compile(
    r"(?i)\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|secret|password|passwd|private[_-]?key)"
    r"\b\s*[:=]\s*[\"']?([^\s\"']{16,})")
PLACEHOLDER = re.compile(r"(?i)(example|placeholder|dummy|your|xxx|redacted|fake|changeme|<|>|\$\{|%[A-Z_]+%)")


def sensitive_path(path: str) -> bool:
    name = path.rsplit("/", 1)[-1].lower()
    if name == ".env" or (name.startswith(".env.") and not re.search(r"(example|sample|template)", name)):
        return True
    if name in {"id_rsa", "id_ed25519", "id_dsa"}:
        return True
    return name.endswith((".pem", ".key", ".p12", ".pfx"))


def scan_line(path: str, line: str) -> list[str]:
    found: list[str] = []
    for kind, rx in PATTERNS:
        if rx.search(line):
            found.append("%s: %s" % (path, kind))
    match = ASSIGN.search(line)
    if match and not PLACEHOLDER.search(match.group(1)):
        found.append("%s: explicit secret assignment" % path)
    return found


def staged_findings() -> list[str]:
    proc = subprocess.run(
        ["git", "diff", "--cached", "--unified=0", "--no-color", "--no-ext-diff"],
        cwd=ROOT, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if proc.returncode != 0:
        return ["git diff --cached не сработал: %s" % (proc.stderr or "").strip()]
    findings: list[str] = []
    current = None
    for line in proc.stdout.splitlines():
        if line.startswith("+++ b/"):
            current = line[6:]
            if sensitive_path(current):
                findings.append("%s: sensitive file name" % current)
        elif line.startswith("+++ "):
            current = None
        elif current and line.startswith("+") and not line.startswith("+++"):
            findings.extend(scan_line(current, line[1:]))
    return sorted(set(findings))


def selftest() -> int:
    bad = [
        ("keys.txt", "token = sk-" + "a" * 30),
        ("conf.json", "pass" + 'word: "Sup3r' + 'VeryLongPass12345"'),
        ("id_rsa", "irrelevant"),
    ]
    good = [
        ("doc.md", "token = YOUR_API_KEY_HERE"),
        ("example.md", 'password: "example-placeholder"'),
        (".env.example", "API_KEY=replace-me"),
    ]
    failures = []
    for path, line in bad:
        if not (sensitive_path(path) or scan_line(path, line)):
            failures.append("не отклонено: %s" % path)
    for path, line in good:
        if sensitive_path(path) or scan_line(path, line):
            failures.append("ложный отказ: %s" % path)
    for item in failures:
        print("ПРОВАЛ:", item)
    print("ИТОГ: %d — самопроверка secret-gate" % (1 if failures else 0))
    return 1 if failures else 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="L-12: секреты в staged-коммите")
    parser.add_argument("--staged", action="store_true")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args(argv)
    if args.self_test:
        return selftest()
    if not args.staged:
        parser.print_help()
        return 2
    findings = staged_findings()
    for item in findings:
        print("СЕКРЕТ: %s — коммит остановлен (L-12)" % item)
    if findings:
        print("Уберите секрет из staged-файлов и пересоздайте коммит. Значение не печатается.")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
