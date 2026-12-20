import unittest

from qtpp.scoring import (
    CachedScorer,
    PacketLayout,
    placement_penalty,
    ScoreScales,
    SoftWeights,
    score_layouts,
    score_packet,
)


class _Table:
    def __init__(self, values: dict[frozenset[str], float]) -> None:
        self.values = values
        self.calls = 0

    def score(self, first_id: str, second_id: str) -> float:
        self.calls += 1
        return self.values.get(frozenset((first_id, second_id)), 0.0)


CATEGORIES = {"t1": "History", "t2": "History", "t3": "Science", "b1": "History", "b2": "Science"}


class ScoringTests(unittest.TestCase):
    def test_penalizes_adjacent_same_category_tossups(self) -> None:
        scorer = _Table({})
        adjacent = PacketLayout(("t1", "t2", "t3"), ())
        separated = PacketLayout(("t1", "t3", "t2"), ())
        self.assertEqual(score_packet(adjacent, CATEGORIES, scorer).adjacent_category, 1.0)
        self.assertEqual(score_packet(separated, CATEGORIES, scorer).adjacent_category, 0.0)

    def test_same_packet_and_nearby_terms_decay_with_distance(self) -> None:
        scorer = _Table({frozenset(("t1", "t3")): 0.5})
        weights = SoftWeights(adjacent_category=0, same_packet=1, nearby=2, window=2)
        close = score_packet(PacketLayout(("t1", "t3", "t2"), ()), CATEGORIES, scorer, weights)
        far = score_packet(PacketLayout(("t1", "t2", "t3"), ()), CATEGORIES, scorer, weights)
        self.assertAlmostEqual(close.same_packet, 0.5)
        self.assertAlmostEqual(close.nearby, 2 * 0.5)
        self.assertAlmostEqual(far.nearby, 2 * 0.5 / 2)

    def test_scales_divide_each_weighted_term_by_its_random_mean(self) -> None:
        scorer = _Table({frozenset(("t1", "t3")): 0.5})
        weights = SoftWeights(adjacent_category=2, same_packet=3, nearby=4, window=2)
        scales = ScoreScales(adjacent_category=2, same_packet=0.5, nearby=0.25)
        layout = PacketLayout(("t1", "t2", "t3"), ())

        score = score_packet(layout, CATEGORIES, scorer, weights, scales)

        self.assertAlmostEqual(score.adjacent_category, 1.0)
        self.assertAlmostEqual(score.same_packet, 3.0)
        self.assertAlmostEqual(score.nearby, 4.0)

    def test_rejects_non_positive_score_scales(self) -> None:
        with self.assertRaises(ValueError):
            ScoreScales(same_packet=0)

    def test_layout_totals_sum_terms_and_cache_is_symmetric(self) -> None:
        table = _Table({frozenset(("t1", "b1")): 0.4})
        scorer = CachedScorer(table)
        layouts = [PacketLayout(("t1",), ("b1",)), PacketLayout(("t3",), ("b2",))]
        score = score_layouts(layouts, CATEGORIES, scorer, SoftWeights(1, 1, 1))
        self.assertAlmostEqual(score.same_packet, 0.4)
        self.assertAlmostEqual(score.total, 0.4)
        scorer.score("b1", "t1")
        self.assertEqual(table.calls, 2)

    def test_rejects_invalid_weights(self) -> None:
        with self.assertRaises(ValueError):
            SoftWeights(window=0)
        with self.assertRaises(ValueError):
            SoftWeights(nearby=-1)

    def test_penalizes_adjacent_same_category_bonuses(self) -> None:
        scorer = _Table({})
        weights = SoftWeights(adjacent_category=10.0)
        adjacent = PacketLayout((), ("b1", "t1", "b2"))
        categories = {**CATEGORIES, "t1": "History"}
        self.assertEqual(score_packet(adjacent, categories, scorer, weights).adjacent_category, 10.0)
        separated = PacketLayout((), ("b1", "b2", "t1"))
        self.assertEqual(score_packet(separated, categories, scorer, weights).adjacent_category, 0.0)

    def test_placement_penalty_counts_adjacent_bonuses(self) -> None:
        scorer = _Table({})
        weights = SoftWeights(adjacent_category=10.0)
        neighbor_is_science = ["b2", "b1"]
        self.assertEqual(
            placement_penalty([], neighbor_is_science, False, 1, "t3", CATEGORIES, scorer, weights), 10.0
        )
        self.assertEqual(
            placement_penalty([], neighbor_is_science, False, 1, "t1", CATEGORIES, scorer, weights), 0.0
        )


if __name__ == "__main__":
    unittest.main()
