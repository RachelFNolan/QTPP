"""Editor-facing distribution summaries and tentative packet observations."""

from __future__ import annotations

from itertools import combinations
from typing import Any, Mapping, Sequence

from .build_spec import PacketBuildSpec
from .model import Bonus, Tossup
from .scoring import PacketLayout
from .similarity import GENERIC_FAMILIES, PairScorer
from .solving import PoolIndex, validate_layouts


def packet_reviews(
    index: PoolIndex,
    spec: PacketBuildSpec,
    layouts: Sequence[PacketLayout],
    questions: Mapping[str, Tossup | Bonus],
    scorer: PairScorer,
) -> list[dict[str, Any]]:
    errors, _ = validate_layouts(index, spec, layouts)
    reviews = []
    for number, layout in enumerate(layouts, start=1):
        ids = (*layout.tossups, *layout.bonuses)
        composition: dict[tuple[str, str], dict[str, Any]] = {}
        for qid in ids:
            selector = index.selector_of[qid]
            key = (selector.category, selector.subcategory or "")
            row = composition.setdefault(key, {
                "category": key[0], "subcategory": key[1], "tossups": 0, "bonuses": 0,
            })
            row["tossups" if selector.question_type == "tossup" else "bonuses"] += 1
        quotas = []
        for quota in spec.quotas:
            count = sum(quota.selector.matches(index.selector_of[qid]) for qid in ids)
            quotas.append({
                "type": quota.selector.question_type,
                "category": quota.selector.category,
                "subcategory": quota.selector.subcategory,
                "actual": count,
                "minimum": quota.minimum,
                "maximum": quota.maximum,
            })
        suggestions: list[dict[str, Any]] = []

        def add(kind: str, reason: str, first: str, second: str) -> None:
            pair = sorted((first, second))
            suggestions.append({
                "id": f"{number}:{kind}:{len(pair[0])}:{pair[0]}:{pair[1]}",
                "kind": kind,
                "reason": reason,
                "question_ids": pair,
            })

        ranked: list[tuple[float, str, str]] = []
        for first, second in combinations(ids, 2):
            left = questions[first].metadata.topic
            right = questions[second].metadata.topic
            if left.category == right.category and left.subcategory == right.subcategory:
                add("subcategory", f"Both are in {left.category} / {left.subcategory}.", first, second)
            a = (left.alternate_subcategory or "").strip()
            b = (right.alternate_subcategory or "").strip()
            if a and a.casefold() == b.casefold() and a.casefold() not in GENERIC_FAMILIES:
                add("alternate", f"Both have alternate subcategory {a}.", first, second)
            score = scorer.score(first, second)
            if score > 0:
                ranked.append((score, first, second))
        for _, first, second in sorted(ranked, reverse=True)[:5]:
            add("theme", "Text and topic similarity suggests a possible connection; inspect both questions.", first, second)
        for label, sequence in (("tossups", layout.tossups), ("bonuses", layout.bonuses)):
            for first, second in zip(sequence, sequence[1:]):
                if index.category_of[first] == index.category_of[second]:
                    add("arrangement", f"Adjacent {label} share {index.category_of[first]}.", first, second)
        for position, (first, second) in enumerate(zip(layout.tossups, layout.bonuses), start=1):
            if index.category_of[first] == index.category_of[second]:
                add("pairing", f"Tossup and bonus {position} share {index.category_of[first]}.", first, second)

        reviews.append({
            "packet": number,
            "tossups": {"actual": len(layout.tossups), "required": spec.tossup_capacity},
            "bonuses": {"actual": len(layout.bonuses), "required": spec.bonus_capacity},
            "quotas": quotas,
            "composition": list(composition.values()),
            "errors": [error for error in errors if error.startswith(f"packet {number}:")],
            "suggestions": suggestions,
        })
    return reviews
