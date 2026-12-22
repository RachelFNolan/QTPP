# Frequently asked questions

## Does QTPP send my question data to a server?

The browser workspace serves locally and binds to loopback. The core app does
not call a hosted service. The browser automatically stores the active project
locally for restoration. Optional embedding backends may need separate model
downloads or dependencies; they are not required for the default workflow.

## What should I use to get started?

Run `python3 -m qtpp.web_app` from the repository root, open the printed local
address, then choose **Try the guided sample workflow**. The
[guided walkthrough](./guided-walkthrough.md) explains the sample tour and
the [user guide](./user-guide.md) covers the full workflow.

## What input formats are supported?

The browser Import view accepts combined Question Pool CSV files and raw JSON
question pools. The Python API also loads packet JSON files and directories
containing them. See [importing pools](./reference.md#importing-pools) for
details.

## Does QTPP require every question to be used?

No. A build can leave questions unassigned when the template permits
leftovers. The build report lists leftover IDs so you can review them.

## What is the difference between a hard rule and a soft score?

Hard rules determine whether a layout is valid—for example, packet capacities
or category quotas. Soft scores rank valid layouts according to preferences
such as avoiding adjacent same-category tossups or similar questions in the
same packet. A low score does not excuse a hard-rule violation. See the
[scoring guide](./scoring.md).

## What does the penalty index mean?

The sampled random-layout average is 100. Lower is better: an index of 30
means a 70% lower measured penalty than random, while 120 means 20% higher.
The percentage comparison is also shown. Neither is a grade or a count of
editorial problems; the index is unavailable if the random baseline is zero.

## Does the score tell me that questions are duplicates?

No. Similarity is a ranking signal based on text and topic features, not a
duplicate detector or an editorial judgment. Inspect flagged questions in
context and decide whether they belong together.

## What is the difference between suggestions, editor notes, and ⚑ marks?

Review suggestions are generated prompts based on topic metadata, layout, and
existing text/topic similarity. They are not proof of an editorial problem.
Find them in **Review potential auto-detected conflicts**; use **Distribution
Check** for hard-rule checks and **Manual packet ordering and review** to move
questions. Choosing another packet returns to **Distribution Check**; links to
a specific concern or question open its relevant tab. Editor notes and
question marks are available in both the conflicts and manual tabs.
In the manual tab, **Regenerate this packet** reorders its current questions
and recalculates the draft without changing packet membership. It cannot remove
conflicts that require separating questions into different packets.
Era and region suggestions are experimental, local-model suggestions for
individual History, Literature and Fine Arts questions; they can be wrong or
absent. **Edit tags** adds or removes labels. Edits last only in this tab,
including reloads restoring the same pool, and are not saved in project files
or used for scoring. If the optional model is unavailable, Review displays an
explanation; see the [setup instructions](./development.md#set-up-and-run).
Question text is shown on each suggestion (use **Show question text** to
collapse it). A question pair appears once, listing every reason, and your
choice applies to the whole pair. **Keep as a concern** keeps it open;
**Dismiss** hides it from the active list but keeps it in history;
**Resolved: I fixed this** moves it to history after you address it. Repeated-subcategory
references appear only when an enabled tossup–bonus separation rule is
violated, and link to the hard-rule error rather than creating a separate
concern. A tossup and bonus sharing a subcategory is not a concern by itself
when the selected distribution allows it. Unreviewed prompts saved by older
drafts are hidden, while explicitly confirmed concerns remain available.

Editor notes are observations you choose to record. Use the question selector
in the shared notes area or a question's ⚑ button in the manual tab to create
a separate question mark for your own follow-up; marks do not affect scores or
hard-rule validation. A linked mark can choose Not a conflict, Soft conflict,
or Hard conflict for the pair. Soft conflicts prefer separation; hard conflicts
prevent the pair from sharing a packet in future drafts.

## Which solver should I use?

The Python baseline is the built-in default and needs no solver dependency.
CP-SAT is optional and requires OR-Tools. The benchmark found the baseline
better on the tested sample and settings; this does not guarantee it will be
better on every pool. CP-SAT can also take longer or time out. See the
[benchmark report](../STEP-2-BENCHMARK.md).

## How do I save a template or build?

The browser automatically saves the active project locally and offers to
restore it at the same local address. Use **Download project** and **Open
project** for a portable copy, and export packet files separately. Project
files and browser storage include question text and editorial notes. Browser
storage can be cleared, so download a project when you need a separate copy.

## What can I export?

Packet JSON is available without optional document packages. DOCX and PDF
exports require installing `requirements-export.txt`. The browser can bundle
selected output formats into one ZIP. See the [export guide](./user-guide.md#export).

## Where are pair-label judgments saved?

Pair labels are appended to `calibration/labels.jsonl` by calibration tools
and the server API. The file stores
question IDs and hashes of normalized text, not question text, and is tracked
in the repository. The latest label for a pair takes precedence. Review the
file's changes before sharing or committing them.

## Where are Review marks and notes saved?

Marks made with the ⚑ button in Review are appended to
`calibration/review_marks.jsonl`. It stores question IDs, optional notes,
statuses, pool/reviewer metadata and timestamps, not question text, and is
tracked in the repository. The latest record for a mark takes precedence.
Notes may contain anything you type, so check them before sharing the file. A
project also carries its marks; restored marks remain in the project until
edited, at which point the edit is appended to the local marks file.

## Is the guided sample required?

No. It is an onboarding option, not a prerequisite. Import your own CSV or
JSON pool from the Import view whenever you are ready.
