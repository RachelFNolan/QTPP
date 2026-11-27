"""Score pairs from local raw source pools with the workspace baseline."""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
from typing import Any

from calibration.create_conflict_pilot import review_question
from qtpp.family_suggest import suggested_tags
from qtpp.model import QuestionMetadata, Topic
from qtpp.similarity import PairScorer, ScoringPool, ScoringQuestion, build_similarity
from qtpp.workspace import SIMILARITY_OPTIONS, _topic_options


def _read_scoring_pool(
    path: Path, *, require_difficulty: bool = False,
) -> tuple[str, str, ScoringPool, int | None]:
    raw = path.read_bytes()
    data: Any = json.loads(raw)
    if not isinstance(data, dict) or not isinstance(data.get("set"), dict):
        raise ValueError(f"{path}: expected a raw pool with source set metadata")
    source_set = data["set"]
    set_id = source_set.get("_id")
    if not isinstance(set_id, str) or not set_id:
        raise ValueError(f"{path}: source set ID must be a non-empty string")

    kinds: list[tuple[ScoringQuestion, ...]] = []
    seen: set[str] = set()
    difficulty: int | None = None
    for kind, field in (("tossup", "tossups"), ("bonus", "bonuses")):
        rows = data.get(field)
        if not isinstance(rows, list):
            raise ValueError(f"{path}: {field} must be an array")
        questions = []
        for row in rows:
            if not isinstance(row, dict) or row.get("set") != source_set:
                raise ValueError(f"{path}: each question must belong to the source set")
            if require_difficulty:
                value = row.get("difficulty")
                if not isinstance(value, int) or isinstance(value, bool):
                    raise ValueError(f"{path}: every question must have a numeric difficulty")
                if difficulty is not None and value != difficulty:
                    raise ValueError(f"{path}: source pool has mixed question difficulties")
                difficulty = value
            review = review_question(kind, row)
            if review.id in seen:
                raise ValueError(f"{path}: duplicate question ID {review.id}")
            seen.add(review.id)
            questions.append(ScoringQuestion(
                QuestionMetadata(
                    review.id,
                    Topic(review.category, row["subcategory"], row.get("alternate_subcategory")),
                ),
                review.text,
            ))
        kinds.append(tuple(questions))
    if not seen:
        raise ValueError(f"{path}: pool contains no questions")
    return set_id, hashlib.sha256(raw).hexdigest(), ScoringPool(kinds[0], kinds[1]), difficulty


def load_scoring_pool(path: Path) -> tuple[str, str, ScoringPool]:
    """Read one prepared raw pool without requiring bonus scoring metadata."""
    set_id, digest, pool, _ = _read_scoring_pool(path)
    return set_id, digest, pool


def load_mixed_scoring_pool(
    paths: list[Path],
) -> tuple[list[dict[str, str]], int, ScoringPool]:
    """Combine distinct same-difficulty source pools into one scoring corpus."""
    if len(paths) < 2:
        raise ValueError("a mixed pool requires at least two source pools")
    sources: list[dict[str, str]] = []
    set_ids: set[str] = set()
    ids: set[str] = set()
    tossups: list[ScoringQuestion] = []
    bonuses: list[ScoringQuestion] = []
    difficulty: int | None = None
    for path in paths:
        set_id, digest, pool, level = _read_scoring_pool(path, require_difficulty=True)
        if level is None:
            raise ValueError(f"{path}: source pool has no question difficulty")
        if difficulty is not None and level != difficulty:
            raise ValueError("mixed source pools must have the same numeric difficulty")
        difficulty = level
        if set_id in set_ids:
            raise ValueError(f"{path}: duplicate source set ID {set_id}")
        set_ids.add(set_id)
        for question in (*pool.tossups, *pool.bonuses):
            if question.metadata.id in ids:
                raise ValueError(f"{path}: duplicate question ID {question.metadata.id}")
            ids.add(question.metadata.id)
        tossups.extend(pool.tossups)
        bonuses.extend(pool.bonuses)
        sources.append({"set_id": set_id, "raw_pool_sha256": digest})
    if difficulty is None:
        raise ValueError("mixed source pools must have a numeric difficulty")
    return sources, difficulty, ScoringPool(tuple(tossups), tuple(bonuses))


def build_workspace_scorer(pool: ScoringPool) -> PairScorer:
    """Use the workspace's balanced scorer defaults without saved judgments."""
    options = _topic_options(None)
    if options.pop("classify_missing"):
        options["suggested_families"] = suggested_tags(pool)
    return build_similarity(pool, SIMILARITY_OPTIONS["balanced-tfidf"], **options)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("raw_pool", type=Path)
    parser.add_argument(
        "--additional-pool", type=Path, action="append", default=[], metavar="RAW_POOL"
    )
    parser.add_argument(
        "--pair", nargs=2, action="append", required=True, metavar=("FIRST_ID", "SECOND_ID")
    )
    args = parser.parse_args()
    if args.additional_pool:
        sources, difficulty, pool = load_mixed_scoring_pool(
            [args.raw_pool, *args.additional_pool]
        )
        provenance: dict[str, Any] = {"sources": sources, "difficulty": difficulty}
    else:
        set_id, digest, pool = load_scoring_pool(args.raw_pool)
        provenance = {"set_id": set_id, "raw_pool_sha256": digest}
    ids = {question.metadata.id for question in (*pool.tossups, *pool.bonuses)}
    for first, second in args.pair:
        if first not in ids or second not in ids:
            raise ValueError("both pair IDs must be present in the selected scoring corpus")
        if first == second:
            raise ValueError("a pair must contain two distinct questions")
    scorer = build_workspace_scorer(pool)
    result = {
        **provenance,
        "question_count": len(ids),
        "scores": [
            {"first_id": first, "second_id": second, "score": scorer.score(first, second)}
            for first, second in args.pair
        ],
    }
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
