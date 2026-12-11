# Claude Code Configuration

Configuration and guidelines for Claude Code assistance in this project.

## Project Overview

**Cut-Up Text Generator** - A web-based tool for applying algorithmic text transformation techniques inspired by Burroughs & Gysin.

- **Type:** Web Application (Vanilla JavaScript)
- **Purpose:** Educational/experimental text manipulation
- **Audience:** Writers, artists, students exploring algorithmic creativity
- **Status:** Under active development with comprehensive testing

## Code Style & Conventions

### File Organization
- **Application code:** `src/` directory only
- **Tests:** `tests/` directory (regression tests in `regression/`, legacy tests in `legacy/`)
- **Documentation:** `docs/` directory and root `.md` files

### JavaScript Conventions

#### Pure Functions (src/cutup.js)
- All text transformation functions are pure (no side effects)
- Accept text and options, return transformed text
- Named clearly: `tokenize()`, `shuffle()`, `foldIn()`, `cutUp()`

#### DOM Interaction (src/ui.js)
- `index.html` (repo root) is the entry point and only imports `initializeUI()` from `src/ui.js`
- UI event handlers and DOM manipulation live in `src/ui.js`
- Selected method and width are held in `src/state.js`
- Functions update the `#input` textarea with results

#### Naming
- Methods: camelCase for functions, kebab-case for data attributes
- Variables: `selectedMethod`, `selectedWidth`, `textData`
- Constants: UPPERCASE (to be standardized via constants file)

### Comments
- Only for non-obvious logic or workarounds
- Document WHY, not WHAT (good names explain the what)
- Link to related issues/commits if relevant

## Testing

### Running Tests

```bash
# Quick validation
node tests/regression/test-regression.js

# Generate baseline (before refactoring)
node tests/regression/generate-golden-masters.js

# Browser-based UI tests
open tests/regression/test-ui-integration.html
```

### Test Framework

- **Regression suite** (`tests/regression/test-regression.js`) validates data preservation: 39 PASS checks across eight suites. Plus `test-wikipedia.js`. Both exit non-zero on failure.
- **15 UI integration tests** verify browser interactions
- **Golden masters** capture output baseline for comparison
- Tests are designed to catch bugs and regressions immediately

### Key Invariants (Always True)

These properties must hold across ALL methods:
- ✓ Word count preserved (shuffle methods)
- ✓ Line count preserved (line-based methods)
- ✓ Sentence count preserved (sentence methods)
- ✓ Empty input returns empty output
- ✓ Single token returns unchanged
- ✓ No mutation of original input

Violation of these = bug.

## Refactoring Guidelines

### Safe Refactoring Pattern

1. **Before:** `(cd tests/regression && node generate-golden-masters.js) && cp tests/regression/golden-masters.json tests/regression/golden-masters.json.baseline`
2. **Change:** Extract/consolidate/reorganize code
3. **Test:** `node tests/regression/test-regression.js`
4. **Compare:** `node tests/regression/compare-golden-masters.js tests/regression/golden-masters.json.baseline tests/regression/golden-masters.json`
   (Use the comparison script, not `diff`: shuffle methods are random, so exact strings differ between runs. The script checks input keys, input text, word counts, and exact output for fold-in.)
5. **Verify:** `open tests/regression/test-ui-integration.html`

The generator writes to the current working directory, so always run it from `tests/regression`.

### Known Issues to Preserve

- **Quadrant method word-splitting - FIXED.** `quadrantCut2D()` slices each wrapped line at a
  fixed character column (`midCol = Math.floor(lineWidth / 2)`), which used to frequently fall in
  the middle of a word. This is now fixed by `prepareQuadrantLines()` (src/cutup.js), which
  pre-processes lines before calling `quadrantCut2D()` (replacing the old
  `smartWrap(text, lineWidth).split('\n')` step):
  1. Let `halfWidth = Math.floor(lineWidth / 2)` and `contentWidth = halfWidth - 1` (one column
     reserved as a guaranteed separator - see below). Wrap the text with
     `smartWrap(text, contentWidth)` and split into "half-lines" - since `smartWrap` never breaks
     a word, every half-line already ends on a word boundary.
  2. Walk the half-lines pairing them up two at a time (`half[0]`+`half[1]`, `half[2]`+`half[3]`,
     ...) - *except* when a half-line is itself one word too long to fit in `halfWidth`
     (`left.length >= halfWidth`): that half-line can't be the *left* of a pair, since its own
     length would already carry past column `halfWidth` and the cut would land inside it. It's
     used as a lone *right* half instead, paired with a blank left column, and the half-line that
     would have paired with it is carried over to pair with the next one, so nothing is dropped.
  3. For each pair `(left, right)`, compose a full line as `left.padEnd(halfWidth) + right + ' '`.
     Because `left` is at most `contentWidth` (`halfWidth - 1`) characters (or blank, in the
     overlong case), `padEnd` is guaranteed to add at least one real space before `right` begins
     at column `halfWidth`. Appending (rather than truncating to width) is what keeps `right`
     intact no matter how long it is - `quadrantCut2D()`'s slice at `midCol` only ever cuts
     *before* `right` starts, never through it.
  4. Pass the composed lines into the existing `quadrantCut2D(lines, lineWidth)` unchanged. Since
     `midCol` equals `halfWidth` by construction, the slice at `midCol` always falls on a
     guaranteed space or the start of `right` - never inside a word.

  Two non-obvious bugs turned up while building this and are worth recording so they don't
  reappear in a future rewrite:
  - **Reserved column (step 1/3).** An earlier version wrapped half-lines to `halfWidth` directly
    (no reserved column). That fixed mid-word slicing but introduced word-gluing: whenever a
    half-line happened to fill exactly to `halfWidth`, `padEnd` became a no-op and the last word
    of `left` glued directly onto the first word of `right` with no separator at all (e.g.
    `"two"` + `"kappa"` -> `"twokappa"`). Reserving one column guarantees `padEnd` always has at
    least one space to add.
  - **Trailing space (step 3).** `quadrantCut2D()` shuffles the four quadrant fragments as whole
    groups and reassembles rows by directly concatenating whichever fragment lands in each
    position - so a fragment from the *right* half of one row can end up placed first in a
    reassembled row, immediately before a fragment from a completely different original row. A
    right-type fragment at or past `halfWidth` in length (which the overlong-word case in step 2
    deliberately allows) got nothing from `quadrantCut2D()`'s own `padEnd(midCol)` in that
    position, so it glued onto whatever followed (e.g. `"epsilon"` + `"zeta"` ->
    `"epsilonzeta"`). Appending a guaranteed trailing space to every composed line fixes this: it
    always ends up as part of the *right* fragment, so every right fragment - not just every left
    fragment - is guaranteed to end in a real space, regardless of where it's shuffled to.

  This intentionally does **not** include a whitespace cleanup pass afterward - the padding
  spaces from step 3 and any ragged gaps introduced by the quadrant shuffle are left in the
  output as-is. Use the "Wrap Text" tool (`smartWrap()`, which reflows the text and tidies its
  whitespace) manually afterward if a cleaner-looking result is wanted; it is not applied
  automatically.

  Verified with a regression test (`tests/regression/test-regression.js`, "quadrant never splits
  or glues words across a spread of widths") plus ad hoc randomized trials across hundreds of
  width/input combinations, including deliberately overlong words - zero split or glued tokens
  observed.

- **Quadrant method row-count mismatch - FIXED (B-001).** With an odd number N of composed lines,
  `quadrantCut2D()` used to give the top half k lines and the bottom half k+1, then pad every
  quadrant to k+1. The output had N+1 rows, a blank cell mid-block, and sometimes a fully blank
  row. No words were dropped; the defect was the extra row and the blank space. For example,
  `cutUp('a1 b2 c3 d4 e5 f6 g7 h8 i9 j10', 'quadrant', {lineWidth: 10})` composes 5 lines but
  returned 6 rows. The fix: when N is odd, the last composed line is held out of the shuffle and
  appended unchanged as the last output row. The four quadrants are built from the remaining
  2k lines, so they all have k lines and need no padding rows. Even N is unchanged. The held-out
  line keeps its trailing space from `prepareQuadrantLines()` and sits on its own row, so it
  cannot glue onto anything.
- The regression test "quadrant output has one row per composed line and no blank rows"
  (`tests/regression/test-regression.js`) failed on the code before the fix (N+1 rows for every
  odd N) and guards against this coming back.
- **Still open (not B-001):** a single word of length `>= halfWidth` becomes a composed line with a
  blank left half. When two of these blank halves are shuffled into the same row, that row is
  fully blank. This only happens at narrow widths where such words exist (for example 15 or less
  with words of 7 or more characters). No words are lost.

### High-Priority Refactoring

Items 1-4 are done in the current code (`src/ui.js`, `src/constants.js`, no duplicate functions
in `index.html`, no `pageWidth` left). They were verified and closed as B-008 to B-011.

1. ~~Consolidate duplicate code~~ - done
2. ~~Separate concerns into a UI controller~~ - done (`src/ui.js`)
3. ~~Standardize parameters~~ - done (`segmentCount` only)
4. ~~Add constants file~~ - done (`src/constants.js`)
5. **Input validation** - Validate all function inputs at boundaries (open: a GitHub issue, formerly B-002)

### Low-Priority (Nice-to-Have)

- Performance optimization for large texts
- Better sentence detection (currently naive regex)
- Configuration UI for method-specific options
- Export/download results
- Undo/redo history

## Project Context

### Origin & Purpose

This tool explores creative writing techniques developed by William S. Burroughs and Brion Gysin. The cut-up method is both a literary technique and a conceptual framework for thinking about rearrangement and emergence.

### Current Development

- **Branch:** `main` is the development branch. Feature work goes on `claude/<slug>` branches and merges by PR.
- **Testing:** the Node suites run in CI on every PR (`.github/workflows/tests.yml`).
- **Deploy:** `main` is published to the root of the `gh-pages` branch (`.github/workflows/pages.yml`), which GitHub Pages serves. Each PR from this repo gets a preview at `<pages-url>/pr-preview/pr-<N>/` (`.github/workflows/pr-preview.yml`), linked in a PR comment and removed when the PR closes.
- **Next:** whichever open GitHub issue the user picks (see Agent Workflow).

## Agent Workflow

Feature and fix work is done by a repeatable loop of Claude Code agents:

- **Backlog:** the open GitHub issues. Each issue has `### Where`, `### Problem` and
  `### Acceptance check` sections (`.github/ISSUE_TEMPLATE/backlog-item.yml`). Labels:
  `needs-ui-check`, `blocked`, `epic`. Big features are an `epic` issue whose body is the plan,
  with sub-issues, and "blocked by" links say what must merge first. Ids are issue numbers;
  older items and PRs refer to `B-NNN` ids, and each migrated issue says which one it was.
- **Priority:** the user's call, made outside the repo (for example on a project board). No
  command picks the next item.
- **Intake:** `/backlog <idea or changes in plain words>` shapes issues with the user in
  conversation and files them only once they say to. It splits big features into an epic with
  sub-issues. `/backlog` with no arguments reviews the open issues.
- **Run:** `/implement <N>` implements issue `#N`. It refuses closed, `blocked` or `epic`
  issues, issues still blocked by an open issue, and issues already in flight.
- **Agents:** `.claude/agents/implementer.md` implements one issue on its own
  `claude/<N>-<slug>` branch and runs a `/simplify` pass on its diff before committing, and
  `.claude/agents/reviewer.md` reviews it read-only. When an issue has the `needs-ui-check`
  label or manual UI checks, `.claude/agents/tester.md` runs them in a real browser and reports
  with screenshots. A tester FAIL opens the PR as a draft.
- **Gate:** the test suites must pass. The golden-master diff must be explained by the issue.
  Browser-only behavior is flagged "needs manual UI check" and is not gated.
- **Merge:** agents never merge and never push to `main`. The PR body says `Closes #N`, so the
  issue closes when the user merges the PR. The closed issue and its merged PR are the record.
- **Check-ins and PR watch:** `/implement` posts a status line every 2 minutes while an agent
  runs (`.claude/scripts/heartbeat.sh`). After the PR opens it watches it
  (`.claude/scripts/watch-pr.sh`) and reports failed checks, conflicts and comments. It fixes
  nothing until the user asks. On merge it syncs `main` and removes the issue's worktrees and
  local branch.

### Team

- **Primary Dev:** Derrick Low
- **GitHub:** `@fireplacetv`

## Claude Guidelines

### When Reviewing Code

- Prioritize data preservation over elegance
- Test assumptions with regression tests
- Check for unintended side effects
- Verify all methods still pass invariant checks

### When Suggesting Changes

- Provide diff-friendly changes (small, focused edits)
- Suggest test cases for new features
- Consider LLM-readability: clear names, no implicit state
- Explain WHY a change is better, not just that it works

### When Stuck

- Run regression tests to see what broke
- Compare current output with `golden-masters.json.baseline`
- Check test error messages for clues
- Verify assumptions with actual test runs

## Useful Commands

```bash
# Navigate to project
cd /Users/fireplacetv/git/fireplacetv/cut-ups

# Test before refactoring
(cd tests/regression && node generate-golden-masters.js)
cp tests/regression/golden-masters.json tests/regression/golden-masters.json.baseline
node tests/regression/test-regression.js

# Work on feature
git checkout -b claude/your-feature

# Test during work
node tests/regression/test-regression.js

# Verify before PR
./tests/run-tests.sh
node tests/regression/compare-golden-masters.js tests/regression/golden-masters.json.baseline tests/regression/golden-masters.json

# View tests in browser
python -m http.server 8000
open http://localhost:8000/tests/regression/test-ui-integration.html
```

## Files NOT to Touch Without Discussion

- `tests/legacy/test.js` - Original tests (historical reference only)
- `tests/legacy/test-simple.html` - Original UI test (historical reference)

These are kept for reference and should not be modified or relied upon for validation.

## Questions or Clarifications?

When in doubt:
1. Check `README.md` for project overview
2. Read `tests/TESTING.md` for testing approach
3. Run `node tests/regression/test-regression.js` to validate assumptions
4. Look at recent commits for context on recent changes
