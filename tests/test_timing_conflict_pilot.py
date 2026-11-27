import hashlib
import itertools
import json
import random
import tempfile
import unittest
from pathlib import Path

from calibration.score_conflict_pairs import build_workspace_scorer
from calibration.timing_conflict_pilot import (
    _development_pool,
    _packet,
    create_follow_up,
    create_timing_pilot,
    import_follow_up,
    import_timing_pilot,
)
from qtpp.similarity import SimilarityWeights, build_similarity
from qtpp.template_json import load_template

ROOT = Path(__file__).resolve().parents[1]


def source_fixture(root: Path) -> Path:
    source = root / "sources"
    source.mkdir()
    preparation = b'{"difficulty": 7}\n'
    (source / "manifest.json").write_bytes(preparation)
    sets = [
        {"_id": "set-a", "name": "Synthetic A", "year": 2024},
        {"_id": "set-b", "name": "Synthetic B", "year": 2024},
    ]
    pools = [{"set": metadata, "tossups": [], "bonuses": []} for metadata in sets]
    template = load_template(ROOT / "templates" / "acf-winter-final.json")

    def add(index, kind, category, subcategory, number):
        identifier = f"{kind}-{number}"
        row = {
            "_id": identifier,
            "set": sets[index],
            "difficulty": 7,
            "category": category,
            "subcategory": subcategory,
        }
        if kind == "tossup":
            row.update(question=f"Synthetic clue {identifier}", answer=f"Answer {identifier}")
        else:
            row.update(leadin=f"Synthetic lead {identifier}", parts=[f"Part {identifier}"],
                       answers=[f"Answer {identifier}"])
        pools[index]["tossups" if kind == "tossup" else "bonuses"].append(row)

    for number, quota in enumerate(template.quotas):
        selector = quota.selector
        add(number % 2, selector.question_type, selector.category, selector.subcategory, number)
    add(0, "tossup", "Geography", "Geography", "other")
    add(1, "bonus", "Current Events", "Current Events", "other")
    entries = []
    for index, pool in enumerate(pools):
        filename = f"set-{index}.json"
        raw = json.dumps(pool).encode()
        (source / filename).write_bytes(raw)
        entries.append({"set_id": sets[index]["_id"], "raw_file": filename,
                        "sha256": hashlib.sha256(raw).hexdigest()})
    split = {
        "difficulty": 7,
        "preparation_manifest_sha256": hashlib.sha256(preparation).hexdigest(),
        "development_sets": entries,
        "held_out_sets": [{"set_id": "unread-held-out", "raw_file": "must-not-read.json"}],
    }
    (source / "provisional-split.json").write_text(json.dumps(split))
    return source


class TimingConflictPilotTests(unittest.TestCase):
    def test_blind_valid_packet_and_import_integrity(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = source_fixture(root)
            pilot = root / "pilot"
            result = create_timing_pilot(source, pilot, seed=7)
            self.assertEqual(len(result["packet_ids"]), 40)
            self.assertEqual(len(set(result["packet_ids"])), 40)
            self.assertEqual(len(result["pairs"]), 20)
            self.assertEqual(
                sorted(pair["sampling"] for pair in result["pairs"]),
                ["random_remainder"] * 10 + ["top_10"] * 10,
            )
            review_path = pilot / "review.md"
            review = review_path.read_text()
            self.assertEqual(review.count("\nLabel:\n"), 20)
            self.assertNotIn("top_10", review)
            self.assertNotIn("random_remainder", review)
            self.assertNotIn("unread-held-out", review)
            self.assertEqual(create_timing_pilot(source, root / "again", seed=7), result)

            edited = review.replace("Label:\n", "Label: too_similar\n", 1)
            edited = edited.replace("Label:\n", "Label: unsure\n", 1)
            review_path.write_text(edited)
            judgments = import_timing_pilot(source, pilot, root / "judgments.json")
            self.assertEqual(
                [item["label"] for item in judgments["judgments"][:3]],
                ["too_similar", "unsure", "unreviewed"],
            )
            self.assertNotIn("Synthetic", (root / "judgments.json").read_text())
            review_path.write_text(edited.replace("**A**", "**Changed**", 1))
            with self.assertRaisesRegex(ValueError, "review content"):
                import_timing_pilot(source, pilot, root / "bad.json")
            self.assertFalse((root / "bad.json").exists())

    def test_rejects_source_or_manifest_changes(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = source_fixture(root)
            pilot = root / "pilot"
            create_timing_pilot(source, pilot, seed=7)
            manifest_path = pilot / "manifest.json"
            manifest = json.loads(manifest_path.read_text())
            manifest["pairs"][0]["sampling"] = "changed"
            manifest_path.write_text(json.dumps(manifest))
            with self.assertRaisesRegex(ValueError, "sampling"):
                import_timing_pilot(source, pilot, root / "bad.json")
            (source / "set-0.json").write_text("{}")
            with self.assertRaisesRegex(ValueError, "source pool has changed"):
                import_timing_pilot(source, pilot, root / "bad-source.json")

    def test_follow_up_blindly_covers_both_rankings_and_preserves_original(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = source_fixture(root)
            pilot = root / "pilot"
            original = create_timing_pilot(source, pilot, seed=7)
            original_review = pilot / "review.md"
            original_review.write_text(
                original_review.read_text().replace("Label:\n", "Label: fine_together\n")
            )
            import_timing_pilot(source, pilot, pilot / "judgments.json")
            saved_review = original_review.read_bytes()
            saved_judgments = (pilot / "judgments.json").read_bytes()

            follow_up = root / "follow-up"
            result = create_follow_up(source, pilot, follow_up)
            self.assertTrue(result["pairs"])
            self.assertEqual(original_review.read_bytes(), saved_review)
            self.assertEqual((pilot / "judgments.json").read_bytes(), saved_judgments)
            review = (follow_up / "review.md").read_text()
            self.assertNotIn("baseline_top_20", review)
            self.assertNotIn("text_only_top_20", review)
            self.assertEqual(review.count("\nLabel:\n"), len(result["pairs"]))
            key = lambda a, b: tuple(sorted((a, b)))
            original_ids = {key(pair["first_id"], pair["second_id"]) for pair in original["pairs"]}
            follow_ids = {key(pair["first_id"], pair["second_id"]) for pair in result["pairs"]}
            self.assertTrue(original_ids.isdisjoint(follow_ids))
            self.assertEqual(len(follow_ids), len(result["pairs"]))

            _, pool, _, _ = _development_pool(source)
            rng = random.Random(original["seed"])
            packet = _packet(pool, rng)
            pairs = list(itertools.combinations((q.metadata.id for q in packet), 2))
            rng.shuffle(pairs)
            baseline = build_workspace_scorer(pool)
            text = build_similarity(pool, SimilarityWeights(1, 0, 0))
            expected = {
                key(*pair)
                for scorer in (baseline, text)
                for pair in sorted(pairs, key=lambda p: scorer.score(*p), reverse=True)[:20]
            }
            self.assertTrue(expected.issubset(original_ids | follow_ids))

            (follow_up / "review.md").write_text(
                review.replace("Label:\n", "Label: unsure\n", 1)
            )
            judgments = import_follow_up(source, pilot, follow_up, root / "follow-judgments.json")
            self.assertEqual(judgments["judgments"][0]["label"], "unsure")
            original_review.write_text(
                saved_review.decode().replace("Label: fine_together", "Label: too_similar", 1)
            )
            with self.assertRaisesRegex(ValueError, "do not match the original review"):
                import_follow_up(source, pilot, follow_up, root / "bad-follow.json")
            self.assertFalse((root / "bad-follow.json").exists())


if __name__ == "__main__":
    unittest.main()
