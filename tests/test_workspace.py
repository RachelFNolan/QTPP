from __future__ import annotations

import base64
import json
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path
from urllib.request import Request, urlopen

from qtpp import cpsat_solver
from qtpp.baseline_stats import BaselineStat, normalize
from qtpp.editorial_review import packet_reviews
from qtpp.json_import import load_question_set
from qtpp.model import (
    Bonus,
    BonusPart,
    QuestionMetadata,
    QuestionSet,
    QuestionSetMetadata,
    Topic,
    Tossup,
)
from qtpp.scoring import PacketLayout, score_layouts
from qtpp.similarity import build_similarity
from qtpp.solving import PoolIndex
from qtpp.template_json import template_from_dict
from qtpp.time_place import detect_century
from qtpp.web_app import WorkspaceServer, qtpp_server_at_port
from qtpp.workspace import Workspace, WorkspaceError


def tiny_pool() -> QuestionSet:
    return QuestionSet(
        metadata=QuestionSetMetadata(
            id="demo-set", name="Demo Set", year=2025, standard=True
        ),
        tossups=(
            Tossup(
                QuestionMetadata("tu-1", Topic("History", "World History")),
                "A question about 20th century events in 1945.",
                "An answer",
            ),
        ),
        bonuses=(
            Bonus(
                QuestionMetadata("b-1", Topic("History", "American History")),
                "An undated lead-in",
                (BonusPart(1, "A bonus part", "An answer", 10, "standard"),),
            ),
        ),
    )


def tiny_template() -> dict[str, object]:
    return {
        "schema_version": 1,
        "name": "Tiny test template",
        "tossup_capacity": 1,
        "bonus_capacity": 1,
        "quotas": [],
        "allowed_patterns": [],
        "leftover_bounds": [
            {"question_type": "tossup", "minimum": 0, "maximum": 0},
            {"question_type": "bonus", "minimum": 0, "maximum": 0},
        ],
    }


class WorkspaceTests(unittest.TestCase):
    def setUp(self) -> None:
        self.workspace = Workspace(templates_dir=tempfile.mkdtemp(), labels_path=Path(tempfile.mkdtemp()) / "labels.jsonl")
        self.workspace._set_pool(tiny_pool())

    def test_review_tags_leave_project_draft_scores_and_json_export_unchanged(self) -> None:
        self.workspace.generate({
            "template": tiny_template(), "packet_count": 1,
            "solvers": ["baseline"], "similarities": ["balanced-tfidf"],
            "baseline_samples": 1, "seed": 7,
        })
        project = json.loads(json.dumps(self.workspace.project()))
        payload = json.loads(json.dumps(self.workspace._workspace_payload()))
        exported = self.workspace.export({"formats": ["json"]})

        class FakeTagger:
            def suggest(self, texts):
                return [
                    {"eras": [{"tag": "Ancient", "score": .7}],
                     "regions": [{"tag": "Italy", "score": .6}]}
                    for _ in texts
                ]

        self.workspace._review_tagger = FakeTagger()
        tags = self.workspace.review_tags()
        self.assertEqual(tags["status"], "ready")
        self.assertEqual(tags["questions"]["tu-1"], {"eras": ["Ancient"], "regions": ["Italy"]})
        self.assertEqual(json.loads(json.dumps(self.workspace.project())), project)
        self.assertEqual(json.loads(json.dumps(self.workspace._workspace_payload())), payload)
        self.assertEqual(self.workspace.export({"formats": ["json"]}), exported)

    def test_project_round_trip_preserves_draft_and_rejects_bad_project(self) -> None:
        payload = self.workspace.generate({
            "template": tiny_template(), "packet_count": 1,
            "solvers": ["baseline"], "similarities": ["balanced-tfidf"],
            "baseline_samples": 1,
        })
        reviewed = self.workspace.review([{"tossups": [], "bonuses": ["b-1"]}])
        project = json.loads(json.dumps(self.workspace.project()))
        restored = Workspace(templates_dir=tempfile.mkdtemp(), labels_path=Path(tempfile.mkdtemp()) / "labels.jsonl")
        result = restored.restore_project(project)
        self.assertEqual(result["payload"]["draft"]["packets"][0]["tossups"], [])
        self.assertTrue(result["payload"]["draft"]["report"]["hard_errors"])
        self.assertEqual(result["payload"]["runs"][0]["score"], reviewed["runs"][0]["score"])
        broken = json.loads(json.dumps(project))
        broken["draft_packets"][0]["bonuses"][0]["question_id"] = "missing"
        with self.assertRaises(WorkspaceError):
            restored.restore_project(broken)
        self.assertEqual(json.loads(json.dumps(restored.project())), project)

    def test_project_preserves_legacy_marks_without_writing_label_file(self) -> None:
        self.workspace.save_mark({"question_id": "tu-1", "other_id": "b-1", "note": "Check overlap"})
        project = json.loads(json.dumps(self.workspace.project()))
        path = Path(tempfile.mkdtemp()) / "labels.jsonl"
        restored = Workspace(templates_dir=tempfile.mkdtemp(), labels_path=path)
        restored.restore_project(project)
        mark = restored.list_marks()["marks"][0]
        self.assertEqual((mark["note"], mark["other_id"]), ("Check overlap", "b-1"))
        self.assertFalse(path.exists())
        self.assertFalse(path.with_name("review_marks.jsonl").exists())
        restored.save_mark({"mark_id": mark["mark_id"], "note": "Reviewed", "status": "resolved"})
        self.assertEqual(restored.list_marks()["marks"][0]["status"], "resolved")

    def test_packet_review_shows_distribution_and_pairing_as_suggestion(self) -> None:
        result = self.workspace.generate({
            "template": tiny_template(), "packet_count": 1,
            "solvers": ["baseline"], "similarities": ["balanced-tfidf"],
            "baseline_samples": 1,
        })
        review = result["draft"]["packet_reviews"][0]
        self.assertEqual(review["tossups"], {"actual": 1, "required": 1})
        self.assertEqual(review["errors"], [])
        self.assertTrue(any(item["kind"] == "pairing" for item in review["suggestions"]))

    def test_regenerate_packet_uses_current_placements_and_preserves_membership(self) -> None:
        original = tiny_pool()
        tossups = tuple(
            replace(original.tossups[0], metadata=QuestionMetadata(
                f"tu-{i}", Topic("History" if i % 4 < 2 else "Science", "General")
            ))
            for i in range(8)
        )
        bonuses = tuple(
            replace(original.bonuses[0], metadata=QuestionMetadata(
                f"b-{i}", Topic("History" if i % 4 < 2 else "Science", "General")
            ))
            for i in range(8)
        )
        self.workspace._set_pool(replace(original, tossups=tossups, bonuses=bonuses))
        template = {**tiny_template(), "tossup_capacity": 4, "bonus_capacity": 4}
        self.workspace.generate({
            "template": template, "packet_count": 2, "seed": 7,
            "solvers": ["baseline"], "similarities": ["topics-only"], "baseline_samples": 1,
        })
        layouts = [
            {"tossups": [f"tu-{i}" for i in range(4)],
             "bonuses": [f"b-{i}" for i in range(4)]},
            {"tossups": [f"tu-{i}" for i in range(7, 3, -1)],
             "bonuses": [f"b-{i}" for i in range(7, 3, -1)]},
        ]
        result = self.workspace.regenerate_packet({"packet_index": 0, "packets": layouts})
        packets = result["draft"]["packets"]
        self.assertEqual(packets[1]["tossups"], layouts[1]["tossups"])
        self.assertEqual(packets[1]["bonuses"], layouts[1]["bonuses"])
        for kind in ("tossups", "bonuses"):
            self.assertCountEqual(packets[0][kind], layouts[0][kind])
            self.assertNotEqual(packets[0][kind], layouts[0][kind])
            categories = ["History" if int(qid.split("-")[1]) % 4 < 2 else "Science"
                          for qid in packets[0][kind]]
            self.assertTrue(all(a != b for a, b in zip(categories, categories[1:])))
        self.assertEqual(result["draft"]["report"]["hard_errors"], [])
        self.assertEqual(self.workspace.project()["draft_packets"][1]["tossups"][0]["question_id"], "tu-7")

        before = json.loads(json.dumps(self.workspace.project()))
        with self.assertRaises(WorkspaceError):
            self.workspace.regenerate_packet({"packet_index": True, "packets": layouts})
        invalid = [dict(layout) for layout in layouts]
        invalid[0]["tossups"] = ["missing"]
        with self.assertRaises(WorkspaceError):
            self.workspace.regenerate_packet({"packet_index": 0, "packets": invalid})
        self.assertEqual(json.loads(json.dumps(self.workspace.project())), before)

    def test_regenerate_packet_reports_remaining_distribution_errors(self) -> None:
        self.workspace.generate({
            "template": tiny_template(), "packet_count": 1,
            "solvers": ["baseline"], "similarities": ["balanced-tfidf"],
            "baseline_samples": 1,
        })
        result = self.workspace.regenerate_packet({
            "packet_index": 0, "packets": [{"tossups": [], "bonuses": ["b-1"]}],
        })
        self.assertEqual(result["draft"]["packets"][0]["tossups"], [])
        self.assertTrue(result["draft"]["report"]["hard_errors"])

    def test_regenerate_packet_respects_order_dependent_separation(self) -> None:
        original = tiny_pool()
        categories = ("History", "Science", "Literature", "Arts")
        self.workspace._set_pool(replace(
            original,
            tossups=tuple(replace(original.tossups[0], metadata=QuestionMetadata(
                f"tu-{i}", Topic(category, "General")
            )) for i, category in enumerate(categories)),
            bonuses=tuple(replace(original.bonuses[0], metadata=QuestionMetadata(
                f"b-{i}", Topic(category, "General")
            )) for i, category in enumerate(categories)),
        ))
        template = {
            **tiny_template(), "tossup_capacity": 4, "bonus_capacity": 4,
            "separation": {"window": 1, "by_category": True, "by_subcategory": False},
        }
        self.workspace.generate({
            "template": template, "packet_count": 1, "seed": 7,
            "solvers": ["baseline"], "similarities": ["topics-only"], "baseline_samples": 1,
        })
        result = self.workspace.regenerate_packet({
            "packet_index": 0, "packets": [{
                "tossups": [f"tu-{i}" for i in range(4)],
                "bonuses": [f"b-{i}" for i in range(4)],
            }],
        })
        self.assertEqual(result["draft"]["report"]["hard_errors"], [])
        packet = result["draft"]["packets"][0]
        for i in range(4):
            self.assertGreater(abs(packet["tossups"].index(f"tu-{i}") -
                                   packet["bonuses"].index(f"b-{i}")), 1)

    def test_packet_review_explains_alternate_subcategory_overlap(self) -> None:
        pool = tiny_pool()
        tossup = replace(pool.tossups[0], metadata=replace(
            pool.tossups[0].metadata, topic=Topic("Literature", "Other Literature", "Poetry"),
        ))
        bonus = replace(pool.bonuses[0], metadata=replace(
            pool.bonuses[0].metadata, topic=Topic("Literature", "Other Literature", "poetry"),
        ))
        self.workspace._set_pool(replace(pool, tossups=(tossup,), bonuses=(bonus,)))
        result = self.workspace.generate({
            "template": tiny_template(), "packet_count": 1,
            "solvers": ["baseline"], "similarities": ["balanced-tfidf"],
            "baseline_samples": 1,
        })
        suggestions = result["draft"]["packet_reviews"][0]["suggestions"]
        self.assertFalse(any(item["kind"] == "subcategory" for item in suggestions))
        self.assertTrue(any(item["kind"] == "alternate" and "Poetry" in item["reason"] for item in suggestions))
        self.assertEqual(result["draft"]["report"]["hard_errors"], [])

    def test_repeated_subcategory_reference_requires_enabled_separation_violation(self) -> None:
        pool = tiny_pool()
        questions = {question.metadata.id: question for question in (*pool.tossups, *pool.bonuses)}
        index = PoolIndex.from_pool(pool)
        scorer = build_similarity(pool)

        without_separation = template_from_dict(tiny_template()).create_spec(1)
        review = packet_reviews(
            index, without_separation, [PacketLayout(("tu-1",), ("b-1",))], questions, scorer
        )[0]
        self.assertEqual(review["separation_references"], [])

        category_separation = template_from_dict({
            **tiny_template(),
            "separation": {"window": 1, "by_category": True, "by_subcategory": False},
        }).create_spec(1)
        review = packet_reviews(
            index, category_separation, [PacketLayout(("tu-1",), ("b-1",))], questions, scorer
        )[0]
        self.assertTrue(review["errors"])
        self.assertEqual(review["separation_references"], [])

        repeated_pool = replace(
            pool,
            bonuses=(replace(
                pool.bonuses[0],
                metadata=replace(
                    pool.bonuses[0].metadata,
                    topic=Topic("History", "World History"),
                ),
            ),),
        )
        repeated_questions = {
            question.metadata.id: question
            for question in (*repeated_pool.tossups, *repeated_pool.bonuses)
        }
        repeated_index = PoolIndex.from_pool(repeated_pool)
        repeated_layout = [PacketLayout(("tu-1",), ("b-1",))]
        repeated_scorer = build_similarity(repeated_pool)
        review = packet_reviews(
            repeated_index, without_separation, repeated_layout, repeated_questions, repeated_scorer
        )[0]
        self.assertEqual(review["separation_references"], [])
        self.assertFalse(any(item["kind"] == "subcategory" for item in review["suggestions"]))

        review = packet_reviews(
            repeated_index, category_separation, repeated_layout, repeated_questions, repeated_scorer
        )[0]
        self.assertEqual(review["separation_references"][0]["error"], review["errors"][0])

        subcategory_separation = template_from_dict({
            **tiny_template(),
            "separation": {"window": 1, "by_category": False, "by_subcategory": True},
        }).create_spec(1)
        review = packet_reviews(
            repeated_index,
            subcategory_separation,
            repeated_layout,
            repeated_questions,
            repeated_scorer,
        )[0]
        self.assertEqual(len(review["separation_references"]), 1)
        self.assertEqual(review["separation_references"][0]["question_ids"], ["tu-1", "b-1"])
        self.assertEqual(review["separation_references"][0]["error"], review["errors"][0])

    def test_repeated_subcategory_reference_obeys_separation_window(self) -> None:
        pool = tiny_pool()
        topics = (
            ("History", "World History"),
            ("Science", "Biology"),
            ("Literature", "Poetry"),
        )
        tossups = tuple(
            replace(
                pool.tossups[0],
                metadata=replace(pool.tossups[0].metadata, id=f"tu-{index}", topic=Topic(*topic)),
            )
            for index, topic in enumerate(topics, start=1)
        )
        bonus_topics = (
            ("Geography", "World Regions"),
            ("Art", "Music"),
            ("History", "World History"),
        )
        bonuses = tuple(
            replace(
                pool.bonuses[0],
                metadata=replace(pool.bonuses[0].metadata, id=f"b-{index}", topic=Topic(*topic)),
            )
            for index, topic in enumerate(bonus_topics, start=1)
        )
        pool = replace(pool, tossups=tossups, bonuses=bonuses)
        questions = {question.metadata.id: question for question in (*tossups, *bonuses)}
        index = PoolIndex.from_pool(pool)
        layout = PacketLayout(("tu-1", "tu-2", "tu-3"), ("b-1", "b-2", "b-3"))
        base_template = {
            **tiny_template(),
            "tossup_capacity": 3,
            "bonus_capacity": 3,
            "separation": {"window": 1, "by_category": False, "by_subcategory": True},
        }
        spec = template_from_dict(base_template).create_spec(1)
        review = packet_reviews(index, spec, [layout], questions, build_similarity(pool))[0]
        self.assertEqual(review["separation_references"], [])

        base_template["separation"] = {"window": 2, "by_category": False, "by_subcategory": True}
        spec = template_from_dict(base_template).create_spec(1)
        review = packet_reviews(index, spec, [layout], questions, build_similarity(pool))[0]
        self.assertEqual(len(review["separation_references"]), 1)
        self.assertEqual(review["separation_references"][0]["question_ids"], ["tu-1", "b-3"])

    def test_suggestion_ids_distinguish_question_ids_containing_colons(self) -> None:
        pool = tiny_pool()
        tossups = tuple(
            replace(pool.tossups[0], metadata=replace(pool.tossups[0].metadata, id=question_id))
            for question_id in ("a", "a:b", "b:c", "c")
        )
        self.workspace._set_pool(replace(pool, tossups=tossups, bonuses=()))
        result = self.workspace.generate({
            "template": {**tiny_template(), "tossup_capacity": 4, "bonus_capacity": 0},
            "packet_count": 1, "solvers": ["baseline"],
            "similarities": ["balanced-tfidf"], "baseline_samples": 1,
        })
        suggestions = result["draft"]["packet_reviews"][0]["suggestions"]
        ids = [item["id"] for item in suggestions]
        self.assertEqual(len(ids), len(set(ids)))

    def test_pair_preference_is_soft_and_reports_when_unavoidable(self) -> None:
        result = self.workspace.generate({
            "template": tiny_template(), "packet_count": 1,
            "solvers": ["baseline"], "similarities": ["balanced-tfidf"],
            "baseline_samples": 1, "preferred_pairs": [["tu-1", "b-1"]],
        })
        self.assertEqual(result["draft"]["report"]["approved_pairs_together"], [["tu-1", "b-1"]])
        self.assertGreaterEqual(self.workspace._runs[0].scorer.score("tu-1", "b-1"), 1.0)
        with self.assertRaises(WorkspaceError):
            self.workspace.generate({
                "template": tiny_template(), "packet_count": 1,
                "solvers": ["baseline"], "similarities": ["balanced-tfidf"],
                "preferred_pairs": [["tu-1", "missing"]],
            })

    def test_suggested_swaps_are_previewed_and_preserve_hard_rules(self) -> None:
        pool = tiny_pool()
        extra_tu = replace(pool.tossups[0], metadata=replace(pool.tossups[0].metadata, id="tu-2"))
        extra_b = replace(pool.bonuses[0], metadata=replace(pool.bonuses[0].metadata, id="b-2"))
        self.workspace._set_pool(replace(pool, tossups=(*pool.tossups, extra_tu), bonuses=(*pool.bonuses, extra_b)))
        result = self.workspace.generate({
            "template": tiny_template(), "packet_count": 2,
            "solvers": ["baseline"], "similarities": ["balanced-tfidf"],
            "baseline_samples": 1,
        })
        original = result["draft"]["packets"]
        first = original[0]["tossups"][0]
        second = original[0]["bonuses"][0]
        candidates = self.workspace.suggest_swaps({"first_id": first, "second_id": second})["suggestions"]
        self.assertTrue(candidates)
        self.assertEqual(len(candidates[0]["impact"]), 2)
        self.assertTrue(all("new_suggestions" in item for item in candidates[0]["impact"]))
        self.assertEqual(self.workspace.project()["draft_packets"][0]["tossups"][0]["question_id"], first)
        reviewed = self.workspace.review(candidates[0]["layouts"])
        self.assertEqual(reviewed["draft"]["report"]["hard_errors"], [])
        self.assertFalse(any(first in packet["tossups"] + packet["bonuses"] and second in packet["tossups"] + packet["bonuses"] for packet in reviewed["draft"]["packets"]))

    def test_review_rescores_selected_run_across_scorers(self) -> None:
        pool = tiny_pool()
        tu_1 = pool.tossups[0]
        tu_2 = replace(
            tu_1,
            metadata=replace(tu_1.metadata, id="tu-2"),
            question="A completely separate question about medieval Europe.",
            answer="A different answer",
        )
        b_1 = pool.bonuses[0]
        b_2 = replace(
            b_1,
            metadata=replace(b_1.metadata, id="b-2"),
            leadin="A completely separate bonus lead-in",
            parts=(BonusPart(1, "A medieval bonus part", "A separate answer", 10, "standard"),),
        )
        self.workspace._set_pool(replace(pool, tossups=(tu_1, tu_2), bonuses=(b_1, b_2)))
        result = self.workspace.generate({
            "template": {**tiny_template(), "packet_count": 2},
            "packet_count": 2,
            "solvers": ["baseline"],
            "similarities": ["balanced-tfidf", "topics-only"],
            "baseline_samples": 3,
        })
        before_cross = result["runs"][0]["cross_scores"]
        before_normalized = result["runs"][0]["normalized"]

        reviewed_layout = [
            {"tossups": ["tu-2"], "bonuses": ["b-2"]},
            {"tossups": ["tu-1"], "bonuses": ["b-1"]},
        ]
        reviewed = self.workspace.review(reviewed_layout)
        after_cross = reviewed["runs"][0]["cross_scores"]
        after_normalized = reviewed["runs"][0]["normalized"]

        self.assertNotEqual(after_cross, before_cross)
        self.assertNotEqual(after_normalized, before_normalized)
        self.assertEqual(
            set(after_cross),
            {"balanced-tfidf", "topics-only"},
        )

        index = PoolIndex.from_pool(self.workspace._pool)
        manual_layouts = [
            PacketLayout(tuple(layout["tossups"]), tuple(layout["bonuses"]))
            for layout in reviewed_layout
        ]
        manual_cross = {}
        for run in self.workspace._runs:
            manual_cross.setdefault(
                run.similarity_id,
                score_layouts(
                    manual_layouts,
                    index.category_of,
                    run.scorer,
                    run.weights,
                    run.scales,
                ),
            )
        for similarity_id, score in manual_cross.items():
            self.assertEqual(after_cross[similarity_id], {
                "adjacent_category": score.adjacent_category,
                "same_packet": score.same_packet,
                "nearby": score.nearby,
                "total": score.total,
            })
        baseline = {
            similarity_id: BaselineStat(
                mean=stats["mean"],
                stdev=stats["stdev"],
                samples=stats["samples"],
            )
            for similarity_id, stats in self.workspace._baseline.items()
        }
        manual_normalized = normalize(
            {similarity_id: score.total for similarity_id, score in manual_cross.items()},
            baseline,
        )
        self.assertEqual(after_normalized, manual_normalized)

    def test_swap_suggestions_report_total_limit_and_manual_candidates(self) -> None:
        pool = tiny_pool()
        extra_tu = replace(pool.tossups[0], metadata=replace(pool.tossups[0].metadata, id="tu-2"))
        extra_b = replace(pool.bonuses[0], metadata=replace(pool.bonuses[0].metadata, id="b-2"))
        self.workspace._set_pool(replace(pool, tossups=(*pool.tossups, extra_tu), bonuses=(*pool.bonuses, extra_b)))
        result = self.workspace.generate({
            "template": tiny_template(), "packet_count": 2,
            "solvers": ["baseline"], "similarities": ["balanced-tfidf"],
            "baseline_samples": 1,
        })
        first = result["draft"]["packets"][0]["tossups"][0]
        second = result["draft"]["packets"][0]["bonuses"][0]
        one = self.workspace.suggest_swaps({"first_id": first, "second_id": second, "limit": 1})
        self.assertEqual(len(one["suggestions"]), 1)
        self.assertGreaterEqual(one["total"], 1)
        self.assertIn("before_score", one)
        self.assertEqual({item["moving"] for item in one["manual_candidates"]}, {first, second})
        for entry in one["manual_candidates"]:
            self.assertTrue(all(item["id"] not in (first, second) for item in entry["candidates"]))
        with self.assertRaises(WorkspaceError):
            self.workspace.suggest_swaps({"first_id": first, "second_id": second, "limit": 0})

    def test_alternate_subcategory_fixes_do_not_recreate_or_relocate_conflict(self) -> None:
        for destination_tossup, destination_bonus, expect_candidates in (
            (" poetry ", "POETRY", False),
            ("poetry", None, False),
            (None, None, True),
        ):
            with self.subTest(tossup=destination_tossup, bonus=destination_bonus):
                pool = tiny_pool()
                tossups = tuple(
                    replace(pool.tossups[0], metadata=replace(
                        pool.tossups[0].metadata, id=f"tu-{number}",
                        topic=Topic("History", "World History", alternate),
                    ))
                    for number, alternate in ((1, "Poetry"), (2, destination_tossup))
                )
                bonuses = tuple(
                    replace(pool.bonuses[0], metadata=replace(
                        pool.bonuses[0].metadata, id=f"b-{number}",
                        topic=Topic("History", "American History", alternate),
                    ))
                    for number, alternate in ((1, "Poetry"), (2, destination_bonus))
                )
                self.workspace._set_pool(replace(pool, tossups=tossups, bonuses=bonuses))
                self.workspace.generate({
                    "template": tiny_template(), "packet_count": 2,
                    "solvers": ["baseline"], "similarities": ["balanced-tfidf"],
                    "baseline_samples": 1,
                })
                original = [
                    {"tossups": ["tu-1"], "bonuses": ["b-1"]},
                    {"tossups": ["tu-2"], "bonuses": ["b-2"]},
                ]
                self.workspace.review(original)
                suggestions = self.workspace.suggest_swaps({
                    "first_id": "tu-1", "second_id": "b-1", "kind": "alternate",
                })["suggestions"]
                self.assertEqual(bool(suggestions), expect_candidates)
                for candidate in suggestions:
                    self.assertTrue(all(
                        not any(item["kind"] == "alternate" for item in impact["new_suggestions"])
                        for impact in candidate["impact"]
                    ))
                self.assertEqual(
                    self.workspace.project()["draft_packets"][0]["tossups"][0]["question_id"],
                    "tu-1",
                )

    def test_preferred_cross_type_pair_influences_both_solvers_without_score_weights(self) -> None:
        pool = tiny_pool()
        extra_tu = replace(pool.tossups[0], metadata=replace(pool.tossups[0].metadata, id="tu-2"))
        extra_b = replace(pool.bonuses[0], metadata=replace(pool.bonuses[0].metadata, id="b-2"))
        self.workspace._set_pool(replace(pool, tossups=(*pool.tossups, extra_tu), bonuses=(*pool.bonuses, extra_b)))
        solvers = ["baseline"] + (["cpsat"] if cpsat_solver.cp_model is not None else [])
        result = self.workspace.generate({
            "template": tiny_template(), "packet_count": 2,
            "solvers": solvers, "similarities": ["balanced-tfidf"],
            "baseline_samples": 1, "preferred_pairs": [["tu-1", "b-1"]],
            "soft_weights": {"adjacent_category": 0, "same_packet": 0, "nearby": 0, "window": 1},
        })
        for index in range(len(solvers)):
            with self.subTest(solver=solvers[index]):
                current = result if index == 0 else self.workspace.select_run(index)
                self.assertEqual(current["draft"]["report"]["approved_pairs_together"], [])

    def test_pool_summary_counts_distinct_nonblank_alternate_subcategories(self) -> None:
        pool = QuestionSet(
            metadata=QuestionSetMetadata(id="summary-set", name="Summary Set", year=2025, standard=True),
            tossups=(
                Tossup(
                    QuestionMetadata("tu-1", Topic("History", "World History", "Europe")),
                    "Question",
                    "Answer",
                ),
                Tossup(
                    QuestionMetadata("tu-2", Topic("History", "American History", "Europe")),
                    "Question",
                    "Answer",
                ),
                Tossup(
                    QuestionMetadata("tu-3", Topic("History", "Ancient History", " ")),
                    "Question",
                    "Answer",
                ),
                Tossup(
                    QuestionMetadata("tu-4", Topic("Science", "Biology")),
                    "Question",
                    "Answer",
                ),
            ),
        )
        self.workspace._set_pool(pool)

        self.assertEqual(
            self.workspace.pool_summary()["alternate_subcategory_counts"],
            {"History": 1, "Science": 0},
        )

    def test_label_pair_appends_and_audit_reports_saved_label(self) -> None:
        self.workspace.generate(
            {
                "template": tiny_template(),
                "packet_count": 1,
                "solvers": ["baseline"],
                "similarities": ["balanced-tfidf"],
            }
        )
        result = self.workspace.label_pair(
            {"first_id": "tu-1", "second_id": "b-1", "label": "similar", "reviewer": "rn"}
        )
        self.assertEqual(result["summary"]["similar"], 1)
        self.workspace.label_pair({"first_id": "b-1", "second_id": "tu-1", "label": "different"})
        summary = self.workspace.label_pair(
            {"first_id": "tu-1", "second_id": "b-1", "label": "different"}
        )["summary"]
        self.assertEqual((summary["total"], summary["different"]), (1, 1))
        audit = self.workspace.audit("too much 20th century material")
        self.assertEqual(audit["likely_conflicts"][0]["saved_label"], "different")
        with self.assertRaises(WorkspaceError):
            self.workspace.label_pair({"first_id": "tu-1", "second_id": "tu-1", "label": "similar"})
        with self.assertRaises(WorkspaceError):
            self.workspace.label_pair({"first_id": "tu-1", "second_id": "b-1", "label": "maybe"})

    def _flag_top_conflicts(self, solver: str) -> None:
        self.workspace.import_demo()
        template = {**tiny_template(), "tossup_capacity": 3, "bonus_capacity": 3, "leftover_bounds": []}
        self.workspace.generate(
            {
                "template": template,
                "packet_count": 2,
                "solvers": [solver],
                "similarities": ["balanced-tfidf"],
                "baseline_samples": 3,
            }
        )
        for conflict in self.workspace.audit("")["likely_conflicts"][:3]:
            self.workspace.label_pair(
                {"first_id": conflict["first_id"], "second_id": conflict["second_id"], "label": "similar"}
            )

    def test_weight_sweep_reports_scale_and_sensitivity(self) -> None:
        with self.assertRaises(WorkspaceError):
            self.workspace.weight_sweep({})
        self.workspace.import_demo()
        template = {**tiny_template(), "tossup_capacity": 3, "bonus_capacity": 3, "leftover_bounds": []}
        self.workspace.generate(
            {
                "template": template,
                "packet_count": 2,
                "solvers": ["baseline"],
                "similarities": ["balanced-tfidf"],
                "baseline_samples": 3,
            }
        )
        result = self.workspace.weight_sweep({"factors": [0, 2]})
        self.assertEqual(len(result["rows"]), 6)
        self.assertAlmostEqual(sum(item["share"] for item in result["scale"]), 1.0)
        self.assertTrue(all(0 <= row["membership_change"] <= 1 for row in result["rows"]))
        with self.assertRaises(WorkspaceError):
            self.workspace.weight_sweep({"factors": [-1]})
        with self.assertRaises(WorkspaceError):
            self.workspace.weight_sweep({"factors": "2"})

    def test_tune_weights_uses_a_fixed_yardstick_and_validates(self) -> None:
        with self.assertRaises(WorkspaceError):
            self.workspace.tune_weights({})
        self.workspace.import_demo()
        template = {**tiny_template(), "tossup_capacity": 3, "bonus_capacity": 3, "leftover_bounds": []}
        self.workspace.generate(
            {
                "template": template,
                "packet_count": 2,
                "solvers": ["baseline"],
                "similarities": ["balanced-tfidf"],
                "baseline_samples": 3,
            }
        )
        result = self.workspace.tune_weights({"seeds": 1, "holdout": 2})
        self.assertEqual(result["current"]["weights"]["nearby"], 3.0)
        self.assertEqual(result["scorers"][0]["similarity_id"], "balanced-tfidf")
        self.assertGreaterEqual(result["evaluated_candidates"], 27)
        self.assertEqual(result["improved"], result["best"]["weights"] != result["current"]["weights"] and result["improved"])
        # Zeroing every weight must not look better: quality ignores the candidate weights.
        by_weights = {tuple(item["weights"][t] for t in ("adjacent_category", "same_packet", "nearby")): item["quality"] for item in result["top"]}
        self.assertTrue(all(quality <= result["best"]["quality"] + 1e-9 for quality in by_weights.values()))
        for bad in ({"seeds": 0}, {"seeds": 6}, {"holdout": 9}, {"time_limit": 0}, {"time_limit": "x"}):
            with self.assertRaises(WorkspaceError):
                self.workspace.tune_weights(bad)

    def test_tune_weights_reports_partial_results_on_time_limit(self) -> None:
        self.workspace.import_demo()
        template = {**tiny_template(), "tossup_capacity": 3, "bonus_capacity": 3, "leftover_bounds": []}
        self.workspace.generate(
            {"template": template, "packet_count": 2, "solvers": ["baseline"],
             "similarities": ["balanced-tfidf"], "baseline_samples": 3}
        )
        result = self.workspace.tune_weights({"seeds": 1, "holdout": 1, "time_limit": 0.001})
        self.assertTrue(result["truncated"])
        self.assertLess(result["evaluated_candidates"], 33)

    def test_rerun_requires_a_build(self) -> None:
        with self.assertRaises(WorkspaceError):
            self.workspace.rerun({})

    def test_rerun_with_judgments_separates_flagged_pairs(self) -> None:
        self._flag_top_conflicts("baseline")
        result = self.workspace.rerun({"separate_flagged": False})
        info = result["rerun"]
        self.assertEqual(info["similar_labels"], 3)
        self.assertEqual((info["flagged_before"], info["flagged_after"]), (3, 0))
        self.assertTrue(result["judgments"]["use_judgments"])
        self.assertEqual(result["draft"]["report"]["hard_errors"], [])

    @unittest.skipIf(cpsat_solver.cp_model is None, "OR-Tools is not installed")
    def test_rerun_hard_separation_with_cpsat(self) -> None:
        self._flag_top_conflicts("cpsat")
        info = self.workspace.rerun({"separate_flagged": True})["rerun"]
        self.assertEqual(info["flagged_after"], 0)

    def test_comparison_review_audit_and_export_round_trip(self) -> None:
        result = self.workspace.generate(
            {
                "template": tiny_template(),
                "packet_count": 1,
                "seed": 7,
                "solvers": ["baseline"],
                "similarities": ["balanced-tfidf", "topics-only"],
            }
        )
        self.assertEqual(len(result["runs"]), 2)
        self.assertEqual(result["draft"]["report"]["seed"], 7)

        audit = self.workspace.audit(
            "This proposed packet contains too much 20th century material. Investigate that"
        )
        self.assertEqual(audit["interpretation"]["kind"], "century")
        self.assertFalse(audit["needs_clarification"])
        self.assertEqual(audit["composition"][0]["pool_share"], 1.0)
        self.assertEqual(audit["composition"][0]["tag_coverage"], 0.5)
        self.assertTrue(audit["likely_conflicts"])

        with self.assertRaisesRegex(WorkspaceError, "known questions exactly once"):
            self.workspace.review([{"tossups": ["not-in-pool"], "bonuses": ["b-1"]}])

        reviewed = self.workspace.review(
            [{"tossups": ["tu-1"], "bonuses": ["b-1"]}]
        )
        self.assertEqual(reviewed["draft"]["report"]["hard_errors"], [])
        exported = self.workspace.export()
        self.assertEqual(len(exported["files"]), 1)
        self.assertEqual(exported["files"][0]["mime_type"], "application/json")

        with tempfile.TemporaryDirectory() as output:
            Path(output, exported["files"][0]["filename"]).write_text(
                exported["files"][0]["content"], encoding="utf-8"
            )
            imported = load_question_set(output)
        self.assertEqual(imported.metadata, tiny_pool().metadata)
        self.assertEqual(len(imported.packets), 1)
        self.assertEqual(imported.packets[0].tossups[0].question_id, "tu-1")

    def test_document_export_formats_and_selection_validation(self) -> None:
        self.workspace.generate(
            {
                "template": tiny_template(),
                "packet_count": 1,
                "solvers": ["baseline"],
                "similarities": ["balanced-tfidf"],
            }
        )
        exported = self.workspace.export(
            {
                "formats": ["docx", "pdf"],
                "selection": {"include_answers": False},
            }
        )
        self.assertEqual([file["filename"].rsplit(".", 1)[-1] for file in exported["files"]], ["docx", "pdf"])
        self.assertTrue(
            base64.b64decode(exported["files"][0]["content_base64"]).startswith(b"PK")
        )
        self.assertTrue(
            base64.b64decode(exported["files"][1]["content_base64"]).startswith(b"%PDF-")
        )
        bundle = self.workspace.export({"formats": ["json", "docx", "pdf"], "zip": True})
        self.assertEqual(len(bundle["files"]), 1)
        self.assertTrue(bundle["files"][0]["filename"].endswith(".zip"))
        self.assertEqual(bundle["packet_file_count"], 3)
        import io, zipfile
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(bundle["files"][0]["content_base64"]))) as archive:
            self.assertEqual(
                sorted(name.rsplit(".", 1)[-1] for name in archive.namelist()),
                ["docx", "json", "pdf"],
            )
            self.assertTrue(archive.read([n for n in archive.namelist() if n.endswith(".pdf")][0]).startswith(b"%PDF-"))
        for invalid in (
            {"formats": []},
            {"formats": ["html"]},
            {"formats": ["json", "json"]},
            {"selection": {"unknown": True}},
            {"authors": {"question-id": 1}},
            [],
        ):
            with self.assertRaises(WorkspaceError):
                self.workspace.export(invalid)

    def test_upload_imports_the_combined_bom_csv(self) -> None:
        sample_csv = (
            Path(__file__).resolve().parents[1]
            / "Test Questions"
            / "2025 ACF Winter Question Pool.csv"
        )
        content = sample_csv.read_text(encoding="utf-8-sig")
        workspace = Workspace(templates_dir=tempfile.mkdtemp(), labels_path=Path(tempfile.mkdtemp()) / "labels.jsonl")
        pool = workspace.import_csv(content, sample_csv.name)
        self.assertEqual(pool["tossup_count"], 330)
        self.assertEqual(pool["bonus_count"], 331)

    def test_invalid_hard_rules_block_export_but_remain_visible(self) -> None:
        self.workspace.generate(
            {
                "template": tiny_template(),
                "packet_count": 1,
                "solvers": ["baseline"],
                "similarities": ["balanced-tfidf"],
            }
        )
        result = self.workspace.review([{"tossups": [], "bonuses": ["b-1"]}])
        self.assertTrue(result["draft"]["report"]["hard_errors"])
        self.assertTrue(result["draft"]["report"]["hard_suggestions"])
        with self.assertRaisesRegex(WorkspaceError, "Resolve hard-rule violations"):
            self.workspace.export()

    def test_strict_hard_conflict_pair_blocks_export(self) -> None:
        self.workspace.generate(
            {
                "template": tiny_template(),
                "packet_count": 1,
                "solvers": ["baseline"],
                "similarities": ["balanced-tfidf"],
            }
        )
        with self.assertRaisesRegex(WorkspaceError, "hard conflict pairs"):
            self.workspace.export({
                "formats": ["json"],
                "strict_hard_pairs": True,
                "hard_pairs": [["tu-1", "b-1"]],
            })

    def test_unrecognized_audit_request_asks_for_clarification(self) -> None:
        self.workspace.generate(
            {
                "template": tiny_template(),
                "packet_count": 1,
                "solvers": ["baseline"],
                "similarities": ["balanced-tfidf"],
            }
        )
        result = self.workspace.audit("Investigate this packet")
        self.assertTrue(result["needs_clarification"])
        self.assertIn("could not identify", result["clarification"])

    def test_century_detection_and_hyphenated_audit_request(self) -> None:
        self.assertEqual(detect_century("Events in the 20th-century"), 20)
        self.assertEqual(detect_century("The date was 2000"), 20)
        self.assertEqual(detect_century("The date was 2001"), 21)
        self.workspace.generate(
            {
                "template": tiny_template(),
                "packet_count": 1,
                "solvers": ["baseline"],
                "similarities": ["balanced-tfidf"],
            }
        )
        result = self.workspace.audit("too much 20th-century material")
        self.assertEqual(result["interpretation"]["century"], 20)

    def test_local_server_serves_ui_and_exposes_solver_availability(self) -> None:
        server = WorkspaceServer(0, self.workspace)
        with server:
            import threading

            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                root = urlopen(f"http://127.0.0.1:{server.server_port}/")
                self.assertEqual(root.status, 200)
                self.assertIn("QTPP Packet Workshop", root.read().decode("utf-8"))
                options = urlopen(
                    f"http://127.0.0.1:{server.server_port}/api/options"
                )
                self.assertEqual(options.status, 200)
                self.assertIn("solvers", options.read().decode("utf-8"))
                css = urlopen(f"http://127.0.0.1:{server.server_port}/app.css")
                self.assertEqual(css.status, 200)
                self.assertNotIn("fonts.googleapis.com", css.read().decode("utf-8"))
                self._post(
                    server.server_port,
                    "/api/generate",
                    {
                        "template": tiny_template(),
                        "packet_count": 1,
                        "seed": 7,
                        "solvers": ["baseline"],
                        "similarities": ["balanced-tfidf"],
                    },
                )
                regenerated = self._post(
                    server.server_port, "/api/regenerate-packet",
                    {"packet_index": 0, "packets": [{"tossups": ["tu-1"], "bonuses": ["b-1"]}]},
                )
                self.assertEqual(regenerated["draft"]["packets"][0]["tossups"], ["tu-1"])
                audit = self._post(
                    server.server_port,
                    "/api/audit",
                    {"request": "too much 20th century material"},
                )
                self.assertEqual(audit["interpretation"]["century"], 20)
                project = self._post(server.server_port, "/api/project", {})
                restored = self._post(server.server_port, "/api/restore-project", {"project": project})
                self.assertEqual(restored["payload"]["draft"]["packets"][0]["tossups"], ["tu-1"])
                exported = self._post(server.server_port, "/api/export", {})
                self.assertEqual(len(exported["files"]), 1)
                document_export = self._post(
                    server.server_port,
                    "/api/export",
                    {"formats": ["docx", "pdf"]},
                )
                self.assertEqual(len(document_export["files"]), 2)
                self.assertEqual(document_export["files"][1]["mime_type"], "application/pdf")
            finally:
                server.shutdown()
                thread.join(timeout=2)

    def test_port_probe_detects_an_existing_qtpp_server(self) -> None:
        server = WorkspaceServer(0, self.workspace)
        with server:
            import threading

            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                self.assertTrue(qtpp_server_at_port(server.server_port))
                with self.assertRaises(OSError):
                    WorkspaceServer(server.server_port, self.workspace)
            finally:
                server.shutdown()
                thread.join(timeout=2)

        self.assertFalse(qtpp_server_at_port(0))

    @staticmethod
    def _post(port: int, route: str, payload: dict[str, object]) -> dict[str, object]:
        request = Request(
            f"http://127.0.0.1:{port}{route}",
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urlopen(request) as response:
            return json.loads(response.read().decode("utf-8"))


if __name__ == "__main__":
    unittest.main()
