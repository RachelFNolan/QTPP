# QTPP Feature & Issue Backlog

Prioritized list of bugs, usability issues, and feature requests for QTPP.

---

## 🔴 Critical Priority (High Impact, High Effort)

These address fundamental usability issues or significant missing features.

### 1. Review page needs better organization/interface
- **Status:** Done (Slice 1): question text is inline (page-level toggle), buttons relabeled with a status explainer. Subcategory-only conflicts were already limited to hard-rule references inside the separation window; "Alternate subcategory" cards are kept.
- **Page:** Review page (Step 2: Record Concerns)
- **Issue:** The workflow for recording/confirming/dismissing conflicts is confusing. Question text isn't visible when evaluating conflicts. Unclear button functions.
- **Solution:**
  - Display question text whenever evaluating a question
  - Reconsider subcategory conflicts display (may not be valid unless tossup/bonus pair within window)
  - Clarify button labels and functions
- **Impact:** High — affects primary workflow

### 2. Advanced weight selection process needs better UX
- **Status:** New
- **Page:** Compare page (Advanced weight analysis)
- **Issue:** Difficult to understand what's happening. No way to reset to original values or get "best weights" suggestion.
- **Solution:**
  - Redesign interface for clarity
  - Add explanations of weight parameters
  - Add "Reset to Original" button
  - Add "Determine Best Weights" suggestion button
- **Impact:** High — complex feature needs clearer presentation

### 3. Audit page is confusing and needs redesign
- **Status:** New
- **Page:** Audit page
- **Issue:** Currently shows lexically-similar questions but doesn't actually investigate the proposed query. Unclear purpose.
- **Solution:**
  - Replace with manipulable packet table showing: packet, position, category, subcategory, alternate category
  - Remove query-based search (keep similarity review)
- **Impact:** High — page fundamentally unclear

---

## 🟠 High Priority (Medium-High Effort or High Usability Impact)

### 4. Export formatting and customization
- **Status:** New
- **Page:** Export page
- **Issue:** Missing bold/underline formatting in answer lines. Inconsistent fonts. Need flexible layout options.
- **Solution:**
  - Render bold and underline tags in answer text
  - Fix font inconsistencies
  - Add mode: bonus follows each tossup (instead of all tossups then all bonuses)
  - Add field customization for placement, sizes, and formatting
- **Impact:** Medium-High — export is critical deliverable

### 5. Add tabular summary and export
- **Status:** Done: Review now has a compact Cards/Table switch and packet-tag summary.
- **Page:** Review page
- **Issue:** No compact way to view progress and what's been packetized so far.
- **Solution:**
  - Create tabular view with: packet, question #, tossup/bonus, answer text, question text (toggle)
  - Make exportable
  - Show process and progress
- **Impact:** Medium — useful for progress tracking

### 6. Configure page tossup-bonus separation clarity
- **Status:** New
- **Page:** Configure page (bottom)
- **Issue:** Wording is unclear. Users unsure what the setting does.
- **Solution:**
  - Rewrite for clarity
  - Add example showing the separation behavior
- **Impact:** Medium (Low-Medium) — usability issue

---

## 🟡 Medium Priority (Moderate Effort, Improves Workflow)

### 7. Review page swap and conflict workflow improvements
These items work together to improve the conflict-resolution workflow:

#### 7a. Show soft-score change for suggested swaps
- **Status:** Done (Slice 2).
- Display score delta (Δ) alongside each suggested swap
- Help users understand impact of each option

#### 7b. Show more swap suggestions
- **Status:** Done (Slice 2).
- Add "Show more" button to reveal additional suggestions
- Current limit may hide useful alternatives

#### 7c. Find questions for manual swaps
- **Status:** Done (Slice 2).
- When no swaps suggested, quickly list other questions in same/alternate subcategory
- Help users find manual swap candidates

#### 7d. Make manual swapping easier
- **Status:** Done: manual moves include up/down, Move controls and drag-and-drop; moves share Undo/Redo history.
- Streamline UI for manual question swaps
- Clearer drag-and-drop or selection interface

#### 7e. Add Undo Swap
- **Status:** Done (Slice 2).
- Capability to reverse recent swaps
- Build in incrementally if needed

#### 7f. Combine repeated question-pair conflicts
- **Status:** Done (Slice 1): one card per pair with a pair-level status.
- Show each question pair once
- List all applicable conflict reasons together
- Reduce repetition and improve clarity

#### 7g. Rescore after resolving conflicts
- **Status:** Done (Slice 2).
- Rescore after each conflict resolution
- Show before-and-after score values
- Help user see impact of their fixes
- Note: Recalculation already updates soft score; review integration with workflow

#### 7h. Prioritize within-packet fixes for category clustering
- **Status:** Done (Slice 2).
- When suggesting swaps for category clustering issues
- Prefer swaps within the same packet (simpler)
- Better UX than cross-packet swaps

#### 7i. Unify conflict severity choices
- **Status:** Done: concern and linked-mark pair choices now use Not a conflict / Soft conflict / Hard conflict.
- **Page:** Review page (pair concerns and editor notes)
- **Issue:** The soft pair preference and the “Too similar” label are separate controls with different persistence and effects, making the choice unclear.
- **Solution:** Offer one explicit per-pair choice: **Not a conflict** (no constraint), **Soft conflict** (prefer separation but allow the pair together), or **Hard conflict** (prevent the pair sharing a packet in future reruns and drafts of the same question set). Explain the effect and persistence of each choice; report infeasibility rather than silently violating a hard conflict.
- **Impact:** Medium — clarifies and unifies conflict decisions

### 8. Display detected tags on Review page
- **Status:** Done: packet review shows detected era and region tags.
- **Page:** Review page
- **Issue:** No visibility into detected region, era, thematic tags
- **Solution:**
  - Show detected tags per question
  - Show packet-level tag summary
- **Impact:** Medium — helps user understand categorization decisions

### 9. Tossup/Bonus display improvements
- **Status:** Done: Cards/Table presentation is available under the manual review view.
- **Page:** Bottom of Review page
- **Issue:** Side-by-side layout is good but could be better organized
- **Solution:**
  - Add option for tabular packet view
  - Add dropdown to toggle full text display
  - Improve readability
- **Impact:** Low-Medium — nice-to-have improvement

### 10. Track packets needing review after question replacements
- **Status:** Done: swaps now identify and prominently list affected packets.
- **Page:** Review page
- **Issue:** When questions are added to packets, no tracking of review needed
- **Solution:**
  - Maintain pending conflicts list
  - Flag packets needing review when questions are replaced
  - Alert user to new conflicts introduced
- **Impact:** Medium — prevents missed conflicts

---

## 🟢 Low Priority (Nice-to-Have or Low Effort)

### 11. Add Undo/Redo and Revision History
- **Status:** Done: Manual placements now have bounded Undo/Redo history stored in project snapshots.
- **Features:**
  - Undo Swap button (simpler, focus here first)
  - Viewable revision history (future)
  - Restore to earlier checkpoint (future)
- **Impact:** Low — nice-to-have workflow feature

### 12. User-created checkpoints
- **Status:** New
- **Page:** Project workflow
- **Feature:** Let users save named checkpoints during work
- **Impact:** Low — advanced workflow feature

### 13. Add "cancel" button for long analyses
- **Status:** New
- **Page:** Compare page (and elsewhere)
- **Issue:** Some analyses take very long; no way to cancel
- **Solution:** Add cancel/interrupt button during long-running processes
- **Impact:** Low-Medium — improves responsiveness

### 14. Review flag needs visible feedback
- **Status:** Done: marked questions use an active Mark control, mark counts, badges and save/resolution feedback.
- **Page:** Review page
- **Issue:** Clicking flag icon shows no feedback. Purpose unclear.
- **Solution:**
  - Clarify purpose of flag feature
  - Add visual indicator when flag mode active
  - Improve UX or remove if unused
- **Impact:** Low — minor usability issue

### 15. Banners linger when no longer relevant
- **Status:** New
- **Page:** Compare page
- **Issue:** "Requires too many builds" banner stays visible after switching to valid option
- **Solution:** Auto-dismiss or timeout banners when condition no longer applies
- **Impact:** Low — cosmetic bug

### 16. Make editor mark resolution clearer
- **Status:** Done: Mark resolved/Reopen remains available in the editor and now reports success feedback.
- **Page:** Review page (editor marks)
- **Issue:** Unclear how to mark editor marks as resolved
- **Solution:**
  - Verify "Mark resolved" button works
  - Ensure it's discoverable in workflow
- **Impact:** Low — verify existing feature

### 17. Export leftover questions to separate file
- **Status:** New
- **Page:** Export page
- **Feature:** Add option to write leftover tossups and leftover bonuses to their own file
- **Impact:** Low — nice-to-have export option

### 18. Remove automatic browser saving
- **Status:** New
- **Page:** Project workflow
- **Issue:** The workspace is automatically saved in browser storage.
- **Solution:** Remove automatic browser autosave; decide separately whether explicit Download project / Open project should remain.
- **Impact:** To be determined

---

## Notes for Implementation

- **Quick wins:** Items 6, 14, 15, 16, 17 (mostly low-effort fixes)
- **Major refactors:** Items 1, 2, 3 (review page, compare page, audit page redesigns)
- **Feature clusters:** Item 7 (review workflow improvements; can be tackled incrementally)
- **Medium effort, good impact:** Items 4, 5, 10

---

## Entry Template (for new observations)

### Short title

- **Type:** Bug / Usability Issue / Feature / Suggestion
- **Page:** Location in app
- **Issue:** What's wrong or missing
- **Solution:** Proposed fix or feature
- **Impact:** Estimated importance
- **Status:** New / Discussed / Planned / In Progress / Fixed
- **Notes:** Optional details or screenshots

