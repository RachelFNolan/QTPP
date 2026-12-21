# Development guide

This guide is for contributors working in the repository.

## Repository map

- `qtpp/` — Python domain model, import/export, build rules, solvers, scoring,
  workspace orchestration, and browser UI.
- `qtpp/web/` — browser assets (`index.html`, `app.js`, and `app.css`).
- `tests/` — Python unit/integration tests and focused browser-UI logic tests.
- `templates/` — reusable packet-build template JSON files.
- `calibration/` — similarity fixtures, label data, and calibration utilities.
- `utilities/` — standalone pool and benchmark utilities.
- `docs/` — user documentation and technical references.
- `planning/` — internal implementation and roadmap notes.
- `Test Questions/` — sample question sets used in examples and tests.

## Set up and run

The core package uses the Python standard library. Start the local workspace
from the repository root:

```sh
python3 -m qtpp.web_app
```

The default port is 8765. If it is occupied, startup identifies a QTPP server
when possible and prints a warning plus an alternate `--port` command. Stop the
old process or choose another port before starting the workspace again.

Install optional packages only when needed:

```sh
python3 -m pip install -r requirements-dev.txt
python3 -m pip install -r requirements-export.txt
```

`requirements-dev.txt` supplies optional solver, evaluation, and suggestion
backends; `requirements-export.txt` enables PDF and DOCX document generation.

For experimental era and region suggestions in Review, install the optional
tagger dependencies and explicitly download the model once:

```sh
python3 -m pip install -r requirements-tags.txt
python3 -c "from huggingface_hub import snapshot_download; snapshot_download('sentence-transformers/all-MiniLM-L6-v2')"
```

The download contacts Hugging Face for the model but sends no question text.
Use the same Python environment and model cache when starting QTPP. Tagging
itself is local-only and never downloads a missing model; Review reports when
the dependencies or model are unavailable. Core features do not require them.

## Verify changes

Run the Python test suite with:

```sh
python3 -m unittest discover -s tests
```

For Review UI logic, Node.js provides a separate standard-library test runner:

```sh
node --test tests/test_review_ui.cjs
```

For a focused change, invoke the relevant test module first, then run the full
suite when appropriate. Documentation-only changes should at minimum be
checked for accurate commands, valid relative links, and consistency with the
current UI and API.

## Local conflict-evaluation pools

`python3 -m calibration.prepare_conflict_pools SOURCE OUTPUT --difficulty 8`
groups pre-2025 question extracts into per-source-set JSON files at the chosen
numeric difficulty. `OUTPUT` must not already exist. Keep the output in a
local-only excluded directory: it contains question text. Confirm its Git
exclusion separately; local exclusions are not a backup.

The manifest records source hashes, question provenance, excluded sets, and
questions rejected by the current pool importer. Raw per-set files preserve all
selected records, including numeric difficulty; scoring-pool files contain
only importable records and can therefore be incomplete. The importer currently
does not retain numeric question difficulty in the domain model. Matching
difficulty across a source set relies on the evaluation's stated assumption
that questions within a tournament share its difficulty.

### Local pair scoring

To score pairs from prepared raw pools, run from the repository root:

```sh
python3 -m calibration.score_conflict_pairs RAW_POOL.json --pair FIRST_ID SECOND_ID
```

Replace the placeholders with a prepared `*.raw.json` path and two distinct
question IDs from that pool. Repeat `--pair FIRST_ID SECOND_ID` to score
additional pairs. To score across tournaments, add each additional pool with
`--additional-pool OTHER_RAW_POOL.json`; all questions in all selected pools
must have the same numeric difficulty, and source-set and question IDs must be
unique. Keep development and held-out sources separate; the command does not
enforce a study split or check for repeated question text.

The command uses all selected questions as one scoring corpus, so scores can
change when its contents change. It applies the workspace's default balanced
scorer and topic options without saved judgments.

The adapter reads bonus text and topic metadata even when `values` or
`difficultyModifiers` are absent; it does not invent those fields or change the
workspace importer. It prints JSON containing source set IDs, raw-file SHA-256
hashes, question count, requested IDs, and scores, but not question text. For
multiple pools, output includes a `sources` array and the shared `difficulty`;
single-pool output retains `set_id` and `raw_pool_sha256`. Keep any saved output
local. Scores alone are not conflict judgments, and this command does not
check packet-template eligibility.

### Development timing review

The local timing pilot constructs one randomized ACF Winter final packet from
the provisional development sources and creates a blind review of 20 pairs.
Ten are among the baseline's top ten and ten are sampled from the remaining
packet pairs; their individual sampling methods are stored in the separate
manifest, not shown to the reviewer. These development results are exploratory,
not held-out accuracy estimates.

With the prepared source directory and its `provisional-split.json`, run:

```sh
python3 -m calibration.timing_conflict_pilot create SOURCE OUTPUT --seed 20261124
```

Pool preparation does not create the split manifest. Prepare it separately
after checking source-set separation and cross-set duplicates: it must contain
the numeric `difficulty`, `preparation_manifest_sha256`, and
`development_sets` and `held_out_sets` arrays. Each entry identifies a source
with `set_id`, `raw_file`, and the raw file's SHA-256 as `sha256`. Paths must
remain inside `SOURCE`. The timing workflow reads question text only from the
development entries.

`OUTPUT` must not exist and must be local-only: its review contains question
text. Time the review separately, and enter `too_similar`, `fine_together`,
or `unsure` on each `Label:` line without changing the displayed questions.
Then validate and record judgments to a new local file without overwriting the
review:

```sh
python3 -m calibration.timing_conflict_pilot import SOURCE OUTPUT JUDGMENTS.json
```

The importer checks source and split hashes, the template, the reproducible
packet and sample, and the review text and labels. It preserves unanswered
labels as unreviewed and does not change the app's label cache.

After all original judgments are recorded, a separate blind follow-up can
cover the previously unreviewed pairs in the top 20 of the baseline and a
text-only ablation, using the same development packet:

```sh
python3 -m calibration.timing_conflict_pilot follow-up SOURCE OUTPUT FOLLOW_UP
python3 -m calibration.timing_conflict_pilot import-follow-up SOURCE OUTPUT FOLLOW_UP FOLLOW_UP_JUDGMENTS.json
```

`FOLLOW_UP` and its judgments file must not already exist. Keep both local.
The follow-up validates the original review and judgments, preserves them
unchanged, and hides each pair's ranking membership from the reviewer. It is
an exploratory development comparison, not a held-out result.

## Keeping documentation current

Update documentation in the same change as the behavior it describes.

| If you change... | Update... |
|---|---|
| Install/run commands, optional dependencies | [README](../README.md) quick start and this guide |
| Browser workflow, UI labels, page order | [User guide](./user-guide.md), [guided walkthrough](./guided-walkthrough.md), [FAQ](./FAQ.md) |
| Guided demo steps (`demoStages` in `qtpp/web/app.js`) | [Guided walkthrough](./guided-walkthrough.md) |
| Import/export formats, templates, Python API, solvers | [Technical reference](./reference.md) |
| Score terms, weights, similarity defaults | [Scoring guide](./scoring.md); [benchmark report](../STEP-2-BENCHMARK.md) if benchmarks are rerun |
| New or moved documents | [Documentation index](./README.md) and root README links |
| Shipped or dropped roadmap item | [Roadmap](../planning/ROADMAP.md) |

Before finishing, check that relative links and heading anchors still resolve
and that commands in the docs still run. The same checklist is in
[`.github/copilot-instructions.md`](../.github/copilot-instructions.md) for
AI assistants.

## Contribution conventions

- Keep changes focused and consistent with the existing package and test
  patterns.
- Add or update tests when behavior changes; preserve the standard-library
  core unless a new dependency is justified.
- Keep user instructions in `docs/` and short entry-point material in the
  root README. Put detailed formulas, schemas, and programmatic examples in
  the technical reference or scoring guide.
- Distinguish current behavior from experimental or future work. The
  `planning/` files are maintainer notes, not product commitments.
- Update affected documentation and links when commands, inputs, outputs, or
  user-visible behavior change.
