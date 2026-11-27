import json
import tempfile
import unittest
from pathlib import Path

from calibration.prepare_conflict_pools import prepare_pools
from qtpp import load_question_pool_json


def question(question_id, source_set, difficulty=8):
    return {
        "_id": question_id,
        "set": source_set,
        "difficulty": difficulty,
        "category": "Literature",
        "subcategory": "World Literature",
        "alternate_subcategory": "Poetry",
        "question": "Synthetic question",
        "answer": "Synthetic answer",
    }


class PrepareConflictPoolsTests(unittest.TestCase):
    def test_preserves_raw_metadata_and_reports_unimportable_questions(self):
        source_set = {"_id": "set-a", "name": "Example", "year": 2024}
        tossup = question("t1", source_set)
        bonus = {
            "_id": "b1",
            "set": source_set,
            "difficulty": 8,
            "category": "Literature",
            "subcategory": "World Literature",
            "leadin": "Synthetic lead-in",
            "parts": ["Synthetic part"],
            "answers": ["Synthetic answer"],
        }
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "sources"
            source.mkdir()
            (source / "a.json").write_text(json.dumps({"tossups": [tossup], "bonuses": [bonus]}))
            (source / "b.json").write_text(json.dumps({"tossups": [tossup], "bonuses": []}))

            manifest = prepare_pools(source, root / "output", 8)
            entry = manifest["sets"][0]
            self.assertEqual(entry["source_question_count"], 2)
            self.assertEqual(entry["usable_question_count"], 1)
            self.assertEqual(entry["question_sources"]["t1"], ["a.json", "b.json"])
            self.assertEqual(entry["rejected"][0]["id"], "b1")
            raw = json.loads((root / "output" / entry["raw_file"]).read_text())
            self.assertEqual(raw["tossups"][0], tossup)
            self.assertEqual(raw["bonuses"][0], bonus)
            pool = load_question_pool_json(root / "output" / entry["scoring_pool_file"])
            self.assertEqual(pool.tossups[0].metadata.topic.alternate_subcategory, "Poetry")
            self.assertEqual(json.loads((root / "output" / "manifest.json").read_text()), manifest)

    def test_excludes_mixed_difficulty_and_rejects_conflicting_ids(self):
        source_set = {"_id": "set-a", "name": "Example", "year": 2024}
        mixed_set = {"_id": "set-b", "name": "Mixed", "year": 2023}
        rows = [
            question("t1", source_set),
            question("t2", mixed_set, 8),
            question("t3", mixed_set, 9),
        ]
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "sources"
            source.mkdir()
            path = source / "a.json"
            path.write_text(json.dumps({"tossups": rows, "bonuses": []}))
            manifest = prepare_pools(source, root / "output", 8)
            self.assertEqual([entry["set_id"] for entry in manifest["sets"]], ["set-a"])
            self.assertEqual(manifest["excluded_set_counts"]["mixed_difficulty"], 1)

            conflict = {**rows[0], "answer": "Different"}
            (source / "b.json").write_text(json.dumps({"tossups": [conflict], "bonuses": []}))
            with self.assertRaisesRegex(ValueError, "conflicting records"):
                prepare_pools(source, root / "conflict-output", 8)
            self.assertFalse((root / "conflict-output").exists())


if __name__ == "__main__":
    unittest.main()
