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

**Next id: B-018.** When you add an item, give it this id and bump this line in the same
commit. Two branches that each add an item both change this line, so git reports a merge
conflict and a duplicate id can't land unnoticed. Deleting an item never changes this line.

---

## Open

### B-016 · Append Random Wikipedia text instead of replacing the input
- **Status:** open
- **Where:** `performInsertWikipedia()` in `src/ui.js`, a new pure helper `appendSourceText()` in `src/wikipedia.js`
- **Problem:** The Random Wikipedia button replaces whatever is in the textarea, so you can't
  build up several sources to cut together, which is the point of the tool. The user can
  delete text they don't want themselves.
- **Acceptance check:** Clicking Random Wikipedia appends the fetched text (title line
  included) to the end of the textarea, separated from the existing text by one blank line.
  Existing text is unchanged except that its trailing whitespace is trimmed before the
  separator. If the textarea is empty or whitespace-only, the fetched text goes in alone with
  no leading blank lines. On a fetch error the textarea is unchanged. The join logic is a pure
  `appendSourceText(existing, added)` with regression tests in
  `tests/regression/test-wikipedia.js`: empty existing, whitespace-only existing, existing with
  and without trailing newlines, and the input strings not mutated. After an insert the
  textarea is scrolled to the end so the new text is visible. Golden masters: no diff. Manual
  UI check required: two clicks in a row leave two titled articles in the textarea, separated
  by a blank line, with the original text still above them.

### B-017 · Make Random Wikipedia text long enough to cut up
- **Status:** open
- **Where:** `fetchRandomWikipediaText()`, `filterUsableSections()` in `src/wikipedia.js`, `src/constants.js`
- **Problem:** The button inserts one random section of a random article, and any section of
  40 characters or more counts. Stubs and short sections often give one or two sentences,
  which is too little to cut up.
- **Acceptance check:** Each insert comes from one article and has at least
  `WIKIPEDIA_MIN_WORDS` words (default 150, defined in `src/constants.js`), not counting the
  title line. The text starts at a random usable section and adds the following usable
  sections of the same article, in order and whole, until it reaches the minimum. If the
  starting section is near the end, earlier sections may be added to reach the minimum. If the
  whole article is still short, another article is tried, up to 3 articles per click. If none
  reaches the minimum, the longest one found is inserted rather than showing an error. One
  click never mixes two articles. Regression tests in `tests/regression/test-wikipedia.js`
  use a fake `fetchImpl` (no network) and an injected RNG to cover: a long section returned
  alone, short sections combined until the minimum, a stub then a long article (the long one
  is used), three stubs (the longest is used, no error), and sections never cut mid-text.
  Golden masters: no diff. Manual UI check required: about 10 clicks in the browser each insert
  at least 150 words.

### B-012 · Open help in an in-page panel instead of a separate page
- **Status:** open
- **Where:** `index.html`, `help.html`, `src/ui.js` (`helpToggle` handler), `src/style.css`, `README.md`
- **Plan:** `docs/plans/ui-revamp.md`
- **Problem:** The Help button navigates to `help.html` (`src/ui.js` sets `window.location.href`),
  which takes the user away from their text. Help should open inside the app.
- **Acceptance check:** Help opens in a native `<dialog>` in `index.html` (opened with
  `showModal()`). It contains all of `help.html`'s content (the intro, the five method sections
  with their examples, and the tips). `help.html` is deleted, and nothing in the repo links to
  it any more (the `README.md` file tree included). The dialog closes with its close button and
  with Esc, and focus then returns to the Help button. Opening and closing help leaves the
  textarea's content and the selected method unchanged. At 375px wide the dialog fits the
  viewport with no sideways scrolling and scrolls inside itself. At 1280px it is centered with
  a readable max width. Golden masters: no diff. Manual UI check required.

### B-013 · Restyle the app with a new visual design
- **Status:** open
- **Where:** `src/style.css`, `index.html`
- **Depends on:** B-012
- **Plan:** `docs/plans/ui-revamp.md`
- **Problem:** The app uses a generic blue-and-slate look that has nothing to do with the
  cut-up technique.
- **Acceptance check:** `src/style.css` follows the visual direction in the plan doc. Every
  color, font family and border radius is a custom property defined once in `:root`, and grep
  finds no hex, `rgb()` or named color outside that block. Body text, labels and button text
  meet WCAG AA contrast (4.5:1) against their backgrounds, measured from the computed colors.
  The textarea stays monospace, because the quadrant output's columns depend on it. Fonts are
  system stacks only: loading the page makes no font or other third-party requests. Every
  button, the slider and the textarea show a visible focus style when reached with Tab. Every
  element id that `src/ui.js` looks up still exists, and every control works as before. At
  375px and 1280px there is no sideways scrolling, and the PR includes screenshots at both
  widths. Golden masters: no diff. Manual UI check required.

### B-014 · Group the toolbar and show the selected technique
- **Status:** open
- **Where:** `index.html` `.controls-panel`, `src/ui.js` (method button handler), `src/style.css`
- **Depends on:** B-013
- **Plan:** `docs/plans/ui-revamp.md`
- **Problem:** Techniques, formatting and in/out actions sit in one flat row, and nothing shows
  which technique was last applied.
- **Acceptance check:** The controls form three labeled groups (`role="group"` with an
  accessible name). They are **Technique** (the five method buttons), **Format** (width slider,
  Wrap Text, Clean Whitespace) and **Source & export** (Random Wikipedia, Download .txt). No
  method button is pressed on load. After a method is clicked, that button has
  `aria-pressed="true"` and a distinct style, and every other method button has
  `aria-pressed="false"`. At 375px the groups stack, every control is at least 44px tall, and
  there is no sideways scrolling. At 1280px all three groups fit in one row. Element ids are
  unchanged, and every control works as before. Golden masters: no diff. Manual UI check
  required.

### B-015 · Link to the GitHub repo from the app header
- **Status:** open
- **Where:** `index.html` `.header-content`, `src/style.css`
- **Depends on:** B-013
- **Problem:** The app gives no way to reach the source repo, so visitors to the GitHub Pages
  site can't find the code, file issues or contribute.
- **Acceptance check:** `index.html` has exactly one
  `<a href="https://github.com/fireplacetv/cut-ups">` in the header, with visible text
  "GitHub", next to the Help button. It opens in a new tab (`target="_blank" rel="noopener"`)
  and uses the same button style as Help. Any new color, font or radius comes from the
  custom properties in `:root` that B-013 sets up. No JavaScript changes. Golden masters: no
  diff. Existing suites pass. Manual UI check required: at 1280px and 375px the link is
  visible in the header beside Help, without wrapping it or causing sideways scrolling. On
  mobile it is at least 44px tall. It can be reached with Tab and shows the focus ring.
  Clicking it opens the repo in a new tab, and the textarea's content is unchanged.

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
- **Depends on:** B-014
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
- **Depends on:** B-014
- **Acceptance check:** Options such as the quadrant method's segment behavior are exposed in
  the UI with defaults equal to today's behavior. Golden masters unchanged at defaults.
  Manual UI check required.

