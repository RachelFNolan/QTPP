from __future__ import annotations

import json
import math
import sys
import threading
import unittest
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from qtpp import review_tags
from qtpp.model import Bonus, BonusPart, QuestionMetadata, QuestionSet, QuestionSetMetadata, Topic, Tossup
from qtpp.review_tags import ERAS, MODEL_NAME, REGIONS, ReviewTagger
from qtpp.web_app import WorkspaceServer
from qtpp.workspace import Workspace


def pool():
    return QuestionSet(
        QuestionSetMetadata("set", "Set", 2025, True),
        tossups=(
            Tossup(QuestionMetadata("h", Topic("History", "World")), "raw", "Raw",
                   "sanitized clue", "Primary [alternate]"),
            Tossup(QuestionMetadata("l", Topic("Literature", "World")), "lit clue", "Lit answer"),
            Tossup(QuestionMetadata("s", Topic("Science", "Biology")), "science", "Answer"),
        ),
        bonuses=(
            Bonus(QuestionMetadata("f", Topic("Fine Arts", "Painting")), "lead",
                  (BonusPart(1, "part one", "One (alternate)", 10, "standard"),
                   BonusPart(2, "part two", "Two [or alternate]", 10, "standard"))),
        ),
    )


def workspace():
    ws = Workspace()
    ws._set_pool(pool())
    return ws


class FakeEncoder:
    calls = []

    def __init__(self, name, **kwargs):
        self.calls.append(("init", name, kwargs))

    def encode(self, texts, **kwargs):
        import numpy as np

        self.calls.append(("encode", texts, kwargs))
        size = len(ERAS) + len(REGIONS)
        if texts[0].startswith("Ancient: "):
            return np.eye(size)
        weights = [0.40, 0.30, 0.26, 0.04]
        vector = np.full(size, -2.0)
        vector[:4] = [0.03 * math.log(p) for p in weights]
        vector[len(ERAS):len(ERAS) + 4] = [0.02 * math.log(p) for p in weights]
        return np.array([np.zeros(size) if text == "abstain" else vector for text in texts])


class StubTagger:
    def __init__(self):
        self.calls = []

    def suggest(self, texts):
        self.calls.append(texts)
        return [
            {"eras": [{"tag": "Ancient", "score": .75}],
             "regions": [{"tag": "Italy", "score": .5}]}
            for _ in texts
        ]


class ReviewTagTests(unittest.TestCase):
    def numpy(self):
        try:
            import numpy
        except ImportError:
            self.skipTest("numpy is optional")
        return numpy

    def test_encoder_offline_probabilities_multiple_and_abstention(self):
        self.numpy()
        FakeEncoder.calls = []
        with patch.dict(sys.modules, {"sentence_transformers": SimpleNamespace(SentenceTransformer=FakeEncoder)}):
            result = ReviewTagger().suggest(["multiple", "abstain"])
        self.assertEqual(FakeEncoder.calls[0], ("init", MODEL_NAME, {"local_files_only": True}))
        self.assertTrue(all(call[2]["normalize_embeddings"] for call in FakeEncoder.calls[1:]))
        for kind, vocab in (("eras", ERAS), ("regions", REGIONS)):
            with self.subTest(kind=kind):
                self.assertEqual([tag["tag"] for tag in result[0][kind]], list(vocab)[:3])
                for tag, expected in zip(result[0][kind], (.4, .3, .26)):
                    self.assertAlmostEqual(tag["score"], expected)
                self.assertEqual(result[1][kind], [])

    def test_threshold_inclusive_and_limit_three(self):
        np = self.numpy()

        class EqualEncoder:
            def __init__(self, *args, **kwargs):
                pass

            def encode(self, texts, **kwargs):
                return np.zeros((len(texts), 2))

        four = {str(i): str(i) for i in range(4)}
        with patch.object(review_tags, "ERAS", four), patch.object(review_tags, "REGIONS", four), \
                patch.dict(sys.modules, {"sentence_transformers": SimpleNamespace(SentenceTransformer=EqualEncoder)}):
            result = ReviewTagger().suggest(["question"])[0]
        for kind in ("eras", "regions"):
            with self.subTest(kind=kind):
                self.assertEqual(len(result[kind]), 3)
                self.assertTrue(all(tag["score"] == 0.25 for tag in result[kind]))

    def test_model_use_is_serialized_across_taggers(self):
        np = self.numpy()
        entered, release, second_entered = threading.Event(), threading.Event(), threading.Event()
        errors = []

        class BlockingEncoder:
            def __init__(self, *args, **kwargs):
                pass

            def encode(self, texts, **kwargs):
                if threading.current_thread().name == "first":
                    entered.set()
                    if not release.wait(5):
                        raise TimeoutError("test timed out")
                else:
                    second_entered.set()
                return np.zeros((len(texts), 2))

        def run():
            try:
                ReviewTagger().suggest(["input"])
            except Exception as error:
                errors.append(error)

        with patch.dict(sys.modules, {"sentence_transformers": SimpleNamespace(SentenceTransformer=BlockingEncoder)}):
            first = threading.Thread(target=run, name="first")
            second = threading.Thread(target=run, name="second")
            first.start()
            try:
                self.assertTrue(entered.wait(5))
                second.start()
                self.assertFalse(second_entered.wait(.1))
            finally:
                release.set()
                first.join(5)
                if second.ident is not None:
                    second.join(5)
            self.assertFalse(first.is_alive())
            self.assertFalse(second.is_alive())
            self.assertTrue(second_entered.is_set())
            self.assertEqual(errors, [])

    def test_selection_inputs_and_cache_key(self):
        ws = workspace()
        tagger = ws._review_tagger = StubTagger()
        first = ws.review_tags()
        self.assertEqual(first["status"], "ready")
        self.assertEqual(set(first["questions"]), {"h", "l", "f"})
        self.assertEqual(first["questions"]["h"], {"eras": ["Ancient"], "regions": ["Italy"]})
        self.assertEqual(tagger.calls, [["lead part one One part two Two", "sanitized clue Primary", "lit clue Lit answer"]])
        self.assertNotIn("sanitized clue", first["pool_key"])
        first["questions"].clear()
        self.assertEqual(len(ws.review_tags()["questions"]), 3)
        self.assertEqual(len(tagger.calls), 1)
        original = pool()
        changes = [
            replace(original, tossups=(replace(original.tossups[0], answer_sanitized="Changed"), *original.tossups[1:])),
            replace(original, tossups=(replace(original.tossups[0], metadata=replace(
                original.tossups[0].metadata, topic=Topic("Science", "World"))), *original.tossups[1:])),
            replace(original, tossups=(replace(original.tossups[0], metadata=replace(
                original.tossups[0].metadata, id="new")), *original.tossups[1:])),
            replace(original, bonuses=(replace(original.bonuses[0], parts=(
                original.bonuses[0].parts[0], replace(original.bonuses[0].parts[1], question="Changed"),
            )),)),
        ]
        for changed in changes:
            with self.subTest(changed=changed):
                ws._set_pool(changed)
                self.assertNotEqual(ws.review_tags()["pool_key"], first["pool_key"])

    def test_unavailable_missing_dependency_and_model_failures(self):
        ws = workspace()
        with patch.dict(sys.modules, {"numpy": None}):
            result = ws.review_tags()
        self.assertEqual(result["status"], "unavailable")
        self.assertIn("requirements-tags.txt", result["error"])
        self.assertEqual(result["vocabulary"]["eras"], list(ERAS))
        self.assertEqual(result["questions"], {})
        with patch.dict(sys.modules, {
            "numpy": SimpleNamespace(),
            "sentence_transformers": SimpleNamespace(
                SentenceTransformer=lambda *args, **kwargs: (_ for _ in ()).throw(OSError("secret text"))
            ),
        }):
            result = ws.review_tags()
        self.assertEqual(result["status"], "unavailable")
        self.assertIn("automatic downloads are disabled", result["error"])
        self.assertNotIn("secret text", result["error"])

        class BrokenTagger:
            def suggest(self, texts):
                raise RuntimeError("private question")

        ws._review_tagger = BrokenTagger()
        result = ws.review_tags()
        self.assertEqual(result["status"], "unavailable")
        self.assertIn("RuntimeError", result["error"])
        self.assertNotIn("private question", result["error"])
        ws._review_tagger = StubTagger()
        self.assertEqual(ws.review_tags()["status"], "ready")

    def test_explicit_model_errors_are_unavailable(self):
        for error_type in (OSError, RuntimeError, ValueError, TypeError):
            with self.subTest(error_type=error_type):
                ws = workspace()

                class BrokenTagger:
                    def suggest(self, texts):
                        raise error_type("private question")

                ws._review_tagger = BrokenTagger()
                result = ws.review_tags()
                self.assertEqual(result["status"], "unavailable")
                self.assertIn(error_type.__name__, result["error"])
                self.assertNotIn("private question", result["error"])
                self.assertEqual(result["questions"], {})

    def test_programming_errors_are_not_hidden(self):
        ws = workspace()
        for error in (AttributeError("bug"), KeyError("bug"), AssertionError("bug")):
            with self.subTest(error=type(error)):
                class BrokenTagger:
                    def suggest(self, texts):
                        raise error

                ws._review_tagger = BrokenTagger()
                with self.assertRaises(type(error)):
                    ws.review_tags()

    def test_encoder_inference_error_is_unavailable(self):
        np = self.numpy()

        class BrokenEncoder:
            def __init__(self, *args, **kwargs):
                pass

            def encode(self, texts, **kwargs):
                if texts[0].startswith("Ancient: "):
                    return np.zeros((len(texts), 2))
                raise RuntimeError("private question")

        ws = workspace()
        with patch.dict(sys.modules, {"sentence_transformers": SimpleNamespace(SentenceTransformer=BrokenEncoder)}):
            result = ws.review_tags()
        self.assertEqual(result["status"], "unavailable")
        self.assertIn("RuntimeError", result["error"])
        self.assertNotIn("private question", result["error"])
        self.assertEqual(result["questions"], {})
        self.assertEqual(result["vocabulary"]["eras"], list(ERAS))

    def test_no_eligible_questions_are_ready_without_dependencies(self):
        for with_science in (False, True):
            with self.subTest(with_science=with_science):
                ws = workspace()
                original = pool()
                ws._set_pool(replace(original, tossups=(original.tossups[2],) if with_science else (), bonuses=()))
                with patch.dict(sys.modules, {"numpy": None, "sentence_transformers": None}):
                    result = ws.review_tags()
                self.assertEqual(result["status"], "ready")
                self.assertIsNone(result["error"])
                self.assertEqual(result["questions"], {})
                self.assertEqual(result["vocabulary"]["eras"], list(ERAS))

    def test_stale_inference_does_not_replace_cache_and_workspace_not_locked(self):
        ws = workspace()
        started, release = threading.Event(), threading.Event()
        errors = []

        class BlockingTagger(StubTagger):
            def suggest(self, texts):
                if not self.calls:
                    self.calls.append(texts)
                    started.set()
                    if not release.wait(5):
                        raise TimeoutError("test timed out")
                    return [{"eras": [], "regions": []} for _ in texts]
                return super().suggest(texts)

        def run():
            try:
                results.append(ws.review_tags())
            except Exception as error:
                errors.append(error)

        ws._review_tagger = BlockingTagger()
        results = []
        thread = threading.Thread(target=run)
        thread.start()
        try:
            self.assertTrue(started.wait(5))
            changed = replace(pool(), tossups=pool().tossups[1:])
            ws._set_pool(changed)
            current = ws.review_tags()
            release.set()
            thread.join(5)
            self.assertFalse(thread.is_alive())
            self.assertEqual(errors, [])
            self.assertNotEqual(results[0]["pool_key"], current["pool_key"])
            self.assertEqual(ws.review_tags(), current)
            self.assertEqual(len(ws._review_tagger.calls), 2)
        finally:
            release.set()
            thread.join(5)

    def test_http_empty_body_contract(self):
        ws = workspace()
        ws._review_tagger = StubTagger()
        server = WorkspaceServer(0, ws)
        with server:
            thread = threading.Thread(target=server.serve_forever)
            thread.start()
            try:
                url = f"http://127.0.0.1:{server.server_port}/api/review-tags"
                for body in (b"", b"{}"):
                    with self.subTest(body=body):
                        with urlopen(Request(url, data=body, method="POST")) as response:
                            result = json.load(response)
                        self.assertEqual(set(result), {"pool_key", "vocabulary", "status", "error", "questions"})
                        self.assertEqual(result["status"], "ready")
                        self.assertIsNone(result["error"])
                        self.assertEqual(result["questions"]["h"], {"eras": ["Ancient"], "regions": ["Italy"]})
                with self.assertRaises(HTTPError) as error:
                    urlopen(Request(url, data=b'{"unexpected":1}', method="POST"))
                self.assertEqual(error.exception.code, 422)
                ws._set_pool(pool())
                ws._review_tagger = ReviewTagger()
                with patch.dict(sys.modules, {"numpy": None}):
                    with urlopen(Request(url, data=b"", method="POST")) as response:
                        result = json.load(response)
                self.assertEqual(result["status"], "unavailable")
                self.assertEqual(result["vocabulary"]["regions"], list(REGIONS))
                self.assertTrue(result["error"])
                self.assertEqual(result["questions"], {})
                ws._set_pool(replace(pool(), tossups=(pool().tossups[2],), bonuses=()))
                with patch.dict(sys.modules, {"numpy": None, "sentence_transformers": None}):
                    with urlopen(Request(url, data=b"", method="POST")) as response:
                        result = json.load(response)
                self.assertEqual(result["status"], "ready")
                self.assertIsNone(result["error"])
                self.assertEqual(result["questions"], {})
            finally:
                server.shutdown()
                thread.join(5)


if __name__ == "__main__":
    unittest.main()
