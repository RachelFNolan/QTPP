"""Create and import a blind, local development-only timing pilot."""

from __future__ import annotations

import argparse
import hashlib
import itertools
import json
import random
from collections import Counter
from pathlib import Path
from typing import Any

from calibration.create_conflict_pilot import ReviewQuestion, render_review, review_question
from calibration.import_conflict_pilot import _ALLOWED, _LABEL
from calibration.score_conflict_pairs import build_workspace_scorer, load_mixed_scoring_pool
from qtpp.build_spec import CategoryCountRule, CountSelector, validate_distribution
from qtpp.label_store import pair_key
from qtpp.similarity import ScoringPool, ScoringQuestion, SimilarityWeights, build_similarity
from qtpp.template_json import load_template

_CORPUS = "constructed-development-corpus"
_TEMPLATE = Path(__file__).resolve().parents[1] / "templates" / "acf-winter-final.json"


def _digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _development_pool(
    source: Path,
) -> tuple[bytes, ScoringPool, dict[str, ReviewQuestion], dict[str, str]]:
    split_bytes = (source / "provisional-split.json").read_bytes()
    split = json.loads(split_bytes)
    if _digest((source / "manifest.json").read_bytes()) != split["preparation_manifest_sha256"]:
        raise ValueError("source preparation manifest has changed")
    development = split["development_sets"]
    held_out_ids = {entry["set_id"] for entry in split["held_out_sets"]}
    development_ids = [entry["set_id"] for entry in development]
    if len(set(development_ids)) != len(development_ids) or held_out_ids.intersection(development_ids):
        raise ValueError("development and held-out source sets must be distinct")
    paths = []
    for entry in development:
        path = (source / entry["raw_file"]).resolve()
        if not path.is_relative_to(source.resolve()):
            raise ValueError("source pool must be inside the source directory")
        if _digest(path.read_bytes()) != entry["sha256"]:
            raise ValueError("development source pool has changed")
        paths.append(path)
    sources, difficulty, pool = load_mixed_scoring_pool(paths)
    if difficulty != split["difficulty"] or [item["set_id"] for item in sources] != development_ids:
        raise ValueError("development source identities or difficulty do not match the split")
    questions: dict[str, ReviewQuestion] = {}
    origins: dict[str, str] = {}
    for entry, path in zip(development, paths):
        raw = path.read_bytes()
        if _digest(raw) != entry["sha256"]:
            raise ValueError("development source pool has changed")
        data = json.loads(raw)
        for kind, field in (("tossup", "tossups"), ("bonus", "bonuses")):
            for row in data[field]:
                question = review_question(kind, row)
                if question.id in questions:
                    raise ValueError("duplicate question ID in development corpus")
                questions[question.id] = question
                origins[question.id] = entry["set_id"]
    return split_bytes, pool, questions, origins


def _packet(pool: ScoringPool, rng: random.Random) -> tuple[ScoringQuestion, ...]:
    spec = load_template(_TEMPLATE).create_spec(1)
    if (
        len(spec.allowed_patterns) != 1
        or not isinstance(spec.allowed_patterns[0], CategoryCountRule)
        or spec.separation is not None
        or spec.aggregate_quotas
    ):
        raise ValueError("timing pilot does not support this template")
    rule = spec.allowed_patterns[0]
    if (
        not rule.distinct_categories
        or (rule.tossup_count, rule.bonus_count) != (1, 1)
        or any(q.minimum != 1 or q.maximum != 1 or not q.selector.subcategory for q in spec.quotas)
        or len({q.selector for q in spec.quotas}) != len(spec.quotas)
        or {q.selector.category for q in spec.quotas}.intersection(rule.categories)
    ):
        raise ValueError("timing pilot requires distinct exact quotas and Other categories")
    available = [
        (CountSelector(kind, q.metadata.topic.category, q.metadata.topic.subcategory), q)
        for kind, questions in (("tossup", pool.tossups), ("bonus", pool.bonuses))
        for q in questions
    ]
    selected: list[tuple[CountSelector, ScoringQuestion]] = []
    for quota in spec.quotas:
        matches = [(selector, q) for selector, q in available if quota.selector.matches(selector)]
        if not matches:
            raise ValueError(f"development corpus cannot satisfy {quota.selector}")
        selected.append(rng.choice(matches))
    other_tossups = [(s, q) for s, q in available if s.question_type == "tossup" and s.category in rule.categories]
    other_bonuses = [(s, q) for s, q in available if s.question_type == "bonus" and s.category in rule.categories]
    other_pairs = [(a, b) for a in other_tossups for b in other_bonuses if a[0].category != b[0].category]
    if not other_pairs:
        raise ValueError("development corpus cannot satisfy the distinct Other categories")
    selected.extend(rng.choice(other_pairs))
    if len({question.metadata.id for _, question in selected}) != len(selected):
        raise ValueError("constructed packet contains duplicate question IDs")
    if len({" ".join(question.text.casefold().split()) for _, question in selected}) != len(selected):
        raise ValueError("constructed packet contains duplicate question text")
    counts = Counter(selector for selector, _ in selected)
    leftovers = {
        "tossup": len(pool.tossups) - spec.tossup_capacity,
        "bonus": len(pool.bonuses) - spec.bonus_capacity,
    }
    errors = validate_distribution(spec, [counts], leftovers)
    if errors:
        raise ValueError(f"constructed packet violates template: {errors}")
    return tuple(question for _, question in selected)


def _pilot_manifest(
    split_bytes: bytes,
    pool: ScoringPool,
    questions: dict[str, ReviewQuestion],
    origins: dict[str, str],
    seed: int,
) -> dict[str, Any]:
    rng = random.Random(seed)
    packet = _packet(pool, rng)
    scorer = build_workspace_scorer(pool)
    pairs = list(itertools.combinations((q.metadata.id for q in packet), 2))
    rng.shuffle(pairs)
    ranked = sorted(pairs, key=lambda pair: scorer.score(*pair), reverse=True)
    selected = [(pair, "top_10") for pair in ranked[:10]]
    selected.extend((pair, "random_remainder") for pair in rng.sample(ranked[10:], 10))
    rng.shuffle(selected)
    entries = [
        {
            "number": index,
            "set_id": _CORPUS,
            "first_id": first,
            "second_id": second,
            "first_source_set_id": origins[first],
            "second_source_set_id": origins[second],
            "text_hash": pair_key(questions[first].text, questions[second].text),
            "sampling": sampling,
        }
        for index, ((first, second), sampling) in enumerate(selected, start=1)
    ]
    return {
        "purpose": "development-only timing pilot; not held-out evaluation",
        "seed": seed,
        "split_sha256": _digest(split_bytes),
        "template_sha256": _digest(_TEMPLATE.read_bytes()),
        "packet_ids": [question.metadata.id for question in packet],
        "pairs": entries,
    }


def create_timing_pilot(source: Path, destination: Path, *, seed: int) -> dict[str, Any]:
    if destination.exists():
        raise FileExistsError(f"{destination}: output directory already exists")
    split_bytes, pool, questions, origins = _development_pool(source)
    result = _pilot_manifest(split_bytes, pool, questions, origins, seed)
    review = render_review(result["pairs"], {_CORPUS: questions})
    destination.mkdir(parents=True, exist_ok=False)
    (destination / "manifest.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    (destination / "review.md").write_text(review, encoding="utf-8")
    return result


def _read_review(
    pilot: Path,
    manifest: dict[str, Any],
    manifest_bytes: bytes,
    questions: dict[str, ReviewQuestion],
    origins: dict[str, str],
) -> dict[str, Any]:
    pairs = manifest["pairs"]
    if [pair["number"] for pair in pairs] != list(range(1, len(pairs) + 1)):
        raise ValueError("pilot pair numbers must be unique and consecutive")
    identities: set[tuple[str, str]] = set()
    for pair in pairs:
        first, second = pair["first_id"], pair["second_id"]
        identity = tuple(sorted((first, second)))
        if first == second or identity in identities:
            raise ValueError("pilot pair IDs must be distinct and unique")
        identities.add(identity)
        if (
            pair["set_id"] != _CORPUS
            or first not in manifest["packet_ids"]
            or second not in manifest["packet_ids"]
            or origins[first] != pair["first_source_set_id"]
            or origins[second] != pair["second_source_set_id"]
            or pair_key(questions[first].text, questions[second].text) != pair["text_hash"]
        ):
            raise ValueError(f"pair {pair['number']}: source or question text has changed")
    review = (pilot / "review.md").read_text(encoding="utf-8")
    matches = list(_LABEL.finditer(review))
    if len(matches) != len(pairs):
        raise ValueError(f"expected {len(pairs)} label lines, found {len(matches)}")
    labels = [match.group(1).strip().lower() for match in matches]
    if any(label and label not in _ALLOWED for label in labels):
        raise ValueError("labels must be too_similar, fine_together, unsure, or blank")
    if _LABEL.sub("Label:", review) != render_review(pairs, {_CORPUS: questions}):
        raise ValueError("review content or pair ordering has changed")
    return {
        "pilot_manifest_sha256": _digest(manifest_bytes),
        "judgments": [
            {"number": pair["number"], "first_id": pair["first_id"],
             "second_id": pair["second_id"], "text_hash": pair["text_hash"],
             "label": label or "unreviewed"}
            for pair, label in zip(pairs, labels)
        ],
    }


def _validated_timing_review(
    source: Path, pilot: Path,
) -> tuple[dict[str, Any], bytes, ScoringPool, dict[str, ReviewQuestion], dict[str, str], dict[str, Any]]:
    manifest_bytes = (pilot / "manifest.json").read_bytes()
    manifest = json.loads(manifest_bytes)
    split_bytes, pool, questions, origins = _development_pool(source)
    if _digest(split_bytes) != manifest["split_sha256"]:
        raise ValueError("development split has changed")
    if _digest(_TEMPLATE.read_bytes()) != manifest["template_sha256"]:
        raise ValueError("packet template has changed")
    if manifest != _pilot_manifest(split_bytes, pool, questions, origins, manifest["seed"]):
        raise ValueError("pilot packet, sampling, or scorer no longer matches the manifest")
    result = _read_review(pilot, manifest, manifest_bytes, questions, origins)
    return manifest, split_bytes, pool, questions, origins, result


def _write_judgments(output: Path, result: dict[str, Any]) -> None:
    with output.open("x", encoding="utf-8") as file:
        json.dump(result, file, indent=2)
        file.write("\n")


def import_timing_pilot(source: Path, pilot: Path, output: Path) -> dict[str, Any]:
    if output.exists():
        raise FileExistsError(f"{output}: output file already exists")
    _, _, _, _, _, result = _validated_timing_review(source, pilot)
    _write_judgments(output, result)
    return result


def _follow_up_manifest(
    parent: dict[str, Any],
    parent_manifest_sha256: str,
    parent_judgments_sha256: str,
    split_bytes: bytes,
    pool: ScoringPool,
    questions: dict[str, ReviewQuestion],
    origins: dict[str, str],
) -> dict[str, Any]:
    rng = random.Random(parent["seed"])
    packet = _packet(pool, rng)
    packet_ids = [question.metadata.id for question in packet]
    if packet_ids != parent["packet_ids"]:
        raise ValueError("follow-up packet does not match the original packet")
    pairs = list(itertools.combinations(packet_ids, 2))
    rng.shuffle(pairs)
    baseline = build_workspace_scorer(pool)
    text_only = build_similarity(pool, SimilarityWeights(1, 0, 0))

    def identity(pair: tuple[str, str]) -> tuple[str, str]:
        first, second = pair
        return (first, second) if first <= second else (second, first)

    baseline_top = {identity(pair) for pair in sorted(pairs, key=lambda p: baseline.score(*p), reverse=True)[:20]}
    text_top = {identity(pair) for pair in sorted(pairs, key=lambda p: text_only.score(*p), reverse=True)[:20]}
    reviewed = {identity((pair["first_id"], pair["second_id"])) for pair in parent["pairs"]}
    remaining = [pair for pair in pairs if identity(pair) in (baseline_top | text_top) - reviewed]
    if not remaining:
        raise ValueError("the original review already covers both top-20 lists")
    rng.shuffle(remaining)
    entries = [
        {
            "number": index,
            "set_id": _CORPUS,
            "first_id": first,
            "second_id": second,
            "first_source_set_id": origins[first],
            "second_source_set_id": origins[second],
            "text_hash": pair_key(questions[first].text, questions[second].text),
            "baseline_top_20": identity((first, second)) in baseline_top,
            "text_only_top_20": identity((first, second)) in text_top,
        }
        for index, (first, second) in enumerate(remaining, start=1)
    ]
    return {
        "purpose": "development-only text-only ablation follow-up; not held-out evaluation",
        "seed": parent["seed"],
        "split_sha256": _digest(split_bytes),
        "template_sha256": _digest(_TEMPLATE.read_bytes()),
        "parent_manifest_sha256": parent_manifest_sha256,
        "parent_judgments_sha256": parent_judgments_sha256,
        "packet_ids": packet_ids,
        "pairs": entries,
    }


def _follow_up_context(
    source: Path, pilot: Path,
) -> tuple[dict[str, Any], dict[str, ReviewQuestion], dict[str, str]]:
    parent, split_bytes, pool, questions, origins, result = _validated_timing_review(source, pilot)
    judgment_bytes = (pilot / "judgments.json").read_bytes()
    if json.loads(judgment_bytes) != result:
        raise ValueError("saved timing judgments do not match the original review")
    if any(item["label"] == "unreviewed" for item in result["judgments"]):
        raise ValueError("finish the original review before creating a follow-up")
    manifest = _follow_up_manifest(
        parent, result["pilot_manifest_sha256"], _digest(judgment_bytes),
        split_bytes, pool, questions, origins,
    )
    return manifest, questions, origins


def create_follow_up(source: Path, pilot: Path, destination: Path) -> dict[str, Any]:
    if destination.exists():
        raise FileExistsError(f"{destination}: output directory already exists")
    manifest, questions, _ = _follow_up_context(source, pilot)
    review = render_review(manifest["pairs"], {_CORPUS: questions})
    destination.mkdir(parents=True, exist_ok=False)
    (destination / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    (destination / "review.md").write_text(review, encoding="utf-8")
    return manifest


def import_follow_up(source: Path, pilot: Path, follow_up: Path, output: Path) -> dict[str, Any]:
    if output.exists():
        raise FileExistsError(f"{output}: output file already exists")
    expected, questions, origins = _follow_up_context(source, pilot)
    manifest_bytes = (follow_up / "manifest.json").read_bytes()
    manifest = json.loads(manifest_bytes)
    if manifest != expected:
        raise ValueError("follow-up packet, sampling, or scorer no longer matches the manifest")
    result = _read_review(follow_up, manifest, manifest_bytes, questions, origins)
    _write_judgments(output, result)
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    create = commands.add_parser("create")
    create.add_argument("source", type=Path)
    create.add_argument("destination", type=Path)
    create.add_argument("--seed", type=int, required=True)
    record = commands.add_parser("import")
    record.add_argument("source", type=Path)
    record.add_argument("pilot", type=Path)
    record.add_argument("output", type=Path)
    follow_up = commands.add_parser("follow-up")
    follow_up.add_argument("source", type=Path)
    follow_up.add_argument("pilot", type=Path)
    follow_up.add_argument("destination", type=Path)
    record_follow_up = commands.add_parser("import-follow-up")
    record_follow_up.add_argument("source", type=Path)
    record_follow_up.add_argument("pilot", type=Path)
    record_follow_up.add_argument("follow_up", type=Path)
    record_follow_up.add_argument("output", type=Path)
    args = parser.parse_args()
    if args.command == "create":
        result = create_timing_pilot(args.source, args.destination, seed=args.seed)
        print(f"Created blind development review with {len(result['pairs'])} pairs.")
    elif args.command == "import":
        result = import_timing_pilot(args.source, args.pilot, args.output)
        counts = Counter(item["label"] for item in result["judgments"])
        print(f"Recorded development judgments: {dict(counts)}")
    elif args.command == "follow-up":
        result = create_follow_up(args.source, args.pilot, args.destination)
        print(f"Created blind development follow-up with {len(result['pairs'])} pairs.")
    else:
        result = import_follow_up(args.source, args.pilot, args.follow_up, args.output)
        counts = Counter(item["label"] for item in result["judgments"])
        print(f"Recorded follow-up judgments: {dict(counts)}")


if __name__ == "__main__":
    main()
