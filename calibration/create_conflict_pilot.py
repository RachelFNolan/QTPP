"""Create a blinded local pilot from prepared conflict-evaluation pools."""

from __future__ import annotations

import argparse
import hashlib
import itertools
import json
import random
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from calibration.review_pairs import _block
from qtpp import TfidfSimilarity
from qtpp.label_store import pair_key
from qtpp.similarity import primary_answer


@dataclass(frozen=True)
class ReviewQuestion:
    id: str
    kind: str
    category: str
    text: str
    display: str


def _text(value: Any, label: str) -> str:
    if not isinstance(value, str) or not value:
        raise ValueError(f"{label} must be a non-empty string")
    return value


def _sanitized(value: Any, fallback: str, label: str) -> str:
    if value is None or value == "":
        return fallback
    return _text(value, label)


def _optional_parts(value: Any, count: int, label: str) -> list[Any]:
    if value is None:
        return [None] * count
    if not isinstance(value, list) or len(value) != count:
        raise ValueError(f"{label} must have one entry per bonus part")
    return value


def review_question(kind: str, row: dict[str, Any]) -> ReviewQuestion:
    question_id = _text(row.get("_id"), "question ID")
    category = _text(row.get("category"), f"{question_id}: category")
    subcategory = _text(row.get("subcategory"), f"{question_id}: subcategory")
    alternate = row.get("alternate_subcategory")
    if alternate is not None and not isinstance(alternate, str):
        raise ValueError(f"{question_id}: alternate subcategory must be a string or null")
    header = f"[{kind}, {category} / {subcategory}"
    if alternate:
        header += f" / {alternate}"
    header += "]"
    if kind == "tossup":
        question = _text(row.get("question"), f"{question_id}: question")
        answer = _text(row.get("answer"), f"{question_id}: answer")
        question = _sanitized(row.get("question_sanitized"), question, question_id)
        answer = _sanitized(row.get("answer_sanitized"), answer, question_id)
        return ReviewQuestion(
            question_id, kind, category, f"{question} {primary_answer(answer)}",
            f"{header}\n{question}\nANSWER: {answer}",
        )
    if kind != "bonus":
        raise ValueError(f"unknown question type: {kind}")
    leadin = _text(row.get("leadin"), f"{question_id}: lead-in")
    leadin = _sanitized(row.get("leadin_sanitized"), leadin, question_id)
    parts, answers = row.get("parts"), row.get("answers")
    if not isinstance(parts, list) or not isinstance(answers, list) or not parts or len(parts) != len(answers):
        raise ValueError(f"{question_id}: bonus parts and answers must have equal nonzero lengths")
    clean_parts = _optional_parts(row.get("parts_sanitized"), len(parts), question_id)
    clean_answers = _optional_parts(row.get("answers_sanitized"), len(parts), question_id)
    searchable = [leadin]
    display = [header, leadin]
    for index, (part, answer) in enumerate(zip(parts, answers), start=1):
        part = _text(part, f"{question_id}: part {index}")
        answer = _text(answer, f"{question_id}: answer {index}")
        part = _sanitized(clean_parts[index - 1], part, question_id)
        answer = _sanitized(clean_answers[index - 1], answer, question_id)
        searchable.extend((part, primary_answer(answer)))
        display.extend((f"[{index}] {part}", f"ANSWER: {answer}"))
    return ReviewQuestion(question_id, kind, category, " ".join(searchable), "\n".join(display))


def render_review(pairs: list[dict[str, Any]], questions_by_set: dict[str, dict[str, ReviewQuestion]]) -> str:
    lines = [
        "# Blind conflict-pair pilot",
        "",
        "For each pair, would you want the questions separated if they appeared in the same packet?",
        "Write `too_similar`, `fine_together`, or `unsure` after `Label:`. Leave it blank if unreviewed.",
        "",
    ]
    for pair in pairs:
        questions = questions_by_set[pair["set_id"]]
        first, second = questions[pair["first_id"]], questions[pair["second_id"]]
        lines.extend([
            f"## Pair {pair['number']}",
            "",
            "**A**",
            "",
            _block(first.display),
            "",
            "**B**",
            "",
            _block(second.display),
            "",
            "Label:",
            "",
            "---",
            "",
        ])
    return "\n".join(lines)


def create_pilot(source: Path, destination: Path, *, seed: int, size: int = 100) -> dict[str, Any]:
    if size < 12:
        raise ValueError("pilot size must be at least 12")
    if destination.exists():
        raise FileExistsError(f"{destination}: output directory already exists")
    manifest_path = source / "manifest.json"
    manifest_bytes = manifest_path.read_bytes()
    preparation = json.loads(manifest_bytes)
    pools = {}
    seen_text: dict[str, str] = {}
    for entry in preparation["sets"]:
        filename = entry["raw_file"]
        pool = json.loads((source / filename).read_text(encoding="utf-8"))
        questions = [
            review_question(kind, row)
            for kind, field in (("tossup", "tossups"), ("bonus", "bonuses"))
            for row in pool[field]
        ]
        if not pool["tossups"] or not pool["bonuses"]:
            continue
        if len({question.id for question in questions}) != len(questions):
            raise ValueError(f"{filename}: duplicate question IDs")
        for question in questions:
            text = " ".join(question.text.casefold().split())
            digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
            previous = seen_text.setdefault(digest, entry["set_id"])
            if previous != entry["set_id"]:
                raise ValueError("exact duplicate question text crosses source sets")
        pools[entry["set_id"]] = (filename, questions)
    if len(pools) < 2:
        raise ValueError("at least two source sets with both question types are required")

    rng = random.Random(seed)
    set_ids = sorted(pools)
    rng.shuffle(set_ids)
    split = max(1, min(len(set_ids) - 1, len(set_ids) * 3 // 4))
    development, held_out = set_ids[:split], set_ids[split:]
    strata: dict[str, list[tuple[str, str, str, float]]] = {
        f"{category}/{kind}": []
        for category in ("same", "cross")
        for kind in ("tossup-tossup", "bonus-tossup", "bonus-bonus")
    }
    questions_by_set = {}
    for set_id in development:
        _, questions = pools[set_id]
        questions_by_set[set_id] = {q.id: q for q in questions}
        normalized = {q.id: " ".join(q.text.casefold().split()) for q in questions}
        scorer = TfidfSimilarity({q.id: q.text for q in questions})
        for first, second in itertools.combinations(questions, 2):
            category = "same" if first.category == second.category else "cross"
            kind = "-".join(sorted((first.kind, second.kind)))
            a, b = first.id, second.id
            if normalized[a] == normalized[b]:
                continue
            strata[f"{category}/{kind}"].append((set_id, a, b, scorer.score(a, b)))
    if any(not items for items in strata.values()):
        raise ValueError("development sets do not cover all category and question-type strata")

    chosen = []
    selected = set()
    random_candidates = {key: rng.sample(values, len(values)) for key, values in strata.items()}
    lexical_candidates = {
        key: sorted(values, key=lambda row: (row[3], row[0], row[1], row[2]))
        for key, values in strata.items()
    }
    keys = sorted(strata)
    for method, candidates, count in (
        ("random", random_candidates, size // 2),
        ("high-lexical", lexical_candidates, size - size // 2),
    ):
        for index in range(count):
            key = keys[index % len(keys)]
            while candidates[key]:
                row = candidates[key].pop()
                identity = row[:3]
                if identity not in selected:
                    selected.add(identity)
                    chosen.append((key, method, row))
                    break
            else:
                raise ValueError(f"not enough distinct pairs in stratum {key}")
    rng.shuffle(chosen)

    output: dict[str, Any] = {
        "seed": seed,
        "difficulty": preparation["difficulty"],
        "preparation_manifest_sha256": hashlib.sha256(manifest_bytes).hexdigest(),
        "development_sets": sorted(development),
        "held_out_sets": sorted(held_out),
        "pool_files": {
            set_id: {
                "file": pools[set_id][0],
                "sha256": hashlib.sha256((source / pools[set_id][0]).read_bytes()).hexdigest(),
            }
            for set_id in set_ids
        },
        "pairs": [],
    }
    for number, (stratum, method, (set_id, a, b, _)) in enumerate(chosen, start=1):
        first, second = questions_by_set[set_id][a], questions_by_set[set_id][b]
        output["pairs"].append({
            "number": number,
            "set_id": set_id,
            "first_id": a,
            "second_id": b,
            "text_hash": pair_key(first.text, second.text),
            "sampling_stratum": stratum,
            "sampling_method": method,
        })
    review = render_review(output["pairs"], questions_by_set)
    destination.mkdir(parents=True, exist_ok=False)
    (destination / "manifest.json").write_text(
        json.dumps(output, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    (destination / "review.md").write_text(review, encoding="utf-8")
    return output


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--seed", type=int, required=True)
    parser.add_argument("--size", type=int, default=100)
    args = parser.parse_args()
    result = create_pilot(args.source, args.destination, seed=args.seed, size=args.size)
    print(f"Prepared {len(result['pairs'])} blind pilot pairs in {args.destination}.")


if __name__ == "__main__":
    main()
