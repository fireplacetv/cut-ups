# Cut-Up Text Generator

A browser tool that rearranges text with cut-up techniques, after **Brion Gysin** and
**William S. Burroughs**.

**[Try it live](https://fireplacetv.github.io/cut-ups/)**

## What is a cut-up?

You cut a text into pieces and put the pieces back together in a new order. Gysin came up with
the method in the late 1950s, and Burroughs used it throughout his writing. They saw it as a way
to find connections in language that you would not find on purpose.

## Techniques

| Technique | What it does |
|-----------|--------------|
| **Quadrant** | Cuts the text down the middle and across into four quarters and shuffles them into a 2×2 grid. The text is cut as it is, line by line, with every space kept: nothing is wrapped first, so a paragraph on one line has nothing to cut (click **Wrap Text** first to break it into lines). The cut down the middle falls at the middle of the median line length and jags around any word it would split, so every word stays whole. Each quarter moves as a whole block, padded with white space so every character keeps its place within it, so the result can be wider than the text. With an odd number of lines the bottom quarters take the extra line, so the result can be one row longer. This is the closest to cutting a page with scissors. |
| **Fold-In** | Splits the lines into a first half and a second half and interleaves them, like folding a page down the middle and reading across the fold. |
| **Lines** | Shuffles the lines. Each line stays whole. |
| **Sentences** | Shuffles the sentences. Each sentence stays whole. |
| **Words** | Shuffles every word. This gives the most chaotic result. |

Each click applies the technique again to the current text, so you can keep clicking to get new
variations.

## Other tools

- **Line width** (40–120 characters): used by Wrap Text and Word Scramble. Quadrant, Fold-In and Lines cut your lines as they are, so click **Wrap Text** first to break a long paragraph into lines.
- **Wrap Text**: reflows the text at the current width and tidies extra spaces and blank rows,
  but keeps paragraph breaks.
- **Undo / Redo**: undoes or redoes the last change made by a button (one step).
- **Random**: adds a passage from the selected source to the end of the text. The arrow
  beside it chooses the source, which only selects it and renames the button; click Random
  to add a passage from it:
  - **Wikipedia**: a random article.
  - **Wikisource**: a random page of public-domain literature (novels, poems, speeches, letters).
  - **Federal Register**: abstracts of US government rules and notices from the last 30 days.

  Each is fetched from your browser through the source's public API.
- **Download .txt**: saves the current text as a file named with the date and time.
- **Help (?)**: explains each technique inside the app.

## Running locally

No build step and no dependencies: plain HTML, CSS and JavaScript modules. Browsers don't load
modules from `file://` URLs, so serve the folder instead of opening the file directly:

```bash
git clone https://github.com/fireplacetv/cut-ups.git
cd cut-ups
python -m http.server 8000
# open http://localhost:8000/
```

## Project structure

```
index.html          Entry point; loads initializeUI() from src/ui.js
src/
├── cutup.js        Pure text transformations (tokenize, shuffle, foldIn, cutUp, smartWrap)
├── ui.js           Event handlers and DOM updates
├── bar.js          The bar's edge fades and tooltip
├── sourceMenu.js   The Random button's source menu
├── popup.js        Places a popup above the bar
├── state.js        Selected method, width and Random source
├── history.js      Undo/redo stacks
├── export.js       Download filename and content
├── sources.js      The Random button's sources, in menu order
├── wikipedia.js    Random Wikipedia fetch and parsing
├── wikisource.js   Random Wikisource fetch and HTML cleanup
├── federalregister.js  Random Federal Register fetch
├── html.js         HTML entity decoding for the sources
├── constants.js    Shared constants
└── style.css
tests/
├── docker-tests.sh Runs every suite in Docker (what CI runs)
├── run-tests.sh    Runs every suite; docker-tests.sh runs it inside the image
├── quiet.sh        Runs one suite, printing only failures and summaries
├── Dockerfile      The test image: Node and Playwright's Chromium
├── regression/     Regression and source tests (Wikipedia, Wikisource, Federal Register), golden masters
├── browser/        Tests of the real page in headless Chromium (Playwright)
├── legacy/         Original tests, kept for reference only
└── TESTING.md      Testing guide
```

## Testing

```bash
./tests/docker-tests.sh    # all suites, in Docker
```

This needs only Docker: Node, the test runner and Chromium live in the image, which is built
on the first run and reused after that. Nothing is installed in your checkout or your home
directory. The app itself has no dependencies.

Without Docker (for example in a cloud sandbox), install the browser test runner on the host
and run the suites directly:

```bash
npm run setup --prefix tests/browser        # once
./tests/run-tests.sh                        # all suites
node tests/regression/test-regression.js    # regression suite only
node tests/browser/test-browser.js          # browser suite only
```

If the browser download is blocked, set `CHROMIUM_PATH` to an installed Chromium before the
setup (see [`tests/TESTING.md`](tests/TESTING.md)). Add `--quiet` to `run-tests.sh` or
`docker-tests.sh` to print only failures and summaries.

The browser suite loads the page at several widths and checks layout, controls, Undo/Redo,
Copy and Help. All suites run in CI on every pull request. See
[`tests/TESTING.md`](tests/TESTING.md) for golden masters and the refactoring workflow.

The tests check these rules for every technique:

- Shuffles never lose or add words, lines or sentences.
- Empty input returns empty output, and a single word comes back unchanged.
- The original input is never changed in place.

## Contributing

`main` is deployed to GitHub Pages. Make changes on a branch and open a pull request, and each
pull request gets its own preview site, linked in a comment. Run `./tests/docker-tests.sh` before
you open it. [`CLAUDE.md`](CLAUDE.md) has the detailed conventions, including how the quadrant
method avoids splitting words.

## Known issues

- **Quadrant's white space is deliberate.** It keeps each quarter's shape. Click **Wrap Text**
  afterward to reflow the result into even lines.
- **Sentence detection knows only a few abbreviations.** Every ".", "!" or "?" followed by a
  space ends a sentence, so cut-ups can be chained without sentences running together. Only
  "Dr.", "Mr.", "Mrs.", "Ms.", "St.", "e.g.", "i.e." and "vs." are exceptions: any other
  abbreviation or initial (like "Prof. Lee" or "William S. Burroughs") splits a sentence in two.

Found a bug or have an idea? [Open an issue](https://github.com/fireplacetv/cut-ups/issues).

## Credits

- **Brion Gysin**: came up with the cut-up technique
- **William S. Burroughs**: used and championed it, and developed the fold-in

> "When you cut into the present the future leaks out." — William S. Burroughs
