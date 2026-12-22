# User guide

QTPP's local browser workspace takes you from a question pool to reviewed
packet files. It does not replace editorial review: generated scores are
signals, and the final packet layout remains your responsibility.

## Start the app

From the repository root, run:

```sh
python3 -m qtpp.web_app
```

Open the address printed in the terminal, normally
[http://127.0.0.1:8765](http://127.0.0.1:8765). The workspace binds to loopback.
It automatically saves the current project in this browser on this computer
and offers to restore it on the next visit to the same local address. Stop the
server with **Ctrl+C**.

## Guided sample walkthrough

The app's **Try the guided sample workflow** option is an onboarding route
through the real workflow using the repository's 2025 ACF Winter sample. Read
the separate [guided walkthrough](./guided-walkthrough.md) for the in-app
step sequence, what **Next step** does, and what to review at each stage.

Across both guided and normal sessions, the workspace sidebar summarizes the
pool, template, and build. Use status hints and page-level Back/Next controls
to return to work that needs attention. Inline validation explains why an
action is unavailable; dismissible errors remain visible until dismissed. The
browser warns before leaving with unsaved template or placement edits.

## Use your own question pool

The Import view accepts a combined Question Pool CSV or a raw JSON question
pool. The supplied CSV combines tossups and bonuses into one file and keeps a
`question_type` column to distinguish them. Bonus parts stay together. See the
[technical reference](./reference.md#importing-pools) for format details and
the supported Python import functions.

After you choose a file and press **Map fields & import**, a mapping screen
lists every QTPP field (question, answer, category, subcategory, author, bonus
lead-in and parts, and more) with a dropdown of your file's columns (JSON keys
appear as dotted paths such as `packet.name`). Known names are pre-filled as
"matched" and close names as "suggested"; change any choice, then import. Your
file does not need QTPP's exact column names. Category, subcategory, and either
tossup question/answer or bonus lead-in/parts must be mapped; missing question
IDs, set name, set year, and question type get defaults. Bonuses can be mapped
as numbered part/answer column pairs, a list field, or a JSON-parts column.
A mapped Author is kept with each question and used automatically when you
export with authors (an author-map file, if loaded, takes precedence).

You can also drag a CSV or JSON file onto the Import card. Import errors should
identify the file, row, or field that needs attention. Resolve those before
configuring a build. After import, the pool summary lists tossup and bonus
counts, the number of subcategories and distinct nonblank alternate
subcategories for each category, and the subcategory names.

## Configure a packet build

Choose a preset template, edit a copy, import a template JSON file, or start
from a pool-based suggestion. A template sets exact packet capacities and
distribution quotas. The template helper checks feasibility against the
current pool and reports shortfalls and the largest feasible packet count.

Tossup and bonus quotas can be configured separately. Additional distribution
patterns can express requirements such as exact counts across a group of
categories or distinct-category selections. Advanced grouped and exact
patterns are editable in the template JSON editor. Download a named copy to
reuse it in a later session; template JSON is one of the workspace's
persistence mechanisms.

Tossup–bonus separation is an optional hard rule. It excludes same-category
and/or same-subcategory tossups and bonuses that fall within a configured
position window in a packet. See the [packet build rules](./reference.md#packet-build-rules)
for the template shape.

## Generate a draft and compare alternatives

On **Compare**, press **Generate draft** to build with the default solver and
similarity settings and go straight to Review. Open **Advanced build and
comparison options** to select additional approaches or adjust settings.
Generating or selecting another result replaces the current placements; save
a project first if you need the earlier draft.

Select the Python baseline solver and, if installed, the optional OR-Tools
CP-SAT solver. You can compare available similarity configurations under the
same inputs and seed. The Python baseline is the default recommendation from
the checked-in benchmark, but neither solver is a substitute for reviewing the
actual layout.

Under the soft scoring weights, three topic controls use each question's
alternate subcategory: a penalty for sharing one, a smaller penalty for
related questions in different categories (for example Hinduism and the
Ramayana), and a checkbox to guess missing alternate subcategories (guesses
count at half the penalty). Set the penalties to 0 to turn them off. Focus or
hover the info icons beside scoring controls and result measures for details
about what each value counts and how it affects the score.

Each soft-score term is normalized by its scorer's mean on random layouts
generated under the same hard rules, so the weights express relative
importance. The browser displays a **penalty index** with the sampled random
average set to 100: lower is better, and 30 means a 70% lower penalty than
random. The percentage improvement is shown too; a negative percentage means
worse than random. Neither value is an editorial quality grade. The index and
percentage are unavailable if the random baseline is zero or missing.
The workspace can also show a referee average across selected scorers; its
percentage may differ from the index's individual scorer. No solver directly
optimizes the referee average. **Each build's penalty index** ranks builds
against their own scorer's random baseline. See the
[scoring guide](./scoring.md) for what the measures mean.

Weight sensitivity and weight tuning are exploratory tools. Their yardstick
measures repetition and adjacency rather than editorial preference, and small
differences can be stochastic noise. Treat recommendations as starting
points, not as objective quality judgments.

## Review

In **Review**, inspect each packet's questions and answers, move questions
between packets, and reorder them. Recalculation updates numbering, hard-rule
validation, leftovers, and the selected draft's soft score. It also re-scores
the edited layout for every displayed similarity scorer and refreshes its
random-baseline percentages and referee score. Revalidate edits before exporting.

Use the three Review tabs to switch sections without scrolling past the others.
The packet picker, status and **Recalculate and validate** remain shared. The
selected tab stays active when you leave and return to Review in the same
session. Choosing another packet or generating a new draft opens Distribution
Check. Links to a specific concern or question still open its relevant tab.
Arrow keys, Home and End also navigate the tabs.

The conflict tab can filter active concerns by status, pair type and category.
Results are paged so large drafts do not render every concern at once.

Start with **Distribution Check** for packet sizes, category requirements,
counts and hard-rule violations. The review summary also reports set-wide
violations and leftovers. **Review potential auto-detected conflicts** presents alternate
subcategories, up to five ranked text/topic pairs per packet, adjacent
same-category questions, and matching tossup–bonus categories. These are
prompts, not proof of an editorial problem, and the text/topic list does not
detect every connection. Expand a question in a suggestion to inspect its full
text and answer; bonus details include the lead-in, parts and answers.
For History, Literature and Fine Arts questions, experimental era and region
suggestions appear per question when the optional local model is available.
There may be multiple labels or none; review them rather than treating them as
facts. Use **Edit tags** to add or remove labels, even if the model is
unavailable. Corrections last only in this browser tab (including reloads
that restore the same pool); replacing the pool or closing the tab clears
them. They are not saved in project files and never affect scoring or packet
generation. The model runs locally and is not downloaded automatically; see
the [setup instructions](./development.md#set-up-and-run).
Question text is shown by default on suggestions, hard-rule references,
dismissed items and the history overview; clear **Show question text** to
collapse it. Each question pair appears once: when several reasons apply (for
example an alternate subcategory and a text/topic match), one card lists them
all and your choice applies to the whole pair.

Repeated-subcategory references appear only when that pair also violates an
enabled tossup–bonus separation rule. The reference links to the authoritative
hard-rule error under **Distribution Check**; selecting the link opens that
tab. The reference has no separate concern status.
A tossup and bonus sharing a subcategory is not an editorial concern by itself
when the selected distribution allows it. Unreviewed prompts saved by older
drafts are hidden; explicitly confirmed concerns remain available to the editor.

For a generated suggestion, **Keep as a concern** means you agree it is a real
concern that remains open. **Dismiss** removes it from the active list;
you can restore dismissed suggestions from their history. After addressing a
kept concern, use **Resolved: I fixed this**; resolved items remain in the history
overview and can be reopened. Add an editor note to a suggestion when useful.
For a pair, choose **Not a conflict**, **Soft conflict**, or **Hard conflict**.
Not a conflict removes the constraint. A soft conflict asks later drafts and
suggested fixes to keep the pair apart but allows both questions to share a
packet. A hard conflict prevents the pair from sharing a packet in future
drafts and reports infeasibility if the remaining pool cannot satisfy it.

Use **Manual packet ordering and review** to inspect and move questions.
Use the **Cards/Table** selector to switch packet presentation. Both views
show category and any detected era and region for each question. The table
also shows question text, answer text and mark status. Cards and the table
share the same move, mark and recalculation workflow.
**Editor notes and question marks** is available in both this tab and the
conflicts tab. An editor note can describe a packet or link one or two questions.
Choose a question in the shared notes area or use its ⚑ button in the manual tab to open a
separate editor mark for a question, optionally linked to another question and
with a short note (up to 500 characters). Marked questions show a badge, the
packet picker shows mark counts, and the Review overview links to each mark.
Marks can be edited, resolved, reopened or removed. They follow questions
when moved or reordered, and do not change scores or hard-rule
validation. When linking another question, the picker shows its packet, TU
(tossup) or B (bonus) number, category and answer preview. For a linked mark, use the same pair-choice control to choose Not a conflict,
Soft conflict or Hard conflict. Mark choice and editor-mark status are separate:
resolving a mark closes the follow-up, while the pair choice remains available
until it is changed or dismissed.

Review one or more packets before attempting fixes. For a linked pair,
**Suggest swaps** previews up to three valid swaps or rearrangements,
shown directly under that pair, best penalty first. Each shows the estimated
penalty index change (lower is better) and whether it stays within the
packet. **Show more** lists up to 20. For category clustering, rearrangements
within the same packet are listed before swaps across packets. The draft
changes only after you approve a swap; the app then revalidates it, shows the
penalty index before and after, and offers **Undo swap** while the placements are
unchanged. Check the affected packets for new concerns and resolve the original
concern yourself. Preview estimates include current soft pair preferences and
may differ from the recalculated index. For an alternate-subcategory concern, suggested swaps avoid
replacing or relocating that same overlap. When no valid swap exists, the
preview lists other questions in the same or alternate subcategory (unassigned
ones first) as candidates for a manual move; these are not checked against the
hard rules, so recalculate after moving one. Recalculate manual placement edits
before asking for suggestions.

Use the up/down and Move controls, or drag a tossup or bonus onto another
position or packet of the same type. Each manual placement transaction can be
undone or redone from the Manual tab. Recalculate and validate the draft after
editing; affected packets remain flagged until they are marked reviewed.
**Regenerate this packet** reorders only the selected packet using its current
questions and the selected draft's scoring settings, including any unrecalculated
placement edits. It recalculates the entire draft, preserves other packet
placements, and can be undone with **Undo move**. Recheck the packet afterwards:
reordering cannot separate questions that are still in the same packet, and
the optimizer may not eliminate every conflict or hard-rule violation.

To start review notes over, use **Reset all notes and concerns…** under
**Editor notes and question marks**. After confirmation it clears every
concern status, editor note and ⚑ mark in all packets (marks are recorded as
removed in `calibration/review_marks.jsonl`) and overwrites the local autosave,
so nothing returns when you reload. It cannot be undone. If the local save
fails, an error warns that changes may not survive a reload; retry the reset
before reloading. Previously downloaded project files are not changed.

Marks are saved in `calibration/review_marks.jsonl`: question IDs, notes,
statuses, pool/reviewer metadata and timestamps, but no question text. The file
is append-only and tracked in the repository, so review its changes before
sharing or committing them.

Similarity suggestions are review signals, not proof that questions are
duplicates or that players will find them confusing. Inspect the questions
and decide how to handle uncertain pairs yourself.

## Save and reopen a project

The browser automatically saves the pool, draft, review concerns, marks,
settings and placement edits in its local IndexedDB storage. Era and region
tag corrections are an exception: they are tab-session only. It asks whether
to restore the saved project when the app is opened again at the same local
address. Storage can be cleared by browser settings; save a separate copy
when the work matters. Saving failures are shown in the workspace.

Use **Download project** and **Open project** in the sidebar for a portable
JSON project. Opening one replaces the current workspace after confirmation.
Project files and browser storage contain question text and editorial notes,
unlike the ID-only calibration files; protect them and share only when
authorized. Project files are for continuing work, not final packet exports.

## Export

The Export view can produce packet JSON, and optional DOCX and PDF documents
when the export dependencies are installed. It can package the selected
formats together as one ZIP download. Choose raw or sanitized question text,
answers, metadata, and front matter as needed. An author-map JSON can populate
author fields.

Hard-rule violations and empty packets block export. Export only after
reviewing the final packet contents and any remaining concerns. The Export
view also summarizes open marks, open concerns, flagged packets and
hard conflict pairs. Enable **Block export when a hard conflict pair shares a packet**
for strict export gating. The
[technical reference](./reference.md#generating-and-exporting-packets)
describes the Python export functions and output details.
