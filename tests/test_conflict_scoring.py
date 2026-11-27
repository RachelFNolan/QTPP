import json
import subprocess
import sys
import tempfile
import unittest
from dataclasses import replace
from itertools import combinations
from pathlib import Path

from calibration.score_conflict_pairs import (
    build_workspace_scorer,
    load_mixed_scoring_pool,
    load_scoring_pool,
)
from qtpp.family_suggest import suggested_tags
from qtpp.pool_json_import import load_question_pool_json
from qtpp.similarity import build_similarity, question_text
from qtpp.workspace import SIMILARITY_OPTIONS, _topic_options


def source_pool():
    source_set = {"_id": "set-a", "name": "Synthetic", "year": 2024}
    common = {"set": source_set, "category": "Literature", "subcategory": "World Literature"}
    return {
        "set": source_set,
        "tossups": [
            {**common, "_id": "t1", "question": "Unsanitized question", "answer": "Answer",
             "question_sanitized": "Verse and flowers", "alternate_subcategory": "Poetry"},
            {**common, "_id": "t2", "question": "Verse and leaves", "answer": "Tree"},
        ],
        "bonuses": [
            {**common, "_id": "b1", "leadin": "Verse", "parts": ["Flowers", "Leaves"],
             "answers": ["Bloom [or flower]", "Tree"], "values": [10, 10],
             "parts_sanitized": ["Flowers cleaned", None],
             "answers_sanitized": ["Bloom [or blossom]", None],
             "difficultyModifiers": ["easy", "hard"], "alternate_subcategory": "Poetry"},
            {"set": source_set, "_id": "b2", "category": "Science", "subcategory": "Biology",
             "leadin": "Cells", "parts": ["Leaves"], "answers": ["Plant"],
             "values": [10], "difficultyModifiers": ["medium"]},
        ],
    }


class ConflictScoringTests(unittest.TestCase):
    def test_workspace_parity_and_missing_bonus_metadata(self):
        data = source_pool()
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "raw.json"
            path.write_text(json.dumps(data))
            normal = load_question_pool_json(path)
            set_id, digest, raw = load_scoring_pool(path)
            self.assertEqual(set_id, "set-a")
            self.assertEqual(len(digest), 64)
            self.assertEqual(
                [question_text(q) for q in (*normal.tossups, *normal.bonuses)],
                [question_text(q) for q in (*raw.tossups, *raw.bonuses)],
            )
            suggestions = suggested_tags(normal)
            self.assertEqual(suggestions, suggested_tags(raw))
            options = _topic_options(None)
            options.pop("classify_missing")
            normal_scorer = build_similarity(
                normal, SIMILARITY_OPTIONS["balanced-tfidf"],
                suggested_families=suggestions, **options,
            )
            raw_scorer = build_workspace_scorer(raw)
            ids = [q.metadata.id for q in (*raw.tossups, *raw.bonuses)]
            expected = {pair: normal_scorer.score(*pair) for pair in combinations(ids, 2)}
            self.assertEqual(expected, {pair: raw_scorer.score(*pair) for pair in expected})

            del data["bonuses"][0]["values"]
            del data["bonuses"][1]["difficultyModifiers"]
            for remove_remaining in (False, True):
                if remove_remaining:
                    del data["bonuses"][0]["difficultyModifiers"]
                    del data["bonuses"][1]["values"]
                path.write_text(json.dumps(data))
                _, _, missing = load_scoring_pool(path)
                missing_scorer = build_workspace_scorer(missing)
                self.assertEqual(expected, {pair: missing_scorer.score(*pair) for pair in expected})
                with self.assertRaises(ValueError):
                    load_question_pool_json(path)

    def test_rejects_mixed_sets_and_duplicate_ids(self):
        data = source_pool()
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "raw.json"
            data["bonuses"][0]["set"] = {"_id": "another"}
            path.write_text(json.dumps(data))
            with self.assertRaisesRegex(ValueError, "source set"):
                load_scoring_pool(path)
            data["bonuses"][0]["set"] = data["set"]
            data["bonuses"][0]["_id"] = data["tossups"][0]["_id"]
            path.write_text(json.dumps(data))
            with self.assertRaisesRegex(ValueError, "duplicate question ID"):
                load_scoring_pool(path)

    def test_command_scores_requested_pairs_without_question_text(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "raw.json"
            path.write_text(json.dumps(source_pool()))
            output = subprocess.run(
                [sys.executable, "-m", "calibration.score_conflict_pairs", str(path),
                 "--pair", "t1", "b1"],
                check=True, capture_output=True, text=True,
            )
            result = json.loads(output.stdout)
            self.assertEqual(result["question_count"], 4)
            self.assertEqual(result["scores"][0]["first_id"], "t1")
            self.assertEqual(result["scores"][0]["second_id"], "b1")
            self.assertNotIn("Verse", output.stdout)
            self.assertTrue(0 <= result["scores"][0]["score"] <= 1)
            invalid = subprocess.run(
                [sys.executable, "-m", "calibration.score_conflict_pairs", str(path),
                 "--pair", "t1", "unknown"],
                capture_output=True, text=True,
            )
            self.assertNotEqual(invalid.returncode, 0)
            self.assertIn("both pair IDs must be present", invalid.stderr)

    def test_mixed_pool_scores_across_sources_with_same_corpus(self):
        first = source_pool()
        second = source_pool()
        second["set"] = {"_id": "set-b", "name": "Synthetic B", "year": 2024}
        for data, prefix in ((first, "a"), (second, "b")):
            for kind in ("tossups", "bonuses"):
                for row in data[kind]:
                    row["_id"] = prefix + row["_id"]
                    row["set"] = data["set"]
                    row["difficulty"] = 7
        with tempfile.TemporaryDirectory() as directory:
            paths = [Path(directory) / "a.json", Path(directory) / "b.json"]
            for path, data in zip(paths, (first, second)):
                path.write_text(json.dumps(data))
            normal_a, normal_b = (load_question_pool_json(path) for path in paths)
            normal = replace(
                normal_a,
                tossups=normal_a.tossups + normal_b.tossups,
                bonuses=normal_a.bonuses + normal_b.bonuses,
            )
            sources, difficulty, mixed = load_mixed_scoring_pool(paths)
            self.assertEqual(difficulty, 7)
            self.assertEqual([s["set_id"] for s in sources], ["set-a", "set-b"])
            self.assertEqual(suggested_tags(normal), suggested_tags(mixed))
            options = _topic_options(None)
            options.pop("classify_missing")
            normal_scorer = build_similarity(
                normal, SIMILARITY_OPTIONS["balanced-tfidf"],
                suggested_families=suggested_tags(normal), **options,
            )
            mixed_scorer = build_workspace_scorer(mixed)
            ids = [q.metadata.id for q in (*mixed.tossups, *mixed.bonuses)]
            self.assertEqual(
                {pair: normal_scorer.score(*pair) for pair in combinations(ids, 2)},
                {pair: mixed_scorer.score(*pair) for pair in combinations(ids, 2)},
            )
            output = subprocess.run(
                [sys.executable, "-m", "calibration.score_conflict_pairs", str(paths[0]),
                 "--additional-pool", str(paths[1]), "--pair", "at1", "bb1"],
                check=True, capture_output=True, text=True,
            )
            result = json.loads(output.stdout)
            self.assertEqual(result["difficulty"], 7)
            self.assertEqual(result["sources"], sources)
            self.assertEqual(result["question_count"], 8)
            self.assertEqual(result["scores"][0]["score"], mixed_scorer.score("at1", "bb1"))
            self.assertNotIn("Verse", output.stdout)

    def test_mixed_pool_rejects_missing_mismatched_and_duplicate_inputs(self):
        first = source_pool()
        second = source_pool()
        second["set"] = {"_id": "set-b", "name": "Synthetic B", "year": 2024}
        for data, prefix in ((first, "a"), (second, "b")):
            for kind in ("tossups", "bonuses"):
                for row in data[kind]:
                    row["_id"] = prefix + row["_id"]
                    row["set"] = data["set"]
                    row["difficulty"] = 7
        with tempfile.TemporaryDirectory() as directory:
            paths = [Path(directory) / "a.json", Path(directory) / "b.json"]
            paths[0].write_text(json.dumps(first))
            paths[1].write_text(json.dumps(second))
            with self.assertRaisesRegex(ValueError, "duplicate source set ID"):
                load_mixed_scoring_pool([paths[0], paths[0]])
            second["bonuses"][0]["difficulty"] = 8
            paths[1].write_text(json.dumps(second))
            with self.assertRaisesRegex(ValueError, "mixed question difficulties"):
                load_mixed_scoring_pool(paths)
            for kind in ("tossups", "bonuses"):
                for row in second[kind]:
                    row["difficulty"] = 8
            paths[1].write_text(json.dumps(second))
            with self.assertRaisesRegex(ValueError, "same numeric difficulty"):
                load_mixed_scoring_pool(paths)
            second["tossups"][0]["difficulty"] = None
            paths[1].write_text(json.dumps(second))
            with self.assertRaisesRegex(ValueError, "numeric difficulty"):
                load_mixed_scoring_pool(paths)
            for kind in ("tossups", "bonuses"):
                for row in second[kind]:
                    row["difficulty"] = 7
            second["tossups"][0]["_id"] = first["tossups"][0]["_id"]
            paths[1].write_text(json.dumps(second))
            with self.assertRaisesRegex(ValueError, "duplicate question ID"):
                load_mixed_scoring_pool(paths)


if __name__ == "__main__":
    unittest.main()
