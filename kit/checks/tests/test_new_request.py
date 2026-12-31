#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Регресс генератора пары запрос→заготовка. Запуск: python -m unittest kit/checks/tests/test_new_request.py"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))
import new_request

JOURNAL = """# Входящие файлы

## Журнал разбора

| Дата | Файл | Что взято | Депозит | Кейс | Куда выехал | Статус |
|---|---|---|---|---|---|---|
"""


def make_box(tmp: Path) -> Path:
    box = tmp / "box"
    for zone in ("requests", "answers"):
        (box / "inbox" / zone).mkdir(parents=True)
    (box / "inbox" / "README.md").write_text(JOURNAL, encoding="utf-8")
    return box


class NewRequestGeneratorTest(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory()
        self.box = make_box(Path(self.td.name))
        self.draft_path = self.box / "draft.json"
        self.draft = {
            "id": "req_69_gen_test",
            "тема": "Проверка генератора запросов",
            "категория": "быстрая — короткий объём, один канал",
            "границы": ["Предмет: генератор пар", "Что не спрашиваем: код"],
            "что_уже_пробовали": ["Локальный поиск не дал ответа"],
            "вопросы": [
                {"заголовок": "Первый вопрос", "текст": "Что уже реализовано в других харнессах?"},
                {"заголовок": "Второй вопрос", "текст": "Какие ограничения описаны в документации?"},
            ],
            "репозитории": "Операция: подбор пар. Требования: ссылка на исходники и лицензия.",
        }

    def tearDown(self):
        self.td.cleanup()

    def write_draft(self, value):
        self.draft_path.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")

    def test_compact_draft_creates_complete_valid_pair_with_claim(self):
        self.write_draft(self.draft)
        code = new_request.main(["--черновик", str(self.draft_path), "--root", str(self.box), "--session", "session-test"])
        self.assertEqual(code, 0)
        req = self.box / "inbox" / "requests" / "req_69_gen_test.md"
        ans = self.box / "inbox" / "answers" / "req_69_gen_test.answer.md"
        self.assertTrue(req.exists() and ans.exists())
        r, a = req.read_text(encoding="utf-8"), ans.read_text(encoding="utf-8")
        self.assertIn("**Идентификатор:** `req_69_gen_test`", r)
        self.assertIn("**Вопросов:** 2", r)
        self.assertIn("### Q1.1. Первый вопрос", r)
        self.assertIn("### Q1.2. Второй вопрос", r)
        self.assertIn("Что уже реализовано в других харнессах?", r)
        self.assertIn("**Что уже пробовали:**", r)
        self.assertIn("## 7. Репозитории по теме", r)
        self.assertIn("**Статус обработки:** в очереди", a)
        self.assertNotIn("Сформулируйте вопрос", r)
        rules = new_request.load_module("pair_rules_test_new", HERE / "pair_rules.py")
        self.assertEqual(set(rules.blocks(r)), set(rules.blocks(a)))
        self.assertTrue(rules.answer_blank(ans))
        claim = json.loads((self.box / "hub" / ".state" / "inbox-claims" / "req_69_gen_test.json").read_text(encoding="utf-8"))
        self.assertEqual(claim["sessionId"], "session-test")
        journal = (self.box / "inbox" / "README.md").read_text(encoding="utf-8")
        self.assertIn("req_69_gen_test.md", journal)
        self.assertIn("ждёт-ответа", journal)

    def test_duplicate_id_is_rejected_without_overwrite(self):
        self.write_draft(self.draft)
        self.assertEqual(new_request.main(["--черновик", str(self.draft_path), "--root", str(self.box), "--session", "session-test"]), 0)
        req = self.box / "inbox" / "requests" / "req_69_gen_test.md"
        before = req.read_text(encoding="utf-8")
        self.assertEqual(new_request.main(["--черновик", str(self.draft_path), "--root", str(self.box), "--session", "session-test"]), 1)
        self.assertEqual(before, req.read_text(encoding="utf-8"))

    def test_missing_owner_creates_nothing(self):
        self.write_draft(self.draft)
        old = os.environ.pop("DSH_SESSION_ID", None)
        try:
            code = new_request.main(["--черновик", str(self.draft_path), "--root", str(self.box)])
        finally:
            if old is not None:
                os.environ["DSH_SESSION_ID"] = old
        self.assertEqual(code, 2)
        self.assertFalse((self.box / "inbox" / "requests" / "req_69_gen_test.md").exists())
        self.assertFalse((self.box / "hub" / ".state" / "inbox-claims" / "req_69_gen_test.json").exists())

    def test_topic_and_questions_are_required_and_question_cap_is_six(self):
        bad = dict(self.draft, вопросы=[{"заголовок": "Q", "текст": "нет"} for _ in range(7)])
        self.write_draft(bad)
        self.assertEqual(new_request.main(["--черновик", str(self.draft_path), "--root", str(self.box), "--session", "s"]), 2)
        self.assertFalse((self.box / "inbox" / "requests" / "req_69_gen_test.md").exists())
        self.write_draft(dict(self.draft, вопросы=[{"заголовок": "Без текста"}]))
        self.assertEqual(new_request.main(["--черновик", str(self.draft_path), "--root", str(self.box), "--session", "s"]), 2)

    def test_legacy_arguments_still_create_pair(self):
        code = new_request.main(["req_70_legacy_test", "--тема", "Старый вызов", "--вопросы", "2", "--root", str(self.box), "--session", "session-test"])
        self.assertEqual(code, 0)
        self.assertTrue((self.box / "inbox" / "requests" / "req_70_legacy_test.md").exists())
        self.assertTrue((self.box / "inbox" / "answers" / "req_70_legacy_test.answer.md").exists())

    def test_utf8_bom_draft_is_accepted(self):
        self.draft_path.write_text("\ufeff" + json.dumps(self.draft, ensure_ascii=False), encoding="utf-8")
        self.assertEqual(new_request.main(["--черновик", str(self.draft_path), "--root", str(self.box), "--session", "session-test"]), 0)
        self.assertTrue((self.box / "inbox" / "requests" / "req_69_gen_test.md").exists())

    def test_stdin_utf8_draft_is_accepted_without_locale_dependency(self):
        env = {**os.environ, "PYTHONIOENCODING": "cp1251"}
        env.pop("DSH_SESSION_ID", None)
        result = subprocess.run(
            [sys.executable, str(HERE / "new_request.py"), "--черновик", "-", "--root", str(self.box), "--session", "session-test"],
            input=json.dumps(self.draft, ensure_ascii=False).encode("utf-8"),
            capture_output=True, env=env, timeout=20,
        )
        self.assertEqual(result.returncode, 0, result.stderr.decode("utf-8", "replace"))
        self.assertTrue((self.box / "inbox" / "requests" / "req_69_gen_test.md").exists())

    def test_missing_journal_table_leaves_no_files_or_claim(self):
        (self.box / "inbox" / "README.md").write_text("# сломанный журнал без таблицы\n", encoding="utf-8")
        self.write_draft(self.draft)
        self.assertEqual(new_request.main(["--черновик", str(self.draft_path), "--root", str(self.box), "--session", "session-test"]), 2)
        self.assertFalse((self.box / "inbox" / "requests" / "req_69_gen_test.md").exists())
        self.assertFalse((self.box / "inbox" / "answers" / "req_69_gen_test.answer.md").exists())
        self.assertFalse((self.box / "hub" / ".state" / "inbox-claims" / "req_69_gen_test.json").exists())

    def test_damaged_claim_is_not_overwritten(self):
        claim = self.box / "hub" / ".state" / "inbox-claims" / "req_69_gen_test.json"
        claim.parent.mkdir(parents=True)
        claim.write_text("{broken json", encoding="utf-8")
        self.write_draft(self.draft)
        self.assertEqual(new_request.main(["--черновик", str(self.draft_path), "--root", str(self.box), "--session", "session-test"]), 1)
        self.assertEqual(claim.read_text(encoding="utf-8"), "{broken json")
        self.assertFalse((self.box / "inbox" / "requests" / "req_69_gen_test.md").exists())

    def test_baseexception_during_journal_write_rolls_back_owned_artifacts(self):
        self.write_draft(self.draft)
        real_load = new_request.load_module

        def patched_load(name, path):
            module = real_load(name, path)
            if name == "inbox_journal_for_new":
                def boom(_row):
                    raise SystemExit("simulated journal failure")
                module.add_row = boom
            return module

        with mock.patch.object(new_request, "load_module", side_effect=patched_load):
            self.assertEqual(new_request.main(["--черновик", str(self.draft_path), "--root", str(self.box), "--session", "session-test"]), 2)
        self.assertFalse((self.box / "inbox" / "requests" / "req_69_gen_test.md").exists())
        self.assertFalse((self.box / "inbox" / "answers" / "req_69_gen_test.answer.md").exists())
        self.assertFalse((self.box / "hub" / ".state" / "inbox-claims" / "req_69_gen_test.json").exists())

    def test_write_failure_after_exclusive_open_removes_partial_file(self):
        bad = dict(self.draft, id="req_69_surrogate", тема="Тема \ud800")
        self.draft_path.write_text(json.dumps(bad), encoding="utf-8")
        self.assertEqual(new_request.main(["--черновик", str(self.draft_path), "--root", str(self.box), "--session", "session-test"]), 2)
        self.assertFalse((self.box / "inbox" / "requests" / "req_69_surrogate.md").exists())
        self.assertFalse((self.box / "inbox" / "answers" / "req_69_surrogate.answer.md").exists())
        self.assertFalse((self.box / "hub" / ".state" / "inbox-claims" / "req_69_surrogate.json").exists())


if __name__ == "__main__":
    unittest.main()
