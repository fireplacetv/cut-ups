# Backlog

The queue the agent factory works from (see `.claude/commands/next-task.md`).

Each item has an id, a status, a description, and an **acceptance check**. An item is
done only when its acceptance check passes and the PR is merged by the user.

Statuses: `open` · `review` (committed on its `claude/` branch, awaiting review or PR) · `blocked` · `done`

Only the user sets `done`. The factory never merges. The implementer sets `review` on its own
branch. `main` shows `open` until that PR merges, so `/next-task` skips items that already have
a `claude/<id>` branch.

---

## Open

### B-004 · Export / download results
- **Status:** open
- **Where:** `src/ui.js`
- **Problem:** Results can only be copied out of the textarea by hand.
- **Acceptance check:** A button saves the current textarea content as a `.txt` file. No
  change to cut-up output. Manual UI check required.

### B-001 · Quadrant row-count mismatch
- **Status:** review
- **Where:** `quadrantCut2D()` in `src/cutup.js`
- **Problem:** With an odd number N of composed lines, the top half gets k lines and the bottom
  half k+1. Every quadrant is padded to k+1 lines, so the output has N+1 rows, a blank cell
  mid-block, and sometimes a fully blank row. No words are dropped. Example:
  `cutUp('a1 b2 c3 d4 e5 f6 g7 h8 i9 j10', 'quadrant', {lineWidth: 10})` composes 5 lines but
  returns 6 rows. `prepareQuadrantLines()` fixed splitting and gluing but does not address this.
- **Acceptance check:** For a spread of widths and inputs with an odd number of composed lines,
  the quadrant output has exactly as many rows as composed lines, contains no fully blank rows,
  and every input word appears exactly once. The test must fail on main before the fix.
  Golden-master diffs must be explained.
- **Note:** The original check (every word appears exactly once) could not fail on `main`,
  because `quadrantCut2D()` never dropped words. The check was reworded to test the row count.
  The new test fails on `main` for every odd composed-line count.

### B-002 · Input validation at function boundaries
- **Status:** open
- **Where:** `cutUp()`, `tokenize()`, `smartWrap()`, `cleanWhitespace()` in `src/cutup.js`
- **Problem:** `cutUp()` validates the method name only. Non-string text, non-finite widths and
  unknown units are not rejected at the boundary.
- **Acceptance check:** Non-string text and non-positive or non-finite widths throw a clear
  `Error`. Empty string still returns empty output. Valid calls produce output identical to the
  golden masters (no diff).

### B-003 · Better sentence detection
- **Status:** open
- **Where:** sentence tokenizing in `src/cutup.js` (naive regex today)
- **Problem:** Sentence splitting breaks on abbreviations and decimals.
- **Acceptance check:** Sentence count is preserved for inputs containing "Dr.", "e.g.", "3.5"
  and ellipses. Add those cases as regression tests. Golden masters may change only for inputs
  that contain those patterns, and the diff must show that.

### B-005 · Undo / redo history
- **Status:** open
- **Where:** `src/state.js`, `src/ui.js`
- **Acceptance check:** Each transformation pushes the prior text onto a history stack. Undo
  and redo restore it. Covered by a unit test of the history module, with the DOM kept out of it.
  Manual UI check required.

### B-006 · Performance for large texts
- **Status:** open
- **Where:** `tokenize()`, `shuffle()`, `reassemble()` in `src/cutup.js`
- **Acceptance check:** Add a benchmark script under `tests/regression/` that times each method
  on a 1 MB input. Record the baseline in the PR. Output must not change (no golden-master diff).

### B-007 · Configuration UI for method-specific options
- **Status:** open
- **Where:** `src/ui.js`, `src/constants.js`
- **Acceptance check:** Options such as the quadrant method's segment behavior are exposed in
  the UI with defaults equal to today's behavior. Golden masters unchanged at defaults.
  Manual UI check required.

---

## Done (verify, then close)

These were listed as high-priority in CLAUDE.md. The code now shows them done. Each should be
confirmed by its acceptance check and then marked `done`.

### B-008 · Consolidate duplicate code
- **Status:** done (verify)
- **Evidence:** `index.html` now contains no `function` definitions; `src/` holds the logic.

### B-009 · Separate concerns into a UI controller
- **Status:** done (verify)
- **Evidence:** `src/ui.js` exports `initializeUI()`; `index.html` imports it.

### B-010 · Add a constants file
- **Status:** done (verify)
- **Evidence:** `src/constants.js` exists; `src/ui.js` and `src/cutup.js` import from it.

### B-011 · Standardize parameters (`pageWidth` vs `segmentCount`)
- **Status:** done (verify)
- **Evidence:** `pageWidth` no longer appears in `src/` or in the regression tests.
  Only `segmentCount` is referenced.
