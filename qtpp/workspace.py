from __future__ import annotations

import base64
import copy
import hashlib
import io
import json
import math
import random
import re
import tempfile
import threading
import zipfile
from dataclasses import asdict, dataclass, field, replace
from itertools import combinations
from pathlib import Path
from typing import Any, Mapping, Sequence

from . import cpsat_solver
from .build_spec import PacketBuildSpec
from .document import FieldSelection
from .editorial_review import alternate_subcategory_key, packet_reviews
from .docx_export import export_packet_docx
from .generation import GeneratedPackets, GenerationReport, generate_packets
from .json_export import packet_filename, packet_stem, packet_to_dict
from .model import (
    Bonus, BonusPart, Difficulty, Packet, QuestionMetadata, QuestionPlacement,
    QuestionSet, QuestionSetMetadata, Topic, Tossup,
)
from .pdf_export import export_packet_pdf
from .baseline_stats import (
    DEFAULT_SAMPLES,
    MAX_SAMPLES,
    BaselineStat,
    baseline_stats,
    normalize,
    random_term_scales,
    sample_random_layouts,
)
from .judged_scorer import (
    HARD_FLOOR,
    SOFT_FLOOR,
    JudgedPairScorer,
    Judgments,
    flagged_pairs_from_layouts,
    load_judgments,
)
from .weight_sweep import DEFAULT_FACTORS, sweep_weights, tune_weights
from .label_store import DEFAULT_LABELS, append_label, label_summary, load_labels, pair_key
from .review_marks import active_marks, append_mark, load_marks
from .review_tags import CATEGORIES, MODEL_NAME, ReviewTagger, vocabulary
from .scoring import PacketLayout, ScoreScales, SoftScore, SoftWeights, score_layouts
from .family_suggest import suggested_tags
from .similarity import SimilarityWeights, build_similarity, question_text
from .solving import InfeasibleError, PoolIndex, optimize_order, validate_layouts
from .template_json import load_template, template_from_dict, template_to_dict
from .time_place import detect_century, detect_era, detect_region
from .templates import BuildTemplate


def _hard_rule_suggestions(errors: Sequence[str]) -> list[str]:
    suggestions = []
    for error in errors:
        if "separation" in error.lower() or "window" in error.lower():
            suggestion = "Move one member of the repeated pair away from the other packet window, or relax the enabled separation rule."
        elif "quota" in error.lower() or "category" in error.lower():
            suggestion = "Move a question with the under- or over-filled category selector, or adjust the quota if the distribution should change."
        elif "packet" in error.lower() and ("too few" in error.lower() or "too many" in error.lower()):
            suggestion = "Move a tossup or bonus to restore the packet size bounds."
        elif "twice" in error.lower() or "unknown" in error.lower():
            suggestion = "Remove the duplicate or unknown question ID, then recalculate the placement."
        else:
            suggestion = "Review the affected packet and replace or move a question while preserving all hard rules."
        if suggestion not in suggestions:
            suggestions.append(suggestion)
    return suggestions


DEFAULT_TEMPLATES = Path(__file__).resolve().parent.parent / "templates"
DEFAULT_DEMO = (
    Path(__file__).resolve().parent.parent
    / "Test Questions"
    / "2025 ACF Winter Question Pool.csv"
)

SIMILARITY_OPTIONS: dict[str, SimilarityWeights] = {
    "balanced-tfidf": SimilarityWeights(),
    "text-only-tfidf": SimilarityWeights(text=1.0, subcategory=0.0, category=0.0),
    "topics-only": SimilarityWeights(text=0.0, subcategory=0.7, category=0.3),
}


DEFAULT_TOPIC_PENALTIES = {
    "family_penalty": 0.5,
    "theme_penalty": 0.25,
    "classify_missing": True,
}


def _topic_options(raw: Any) -> dict[str, Any]:
    """Alternate-subcategory penalties for similarity; absent keys use defaults."""
    if raw is None:
        raw = {}
    if not isinstance(raw, Mapping):
        raise TypeError("topic_penalties must be an object.")
    unknown = sorted(set(raw) - DEFAULT_TOPIC_PENALTIES.keys())
    if unknown:
        raise ValueError(f"Unknown topic penalty options: {', '.join(unknown)}")
    options = {**DEFAULT_TOPIC_PENALTIES, **raw}
    for key in ("family_penalty", "theme_penalty"):
        value = options[key]
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not 0 <= value <= 1:
            raise ValueError(f"{key} must be a number between 0 and 1.")
        options[key] = float(value)
    options["classify_missing"] = bool(options["classify_missing"])
    return options


class WorkspaceError(ValueError):
    """A user-correctable workspace request error."""


@dataclass(slots=True)
class _Run:
    generated: GeneratedPackets
    spec: PacketBuildSpec
    scorer: Any
    weights: SoftWeights
    similarity_id: str
    base_scorer: Any = None
    cross_scores: dict[str, dict[str, float]] = field(default_factory=dict)
    normalized: dict[str, Any] = field(default_factory=dict)
    judgments: Judgments = field(default_factory=Judgments)
    scales: ScoreScales = field(default_factory=ScoreScales)


class Workspace:
    """In-memory state and engine orchestration for one local browser session."""

    def __init__(
        self,
        templates_dir: str | Path = DEFAULT_TEMPLATES,
        demo_csv: str | Path = DEFAULT_DEMO,
        labels_path: str | Path = DEFAULT_LABELS,
        marks_path: str | Path | None = None,
    ) -> None:
        self._labels_path = Path(labels_path)
        self._marks_path = (
            Path(marks_path) if marks_path else self._labels_path.with_name("review_marks.jsonl")
        )
        self.templates_dir = Path(templates_dir)
        self.demo_csv = Path(demo_csv)
        self._lock = threading.RLock()
        self._pool: QuestionSet | None = None
        self._template: BuildTemplate | None = None
        self._runs: list[_Run] = []
        self._baseline: dict[str, dict[str, float]] = {}
        self._last_request: dict[str, Any] | None = None
        self._judgment_info: dict[str, Any] | None = None
        self._selected_run = 0
        self._draft: QuestionSet | None = None
        self._review_errors: tuple[str, ...] = ()
        self._portable_marks: dict[str, dict[str, Any]] = {}
        self._review_tagger = ReviewTagger()
        self._review_tags_cache: dict[str, Any] | None = None

    def options(self) -> dict[str, Any]:
        return {
            "solvers": [
                {"id": "baseline", "label": "Python baseline", "available": True},
                {
                    "id": "cpsat",
                    "label": "OR-Tools CP-SAT",
                    "available": cpsat_solver.cp_model is not None,
                    "install": "pip install -r requirements-dev.txt",
                },
            ],
            "similarities": [
                {"id": key, "label": label}
                for key, label in (
                    ("balanced-tfidf", "Balanced TF-IDF + topic labels"),
                    ("text-only-tfidf", "Text-only TF-IDF"),
                    ("topics-only", "Topic labels only"),
                )
            ],
        }

    def templates(self) -> list[dict[str, Any]]:
        result = []
        for path in sorted(self.templates_dir.glob("*.json")):
            template = load_template(path)
            result.append(
                {
                    "id": path.name,
                    "name": template.name,
                    "template": template_to_dict(template),
                }
            )
        return result

    def import_demo(self) -> dict[str, Any]:
        if not self.demo_csv.is_file():
            raise WorkspaceError(f"Demo CSV does not exist: {self.demo_csv}")
        pool = self._load_csv_path(self.demo_csv)
        return self._set_pool(pool)

    @staticmethod
    def inspect_import(content: str, filename: str, kind: str) -> dict[str, Any]:
        from .field_mapping import inspect_csv, inspect_json

        if not isinstance(content, str) or not content.strip():
            raise WorkspaceError("Choose a non-empty file.")
        if not isinstance(filename, str) or not filename:
            filename = "question-pool"
        try:
            return inspect_json(content, filename) if kind == "json" else inspect_csv(content, filename)
        except ValueError as error:
            raise WorkspaceError(str(error)) from error

    def import_csv(
        self, content: str, filename: str = "question-pool.csv", mapping: Any = None
    ) -> dict[str, Any]:
        if not isinstance(content, str) or not content.strip():
            raise WorkspaceError("Choose a non-empty CSV file.")
        if not isinstance(filename, str) or not filename:
            filename = "question-pool.csv"
        if mapping is not None:
            from .field_mapping import mapped_csv_text

            try:
                content = mapped_csv_text(content, mapping, filename)
            except ValueError as error:
                raise WorkspaceError(str(error)) from error
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8-sig", suffix=".csv", delete=False
        ) as temporary:
            temporary.write(content)
            temporary_path = Path(temporary.name)
        try:
            pool = self._load_csv_path(temporary_path)
        except (OSError, ValueError) as error:
            raise WorkspaceError(f"{filename}: {error}") from error
        finally:
            temporary_path.unlink(missing_ok=True)
        return self._set_pool(pool)

    def import_json(
        self, content: str, filename: str = "question-pool.json", mapping: Any = None
    ) -> dict[str, Any]:
        from .field_mapping import mapped_pool_json
        from .pool_json_import import parse_question_pool_json

        if not isinstance(content, str) or not content.strip():
            raise WorkspaceError("Choose a non-empty JSON file.")
        if not isinstance(filename, str) or not filename:
            filename = "question-pool.json"
        try:
            if mapping is not None:
                content = mapped_pool_json(content, mapping, filename)
            pool = parse_question_pool_json(content, filename)
        except (OSError, ValueError) as error:
            raise WorkspaceError(str(error)) from error
        return self._set_pool(pool)

    @staticmethod
    def _load_csv_path(path: Path) -> QuestionSet:
        from .csv_import import load_question_pool_csv

        try:
            return load_question_pool_csv(path)
        except (OSError, ValueError) as error:
            raise WorkspaceError(str(error)) from error

    @staticmethod
    def _pool_authors(pool: QuestionSet) -> dict[str, str]:
        return {
            question.metadata.id: question.metadata.author
            for question in (*pool.tossups, *pool.bonuses)
            if question.metadata.author
        }

    def _set_pool(self, pool: QuestionSet) -> dict[str, Any]:
        with self._lock:
            self._pool = pool
            self._review_tags_cache = None
            self._template = None
            self._runs = []
            self._baseline = {}
            self._last_request = None
            self._judgment_info = None
            self._selected_run = 0
            self._draft = None
            self._review_errors = ()
            self._portable_marks = {}
            return self.pool_summary()

    @staticmethod
    def _review_tag_snapshot(pool: QuestionSet) -> tuple[str, list[tuple[str, str]]]:
        records = sorted(
            (
                question.metadata.id,
                question.metadata.topic.category,
                question_text(question)
                if question.metadata.topic.category.strip().casefold() in CATEGORIES else None,
            )
            for question in (*pool.tossups, *pool.bonuses)
        )
        encoded = json.dumps(records, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        key = hashlib.sha256(encoded).hexdigest()
        return key, [(identity, text) for identity, _, text in records if text is not None]

    def review_tags(self) -> dict[str, Any]:
        with self._lock:
            pool_key, inputs = self._review_tag_snapshot(self._require_pool())
            if self._review_tags_cache and self._review_tags_cache["pool_key"] == pool_key:
                return copy.deepcopy(self._review_tags_cache)

        result: dict[str, Any] = {
            "pool_key": pool_key,
            "vocabulary": vocabulary(),
            "status": "unavailable",
            "error": None,
            "questions": {},
        }
        try:
            tags = self._review_tagger.suggest([text for _, text in inputs]) if inputs else []
            if len(tags) != len(inputs):
                raise ValueError("encoder returned an unexpected number of results")
        except ImportError:
            result["error"] = (
                "Review tags require numpy and sentence-transformers. Install them with "
                "pip install -r requirements-tags.txt, and provision the local model "
                f"{MODEL_NAME} before retrying."
            )
        except (OSError, RuntimeError, ValueError, TypeError) as error:
            result["error"] = (
                f"Review tag model could not load or run ({type(error).__name__}). "
                f"Provision a complete local copy of {MODEL_NAME}, check the optional "
                "dependencies, and retry; automatic downloads are disabled."
            )
        else:
            result["questions"] = {
                identity: {
                    kind: [item["tag"] for item in value[kind]]
                    for kind in ("eras", "regions")
                }
                for (identity, _), value in zip(inputs, tags)
            }
            result["status"] = "ready"
        if result["status"] == "ready":
            with self._lock:
                if self._pool is not None and self._review_tag_snapshot(self._pool)[0] == pool_key:
                    self._review_tags_cache = copy.deepcopy(result)
        return result

    def pool_summary(self) -> dict[str, Any]:
        with self._lock:
            pool = self._require_pool()
            categories: dict[str, set[str]] = {}
            alternate_subcategories: dict[str, set[str]] = {}
            counts: dict[str, dict[str, int]] = {}
            for kind, questions in (("tossups", pool.tossups), ("bonuses", pool.bonuses)):
                for question in questions:
                    topic = question.metadata.topic
                    categories.setdefault(topic.category, set()).add(topic.subcategory)
                    alternate = (topic.alternate_subcategory or "").strip()
                    if alternate:
                        alternate_subcategories.setdefault(topic.category, set()).add(alternate)
                    entry = counts.setdefault(topic.category, {"tossups": 0, "bonuses": 0})
                    entry[kind] += 1
            return {
                "metadata": {
                    "id": pool.metadata.id,
                    "name": pool.metadata.name,
                    "year": pool.metadata.year,
                    "standard": pool.metadata.standard,
                },
                "tossup_count": len(pool.tossups),
                "bonus_count": len(pool.bonuses),
                "author_count": len(self._pool_authors(pool)),
                "categories": {
                    category: sorted(subcategories)
                    for category, subcategories in sorted(categories.items())
                },
                "alternate_subcategory_counts": {
                    category: len(alternate_subcategories.get(category, set()))
                    for category in sorted(categories)
                },
                "category_counts": {category: counts[category] for category in sorted(counts)},
            }

    def feasibility(self, template_data: Any, packet_count: Any) -> dict[str, Any]:
        from dataclasses import replace

        from .build_spec import CountSelector
        from .feasibility import check_pool_feasibility, max_feasible_packets, pool_counts

        with self._lock:
            pool = self._require_pool()
            try:
                if not isinstance(template_data, dict):
                    raise ValueError("Select or create a valid packet template.")
                template = template_from_dict(template_data)
                count = _positive_integer(packet_count, "packet_count")
                spec = template.create_spec(count)
            except (KeyError, TypeError, ValueError) as error:
                raise WorkspaceError(str(error)) from error
            counts = pool_counts(pool)
            rows = []
            for question_type, capacity in (
                ("tossup", spec.tossup_capacity),
                ("bonus", spec.bonus_capacity),
            ):
                have = sum(c for key, c in counts.items() if key.question_type == question_type)
                rows.append(
                    {"label": f"All {question_type}s", "needed": capacity * count, "available": have}
                )
            for quota in spec.quotas:
                selector: CountSelector = quota.selector
                have = sum(c for key, c in counts.items() if selector.matches(key))
                rows.append(
                    {
                        "label": " / ".join(
                            part
                            for part in (selector.question_type, selector.category, selector.subcategory)
                            if part
                        ),
                        "needed": quota.minimum * count,
                        "available": have,
                    }
                )
            for row in rows:
                row["ok"] = row["available"] >= row["needed"]
            errors = check_pool_feasibility(pool, spec)
            max_packets = max_feasible_packets(pool, replace(spec, packet_count=1))
            return {
                "feasible": not errors,
                "errors": list(errors),
                "max_packets": max_packets,
                "requirements": rows,
            }

    def suggest_template(self, request: Mapping[str, Any]) -> dict[str, Any]:
        from .template_wizard import suggest_template

        with self._lock:
            pool = self._require_pool()
            try:
                template = suggest_template(
                    pool,
                    name=str(request.get("name") or "Suggested template"),
                    packet_count=_positive_integer(request.get("packet_count"), "packet_count"),
                    tossup_capacity=_integer(request.get("tossup_capacity"), "tossup_capacity"),
                    bonus_capacity=_integer(request.get("bonus_capacity"), "bonus_capacity"),
                    tolerance=_integer(request.get("tolerance", 1), "tolerance"),
                )
            except (TypeError, ValueError) as error:
                raise WorkspaceError(str(error)) from error
            return {"template": template_to_dict(template)}

    def generate(self, request: Mapping[str, Any]) -> dict[str, Any]:
        with self._lock:
            return self._generate(request)

    def rerun(self, request: Mapping[str, Any]) -> dict[str, Any]:
        """Rebuild with the last settings, applying saved similarity judgments."""
        with self._lock:
            if self._last_request is None or not self._runs or self._draft is None:
                raise WorkspaceError("Generate packets before re-running with judgments.")
            pool = self._require_pool()
            selected_before = self._selected_run
            layouts_before = _layouts_from_question_set(self._draft)
            judgments = load_judgments(self._labels_path, _questions_by_id(pool))
            separate = bool(request.get("separate_flagged", False))
            self._generate(
                {
                    **self._last_request,
                    "use_judgments": True,
                    "separate_flagged": separate,
                    "preferred_pairs": request.get(
                        "preferred_pairs", self._last_request.get("preferred_pairs", [])
                    ),
                    "hard_pairs": request.get(
                        "hard_pairs", self._last_request.get("hard_pairs", [])
                    ),
                }
            )
            payload = self._select_run(min(selected_before, len(self._runs) - 1))
            payload["rerun"] = {
                "similar_labels": len(judgments.similar),
                "different_labels": len(judgments.different),
                "flagged_before": flagged_pairs_from_layouts(judgments, layouts_before),
                "flagged_after": flagged_pairs_from_layouts(
                    judgments, _layouts_from_question_set(self._draft)
                ),
                "separate": separate,
            }
            return payload

    def _generate(self, request: Mapping[str, Any]) -> dict[str, Any]:
        pool = self._require_pool()
        template_data = request.get("template")
        if not isinstance(template_data, dict):
            raise WorkspaceError("Select or create a valid packet template.")
        try:
            template = template_from_dict(template_data)
            packet_count = _positive_integer(request.get("packet_count"), "packet_count")
            spec = template.create_spec(packet_count)
            solver_ids = _string_list(request.get("solvers"), "solvers")
            similarity_ids = _string_list(request.get("similarities"), "similarities")
            seed = _integer(request.get("seed", 0), "seed")
            baseline_samples = _integer(
                request.get("baseline_samples", DEFAULT_SAMPLES), "baseline_samples"
            )
            if not 1 <= baseline_samples <= MAX_SAMPLES:
                raise ValueError(
                    f"baseline_samples must be between 1 and {MAX_SAMPLES}."
                )
        except (KeyError, TypeError, ValueError) as error:
            raise WorkspaceError(str(error)) from error
        if not solver_ids or not similarity_ids:
            raise WorkspaceError("Select at least one solver and one similarity scorer.")
        unknown_solvers = sorted(set(solver_ids) - {"baseline", "cpsat"})
        unknown_similarities = sorted(set(similarity_ids) - SIMILARITY_OPTIONS.keys())
        if unknown_solvers or unknown_similarities:
            raise WorkspaceError(
                f"Unknown options: {', '.join((*unknown_solvers, *unknown_similarities))}"
            )
        if "cpsat" in solver_ids and cpsat_solver.cp_model is None:
            raise WorkspaceError(
                "CP-SAT is unavailable; install the optional dependencies with "
                "`pip install -r requirements-dev.txt`."
            )
        try:
            weights = _soft_weights(request.get("soft_weights"))
            topic_options = _topic_options(request.get("topic_penalties"))
        except (TypeError, ValueError) as error:
            raise WorkspaceError(str(error)) from error
        if topic_options.pop("classify_missing"):
            topic_options["suggested_families"] = suggested_tags(pool)
        runs: list[_Run] = []
        use_judgments = bool(request.get("use_judgments", False))
        separate = use_judgments and bool(request.get("separate_flagged", False))
        judgments = (
            load_judgments(self._labels_path, _questions_by_id(pool))
            if use_judgments
            else Judgments()
        )
        preferred_raw = request.get("preferred_pairs", [])
        if not isinstance(preferred_raw, list):
            raise WorkspaceError("preferred_pairs must be an array.")
        known = _questions_by_id(pool)
        preferred: set[tuple[str, str]] = set()
        for pair in preferred_raw:
            if (
                not isinstance(pair, list) or len(pair) != 2
                or not all(isinstance(item, str) and item in known for item in pair)
                or pair[0] == pair[1]
            ):
                raise WorkspaceError("Each preferred pair must contain two different pool questions.")
            preferred.add(tuple(sorted(pair)))
        hard_raw = request.get("hard_pairs", [])
        if not isinstance(hard_raw, list):
            raise WorkspaceError("hard_pairs must be an array.")
        hard: set[tuple[str, str]] = set()
        for pair in hard_raw:
            if (
                not isinstance(pair, list) or len(pair) != 2
                or not all(isinstance(item, str) and item in known for item in pair)
                or pair[0] == pair[1]
            ):
                raise WorkspaceError("Each hard pair must contain two different pool questions.")
            hard.add(tuple(sorted(pair)))
        approved = Judgments(frozenset(preferred))
        combined = Judgments(
            judgments.similar | approved.similar,
            judgments.different - approved.similar,
            judgments.borderline,
        )
        base_scorers = {
            similarity_id: build_similarity(
                pool, SIMILARITY_OPTIONS[similarity_id], **topic_options
            )
            for similarity_id in dict.fromkeys(similarity_ids)
        }
        # Scores and baselines always use the soft floor so penalties stay comparable;
        # separation only changes what the solvers optimize.
        scorers = {
            key: JudgedPairScorer(scorer, combined, SOFT_FLOOR)
            for key, scorer in base_scorers.items()
        }
        solving_scorers = (
            {
                key: JudgedPairScorer(
                    JudgedPairScorer(scorer, judgments, HARD_FLOOR), approved, SOFT_FLOOR
                )
                for key, scorer in base_scorers.items()
            }
            if separate
            else scorers
        )
        try:
            baseline_layouts = sample_random_layouts(
                pool, spec, baseline_samples, seed
            )
            scales = random_term_scales(
                pool, baseline_layouts, scorers, weights.window
            )
        except (InfeasibleError, ValueError) as error:
            raise WorkspaceError(f"Random baseline failed: {error}") from error
        for solver_id in solver_ids:
            for similarity_id in similarity_ids:
                pair_scorer = scorers[similarity_id]
                options: dict[str, Any] = {}
                if preferred:
                    options["preferred_pairs"] = sorted(preferred)
                separation_pairs = sorted(hard | (judgments.similar if separate else set()))
                if separation_pairs:
                    options["separate"] = separation_pairs
                try:
                    generated = generate_packets(
                        pool,
                        spec,
                        solving_scorers[similarity_id],
                        weights,
                        solver=solver_id,
                        seed=seed,
                        scales=scales[similarity_id],
                        **options,
                    )
                except (InfeasibleError, RuntimeError, ValueError) as error:
                    raise WorkspaceError(f"{solver_id} / {similarity_id}: {error}") from error
                runs.append(
                    _Run(
                        generated,
                        spec,
                        pair_scorer,
                        weights,
                        similarity_id,
                        base_scorers[similarity_id],
                        judgments=combined,
                        scales=scales[similarity_id],
                    )
                )
        category_of = PoolIndex.from_pool(pool).category_of
        for run in runs:
            layouts = _layouts_from_question_set(run.generated.question_set)
            # Re-score every layout with every selected scorer so runs can be
            # compared on one common yardstick.
            run.cross_scores = {
                similarity_id: _score_dict(
                    score_layouts(
                        layouts,
                        category_of,
                        scorer,
                        weights,
                        scales[similarity_id],
                    )
                )
                for similarity_id, scorer in scorers.items()
            }
        try:
            stats = baseline_stats(
                pool,
                baseline_layouts,
                scorers,
                weights,
                scales,
            )
        except (InfeasibleError, ValueError) as error:
            raise WorkspaceError(f"Random baseline failed: {error}") from error
        for run in runs:
            run.normalized = normalize(
                {key: value["total"] for key, value in run.cross_scores.items()}, stats
            )
        self._baseline = {
            key: {
                "mean": stat.mean,
                "stdev": stat.stdev,
                "samples": stat.samples,
                "term_scales": asdict(scales[key]),
            }
            for key, stat in stats.items()
        }
        self._last_request = dict(request)
        self._judgment_info = {
            "use_judgments": use_judgments,
            "separate": separate,
            "similar": len(judgments.similar),
            "different": len(judgments.different),
            "approved_preferences": len(preferred),
            "hard_pairs": len(hard),
        }
        self._template = template
        self._runs = runs
        self._selected_run = 0
        self._draft = runs[0].generated.question_set
        self._review_errors = ()
        return self._workspace_payload()

    def weight_sweep(self, request: Mapping[str, Any]) -> dict[str, Any]:
        """Show how sensitive the selected build is to each soft-score weight."""
        with self._lock:
            pool = self._require_pool()
            run = self._require_run()
            try:
                weights = (
                    _soft_weights(request["soft_weights"])
                    if request.get("soft_weights") is not None
                    else run.weights
                )
                factors = request.get("factors", DEFAULT_FACTORS)
                if not isinstance(factors, (list, tuple)) or any(
                    isinstance(item, bool) or not isinstance(item, (int, float)) for item in factors
                ):
                    raise ValueError("factors must be a list of numbers.")
                result = sweep_weights(
                    pool,
                    run.spec,
                    run.scorer,
                    weights,
                    seed=run.generated.report.seed,
                    factors=factors,
                    scales=run.scales,
                )
            except InfeasibleError as error:
                raise WorkspaceError(str(error)) from error
            except (TypeError, ValueError) as error:
                raise WorkspaceError(str(error)) from error
            result["similarity"] = _similarity_name(run.similarity_id)
            return result

    def tune_weights(self, request: Mapping[str, Any]) -> dict[str, Any]:
        """Search soft-score weights using the best build for each selected scorer."""
        with self._lock:
            pool = self._require_pool()
            selected = self._require_run()
            try:
                weights = (
                    _soft_weights(request["soft_weights"])
                    if request.get("soft_weights") is not None
                    else selected.weights
                )
                seeds = _integer(request.get("seeds", 2), "seeds")
                holdout = _integer(request.get("holdout", 3), "holdout")
                time_limit = request.get("time_limit", 120)
                if isinstance(time_limit, bool) or not isinstance(time_limit, (int, float)):
                    raise ValueError("time_limit must be a number of seconds.")
                best_runs: dict[str, tuple[float, _Run]] = {}
                for run in self._runs:
                    improvement = run.normalized["improvement"][run.similarity_id]
                    known = best_runs.get(run.similarity_id)
                    if known is None or improvement > known[0]:
                        best_runs[run.similarity_id] = (improvement, run)
                result = tune_weights(
                    pool,
                    selected.spec,
                    {key: run.scorer for key, (_, run) in best_runs.items()},
                    weights,
                    seed=selected.generated.report.seed,
                    seeds=seeds,
                    holdout=holdout,
                    time_limit=float(time_limit),
                    scales={
                        key: run.scales
                        for key, (_, run) in best_runs.items()
                    },
                )
            except (InfeasibleError, TypeError, ValueError) as error:
                raise WorkspaceError(str(error)) from error
            result["scorers"] = [
                {
                    "similarity_id": key,
                    "name": _similarity_name(key),
                    "starting_solver": run.generated.report.solver,
                    "improvement": improvement,
                }
                for key, (improvement, run) in best_runs.items()
            ]
            return result

    def select_run(self, index: int) -> dict[str, Any]:
        with self._lock:
            return self._select_run(index)

    def _select_run(self, index: int) -> dict[str, Any]:
        if not isinstance(index, int) or isinstance(index, bool):
            raise WorkspaceError("run_index must be an integer.")
        if index < 0 or index >= len(self._runs):
            raise WorkspaceError("Selected comparison result no longer exists.")
        self._selected_run = index
        self._draft = self._runs[index].generated.question_set
        self._review_errors = ()
        layouts = _layouts_from_question_set(self._draft)
        self._rescore_selected_layout(layouts)
        return self._workspace_payload()

    def _rescore_selected_layout(
        self,
        layouts: Sequence[PacketLayout],
        leftover_ids: Sequence[str] | None = None,
    ) -> None:
        pool = self._require_pool()
        run = self._require_run()
        category_of = PoolIndex.from_pool(pool).category_of
        scorers: dict[str, Any] = {}
        scales: dict[str, ScoreScales] = {}
        for item in self._runs:
            if item.similarity_id not in scorers:
                scorers[item.similarity_id] = item.scorer
                scales[item.similarity_id] = item.scales
        cross_scores = {
            similarity_id: _score_dict(
                score_layouts(
                    layouts,
                    category_of,
                    scorer,
                    run.weights,
                    scales[similarity_id],
                )
            )
            for similarity_id, scorer in scorers.items()
        }
        baseline_stats = {
            similarity_id: BaselineStat(
                mean=stats["mean"],
                stdev=stats["stdev"],
                samples=stats["samples"],
            )
            for similarity_id, stats in self._baseline.items()
        }
        run.cross_scores = cross_scores
        run.normalized = normalize(
            {
                similarity_id: scores["total"]
                for similarity_id, scores in cross_scores.items()
            },
            baseline_stats,
        )
        selected_score = score_layouts(
            layouts, category_of, run.scorer, run.weights, run.scales
        )
        run.generated = replace(
            run.generated,
            report=replace(
                run.generated.report,
                score=selected_score,
                leftover_ids=(
                    tuple(leftover_ids)
                    if leftover_ids is not None
                    else run.generated.report.leftover_ids
                ),
            ),
        )

    def _review_layouts(self, layouts_data: Any) -> list[PacketLayout]:
        run = self._require_run()
        if not isinstance(layouts_data, list) or len(layouts_data) != run.spec.packet_count:
            raise WorkspaceError(f"Provide exactly {run.spec.packet_count} packet layouts.")
        layouts: list[PacketLayout] = []
        for number, layout in enumerate(layouts_data, start=1):
            if not isinstance(layout, dict):
                raise WorkspaceError(f"Packet {number} layout must be an object.")
            try:
                tossups = _string_list(layout.get("tossups"), f"packet {number} tossups")
                bonuses = _string_list(layout.get("bonuses"), f"packet {number} bonuses")
            except ValueError as error:
                raise WorkspaceError(str(error)) from error
            layouts.append(PacketLayout(tuple(tossups), tuple(bonuses)))
        errors, _ = validate_layouts(PoolIndex.from_pool(self._require_pool()), run.spec, layouts)
        structural_errors = tuple(
            error for error in errors
            if "unknown or mistyped" in error or "assigned twice" in error
        )
        if structural_errors:
            raise WorkspaceError(
                "Placements must reference known questions exactly once: "
                + "; ".join(structural_errors)
            )
        return layouts

    def regenerate_packet(self, request: Mapping[str, Any]) -> dict[str, Any]:
        """Reorder one packet's current questions and recalculate the draft."""
        with self._lock:
            run = self._require_run()
            layouts = self._review_layouts(request.get("packets"))
            packet = request.get("packet_index")
            if isinstance(packet, bool) or not isinstance(packet, int) or not 0 <= packet < len(layouts):
                raise WorkspaceError("Choose a valid packet to regenerate.")
            index = PoolIndex.from_pool(self._require_pool())
            layouts[packet] = optimize_order(
                layouts[packet], index.category_of, run.scorer, run.weights,
                random.Random(run.generated.report.seed),
                separation=run.spec.separation, selector_of=index.selector_of,
                scales=run.scales,
            )
            return self.review([
                {"tossups": list(layout.tossups), "bonuses": list(layout.bonuses)}
                for layout in layouts
            ])

    def review(self, layouts_data: Any) -> dict[str, Any]:
        with self._lock:
            pool = self._require_pool()
            run = self._require_run()
            layouts = self._review_layouts(layouts_data)
            errors, leftovers = validate_layouts(PoolIndex.from_pool(pool), run.spec, layouts)
            if self._draft is None:
                raise WorkspaceError("There is no draft to edit.")
            packets = []
            for packet_number, layout in enumerate(layouts, start=1):
                previous = self._draft.packets[packet_number - 1]
                packets.append(
                    Packet(
                        id=previous.id,
                        name=previous.name,
                        number=previous.number,
                        tossups=tuple(
                            QuestionPlacement(question_id, position)
                            for position, question_id in enumerate(layout.tossups, start=1)
                        ),
                        bonuses=tuple(
                            QuestionPlacement(question_id, position)
                            for position, question_id in enumerate(layout.bonuses, start=1)
                        ),
                    )
                )
            from dataclasses import replace

            self._draft = replace(self._draft, packets=tuple(packets))
            self._review_errors = errors
            self._rescore_selected_layout(layouts, leftovers)
            return self._workspace_payload(leftovers=leftovers)

    def suggest_swaps(self, request: Mapping[str, Any]) -> dict[str, Any]:
        """Preview valid swaps for a pair without changing the draft."""
        with self._lock:
            pool = self._require_pool()
            run = self._require_run()
            if self._draft is None:
                raise WorkspaceError("Generate a draft before requesting a suggestion.")
            layouts = _layouts_from_question_set(self._draft)
            index = PoolIndex.from_pool(pool)
            errors, _ = validate_layouts(index, run.spec, layouts)
            if errors:
                raise WorkspaceError("Fix hard-rule violations before requesting swaps.")
            first, second = request.get("first_id"), request.get("second_id")
            packet = next(
                (n for n, layout in enumerate(layouts) if first in (*layout.tossups, *layout.bonuses)
                 and second in (*layout.tossups, *layout.bonuses)), None,
            )
            if packet is None or first == second:
                raise WorkspaceError("Choose two different questions in the same packet.")
            preferred_raw = request.get("preferred_pairs", [])
            if not isinstance(preferred_raw, list):
                raise WorkspaceError("preferred_pairs must be an array.")
            preferred: set[tuple[str, str]] = set()
            for pair in preferred_raw:
                if (not isinstance(pair, list) or len(pair) != 2
                    or not all(isinstance(item, str) and item in index.selector_of for item in pair)
                    or pair[0] == pair[1]):
                    raise WorkspaceError("Each preferred pair must contain two different pool questions.")
                preferred.add(tuple(sorted(pair)))
            hard_raw = request.get("hard_pairs", [])
            if not isinstance(hard_raw, list):
                raise WorkspaceError("hard_pairs must be an array.")
            hard: set[tuple[str, str]] = set()
            for pair in hard_raw:
                if (not isinstance(pair, list) or len(pair) != 2
                    or not all(isinstance(item, str) and item in index.selector_of for item in pair)
                    or pair[0] == pair[1]):
                    raise WorkspaceError("Each hard pair must contain two different pool questions.")
                hard.add(tuple(sorted(pair)))
            scorer = JudgedPairScorer(run.scorer, Judgments(frozenset(preferred)))
            def preference_count(items: Sequence[PacketLayout]) -> int:
                return Judgments(frozenset(preferred)).flagged_together(
                    [set((*item.tossups, *item.bonuses)) for item in items]
                )
            before = score_layouts(
                layouts, index.category_of, scorer, run.weights, run.scales
            ).total + preference_count(layouts)
            limit = request.get("limit", 3)
            if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 20:
                raise WorkspaceError("limit must be a whole number from 1 to 20.")
            kind = request.get("kind")
            questions = _questions_by_id(pool)
            alternate = alternate_subcategory_key(questions[first].metadata.topic) if kind == "alternate" else None
            if alternate != alternate_subcategory_key(questions[second].metadata.topic):
                alternate = None
            candidates = []
            seen = set()
            for moving in (first, second):
                selector = index.selector_of[moving]
                sequence_name = "tossups" if selector.question_type == "tossup" else "bonuses"
                for destination, layout in enumerate(layouts):
                    if destination == packet and kind not in ("arrangement", "pairing"):
                        continue
                    for replacement in getattr(layout, sequence_name):
                        if replacement in (first, second):
                            continue
                        if destination != packet and index.selector_of[replacement] != selector:
                            continue
                        if alternate and (
                            alternate_subcategory_key(questions[replacement].metadata.topic) == alternate
                            or any(
                                alternate_subcategory_key(questions[qid].metadata.topic) == alternate
                                for qid in (*layout.tossups, *layout.bonuses)
                                if qid != replacement
                            )
                        ):
                            continue
                        key = (moving, replacement)
                        if key in seen:
                            continue
                        seen.add(key)
                        copies = [
                            {"tossups": list(item.tossups), "bonuses": list(item.bonuses)}
                            for item in layouts
                        ]
                        source_items = copies[packet][sequence_name]
                        target_items = copies[destination][sequence_name]
                        a, b = source_items.index(moving), target_items.index(replacement)
                        source_items[a], target_items[b] = target_items[b], source_items[a]
                        proposed = [
                            PacketLayout(tuple(item["tossups"]), tuple(item["bonuses"]))
                            for item in copies
                        ]
                        if any(
                            pair in hard
                            for layout in proposed
                            for packet_ids in [set((*layout.tossups, *layout.bonuses))]
                            for pair in (tuple(sorted((a, b))) for a, b in combinations(sorted(packet_ids), 2))
                        ):
                            continue
                        if validate_layouts(index, run.spec, proposed)[0]:
                            continue
                        if destination == packet:
                            position_first = next((i for i, q in enumerate(getattr(proposed[packet], sequence_name)) if q == first), None)
                            position_second = next((i for i, q in enumerate(getattr(proposed[packet], sequence_name)) if q == second), None)
                            if kind == "arrangement" and position_first is not None and position_second is not None and abs(position_first - position_second) == 1:
                                continue
                            if kind == "pairing" and any(a == first and b == second or a == second and b == first for a, b in zip(proposed[packet].tossups, proposed[packet].bonuses)):
                                continue
                        elif any(first in (*item.tossups, *item.bonuses) and second in (*item.tossups, *item.bonuses) for item in proposed):
                            continue
                        after = score_layouts(
                            proposed, index.category_of, scorer, run.weights, run.scales
                        ).total + preference_count(proposed)
                        candidates.append({
                            "moving": moving, "replacement": replacement,
                            "from_packet": packet + 1, "to_packet": destination + 1,
                            "score_change": round(after - before, 3), "layouts": copies,
                        })
            if kind == "arrangement":
                # Within-packet reorderings are simpler for the editor than cross-packet swaps.
                candidates.sort(key=lambda item: (item["from_packet"] != item["to_packet"], item["score_change"]))
            else:
                candidates.sort(key=lambda item: item["score_change"])
            selected = candidates[:limit]
            before_reviews = packet_reviews(index, run.spec, layouts, questions, run.base_scorer or run.scorer)
            for candidate in selected:
                proposed = [
                    PacketLayout(tuple(item["tossups"]), tuple(item["bonuses"]))
                    for item in candidate["layouts"]
                ]
                after_reviews = packet_reviews(index, run.spec, proposed, questions, run.base_scorer or run.scorer)
                affected = sorted({candidate["from_packet"] - 1, candidate["to_packet"] - 1})
                candidate["impact"] = []
                for number in affected:
                    old = {item["id"] for item in before_reviews[number]["suggestions"]}
                    new = [item for item in after_reviews[number]["suggestions"] if item["id"] not in old]
                    candidate["impact"].append({"packet": number + 1, "new_suggestions": new})
            return {
                "suggestions": selected,
                "total": len(candidates),
                "before_score": round(before, 3),
                "manual_candidates": _manual_swap_candidates(
                    (first, second), layouts, pool, index, questions,
                ),
            }

    def audit(self, request: str = "") -> dict[str, Any]:
        with self._lock:
            pool = self._require_pool()
            draft = self._draft
            if draft is None:
                raise WorkspaceError("Generate packets before running an audit.")
            run = self._require_run()
            if not isinstance(request, str):
                raise WorkspaceError("Audit request must be text.")
            request = request.strip()
            target = _parse_audit_target(request, pool)
            pool_questions = _questions_by_id(pool)
            layouts = _layouts_from_question_set(draft)
            findings = _composition_findings(pool, layouts, pool_questions, target)
            conflicts = _conflict_findings(layouts, pool_questions, run, self._labels_path)
            return {
                "request": request,
                "interpretation": target,
                "needs_clarification": target["kind"] == "unsupported",
                "clarification": (
                    "I could not identify a century or category in that request. "
                    "Try a specific period such as “20th century” or a pool category."
                    if target["kind"] == "unsupported"
                    else None
                ),
                "hard_errors": list(self._review_errors),
                "leftover_count": len(
                    validate_layouts(
                        PoolIndex.from_pool(pool), run.spec, layouts
                    )[1]
                ),
                "composition": findings,
                "likely_conflicts": conflicts,
                "marks": self._marks_payload(pool),
            }

    def _marks_payload(self, pool: QuestionSet) -> list[dict[str, Any]]:
        known = _questions_by_id(pool)
        records = {mark["mark_id"]: mark for mark in active_marks(self._marks_path, pool.metadata.name)}
        records.update(self._portable_marks)
        return [
            mark
            for mark in records.values()
            if mark["question_id"] in known and (not mark.get("other_id") or mark["other_id"] in known)
        ]

    def list_marks(self) -> dict[str, Any]:
        with self._lock:
            return {"marks": self._marks_payload(self._require_pool())}

    def save_mark(self, request: Mapping[str, Any]) -> dict[str, Any]:
        """Create or update a reviewer mark; `status` may be open, resolved or removed."""
        with self._lock:
            pool = self._require_pool()
            questions = _questions_by_id(pool)
            mark_id = request.get("mark_id")
            existing = None
            if mark_id is not None:
                existing = self._portable_marks.get(mark_id) or load_marks(self._marks_path).get(mark_id)
                if existing is None or existing.get("pool", "") != pool.metadata.name:
                    raise WorkspaceError("That mark was not found for this pool.")
            base = existing or {}
            question_id = base.get("question_id") or request.get("question_id")
            other_id = request["other_id"] if "other_id" in request else base.get("other_id")
            other_id = other_id or None
            if question_id not in questions:
                raise WorkspaceError("Choose a question from the imported pool.")
            if other_id is not None and (other_id not in questions or other_id == question_id):
                raise WorkspaceError("The linked question must be a different question from the pool.")
            reviewer = request.get("reviewer", base.get("reviewer", ""))
            if not isinstance(reviewer, str) or len(reviewer) > 80:
                raise WorkspaceError("reviewer must be text of 80 characters or fewer.")
            note = request.get("note", base.get("note", ""))
            status = request.get("status", base.get("status", "open"))
            try:
                record = append_mark(
                    self._marks_path,
                    question_id=question_id,
                    other_id=other_id,
                    note=note,
                    pool=pool.metadata.name,
                    mark_id=mark_id,
                    status=status,
                    reviewer=reviewer,
                    created_at=base.get("created_at"),
                )
            except ValueError as error:
                raise WorkspaceError(str(error)) from error
            self._portable_marks.pop(record["mark_id"], None)
            label = request.get("also_label")
            if label is not None:
                if other_id is None:
                    raise WorkspaceError("Link a second question before recording a similarity label.")
                self.label_pair(
                    {
                        "first_id": question_id,
                        "second_id": other_id,
                        "label": label,
                        "reviewer": reviewer,
                        "source": "review-mark",
                    }
                )
            return {"mark": record, "marks": self._marks_payload(pool)}

    def export(self, request: Mapping[str, Any] | None = None) -> dict[str, Any]:
        with self._lock:
            pool = self._require_pool()
            draft = self._draft
            if draft is None:
                raise WorkspaceError("Generate packets before exporting.")
            run = self._require_run()
            layouts = _layouts_from_question_set(draft)
            errors, _ = validate_layouts(PoolIndex.from_pool(pool), run.spec, layouts)
            if errors:
                raise WorkspaceError(
                    "Resolve hard-rule violations before export: " + "; ".join(errors)
                )
            if request is None:
                request = {}
            elif not isinstance(request, Mapping):
                raise WorkspaceError("Export request must be an object.")
            if request.get("strict_hard_pairs", False):
                raw_pairs = request.get("hard_pairs", [])
                if not isinstance(raw_pairs, list):
                    raise WorkspaceError("hard_pairs must be an array.")
                known = _questions_by_id(pool)
                hard_pairs = set()
                for pair in raw_pairs:
                    if (
                        not isinstance(pair, list) or len(pair) != 2
                        or not all(isinstance(item, str) and item in known for item in pair)
                        or pair[0] == pair[1]
                    ):
                        raise WorkspaceError("Each hard pair must contain two different pool questions.")
                    hard_pairs.add(tuple(sorted(pair)))
                together = [
                    pair for pair in sorted(hard_pairs)
                    if any(pair[0] in (*layout.tossups, *layout.bonuses)
                           and pair[1] in (*layout.tossups, *layout.bonuses)
                           for layout in layouts)
                ]
                if together:
                    raise WorkspaceError(
                        "Resolve unresolved hard conflict pairs before export: "
                        + ", ".join(f"{first} ↔ {second}" for first, second in together)
                    )
            formats = request.get("formats", ["json"])
            if (
                not isinstance(formats, list)
                or not formats
                or any(not isinstance(item, str) for item in formats)
            ):
                raise WorkspaceError("formats must be a non-empty array of format names.")
            if len(formats) != len(set(formats)):
                raise WorkspaceError("formats must not contain duplicates.")
            unsupported = sorted(set(formats) - {"json", "docx", "pdf"})
            if unsupported:
                raise WorkspaceError(
                    "Unsupported export format(s): " + ", ".join(unsupported)
                )
            selection_value = request.get("selection", {})
            try:
                selection = FieldSelection.from_dict(selection_value)
            except (TypeError, ValueError) as error:
                raise WorkspaceError(str(error)) from error
            authors = request.get("authors", {})
            if not isinstance(authors, Mapping) or any(
                not isinstance(key, str) or not isinstance(value, str)
                for key, value in authors.items()
            ):
                raise WorkspaceError("authors must be an object of question IDs and author names.")
            authors = {**self._pool_authors(self._require_pool()), **authors}
            for packet in draft.packets:
                if not packet.tossups and not packet.bonuses:
                    raise WorkspaceError(
                        f"Packet {packet.number} is empty and cannot be exported."
                    )

            files: list[dict[str, str]] = []
            for packet in draft.packets:
                stem = packet_stem(packet)
                if "json" in formats:
                    files.append({
                        "filename": packet_filename(packet),
                        "mime_type": "application/json",
                        "content": json.dumps(
                            packet_to_dict(draft, packet), indent=4, ensure_ascii=False
                        ) + "\n",
                    })
                if "docx" in formats:
                    try:
                        content = export_packet_docx(draft, packet, selection, authors)
                    except ImportError as error:
                        raise WorkspaceError(str(error)) from error
                    files.append({
                        "filename": f"{stem}.docx",
                        "mime_type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                        "content_base64": base64.b64encode(content).decode("ascii"),
                    })
                if "pdf" in formats:
                    try:
                        content = export_packet_pdf(draft, packet, selection, authors)
                    except ImportError as error:
                        raise WorkspaceError(str(error)) from error
                    files.append({
                        "filename": f"{stem}.pdf",
                        "mime_type": "application/pdf",
                        "content_base64": base64.b64encode(content).decode("ascii"),
                    })
            if request.get("zip") is True:
                archive = io.BytesIO()
                with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as bundle:
                    for item in files:
                        data = (
                            base64.b64decode(item["content_base64"])
                            if "content_base64" in item
                            else item["content"].encode("utf-8")
                        )
                        bundle.writestr(item["filename"], data)
                set_name = re.sub(
                    r"[^A-Za-z0-9._-]+", "-", draft.metadata.name
                ).strip("-.") or "packets"
                return {
                    "files": [
                        {
                            "filename": f"{set_name}-packets.zip",
                            "mime_type": "application/zip",
                            "content_base64": base64.b64encode(archive.getvalue()).decode("ascii"),
                        }
                    ],
                    "packet_file_count": len(files),
                }
            return {"files": files}

    def label_pair(self, request: Mapping[str, Any]) -> dict[str, Any]:
        """Record a human similarity judgment for two pool questions."""
        with self._lock:
            pool = self._require_pool()
            questions = {q.metadata.id: q for q in (*pool.tossups, *pool.bonuses)}
            first_id, second_id = request.get("first_id"), request.get("second_id")
            if first_id not in questions or second_id not in questions or first_id == second_id:
                raise WorkspaceError("Choose two different questions from the imported pool.")
            reviewer = request.get("reviewer", "")
            if not isinstance(reviewer, str) or len(reviewer) > 80:
                raise WorkspaceError("reviewer must be text of 80 characters or fewer.")
            first, second = questions[first_id], questions[second_id]
            kinds = "-".join(
                sorted("tossup" if isinstance(q, Tossup) else "bonus" for q in (first, second))
            )
            try:
                record = append_label(
                    self._labels_path,
                    key=pair_key(question_text(first), question_text(second)),
                    first_id=first_id,
                    second_id=second_id,
                    label=request.get("label"),
                    reviewer=reviewer,
                    source="review-mark" if request.get("source") == "review-mark" else "web",
                    pool=pool.metadata.name,
                    question_types=kinds,
                )
            except ValueError as error:
                raise WorkspaceError(str(error)) from error
            return {"label": record["label"], "summary": label_summary(load_labels(self._labels_path).values())}

    def project(self) -> dict[str, Any]:
        """Return a portable snapshot without relying on external label files."""
        with self._lock:
            pool = self._require_pool()
            return {
                "version": 1,
                "pool": asdict(pool),
                "template": template_to_dict(self._template) if self._template else None,
                "request": self._last_request,
                "baseline": self._baseline,
                "judgment_info": self._judgment_info,
                "selected_run": self._selected_run,
                "marks": self._marks_payload(pool),
                "draft_packets": [asdict(packet) for packet in self._draft.packets] if self._draft else None,
                "runs": [
                    {
                        "packets": [asdict(packet) for packet in run.generated.question_set.packets],
                        "report": asdict(run.generated.report),
                        "similarity_id": run.similarity_id,
                        "weights": asdict(run.weights),
                        "cross_scores": run.cross_scores,
                        "normalized": run.normalized,
                        "judgments": {
                            "similar": sorted(run.judgments.similar),
                            "different": sorted(run.judgments.different),
                            "borderline": run.judgments.borderline,
                        },
                    }
                    for run in self._runs
                ],
            }

    def restore_project(self, data: Any) -> dict[str, Any]:
        """Validate a project in a temporary workspace before replacing live state."""
        if not isinstance(data, dict) or data.get("version") != 1:
            raise WorkspaceError("Unsupported or invalid project version.")
        try:
            json.dumps(data, allow_nan=False)
            pool = _project_pool(data["pool"])
            staged = Workspace(self.templates_dir, self.demo_csv, self._labels_path, self._marks_path)
            staged._set_pool(pool)
            marks = data.get("marks", [])
            if not isinstance(marks, list):
                raise ValueError("marks must be an array")
            known_questions = _questions_by_id(pool)
            for mark in marks:
                if (
                    not isinstance(mark, dict)
                    or not isinstance(mark.get("mark_id"), str)
                    or not mark["mark_id"]
                    or mark.get("question_id") not in known_questions
                    or (mark.get("other_id") is not None and mark["other_id"] not in known_questions)
                    or mark.get("status") not in ("open", "resolved")
                    or not isinstance(mark.get("note"), str)
                    or len(mark["note"]) > 500
                    or mark.get("pool") != pool.metadata.name
                ):
                    raise ValueError("invalid review mark")
                if mark["mark_id"] in staged._portable_marks:
                    raise ValueError("duplicate review mark")
                staged._portable_marks[mark["mark_id"]] = dict(mark)
            raw_runs = data["runs"]
            if not isinstance(raw_runs, list):
                raise ValueError("runs must be an array")
            if raw_runs:
                template = template_from_dict(data["template"])
                request = data["request"]
                if not isinstance(request, dict):
                    raise ValueError("build request must be an object")
                spec = template.create_spec(_positive_integer(request.get("packet_count"), "packet_count"))
                topic_options = _topic_options(request.get("topic_penalties"))
                if topic_options.pop("classify_missing"):
                    topic_options["suggested_families"] = suggested_tags(pool)
                known = _questions_by_id(pool)
                for raw in raw_runs:
                    similarity_id = raw["similarity_id"]
                    base = build_similarity(pool, SIMILARITY_OPTIONS[similarity_id], **topic_options)
                    raw_judgments = raw["judgments"]

                    def pairs(key: str) -> frozenset[tuple[str, str]]:
                        result = set()
                        for pair in raw_judgments[key]:
                            if not isinstance(pair, list) or len(pair) != 2 or pair[0] not in known or pair[1] not in known or pair[0] == pair[1]:
                                raise ValueError("invalid saved judgment pair")
                            result.add(tuple(sorted(pair)))
                        return frozenset(result)

                    judgments = Judgments(pairs("similar"), pairs("different"), raw_judgments["borderline"])
                    saved_baseline = data.get("baseline", {})
                    saved_stats = (
                        saved_baseline.get(similarity_id, {})
                        if isinstance(saved_baseline, dict)
                        else {}
                    )
                    saved_scales = (
                        saved_stats.get("term_scales")
                        if isinstance(saved_stats, dict)
                        else None
                    )
                    scales = ScoreScales(**saved_scales) if saved_scales is not None else ScoreScales()
                    report_data = raw["report"]
                    _integer(report_data["seed"], "seed")
                    if (
                        report_data["solver"] not in ("python-baseline", "cp-sat")
                        or _positive_integer(report_data["packet_count"], "packet_count") != spec.packet_count
                        or not _project_number(report_data["seconds"])
                        or not all(_project_number(value) for value in report_data["score"].values())
                    ):
                        raise ValueError("invalid generation report")
                    normalized = raw["normalized"]
                    if (
                        not isinstance(normalized, dict)
                        or not _project_number(normalized.get("referee"))
                        or not isinstance(normalized.get("improvement"), dict)
                        or not all(_project_number(value) for value in normalized["improvement"].values())
                        or not isinstance(raw["cross_scores"], dict)
                        or any(
                            not isinstance(scores, dict)
                            or not all(_project_number(scores.get(key)) for key in ("total", "adjacent_category", "same_packet", "nearby"))
                            for scores in raw["cross_scores"].values()
                        )
                    ):
                        raise ValueError("invalid saved comparison scores")
                    report = GenerationReport(
                        solver=report_data["solver"], seed=report_data["seed"],
                        packet_count=report_data["packet_count"],
                        score=SoftScore(**report_data["score"]),
                        leftover_ids=tuple(report_data["leftover_ids"]),
                        seconds=report_data["seconds"],
                    )
                    generated = GeneratedPackets(
                        replace(pool, packets=_project_packets(raw["packets"])), report,
                    )
                    if len(generated.question_set.packets) != spec.packet_count:
                        raise ValueError("saved run has the wrong packet count")
                    errors, _ = validate_layouts(PoolIndex.from_pool(pool), spec, _layouts_from_question_set(generated.question_set))
                    if errors:
                        raise ValueError("saved generated run violates its rules: " + "; ".join(errors))
                    staged._runs.append(_Run(
                        generated,
                        spec,
                        JudgedPairScorer(base, judgments),
                        SoftWeights(**raw["weights"]),
                        similarity_id,
                        base,
                        raw["cross_scores"],
                        raw["normalized"],
                        judgments,
                        scales,
                    ))
                selected = _integer(data["selected_run"], "selected_run")
                if not 0 <= selected < len(staged._runs):
                    raise ValueError("selected run does not exist")
                scorer_ids = {run.similarity_id for run in staged._runs}
                if (
                    not isinstance(data["baseline"], dict)
                    or set(data["baseline"]) != scorer_ids
                    or any(
                        not isinstance(stats, dict)
                        or not all(_project_number(stats.get(key)) for key in ("mean", "stdev", "samples"))
                        or (
                            "term_scales" in stats
                            and (
                                not isinstance(stats["term_scales"], dict)
                                or set(stats["term_scales"])
                                != {"adjacent_category", "same_packet", "nearby"}
                                or any(
                                    not _project_number(value) or value <= 0
                                    for value in stats["term_scales"].values()
                                )
                            )
                        )
                        for stats in data["baseline"].values()
                    )
                    or any(
                        set(run.cross_scores) != scorer_ids
                        or set(run.normalized["improvement"]) != scorer_ids
                        for run in staged._runs
                    )
                ):
                    raise ValueError("saved comparison baselines do not match the runs")
                staged._template = template
                staged._last_request = request
                staged._baseline = data["baseline"]
                staged._judgment_info = data["judgment_info"]
                staged._selected_run = selected
                staged._draft = replace(pool, packets=_project_packets(data["draft_packets"]))
                if len(staged._draft.packets) != spec.packet_count:
                    raise ValueError("saved draft has the wrong packet count")
                staged._review_errors, _ = validate_layouts(PoolIndex.from_pool(pool), spec, _layouts_from_question_set(staged._draft))
            elif data.get("draft_packets") is not None:
                raise ValueError("draft has no generated run")
            result = {
                "pool": staged.pool_summary(),
                "payload": staged._workspace_payload() if staged._runs else None,
            }
        except (KeyError, TypeError, ValueError, AttributeError, IndexError) as error:
            raise WorkspaceError(f"Invalid project: {error}") from error
        with self._lock:
            self._pool = staged._pool
            self._review_tags_cache = None
            self._template = staged._template
            self._runs = staged._runs
            self._baseline = staged._baseline
            self._last_request = staged._last_request
            self._judgment_info = staged._judgment_info
            self._selected_run = staged._selected_run
            self._draft = staged._draft
            self._review_errors = staged._review_errors
            self._portable_marks = staged._portable_marks
            return result

    def _workspace_payload(self, leftovers: Sequence[str] | None = None) -> dict[str, Any]:
        pool = self._require_pool()
        draft = self._draft
        run = self._require_run()
        if draft is None:
            raise WorkspaceError("There is no generated draft.")
        layouts = _layouts_from_question_set(draft)
        errors, calculated_leftovers = validate_layouts(
            PoolIndex.from_pool(pool), run.spec, layouts
        )
        leftover_ids = tuple(leftovers) if leftovers is not None else calculated_leftovers
        score = score_layouts(
            layouts,
            PoolIndex.from_pool(pool).category_of,
            run.scorer,
            run.weights,
            run.scales,
        )
        return {
            "runs": [
                {
                    "index": index,
                    "solver": item.generated.report.solver,
                    "seed": item.generated.report.seed,
                    "similarity": _similarity_name(item.similarity_id),
                    "similarity_id": item.similarity_id,
                    "cross_scores": item.cross_scores,
                    "normalized": item.normalized,
                    "seconds": item.generated.report.seconds,
                    "score": _score_dict(item.generated.report.score),
                    "leftover_count": len(item.generated.report.leftover_ids),
                    "hard_errors": [],
                }
                for index, item in enumerate(self._runs)
            ],
            "selected_run": self._selected_run,
            "judgments": self._judgment_info,
            "baseline": self._baseline,
            "yardsticks": [
                {"id": similarity_id, "name": _similarity_name(similarity_id)}
                for similarity_id in dict.fromkeys(item.similarity_id for item in self._runs)
            ],
            "pool": self.pool_summary(),
            "draft": {
                "packets": [
                    {
                        "id": packet.id,
                        "name": packet.name,
                        "number": packet.number,
                        "tossups": [placement.question_id for placement in packet.tossups],
                        "bonuses": [placement.question_id for placement in packet.bonuses],
                    }
                    for packet in draft.packets
                ],
                "questions": [
                    _question_dict(question, "tossup")
                    for question in pool.tossups
                ]
                + [_question_dict(question, "bonus") for question in pool.bonuses],
                "packet_reviews": packet_reviews(
                    PoolIndex.from_pool(pool), run.spec, layouts,
                    _questions_by_id(pool), run.base_scorer or run.scorer,
                ),
                "distribution_patterns": template_to_dict(self._template)["allowed_patterns"] if self._template else [],
                "report": {
                    "solver": run.generated.report.solver,
                    "seed": run.generated.report.seed,
                    "seconds": run.generated.report.seconds,
                    "score": _score_dict(score),
                    "leftover_ids": list(leftover_ids),
                    "hard_errors": list(errors),
                    "hard_suggestions": _hard_rule_suggestions(errors),
                    "approved_pairs_together": [
                        list(pair)
                        for pair in (self._last_request or {}).get("preferred_pairs", [])
                        if any(pair[0] in (*layout.tossups, *layout.bonuses)
                               and pair[1] in (*layout.tossups, *layout.bonuses)
                               for layout in layouts)
                    ],
                },
            },
        }

    def _require_pool(self) -> QuestionSet:
        if self._pool is None:
            raise WorkspaceError("Import a CSV pool or load the sample demo first.")
        return self._pool

    def _require_run(self) -> _Run:
        if not self._runs:
            raise WorkspaceError("Generate packets before continuing.")
        return self._runs[self._selected_run]


def _project_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _project_packets(records: Any) -> tuple[Packet, ...]:
    if not isinstance(records, list):
        raise ValueError("packets must be an array")
    return tuple(
        Packet(
            id=record["id"], name=record["name"], number=record["number"],
            tossups=tuple(QuestionPlacement(**item) for item in record["tossups"]),
            bonuses=tuple(QuestionPlacement(**item) for item in record["bonuses"]),
        )
        for record in records
    )


def _project_pool(data: Any) -> QuestionSet:
    def difficulty(value: Any) -> Difficulty | None:
        return Difficulty(**value) if value is not None else None

    def metadata(value: Any) -> QuestionMetadata:
        return QuestionMetadata(
            id=value["id"], topic=Topic(**value["topic"]),
            difficulty=difficulty(value["difficulty"]), author=value["author"],
        )

    raw_set = data["metadata"]
    set_metadata = QuestionSetMetadata(
        id=raw_set["id"], name=raw_set["name"], year=raw_set["year"],
        standard=raw_set["standard"], difficulty=difficulty(raw_set["difficulty"]),
    )
    tossups = tuple(
        Tossup(
            metadata=metadata(row["metadata"]), question=row["question"], answer=row["answer"],
            question_sanitized=row["question_sanitized"], answer_sanitized=row["answer_sanitized"],
        )
        for row in data["tossups"]
    )
    bonuses = tuple(
        Bonus(
            metadata=metadata(row["metadata"]), leadin=row["leadin"],
            parts=tuple(BonusPart(**part) for part in row["parts"]),
            leadin_sanitized=row["leadin_sanitized"],
        )
        for row in data["bonuses"]
    )
    return QuestionSet(set_metadata, tossups, bonuses, _project_packets(data["packets"]))


def _positive_integer(value: Any, label: str) -> int:
    number = _integer(value, label)
    if number < 1:
        raise ValueError(f"{label} must be a positive integer.")
    return number


def _integer(value: Any, label: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"{label} must be an integer.")
    return value


def _string_list(value: Any, label: str) -> list[str]:
    if not isinstance(value, list) or any(not isinstance(item, str) for item in value):
        raise ValueError(f"{label} must be an array of strings.")
    return value


def _soft_weights(value: Any) -> SoftWeights:
    if value is None:
        return SoftWeights()
    if not isinstance(value, dict):
        raise ValueError("soft_weights must be an object.")
    return SoftWeights(
        adjacent_category=value.get("adjacent_category", 1.0),
        same_packet=value.get("same_packet", 1.0),
        nearby=value.get("nearby", 3.0),
        window=value.get("window", 3),
    )


def _questions_by_id(pool: QuestionSet) -> dict[str, Tossup | Bonus]:
    return {
        question.metadata.id: question
        for question in (*pool.tossups, *pool.bonuses)
    }


def _manual_swap_candidates(
    pair: Sequence[str],
    layouts: Sequence[PacketLayout],
    pool: QuestionSet,
    index: PoolIndex,
    questions: Mapping[str, Any],
    limit: int = 10,
) -> list[dict[str, Any]]:
    """Other same-type questions in the same or alternate subcategory, for hand swaps."""
    located: dict[str, int] = {}
    for number, layout in enumerate(layouts, start=1):
        for question_id in (*layout.tossups, *layout.bonuses):
            located[question_id] = number
    result = []
    for moving in pair:
        selector = index.selector_of[moving]
        alternate = alternate_subcategory_key(questions[moving].metadata.topic)
        found = []
        for question_id in index.selector_of:
            if question_id in pair or index.selector_of[question_id].question_type != selector.question_type:
                continue
            same = index.selector_of[question_id] == selector
            other = alternate and alternate_subcategory_key(questions[question_id].metadata.topic) == alternate
            if same or other:
                found.append({
                    "id": question_id,
                    "reason": "same subcategory" if same else "alternate subcategory",
                    "packet": located.get(question_id),
                })
        # Unassigned questions first: they swap in without disturbing another packet.
        found.sort(key=lambda item: (item["packet"] is not None, item["reason"] != "same subcategory"))
        result.append({"moving": moving, "candidates": found[:limit], "total": len(found)})
    return result


def _layouts_from_question_set(question_set: QuestionSet) -> list[PacketLayout]:
    return [
        PacketLayout(
            tuple(item.question_id for item in packet.tossups),
            tuple(item.question_id for item in packet.bonuses),
        )
        for packet in question_set.packets
    ]


def _question_dict(question: Tossup | Bonus, question_type: str) -> dict[str, Any]:
    topic = question.metadata.topic
    record: dict[str, Any] = {
        "id": question.metadata.id,
        "type": question_type,
        "category": topic.category,
        "subcategory": topic.subcategory,
        "alternate_subcategory": topic.alternate_subcategory,
    }
    if isinstance(question, Tossup):
        record.update(
            question=question.question,
            answer=question.answer,
            text=question.question_sanitized or question.question,
        )
    else:
        record.update(
            leadin=question.leadin,
            parts=[
                {"question": part.question, "answer": part.answer}
                for part in question.parts
            ],
            text=" ".join(
                [question.leadin, *(part.question for part in question.parts)]
            ),
        )
    record["era"] = detect_era(record["text"])
    record["region"] = detect_region(record["text"])
    return record


def _score_dict(score: Any) -> dict[str, float]:
    return {
        "adjacent_category": score.adjacent_category,
        "same_packet": score.same_packet,
        "nearby": score.nearby,
        "total": score.total,
    }


def _similarity_name(similarity_id: str) -> str:
    return {
        "balanced-tfidf": "Balanced TF-IDF + topic labels",
        "text-only-tfidf": "Text-only TF-IDF",
        "topics-only": "Topic labels only",
    }[similarity_id]


def _parse_audit_target(request: str, pool: QuestionSet) -> dict[str, Any]:
    century = re.search(
        r"\b(\d{1,2})(?:st|nd|rd|th)[-\s]+centur(?:y|ies)\b", request, re.I
    )
    categories = sorted(
        {question.metadata.topic.category for question in (*pool.tossups, *pool.bonuses)},
        key=len,
        reverse=True,
    )
    category = next(
        (name for name in categories if re.search(rf"\b{re.escape(name)}\b", request, re.I)),
        None,
    )
    if century:
        return {
            "kind": "century",
            "century": int(century.group(1)),
            "category": category,
            "label": f"{century.group(1)}{_ordinal_suffix(int(century.group(1)))} century",
        }
    if category:
        return {"kind": "category", "category": category, "label": category}
    return {"kind": "unsupported", "category": None, "label": None}


def _ordinal_suffix(number: int) -> str:
    if 10 <= number % 100 <= 20:
        return "th"
    return {1: "st", 2: "nd", 3: "rd"}.get(number % 10, "th")


def _composition_findings(
    pool: QuestionSet,
    layouts: Sequence[PacketLayout],
    questions: Mapping[str, Tossup | Bonus],
    target: Mapping[str, Any],
) -> list[dict[str, Any]]:
    if target.get("kind") not in {"century", "category"}:
        return []

    def matches(question: Tossup | Bonus) -> bool:
        if target.get("category") and (
            question.metadata.topic.category.casefold()
            != str(target["category"]).casefold()
        ):
            return False
        if target["kind"] == "category":
            return True
        return detect_century(question_text(question)) == target["century"]

    scoped_pool = [
        question for question in questions.values()
        if not target.get("category")
        or question.metadata.topic.category.casefold()
        == str(target["category"]).casefold()
    ]
    eligible_pool = (
        [
            question
            for question in scoped_pool
            if detect_century(question_text(question)) is not None
        ]
        if target["kind"] == "century"
        else scoped_pool
    )
    tagged_pool = [question for question in eligible_pool if matches(question)]
    pool_rate = len(tagged_pool) / len(eligible_pool) if eligible_pool else 0.0
    per_packet = []
    tagged_total = 0
    eligible_total = 0
    scoped_total = 0
    for packet_number, layout in enumerate(layouts, start=1):
        assigned = [questions[qid] for qid in (*layout.tossups, *layout.bonuses) if qid in questions]
        scoped = [
            question
            for question in assigned
            if not target.get("category")
            or question.metadata.topic.category.casefold()
            == str(target["category"]).casefold()
        ]
        relevant = (
            [
                question
                for question in scoped
                if detect_century(question_text(question)) is not None
            ]
            if target["kind"] == "century"
            else scoped
        )
        target_count = sum(1 for question in relevant if matches(question))
        rate = target_count / len(relevant) if relevant else 0.0
        tagged_total += target_count
        eligible_total += len(relevant)
        scoped_total += len(scoped)
        per_packet.append(
            {
                "packet": packet_number,
                "target_count": target_count,
                "eligible_count": len(relevant),
                "scoped_count": len(scoped),
                "tag_coverage": round(len(relevant) / len(scoped), 4) if scoped else 0.0,
                "share": round(rate, 4),
                "difference_from_pool": round(rate - pool_rate, 4),
                "question_ids": [
                    question.metadata.id
                    for question in relevant
                    if matches(question)
                ],
            }
        )
    peer_mean = (
        sum(item["share"] for item in per_packet) / len(per_packet)
        if per_packet
        else 0.0
    )
    for item in per_packet:
        item["difference_from_peer_mean"] = round(item["share"] - peer_mean, 4)
    per_packet.sort(
        key=lambda item: (
            item["difference_from_pool"],
            item["difference_from_peer_mean"],
        ),
        reverse=True,
    )
    return [
        {
            "label": target["label"],
            "pool_target_count": len(tagged_pool),
            "pool_eligible_count": len(eligible_pool),
            "pool_scoped_count": len(scoped_pool),
            "pool_share": round(pool_rate, 4),
            "tag_coverage": (
                round(len(eligible_pool) / len(scoped_pool), 4)
                if scoped_pool
                else 0.0
            ),
            "packet_target_count": tagged_total,
            "packet_eligible_count": eligible_total,
            "packet_scoped_count": scoped_total,
            "peer_mean_share": round(peer_mean, 4),
            "packets": per_packet,
            "note": (
                "Comparative signal only; no numeric threshold was specified. "
                "Review the counts and question IDs before treating a difference as a conflict."
            ),
        }
    ]


def _conflict_side(
    question_id: str,
    questions: Mapping[str, Tossup | Bonus],
    positions: Mapping[str, tuple[str, int]],
) -> dict[str, Any]:
    kind, number = positions[question_id]
    return {**_question_dict(questions[question_id], kind), "number": number}


def _conflict_findings(
    layouts: Sequence[PacketLayout],
    questions: Mapping[str, Tossup | Bonus],
    run: _Run,
    labels_path: Path | None = None,
) -> list[dict[str, Any]]:
    categories = {
        question_id: question.metadata.topic.category
        for question_id, question in questions.items()
    }
    candidates: list[dict[str, Any]] = []
    scorer = run.base_scorer or run.scorer
    positions = {
        number: {
            **{qid: ("tossup", i) for i, qid in enumerate(layout.tossups, start=1)},
            **{qid: ("bonus", i) for i, qid in enumerate(layout.bonuses, start=1)},
        }
        for number, layout in enumerate(layouts, start=1)
    }
    for packet_number, layout in enumerate(layouts, start=1):
        assigned = (*layout.tossups, *layout.bonuses)
        for first, second in combinations(assigned, 2):
            if first not in questions or second not in questions:
                continue
            value = scorer.score(first, second)
            candidates.append(
                {
                    "packet": packet_number,
                    "first_id": first,
                    "second_id": second,
                    "similarity": round(value, 4),
                    "shared_category": categories[first] == categories[second],
                    "reason": "High pairwise text/topic similarity; review for repeated material.",
                }
            )
        for kind, sequence in (("tossups", layout.tossups), ("bonuses", layout.bonuses)):
            for first, second in zip(sequence, sequence[1:]):
                if first in categories and second in categories and categories[first] == categories[second]:
                    candidates.append(
                        {
                            "packet": packet_number,
                            "first_id": first,
                            "second_id": second,
                            "similarity": round(scorer.score(first, second), 4),
                            "shared_category": True,
                            "reason": f"Adjacent {kind} share a category.",
                        }
                    )
    candidates.sort(
        key=lambda item: (
            item["similarity"],
            item["shared_category"],
            item["reason"].startswith("Adjacent"),
        ),
        reverse=True,
    )
    unique: list[dict[str, Any]] = []
    seen: set[tuple[int, str, str, str]] = set()
    stored = load_labels(labels_path) if labels_path else {}
    for item in candidates:
        pair = tuple(sorted((item["first_id"], item["second_id"])))
        key = (item["packet"], pair[0], pair[1], item["reason"])
        if key not in seen:
            seen.add(key)
            item["first"] = _conflict_side(item["first_id"], questions, positions[item["packet"]])
            item["second"] = _conflict_side(item["second_id"], questions, positions[item["packet"]])
            if stored:
                known = stored.get(
                    pair_key(
                        question_text(questions[item["first_id"]]),
                        question_text(questions[item["second_id"]]),
                    )
                )
                item["saved_label"] = known["label"] if known else None
            unique.append(item)
        if len(unique) == 20:
            break
    return unique
