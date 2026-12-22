# Guided sample walkthrough

The app's **Try the guided sample workflow** option loads the repository's
2025 ACF Winter question pool and takes you through the same stages used for
your own pool. You do not need to prepare a CSV or template first.

## Start the tour

1. From the Import page, select **Try the guided sample workflow**.
2. QTPP loads the sample, opens **Configure**, and displays the guided demo
   prompt for **Step 2 of 5**. Loading the sample is step 1.
3. At each stage, follow the instruction in the guided demo card. The
   **Next step** button advances to the next page; it does not complete the
   work for you, run a build, or export files. You can also use the normal
   page navigation to revisit earlier stages.

## The five steps

1. **Load the sample.** The 2025 ACF Winter combined CSV is loaded locally.
   Confirm the pool summary before configuring a build.
2. **Configure packet rules.** Choose a ready-to-use template and packet
   count. Inspect packet sizes, quotas, and feasibility. The template sets
   hard constraints; it is an editable starting point rather than a required
   answer.
3. **Generate packets.** Press **Generate draft** to create one draft and
   open Review. Advanced options allow comparisons with other approaches;
   the penalty index uses 100 for the sampled random average (lower is better).
4. **Review and arrange packets.** Use **Distribution Check** first, then
   **Review potential auto-detected conflicts**; question text is shown inline.
   Choosing another packet returns to **Distribution Check**.
   Experimental era and region suggestions appear per History, Literature and
   Fine Arts question when the optional local model is available. **Edit tags**
   changes them only for this browser tab; tags do not affect scoring.
   Keep concerns you want to address and dismiss prompts that are not concerns.
   Editor notes and ⚑ question marks are available there and in **Manual packet
   ordering and review**. Move questions in the manual tab or preview an optional
   swap (with its estimated index change), approve any change, then revalidate and recheck
   the affected packets. **Regenerate this packet** reorders its current questions
   without moving them to other packets; recheck it afterwards.
5. **Export packet files.** Select the output formats and document fields,
   then download the reviewed files. DOCX and PDF require the optional export
   dependencies.

The guided prompt begins at step 2 because sample loading is performed
automatically. Follow the onscreen instruction before selecting **Next step**;
the prompt is a navigation aid, not a checklist that verifies each action.
The full [user guide](./user-guide.md) explains templates, scoring, review,
and export in more detail.
