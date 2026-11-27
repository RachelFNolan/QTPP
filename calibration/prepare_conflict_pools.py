"""Prepare local, same-difficulty source pools for conflict evaluation."""

from __future__ import annotations

import argparse
import hashlib
import json
from collections import Counter
from pathlib import Path
from typing import Any

from qtpp.pool_json_import import parse_question_pool_json


def _digest(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def prepare_pools(source_dir: Path, output_dir: Path, difficulty: int) -> dict[str, Any]:
    """Preserve raw per-set records and report which can be imported for scoring."""
    paths = sorted(source_dir.glob("*.json"))
    if not paths:
        raise ValueError(f"{source_dir}: no source JSON files found")
    if output_dir.exists():
        raise FileExistsError(f"{output_dir}: output directory already exists")

    records: dict[str, tuple[str, dict[str, Any]]] = {}
    provenance: dict[str, list[str]] = {}
    input_hashes = {}
    for path in paths:
        raw = path.read_bytes()
        input_hashes[path.name] = _digest(raw)
        data = json.loads(raw)
        if not isinstance(data, dict) or any(
            not isinstance(data.get(kind), list) for kind in ("tossups", "bonuses")
        ):
            raise ValueError(f"{path}: expected tossups and bonuses arrays")
        for kind in ("tossups", "bonuses"):
            for record in data[kind]:
                if not isinstance(record, dict):
                    raise ValueError(f"{path}: {kind} entries must be objects")
                source_set = record.get("set")
                if not isinstance(source_set, dict):
                    raise ValueError(f"{path}: question missing source set")
                year = source_set.get("year")
                question_id = record.get("_id")
                set_id = source_set.get("_id")
                if (
                    not isinstance(year, int) or isinstance(year, bool)
                    or not isinstance(question_id, str) or not question_id
                    or not isinstance(set_id, str) or not set_id
                ):
                    raise ValueError(f"{path}: invalid question ID or source set identity")
                if year >= 2025:
                    continue
                previous = records.get(question_id)
                if previous is not None and previous != (kind, record):
                    raise ValueError(f"{path}: conflicting records for question ID {question_id}")
                records[question_id] = (kind, record)
                provenance.setdefault(question_id, []).append(path.name)

    by_set: dict[str, list[tuple[str, dict[str, Any]]]] = {}
    for kind, record in records.values():
        by_set.setdefault(record["set"]["_id"], []).append((kind, record))

    selected = {}
    excluded = Counter()
    for set_id, rows in sorted(by_set.items()):
        values = [row.get("difficulty") for _, row in rows]
        if any(not isinstance(value, int) or isinstance(value, bool) for value in values):
            excluded["missing_or_invalid_difficulty"] += 1
            continue
        difficulties = set(values)
        if len(difficulties) != 1:
            excluded["mixed_difficulty"] += 1
            continue
        if difficulty not in difficulties:
            excluded["other_difficulty"] += 1
            continue
        set_data = rows[0][1]["set"]
        if any(row["set"] != set_data for _, row in rows):
            raise ValueError(f"source set {set_id}: inconsistent set metadata")
        selected[set_id] = (set_data, rows)

    if not selected:
        raise ValueError(f"no pre-2025 source sets match difficulty {difficulty}")
    output_dir.mkdir(parents=True, exist_ok=False)
    manifest: dict[str, Any] = {
        "difficulty": difficulty,
        "difficulty_assumption": "Questions within a tournament share its difficulty.",
        "inputs_sha256": input_hashes,
        "excluded_set_counts": dict(excluded),
        "sets": [],
    }
    for set_id, (set_data, rows) in selected.items():
        usable: dict[str, list[dict[str, Any]]] = {"tossups": [], "bonuses": []}
        rejected = []
        raw_pool: dict[str, Any] = {"set": set_data, "tossups": [], "bonuses": []}
        for kind, record in rows:
            raw_pool[kind].append(record)
            candidate = {"set": set_data, kind: [record]}
            try:
                parse_question_pool_json(json.dumps(candidate), "candidate.json")
            except ValueError as error:
                rejected.append({"id": record["_id"], "reason": str(error)})
            else:
                usable[kind].append(record)
        stem = _digest(set_id.encode("utf-8"))
        raw_path = output_dir / f"{stem}.raw.json"
        raw_path.write_text(json.dumps(raw_pool, ensure_ascii=False) + "\n", encoding="utf-8")
        pool_path = None
        if usable["tossups"] or usable["bonuses"]:
            pool = {"set": set_data, **usable}
            parse_question_pool_json(json.dumps(pool), "pool.json")
            pool_path = output_dir / f"{stem}.pool.json"
            pool_path.write_text(json.dumps(pool, ensure_ascii=False) + "\n", encoding="utf-8")
        manifest["sets"].append({
            "set_id": set_id,
            "set_name": set_data.get("name"),
            "year": set_data["year"],
            "raw_file": raw_path.name,
            "scoring_pool_file": pool_path.name if pool_path else None,
            "source_files": sorted(
                {name for _, row in rows for name in provenance[row["_id"]]}
            ),
            "question_sources": {row["_id"]: provenance[row["_id"]] for _, row in rows},
            "source_question_count": len(rows),
            "usable_question_count": sum(map(len, usable.values())),
            "rejected": rejected,
        })
    (output_dir / "manifest.json").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source_dir", type=Path)
    parser.add_argument("output_dir", type=Path)
    parser.add_argument("--difficulty", type=int, required=True)
    args = parser.parse_args()
    manifest = prepare_pools(args.source_dir, args.output_dir, args.difficulty)
    print(
        f"Prepared {len(manifest['sets'])} source sets; "
        f"{sum(item['usable_question_count'] for item in manifest['sets'])} questions "
        f"are importable. See {args.output_dir / 'manifest.json'} for exclusions."
    )


if __name__ == "__main__":
    main()
