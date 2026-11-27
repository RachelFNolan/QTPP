import json
import tempfile
import unittest
from pathlib import Path

from calibration.create_conflict_pilot import create_pilot, review_question
from calibration.import_conflict_pilot import import_pilot
from qtpp import parse_question_pool_json, question_text


class ConflictPilotTests(unittest.TestCase):
    def test_bonus_text_does_not_require_values_or_modifiers(self):
        bonus = {
            "_id": "b1",
            "category": "Literature",
            "subcategory": "World Literature",
            "leadin": "Lead in",
            "parts": ["Part one", "Part two"],
            "answers": ["First [or alternate]", "Second"],
        }
        review = review_question("bonus", bonus)
        complete = {
            **bonus,
            "values": [10, 10],
            "difficultyModifiers": ["easy", "hard"],
        }
        pool = parse_question_pool_json(json.dumps({"bonuses": [complete]}))
        self.assertEqual(review.text, question_text(pool.bonuses[0]))
        self.assertIn("ANSWER: First [or alternate]", review.display)

    def test_pilot_is_blind_and_separates_source_sets(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "sources"
            source.mkdir()
            sets = []
            for set_number in range(2):
                data = {"tossups": [], "bonuses": []}
                for category in ("Science", "Literature"):
                    for kind in ("tossups", "bonuses"):
                        for index in range(2):
                            identifier = f"{set_number}-{category}-{kind}-{index}"
                            row = {
                                "_id": identifier,
                                "category": category,
                                "subcategory": "Sub",
                            }
                            if kind == "tossups":
                                row.update(question=f"Question {identifier}", answer="Answer")
                            else:
                                row.update(
                                    leadin=f"Lead {identifier}",
                                    parts=["Part"],
                                    answers=["Answer"],
                                )
                            data[kind].append(row)
                filename = f"set-{set_number}.json"
                (source / filename).write_text(json.dumps(data))
                sets.append({"set_id": f"set-{set_number}", "raw_file": filename})
            (source / "manifest.json").write_text(json.dumps({"difficulty": 8, "sets": sets}))
            manifest = create_pilot(source, root / "pilot", seed=7, size=12)
            self.assertTrue(set(manifest["development_sets"]).isdisjoint(manifest["held_out_sets"]))
            self.assertEqual(len(manifest["pairs"]), 12)
            self.assertEqual(len({(p["first_id"], p["second_id"]) for p in manifest["pairs"]}), 12)
            review = (root / "pilot" / "review.md").read_text()
            self.assertEqual(review.count("\nLabel:\n"), 12)
            self.assertNotIn("high-lexical", review)
            self.assertNotIn("sampling_stratum", review)
            self.assertEqual(len({p["sampling_stratum"] for p in manifest["pairs"]}), 6)
            self.assertEqual(create_pilot(source, root / "second-pilot", seed=7, size=12), manifest)
            self.assertEqual((root / "second-pilot" / "review.md").read_text(), review)

            edited = review.replace("Label:\n", "Label: too_similar\n", 1)
            edited = edited.replace("Label:\n", "Label: unsure\n", 1)
            (root / "pilot" / "review.md").write_text(edited)
            judgments = import_pilot(source, root / "pilot", root / "judgments.json")["judgments"]
            self.assertEqual([item["label"] for item in judgments[:3]], [
                "too_similar", "unsure", "unreviewed",
            ])
            self.assertNotIn("Synthetic", (root / "judgments.json").read_text())

            (root / "pilot" / "review.md").write_text(edited.replace("**A**", "**Changed**", 1))
            with self.assertRaisesRegex(ValueError, "review content"):
                import_pilot(source, root / "pilot", root / "bad.json")
            self.assertFalse((root / "bad.json").exists())


if __name__ == "__main__":
    unittest.main()
