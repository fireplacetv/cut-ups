# Backlog

The queue the agent factory works from (see `.claude/commands/next-task.md`).

**To change it, run `/backlog`** (see `.claude/commands/backlog.md`). Describe an idea or a
change in plain words. It shapes the item with you in conversation, splits big features into
sub-items with a plan doc, and opens one PR for you to merge once you say to file it. Hand edits
are fine too. Either way, `node tests/check-backlog.js` (part of `./tests/run-tests.sh` and CI)
checks the format below.

Each item is a `### B-NNN · Title` heading followed by `- **Status:**`, `- **Where:**`, an
optional `- **Problem:**`, and an `- **Acceptance check:**`. The acceptance check is what the
implementer builds to and the reviewer gates on, so it must be testable.

Two optional lines tie sub-items of a bigger feature together:
- `- **Depends on:** B-NNN, ...` lists items that must merge first. `/next-task` skips an item
  while any of them is still listed here. A dependency still listed must sit above the item.
- `- **Plan:** docs/plans/<slug>.md` points to the feature's design doc. The PR for the
  last item that points to a plan deletes the plan.

Statuses: `open` · `blocked`. A blocked item also carries a `- **Blocked:**` line saying why
and what unblocks it.

**Shipped items are deleted, not recorded here.** The implementer's commit deletes the item's
block, so merging the PR removes it from the queue. The merged PR is the record: its title
starts with the id and its body carries the item text, so
`gh pr list --state merged --search "B-001"` finds it, along with the why. The factory never
merges.

`main` keeps an item until its PR merges, so `/next-task` skips items that already have a
`claude/<id>` branch or an open PR.

**Order is priority; ids are just names.** `/next-task` takes the first `open` item in the
Open section, top to bottom. The id number says nothing about priority. Ids are permanent
labels, never renumbered and never reused (even after an item is deleted), because branches
(`claude/b-001-...`), PR titles and commit messages refer to them. To change priority, move
the item.

**Next id: B-012.** When you add an item, give it this id and bump this line in the same
commit. Two branches that each add an item both change this line, so git reports a merge
conflict and a duplicate id can't land unnoticed. Deleting an item never changes this line.

---

## Open

### B-004 · Export / download results
- **Status:** open
- **Where:** `src/ui.js`
- **Problem:** Results can only be copied out of the textarea by hand.
- **Acceptance check:** A button saves the current textarea content as a `.txt` file. No
  change to cut-up output. Manual UI check required.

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

