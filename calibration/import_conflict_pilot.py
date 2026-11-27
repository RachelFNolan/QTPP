"""Validate and record judgments from a local blind conflict-pair pilot."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
from pathlib import Path
from typing import Any

from calibration.create_conflict_pilot import render_review, review_question
from qtpp.label_store import pair_key

_LABEL = re.compile(r"(?m)^Label:[ \t]*([^\r\n]*)$")
_ALLOWED = {"too_similar", "fine_together", "unsure"}


def import_pilot(source: Path, pilot: Path, output: Path) -> dict[str, Any]:
    if output.exists():
        raise FileExistsError(f"{output}: output file already exists")
    manifest = json.loads((pilot / "manifest.json").read_text(encoding="utf-8"))
    preparation = (source / "manifest.json").read_bytes()
    if hashlib.sha256(preparation).hexdigest() != manifest["preparation_manifest_sha256"]:
        raise ValueError("source preparation manifest has changed")
    questions_by_set = {}
    for set_id, info in manifest["pool_files"].items():
        path = (source / info["file"]).resolve()
        if not path.is_relative_to(source.resolve()):
            raise ValueError("pool file must be inside the source directory")
        raw = path.read_bytes()
        if hashlib.sha256(raw).hexdigest() != info["sha256"]:
            raise ValueError(f"source pool has changed: {info['file']}")
        if set_id not in manifest["development_sets"]:
            continue
        pool = json.loads(raw)
        questions = [
            review_question(kind, row)
            for kind, field in (("tossup", "tossups"), ("bonus", "bonuses"))
            for row in pool[field]
        ]
        questions_by_set[set_id] = {q.id: q for q in questions}
    pairs = manifest["pairs"]
    if [pair["number"] for pair in pairs] != list(range(1, len(pairs) + 1)):
        raise ValueError("pilot pair numbers must be unique and consecutive")
    for pair in pairs:
        questions = questions_by_set[pair["set_id"]]
        first, second = questions[pair["first_id"]], questions[pair["second_id"]]
        if pair_key(first.text, second.text) != pair["text_hash"]:
            raise ValueError(f"pair {pair['number']}: question text no longer matches")

    review = (pilot / "review.md").read_text(encoding="utf-8")
    matches = list(_LABEL.finditer(review))
    if len(matches) != len(pairs):
        raise ValueError(f"expected {len(pairs)} label lines, found {len(matches)}")
    judgments = [match.group(1).strip().lower() for match in matches]
    if any(label and label not in _ALLOWED for label in judgments):
        raise ValueError("labels must be too_similar, fine_together, unsure, or blank")
    if _LABEL.sub("Label:", review) != render_review(pairs, questions_by_set):
        raise ValueError("review content or pair ordering has changed")

    result = {
        "pilot_manifest_sha256": hashlib.sha256((pilot / "manifest.json").read_bytes()).hexdigest(),
        "judgments": [
            {
                "number": pair["number"],
                "set_id": pair["set_id"],
                "first_id": pair["first_id"],
                "second_id": pair["second_id"],
                "text_hash": pair["text_hash"],
                "label": label or "unreviewed",
            }
            for pair, label in zip(pairs, judgments)
        ],
    }
    output.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("pilot", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    result = import_pilot(args.source, args.pilot, args.output)
    counts = {name: sum(item["label"] == name for item in result["judgments"])
              for name in (*sorted(_ALLOWED), "unreviewed")}
    print(f"Recorded pilot judgments: {counts}")


if __name__ == "__main__":
    main()
