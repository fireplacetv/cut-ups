# Testing

This is the testing guide for the Cut-Up Text Generator. All commands run from the project
root unless a step says otherwise.

## Running the suites

### In Docker (what CI runs)

```bash
./tests/docker-tests.sh
```

This needs only Docker. It builds the test image from `tests/Dockerfile` on the first run
(Node, the pinned Playwright and its Chromium) and reuses it after that. It runs
`./tests/run-tests.sh` inside the image and exits with the suites' exit code. Nothing is
installed on the host. The only files it leaves in the checkout are the gitignored golden
masters in `tests/regression/`.

### Without Docker

In a cloud sandbox with no Docker daemon, for example, install the browser test runner on
the host once per checkout or worktree (`node_modules` is gitignored), then run the suites
directly:

```bash
npm run setup --prefix tests/browser

./tests/run-tests.sh                        # every suite
node tests/regression/test-regression.js    # one suite at a time
node tests/browser/test-browser.js
```

If Playwright's browser download is blocked (as in a sandboxed or cloud agent session on a limited
network), point `CHROMIUM_PATH` at a Chromium that is already installed before the setup,
and keep it set when you run the browser suite. The setup then skips the download and the
suite launches that Chromium:

```bash
export CHROMIUM_PATH=/opt/pw-browsers/chromium_headless_shell   # sandboxed or cloud agent sessions
```

### Quiet output

A full passing run prints about 63KB, nearly all of it `✓ PASS` lines. To print only
failures, errors and each suite's summary:

```bash
./tests/docker-tests.sh --quiet
./tests/run-tests.sh --quiet
./tests/quiet.sh node tests/regression/test-regression.js   # one suite; keeps its exit code
```

Agents always use these, and send `generate-golden-masters.js` output to `/dev/null` (its
`⚠` lines are expected).

## The suites

`run-tests.sh` regenerates the golden masters, then runs these in order. Each exits non-zero
on failure.

| Suite | What it checks |
|-------|----------------|
| `regression/test-regression.js` | The pure functions in `src/` and the invariants below. It also covers Quadrant's cut rules and approved layouts, Wrap Text, export, Undo/Redo history and styles. |
| `regression/test-wikipedia.js` | The Random button's Wikipedia source (`src/wikipedia.js`, `src/sourceText.js`), with a fake fetch, so no network |
| `regression/test-wikisource.js` | The Wikisource source (`src/wikisource.js`), with a fake fetch and the pages in `regression/fixtures/` |
| `regression/test-federal-register.js` | The Federal Register source (`src/federalregister.js`), with a fake fetch |
| `regression/test-docker-image.js` | That the `FROM` tag in `tests/Dockerfile` matches the `playwright` pin in `tests/browser/package.json` |
| `regression/test-test-tools.js` | `quiet.sh` and the browser suite's `CHROMIUM_PATH` launch option (`browser/launch-options.js`) |
| `browser/test-browser.js` | The real page in headless Chromium (Playwright): layout at 375-1600px (no sideways scrolling, a one-line status), controls, Undo/Redo, Copy, Help. It also loads `regression/test-ui-integration.html` and checks its results. |

Anything on the page a script can answer yes or no is tested in `test-browser.js`, not by
matching the source text of `index.html`, `style.css` or `ui.js`. Every bug found, by a
person or an agent, becomes a test once, so no later run has to find it again.

To move to a new Playwright version, change the pin in `tests/browser/package.json` (and
its lockfile) and the `FROM` tag in `tests/Dockerfile` together. `test-docker-image.js`
fails when they differ.

### Key invariants

These hold for every method. A violation is a bug.

- Word count is preserved (shuffle methods).
- Line count equals that of the input (Line Shuffle and Fold-In: nothing is wrapped first).
  Quadrant gives the input's own line count, or one more when that count is odd.
- Sentence count is preserved (sentence methods).
- Empty input returns empty output.
- A single token comes back unchanged.
- The original input is never mutated.

## Golden masters and refactoring

`regression/generate-golden-masters.js` runs every method on a set of inputs and writes
`golden-masters.json`: each input, its outputs (several runs for the random methods) and
the input's word count. It writes to its **current working directory**, so always run
it from `tests/regression`. The file lands there and is gitignored; never commit it or a
baseline copy.

For a refactor, or any change that should not alter output:

1. **Before:** capture a baseline.
   ```bash
   (cd tests/regression && node generate-golden-masters.js > /dev/null)
   cp tests/regression/golden-masters.json tests/regression/golden-masters.json.baseline
   ```
2. **Change** the code.
3. **Test:** `./tests/docker-tests.sh` (without Docker: `./tests/run-tests.sh`). This
   also regenerates `golden-masters.json`.
4. **Compare:**
   ```bash
   node tests/regression/compare-golden-masters.js tests/regression/golden-masters.json.baseline tests/regression/golden-masters.json
   ```

Use the comparison script, not `diff`. The shuffle methods are random, so their exact
strings differ between runs even on unchanged code. The script checks the input keys, the
input text and each run's word count, and compares Fold-In's output exactly. It exits 0
when they match. Every difference it reports must be explained by the change; anything else
is a bug.

## Adding tests

- **Pure functions:** add a check to `tests/regression/test-regression.js`.
- **Anything visible on the page** (elements, layout, clicks, focus, overflow): add a check
  to `tests/browser/test-browser.js`.
- For a behavior change, write the test first and confirm it fails before the change.

## CI

`.github/workflows/tests.yml` runs `./tests/docker-tests.sh` on every pull request and on
every push to `main`, so CI and your machine use the same image. `main` has no branch
protection, so a red check doesn't block a merge: look at it before merging.

## Legacy tests

`tests/legacy/` holds the original tests, kept for historical reference only. Don't edit
them or rely on them for validation.
