"""Random-layout baselines and per-term score scales.

Each raw soft-score term is divided by its mean over hard-rule-valid random
layouts. Builds are also reported as the fractional improvement over those
layouts, per scorer. A "referee" averages the improvements across scorers; no
solver optimizes it directly.
"""

from __future__ import annotations

import random
from dataclasses import dataclass
from statistics import fmean, pstdev
from typing import Mapping, Sequence

from .baseline_solver import construct_random
from .build_spec import PacketBuildSpec
from .model import QuestionSet
from .scoring import CachedScorer, PacketLayout, ScoreScales, SoftWeights, score_layouts
from .similarity import PairScorer
from .solving import PoolIndex

DEFAULT_SAMPLES = 30
MAX_SAMPLES = 500


@dataclass(frozen=True, slots=True)
class BaselineStat:
    """Penalty distribution of random valid layouts under one scorer."""

    mean: float
    stdev: float
    samples: int

    def improvement(self, penalty: float) -> float:
        """Fraction better than the random mean: 1 is zero penalty, 0 is random, <0 is worse."""
        if self.mean <= 1e-12:
            return 0.0
        return 1.0 - penalty / self.mean

    def z_score(self, penalty: float) -> float:
        """Standard deviations below the random mean (positive is better)."""
        if self.stdev <= 1e-12:
            return 0.0
        return (self.mean - penalty) / self.stdev


def sample_random_layouts(
    pool: QuestionSet,
    spec: PacketBuildSpec,
    samples: int = DEFAULT_SAMPLES,
    seed: int = 0,
) -> list[tuple[PacketLayout, ...]]:
    """Unoptimized hard-rule-valid layouts, shared by every scorer for a fair baseline."""
    if not isinstance(samples, int) or isinstance(samples, bool) or not 1 <= samples <= MAX_SAMPLES:
        raise ValueError(f"baseline samples must be between 1 and {MAX_SAMPLES}")
    index = PoolIndex.from_pool(pool)
    rng = random.Random(seed)
    layouts = []
    for _ in range(samples):
        tossups, bonuses, _attempts = construct_random(spec, index, rng)
        layouts.append(
            tuple(PacketLayout(tuple(t), tuple(b)) for t, b in zip(tossups, bonuses))
        )
    return layouts


def baseline_stats(
    pool: QuestionSet,
    samples: Sequence[Sequence[PacketLayout]],
    scorers: Mapping[str, PairScorer],
    weights: SoftWeights = SoftWeights(),
    scales: Mapping[str, ScoreScales] | None = None,
) -> dict[str, BaselineStat]:
    """Mean and standard deviation of normalized penalties of random layouts."""
    category_of = PoolIndex.from_pool(pool).category_of
    stats = {}
    for scorer_id, scorer in scorers.items():
        cached = CachedScorer(scorer)
        totals = [
            score_layouts(
                layouts,
                category_of,
                cached,
                weights,
                scales.get(scorer_id, ScoreScales()) if scales is not None else ScoreScales(),
            ).total
            for layouts in samples
        ]
        stats[scorer_id] = BaselineStat(fmean(totals), pstdev(totals), len(totals))
    return stats


def random_term_scales(
    pool: QuestionSet,
    samples: Sequence[Sequence[PacketLayout]],
    scorers: Mapping[str, PairScorer],
    window: int = SoftWeights().window,
) -> dict[str, ScoreScales]:
    """Measure each term's mean on shared random layouts, per scorer."""
    category_of = PoolIndex.from_pool(pool).category_of
    unit_weights = SoftWeights(1.0, 1.0, 1.0, window)
    result = {}
    for scorer_id, scorer in scorers.items():
        cached = CachedScorer(scorer)
        values = [
            score_layouts(layouts, category_of, cached, unit_weights)
            for layouts in samples
        ]
        means = {
            term: fmean(getattr(value, term) for value in values)
            for term in ("adjacent_category", "same_packet", "nearby")
        }
        result[scorer_id] = ScoreScales(
            **{
                term: mean if mean > 1e-12 else 1.0
                for term, mean in means.items()
            }
        )
    return result


def normalize(
    penalties: Mapping[str, float], stats: Mapping[str, BaselineStat]
) -> dict[str, object]:
    """Per-scorer improvement over random plus their mean (the referee score)."""
    improvements = {key: stats[key].improvement(value) for key, value in penalties.items()}
    return {
        "improvement": improvements,
        "z_score": {key: stats[key].z_score(value) for key, value in penalties.items()},
        "referee": fmean(improvements.values()),
    }
