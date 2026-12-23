#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Поверхностная проверка русского текста перед озвучкой.

Линтер остаётся помощником навыка m8-plain-russian-voice, а не оценкой смысла.
Он ищет только видимые признаки, которые мешают устной речи:
markdown-разметку, скобки, точку с запятой, длинные предложения, латиницу,
числа и отдельные канцелярские или пассивные обороты.

Он НЕ проверяет сохранение фактов, условий, отрицаний, модальности и тона.
Зелёный результат не доказывает, что текст точен или хорошо звучит.

Коды: 0 — жёстких нарушений нет; 1 — есть жёсткие нарушения (или
предупреждения при --strict); 2 — ошибка входа или самого линтера.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

HARD = "hard"
WARN = "warning"
DEFAULT_MAX_WORDS = 25

WORD_RE = re.compile(r"[A-Za-zА-Яа-яЁё0-9]+(?:[-’'][A-Za-zА-Яа-яЁё0-9]+)*")
SENTENCE_END_RE = re.compile(r"[.!?…]+(?=\s|$)")
LATIN_RE = re.compile(r"(?<![A-Za-z])[A-Za-z][A-Za-z0-9]*(?:[._/-][A-Za-z0-9]+)*(?![A-Za-z])")
CYRILLIC_ABBR_RE = re.compile(r"(?<![А-Яа-яЁё])[А-ЯЁ]{2,}(?![А-Яа-яЁё])")

MARKUP_PATTERNS = (
    ("markdown_heading", re.compile(r"^\s{0,3}#{1,6}\s")),
    ("markdown_bullet", re.compile(r"^\s{0,3}[-*+•]\s+")),
    ("markdown_numbered_list", re.compile(r"^\s{0,3}\d+[.)]\s+")),
    ("markdown_quote", re.compile(r"^\s{0,3}>\s?")),
    ("markdown_table", re.compile(r"\|")),
    (
        "markdown_emphasis",
        re.compile(r"\*\*|__|(?<!\w)\*[^*\s][^*]*\*(?!\w)|(?<!\w)_[^_\s][^_]*_(?!\w)"),
    ),
    ("markdown_code", re.compile(r"`")),
    ("markdown_link", re.compile(r"\[[^\]]+\]\([^)]+\)")),
)

BUREAUCRACY_PATTERNS = (
    ("bureaucratese", r"\bв\s+рамках\b", "«в рамках» можно заменить на «в»"),
    ("bureaucratese", r"\bв\s+целях\b", "«в целях» можно заменить на «чтобы»"),
    ("bureaucratese", r"\bосуществл\w*", "лучше назвать действие глаголом"),
    ("bureaucratese", r"\bвыполнени\w*", "проверьте, не лучше ли глагол «выполнить»"),
    ("bureaucratese", r"\bпроизведени\w*", "проверьте, не лучше ли глагол «сделать»"),
    ("bureaucratese", r"\bобеспечени\w*", "проверьте, не лучше ли глагол «обеспечить»"),
    ("bureaucratese", r"\bпроведени\w*", "проверьте, не лучше ли глагол «провести»"),
    ("bureaucratese", r"\bреализаци\w*", "проверьте, не лучше ли глагол «сделать»"),
    ("bureaucratese", r"\bоптимизаци\w*", "скажите, что именно станет быстрее или проще"),
    ("bureaucratese", r"\b(?:вышеуказанн|вышеизложенн|нижеследующ|нижеуказанн)\w*", "назовите вещь по имени"),
    ("bureaucratese", r"\bданн(?:ый|ая|ое|ого|ой|ому|ым|ую|ом)\b", "часто «этот» или «этот самый» точнее"),
    ("bureaucratese", r"\b(?:является|являются|являлся|являлась|являлось|являлись)\b", "замените на «это» или прямой глагол"),
    ("bureaucratese", r"\bна\s+(?:сегодняшний|текущий)\s+день\b", "скажите «сейчас»"),
    ("bureaucratese", r"\bв\s+(?:настоящее|текущее)\s+время\b", "скажите «сейчас»"),
    ("bureaucratese", r"\bфункциониру\w*", "скажите «работает»"),
    ("bureaucratese", r"\bоблада(?:ет|ют|ющий|ющая|ющее|ющие)\b", "скажите «имеет» или «содержит»"),
)

PARTICIPLE_STEMS = (
    "проверен|сделан|создан|измен[её]н|исправлен|написан|прочитан|открыт|"
    "закрыт|запущен|установлен|найден|удал[её]н|сохран[её]н|подготовлен|"
    "получен|отправлен|обработан|показан|выбран|реш[её]н|заверш[её]н|"
    "выполнен|обновл[её]н|добавлен|использован"
)
PASSIVE_RE = re.compile(
    r"\b(?:был|была|было|были|будет|будут|буду|будешь)\s+(?:"
    + PARTICIPLE_STEMS
    + r")[аоы]?\b",
    re.IGNORECASE,
)

ABBREVIATIONS = {
    "т", "е", "д", "п", "г", "гг", "др", "пр", "см", "ср", "им", "ул", "рис",
    "стр", "кв", "руб", "млн", "млрд", "проф", "акад", "тов", "кн", "гл", "с",
    "ч", "мин", "сек", "м", "км", "кг", "мес", "экз", "тел", "зав", "зам",
}


def line_of(text: str, offset: int) -> int:
    return text.count("\n", 0, offset) + 1


def excerpt(text: str, limit: int = 120) -> str:
    compact = re.sub(r"\s+", " ", text).strip()
    return compact if len(compact) <= limit else compact[: limit - 1] + "…"


def finding(rule: str, severity: str, line: int, message: str, fragment: str) -> dict:
    return {
        "rule": rule,
        "severity": severity,
        "line": line,
        "message": message,
        "excerpt": excerpt(fragment),
    }


def is_abbreviation_dot(text: str, match: re.Match) -> bool:
    """Не считать концом предложения точку в «т. е.», «г.» или инициалах."""
    if match.group(0) != ".":
        return False
    before = text[: match.start()].rstrip()
    previous = re.search(r"[A-Za-zА-Яа-яЁё]+$", before)
    if not previous:
        return False
    word = previous.group(0)
    after = text[match.end():].lstrip()
    first = after[:1]
    # Сокращение внутри фразы продолжается строчной буквой. Если дальше
    # начинается новое предложение с заглавной, точка остаётся границей.
    if word.lower() in ABBREVIATIONS:
        return not first.isupper()
    # Инициал «А. С. Пушкин» не является концом предложения.
    if len(word) == 1 and word.isupper() and first.isupper():
        return True
    return False


def sentences(text: str):
    """Отдать пары «начало, предложение» без разрыва на точках внутри имён."""
    start = 0
    for match in SENTENCE_END_RE.finditer(text):
        if is_abbreviation_dot(text, match):
            continue
        chunk = text[start:match.end()]
        left = len(chunk) - len(chunk.lstrip())
        if chunk.strip():
            yield start + left, chunk.strip()
        start = match.end()
    tail = text[start:]
    left = len(tail) - len(tail.lstrip())
    if tail.strip():
        yield start + left, tail.strip()


def lint(text: str, max_words: int = DEFAULT_MAX_WORDS) -> dict:
    """Вернуть находки и счётчики. Функция ничего не печатает и не пишет."""
    findings: list[dict] = []
    lines = text.splitlines() or [""]

    for number, line in enumerate(lines, 1):
        for rule, pattern in MARKUP_PATTERNS:
            match = pattern.search(line)
            if match:
                findings.append(
                    finding(rule, HARD, number, "разметка не произносится", line)
                )

        if ";" in line:
            findings.append(
                finding("semicolon", HARD, number, "разделите фразу на предложения", line)
            )
        if "(" in line or ")" in line:
            findings.append(
                finding("parentheses", HARD, number, "уберите вставку в скобках из устной фразы", line)
            )

        latin = sorted({m.group(0) for m in LATIN_RE.finditer(line) if len(m.group(0)) >= 2})
        if latin:
            findings.append(
                finding(
                    "latin_token",
                    WARN,
                    number,
                    "проверьте произношение или замените русским словом: " + ", ".join(latin[:6]),
                    line,
                )
            )
        abbreviations = sorted(set(CYRILLIC_ABBR_RE.findall(line)))
        if abbreviations:
            findings.append(
                finding(
                    "cyrillic_abbreviation",
                    WARN,
                    number,
                    "проверьте, понятна ли аббревиатура на слух: " + ", ".join(abbreviations[:6]),
                    line,
                )
            )
        if re.search(r"\d|[%№$€₽+*/=<>]", line):
            findings.append(
                finding(
                    "pronunciation_check",
                    WARN,
                    number,
                    "проверьте, как TTS произнесёт число или символ",
                    line,
                )
            )
        for rule, pattern, message in BUREAUCRACY_PATTERNS:
            match = re.search(pattern, line, re.IGNORECASE)
            if match:
                findings.append(
                    finding(rule, WARN, number, message + ": «" + match.group(0) + "»", line)
                )
        passive = PASSIVE_RE.search(line)
        if passive:
            findings.append(
                finding(
                    "passive_voice",
                    WARN,
                    number,
                    "проверьте, не лучше ли назвать действующее лицо: «" + passive.group(0) + "»",
                    line,
                )
            )

    sentence_count = 0
    word_count = 0
    for start, sentence in sentences(text):
        words = WORD_RE.findall(sentence)
        if not words:
            continue
        sentence_count += 1
        word_count += len(words)
        if len(words) > max_words:
            findings.append(
                finding(
                    "long_sentence",
                    HARD,
                    line_of(text, start),
                    "предложение из %d слов длиннее предела %d: разбейте его" % (len(words), max_words),
                    sentence,
                )
            )

    hard = sum(1 for item in findings if item["severity"] == HARD)
    warning = sum(1 for item in findings if item["severity"] == WARN)
    return {
        "findings": findings,
        "summary": {
            "hard": hard,
            "warning": warning,
            "sentences": sentence_count,
            "words": word_count,
        },
    }


def print_human(result: dict, strict: bool) -> None:
    for item in result["findings"]:
        mark = "ЖЁСТКО" if item["severity"] == HARD else "совет"
        print("%d: [%s] %s — %s: «%s»" % (
            item["line"], mark, item["rule"], item["message"], item["excerpt"]
        ))
    summary = result["summary"]
    print("Проверено: предложений %d, слов %d, жёстких нарушений %d, советов %d." % (
        summary["sentences"], summary["words"], summary["hard"], summary["warning"]
    ))
    if summary["hard"] == 0 and (not strict or summary["warning"] == 0):
        print("ПОВЕРХНОСТЬ: чисто. Смысл, факты и тон линтер не проверяет.")
    else:
        print("ЕСТЬ ЗАМЕЧАНИЯ. Смысл, факты и тон линтер не проверяет.")


def selftest() -> int:
    good = (
        "Хозяин, проверка прошла. Файл готов. Могу открыть подробный отчёт, "
        "если вы попросите."
    )
    bad = (
        "**Важно**: в рамках проверки был проверен `state.json`; "
        "результат (JSON) — 3–5 ошибок, отчёт находится в workspace/n0001_ai_tech/n0001_workspace/artifacts/state.md, "
        "и можно сразу переходить к следующему этапу. "
        "Это очень длинное предложение которое содержит множество лишних слов "
        "и никак не заканчивается потому что автор забыл поставить точку "
        "и продолжил писать новые слова без остановки и без паузы для слушателя "
        "хотя давно пора было разбить его на несколько коротких и ясных фраз."
    )
    good_result = lint(good)
    bad_result = lint(bad)
    adjectives = lint("Причина была ясна. Это было видно. Задачи были сложны.")
    abbreviation_long = lint(
        "Это очень длинное предложение которое содержит много лишних слов и никак "
        "не заканчивается потому что автор забыл поставить точку и продолжил писать "
        "новые слова без остановки и без паузы для слушателя хотя давно пора было "
        "разбить его на несколько коротких фраз т. е. смысл давно потерян и "
        "слушатель уже не может удержать внимание до конца."
    )
    markup_variants = (
        ("_важно_", "markdown_emphasis"),
        ("*важно*", "markdown_emphasis"),
        ("шаг | действие | итог", "markdown_table"),
    )
    good_rules = {item["rule"] for item in good_result["findings"] if item["severity"] == HARD}
    bad_rules = {item["rule"] for item in bad_result["findings"]}
    required = {
        "long_sentence",
        "semicolon",
        "parentheses",
        "markdown_emphasis",
        "markdown_code",
        "latin_token",
        "pronunciation_check",
    }
    problems = []
    if good_rules:
        problems.append("хороший образец получил жёсткие находки: %s" % sorted(good_rules))
    if not required.issubset(bad_rules):
        problems.append("не пойманы обязательные признаки: %s" % sorted(required - bad_rules))
    if any(item["rule"] == "passive_voice" for item in adjectives["findings"]):
        problems.append("краткие прилагательные приняты за страдательный залог")
    if "passive_voice" not in {item["rule"] for item in lint("Файл был проверен.")["findings"]}:
        problems.append("не пойман явный страдательный залог «был проверен»")
    if "long_sentence" not in {item["rule"] for item in abbreviation_long["findings"]}:
        problems.append("точка в сокращении «т. е.» разорвала длинное предложение")
    for sample, expected_rule in markup_variants:
        rules = {item["rule"] for item in lint(sample)["findings"] if item["severity"] == HARD}
        if expected_rule not in rules:
            problems.append("не поймана разметка %r как %s" % (sample, expected_rule))
    if problems:
        for problem in problems:
            print("САМОПРОВЕРКА: " + problem)
        print("ИТОГ: 1 — самопроверка линтера не прошла")
        return 1
    print("ИТОГ: 0 — самопроверка линтера прошла")
    return 0


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(
        description="Поверхностная проверка русского текста перед озвучкой."
    )
    parser.add_argument("path", nargs="?", help="текстовый файл; без него читается stdin")
    parser.add_argument("--json", action="store_true", help="машиночитаемый вывод")
    parser.add_argument("--strict", action="store_true", help="предупреждения тоже дают код 1")
    parser.add_argument("--max-words", type=int, default=DEFAULT_MAX_WORDS, help="предел слов в предложении")
    parser.add_argument("--selftest", action="store_true", help="прогнать встроенную самопроверку")
    args = parser.parse_args(argv)

    if args.selftest:
        return selftest()
    if args.max_words < 5:
        print("ОШИБКА: --max-words должен быть не меньше 5", file=sys.stderr)
        return 2
    try:
        if args.path:
            text = Path(args.path).read_text(encoding="utf-8")
        else:
            text = sys.stdin.read()
        result = lint(text, args.max_words)
    except (OSError, UnicodeError) as error:
        print("ОШИБКА ЧТЕНИЯ: %s" % error, file=sys.stderr)
        return 2

    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        print_human(result, args.strict)
    failed = result["summary"]["hard"] > 0 or (args.strict and result["summary"]["warning"] > 0)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
