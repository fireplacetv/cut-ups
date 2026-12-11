import { cutUp, tokenize, smartWrap, reassemble } from '../../src/cutup.js';
import { buildExportFilename, buildExportPayload } from '../../src/export.js';
import { createHistory, record, undo, redo } from '../../src/history.js';
import { HISTORY_LIMIT } from '../../src/constants.js';
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

// Each case exercises one method against the invariants documented in
// CLAUDE.md ("Key Invariants"): word/sentence count preservation, and
// exact-match behavior for empty/single-chunk input. `checksWordCount` and
// `checksSentenceCount` opt a case into the corresponding invariant check
// below; `expected` opts into an exact string match instead.
const testCases = [
  {
    name: 'quadrant with standard text',
    input: 'The quick brown fox\njumps over the lazy dog\nand runs away',
    method: 'quadrant',
    options: { lineWidth: 80 },
    checksWordCount: true,
  },
  {
    name: 'word-scramble preserves word list',
    input: 'apple banana cherry date',
    method: 'word-scramble',
    checksWordCount: true,
  },
  {
    name: 'fold-in interleaves lines',
    input: 'line1\nline2\nline3\nline4',
    method: 'fold-in',
    checksWordCount: true,
  },
  {
    name: 'line-shuffle preserves lines',
    input: 'first line\nsecond line\nthird line',
    method: 'line-shuffle',
    checksWordCount: true,
  },
  {
    name: 'sentence-shuffle preserves sentences',
    input: 'First sentence. Second sentence. Third sentence.',
    method: 'sentence-shuffle',
    checksSentenceCount: true,
  },
  {
    name: 'empty input returns empty',
    input: '',
    method: 'word-scramble',
    expected: ''
  },
  {
    name: 'single word returns input',
    input: 'hello',
    method: 'word-scramble',
    expected: 'hello'
  },
  {
    name: 'single line returns input',
    input: 'hello world',
    method: 'line-shuffle',
    expected: 'hello world'
  },
];

function countWords(text) {
  return text.split(/\s+/).filter(w => w.length > 0).length;
}

// Counts sentence terminators rather than reusing cutup.js's tokenize(),
// so this check stays an independent verification of the sentence-shuffle
// invariant instead of testing the implementation against itself.
function countSentences(text) {
  return text.match(/[.!?]+/g)?.length || 0;
}

/**
 * Runs all testCases against cutUp() and logs pass/fail per case plus a
 * summary. Intended to be run directly via `node tests/regression/test-regression.js`.
 * @returns {boolean} True if every test case passed.
 */
function runRegressionTests() {
  console.log('=== REGRESSION TESTS ===\n');

  let passed = 0;
  let failed = 0;

  testCases.forEach(test => {
    try {
      const result = cutUp(test.input, test.method, test.options || {});

      // Test: Word count preservation
      if (test.checksWordCount) {
        const resultWords = countWords(result);
        const inputWords = countWords(test.input);
        if (resultWords !== inputWords) {
          throw new Error(
            `Word count mismatch: expected ${inputWords}, got ${resultWords}`
          );
        }
      }

      // Test: Sentence count preservation
      if (test.checksSentenceCount) {
        const resultSentences = countSentences(result);
        const inputSentences = countSentences(test.input);
        if (resultSentences !== inputSentences) {
          throw new Error(
            `Sentence count mismatch: expected ${inputSentences}, got ${resultSentences}`
          );
        }
      }

      // Test: Exact match
      if (test.expected !== undefined) {
        if (result !== test.expected) {
          throw new Error(
            `Output mismatch:\nExpected: "${test.expected}"\nGot: "${result}"`
          );
        }
      }

      console.log(`✓ PASS: ${test.name}`);
      passed++;
    } catch (err) {
      console.log(`✗ FAIL: ${test.name}`);
      console.log(`  Error: ${err.message}\n`);
      failed++;
    }
  });

  console.log(`\n=== SUMMARY ===`);
  console.log(`Passed: ${passed}`);
  console.log(`Failed: ${failed}`);
  console.log(`Total: ${passed + failed}`);

  return failed === 0;
}

// Cases for smartWrap() (the "Wrap Text" tool), exercised separately from the
// cutUp() suite above since it isn't a cut-up method. Each case supplies a custom
// `check(result)` that throws on failure, mirroring the invariant checks
// used for cutUp() cases.
const smartWrapTestCases = [
  {
    name: 'collapses wide gaps between words',
    input: 'The     quick   brown      fox',
    width: 80,
    check: result => {
      if (result !== 'The quick brown fox') {
        throw new Error(`Expected gaps collapsed, got: "${result}"`);
      }
    },
  },
  {
    name: 'caps runs of 3+ linebreaks at 2',
    input: 'First paragraph.\n\n\n\n\nSecond paragraph.',
    width: 80,
    check: result => {
      if (result !== 'First paragraph.\n\nSecond paragraph.') {
        throw new Error(`Expected linebreaks capped at 2, got: "${result}"`);
      }
    },
  },
  {
    name: 'preserves a single paragraph break',
    input: 'First paragraph text here.\n\nSecond paragraph text here.',
    width: 80,
    check: result => {
      const breaks = result.match(/\n{2,}/g) || [];
      if (breaks.length !== 1 || breaks[0] !== '\n\n') {
        throw new Error(`Expected exactly one "\\n\\n" break, got: "${result}"`);
      }
    },
  },
  {
    name: 'preserves word count',
    input: 'alpha    beta\ngamma\n\n\ndelta      epsilon',
    width: 80,
    check: result => {
      const inputWords = countWords('alpha beta gamma delta epsilon');
      const resultWords = countWords(result);
      if (resultWords !== inputWords) {
        throw new Error(`Word count mismatch: expected ${inputWords}, got ${resultWords}`);
      }
    },
  },
  {
    name: 'empty input returns empty',
    input: '',
    width: 80,
    check: result => {
      if (result !== '') {
        throw new Error(`Expected empty output, got: "${result}"`);
      }
    },
  },
  {
    name: 'drops a paragraph made only of spaces',
    input: 'a\n\n   \n\nb',
    width: 80,
    check: result => {
      if (result !== 'a\n\nb') {
        throw new Error(`Expected "a\\n\\nb", got: ${JSON.stringify(result)}`);
      }
    },
  },
  {
    name: 'trims leading and trailing blank lines',
    input: '\n\n \t\n\nalpha beta\n\ngamma\n\n\t \n\n\n',
    width: 80,
    check: result => {
      if (result !== 'alpha beta\n\ngamma') {
        throw new Error(`Expected "alpha beta\\n\\ngamma", got: ${JSON.stringify(result)}`);
      }
    },
  },
  {
    // Quadrant pads with spaces, so its output is the main thing Wrap Text tidies.
    name: 'wrapped quadrant output at width 40 has no whitespace-only line and keeps every word',
    input: (() => {
      const quadrantInput = 'The quick brown fox jumps over the lazy dog. A journey of a thousand miles ' +
        'begins with a single step.\n\nTo be or not to be, that is the question. All that glitters is not gold.';
      return cutUp(quadrantInput, 'quadrant', { lineWidth: 40 });
    })(),
    width: 40,
    check: (result, input) => {
      const blankLine = result.split('\n').find(line => line.length > 0 && line.trim() === '');
      if (blankLine !== undefined) {
        throw new Error(`Found a whitespace-only line in: ${JSON.stringify(result)}`);
      }
      if (/\n\s*\n\s*\n/.test(result)) {
        throw new Error(`Found two blank lines in a row in: ${JSON.stringify(result)}`);
      }
      if (countWords(result) !== countWords(input)) {
        throw new Error(`Word count mismatch: expected ${countWords(input)}, got ${countWords(result)}`);
      }
    },
  },
];

/**
 * Runs all smartWrapTestCases against smartWrap() and logs
 * pass/fail per case plus a summary.
 * @returns {boolean} True if every test case passed.
 */
function runSmartWrapTests() {
  console.log('\n=== WRAP TEXT TESTS ===\n');

  let passed = 0;
  let failed = 0;

  smartWrapTestCases.forEach(test => {
    try {
      const result = smartWrap(test.input, test.width);
      test.check(result, test.input);
      console.log(`✓ PASS: ${test.name}`);
      passed++;
    } catch (err) {
      console.log(`✗ FAIL: ${test.name}`);
      console.log(`  Error: ${err.message}\n`);
      failed++;
    }
  });

  console.log(`\n=== SUMMARY ===`);
  console.log(`Passed: ${passed}`);
  console.log(`Failed: ${failed}`);
  console.log(`Total: ${passed + failed}`);

  return failed === 0;
}

// Guards against regressing the fix for reassemble()'s missing 'quadrant'
// case, which previously fell through to the default `chunks.join('')` and
// concatenated grid rows with no separator at all — losing every row break
// and gluing words together wherever a row filled exactly to its padded
// width. See tests below for the direct reassemble() check and an
// integration check that cutUp('quadrant') produces real line breaks.
const reassembleTestCases = [
  {
    name: 'reassemble joins quadrant rows with newlines',
    check: () => {
      const result = reassemble(['row1', 'row2', 'row3'], 'quadrant');
      if (result !== 'row1\nrow2\nrow3') {
        throw new Error(`Expected rows joined by newline, got: "${result}"`);
      }
    },
  },
  {
    name: 'cutUp quadrant output contains line breaks',
    check: () => {
      const input = 'The quick brown fox\njumps over the lazy dog\nand runs away\ninto the forest at night';
      const result = cutUp(input, 'quadrant', { lineWidth: 20 });
      if (!result.includes('\n')) {
        throw new Error(`Expected quadrant output to contain line breaks, got: "${result}"`);
      }
    },
  },
];

/**
 * Runs all reassembleTestCases and logs pass/fail per case plus a summary.
 * @returns {boolean} True if every test case passed.
 */
function runReassembleTests() {
  console.log('\n=== REASSEMBLE TESTS ===\n');

  let passed = 0;
  let failed = 0;

  reassembleTestCases.forEach(test => {
    try {
      test.check();
      console.log(`✓ PASS: ${test.name}`);
      passed++;
    } catch (err) {
      console.log(`✗ FAIL: ${test.name}`);
      console.log(`  Error: ${err.message}\n`);
      failed++;
    }
  });

  console.log(`\n=== SUMMARY ===`);
  console.log(`Passed: ${passed}`);
  console.log(`Failed: ${failed}`);
  console.log(`Total: ${passed + failed}`);

  return failed === 0;
}

// Guards against regressing the prepareQuadrantLines() fix for quadrant's
// word-splitting bug: quadrantCut2D() cuts each line at a fixed character
// column, which used to frequently land in the middle of a word (or, in an
// earlier version of the fix, glue two adjacent words together with no
// separator when a half-line filled exactly to its wrap width). Each case
// runs cutUp('quadrant') many times across a spread of widths and asserts
// every whitespace-separated token in the output is one of the known
// vocabulary words - a corrupted (split or glued) token won't match any of
// them. The vocabulary words are chosen so no two can concatenate into a
// third: this is not an exhaustive check, but exact-match golden strings
// aren't possible since quadrantCut2D()'s quadrant shuffle is randomized.
const QUADRANT_VOCAB = [
  'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta',
  'iota', 'kappa', 'lambda', 'sigma', 'omega', 'quokka', 'narwhal',
];

function randomQuadrantText(wordCount) {
  const words = [];
  for (let i = 0; i < wordCount; i++) {
    words.push(QUADRANT_VOCAB[Math.floor(Math.random() * QUADRANT_VOCAB.length)]);
  }
  return words.join(' ');
}

const quadrantWordIntegrityTestCases = [
  {
    name: 'quadrant never splits or glues words across a spread of widths',
    check: () => {
      const vocabSet = new Set(QUADRANT_VOCAB);
      const widths = [10, 15, 20, 24, 31, 40, 55, 80];

      for (const lineWidth of widths) {
        for (let trial = 0; trial < 5; trial++) {
          const input = randomQuadrantText(20 + trial * 3);
          const result = cutUp(input, 'quadrant', { lineWidth });
          const tokens = result.split(/\s+/).filter(t => t.length > 0);

          for (const token of tokens) {
            if (!vocabSet.has(token)) {
              throw new Error(
                `lineWidth ${lineWidth}: corrupted token "${token}" in output "${result}" for input "${input}"`
              );
            }
          }
        }
      }
    },
  },
  {
    // B-001: with an odd number N of composed lines, the bottom half used to
    // get one more line than the top, every quadrant was padded to that
    // length, and the output had N + 1 rows with a blank cell mid-block
    // (and, whenever the two shorter quadrants shared a row band, a fully
    // blank row). The extra line is now held out of the shuffle and
    // appended as the last row, so row count must equal composed line count.
    name: 'quadrant output has one row per composed line and no blank rows',
    check: () => {
      // Known case worked out by hand: at lineWidth 10 the half-line wrap
      // width is 4, so each token is its own half-line: 10 half-lines,
      // paired into 5 composed lines.
      const fixed = [
        { input: 'a1 b2 c3 d4 e5 f6 g7 h8 i9 j10', lineWidth: 10, composed: 5 },
      ];

      // Generated cases use unique tokens of one fixed length (TOKEN_LEN) so
      // the composed line count has a closed form independent of
      // cutup.js: each half-line (wrap width halfWidth - 1) holds
      // floor(halfWidth / (TOKEN_LEN + 1)) tokens, and half-lines pair up
      // two per composed line. Every token must be shorter than halfWidth at
      // the smallest width: a token of length >= halfWidth becomes its own
      // composed line with a blank left half, and two of those shuffled
      // side by side make a fully blank row for a reason unrelated to the
      // row-count bug.
      const TOKEN_LEN = 4;
      const widths = [10, 13, 20, 24, 31, 40, 55, 80];
      const generated = [];
      for (const lineWidth of widths) {
        const halfWidth = Math.floor(lineWidth / 2);
        const perHalfLine = Math.floor(halfWidth / (TOKEN_LEN + 1));
        for (let wordCount = 2; wordCount <= 60; wordCount += 3) {
          const tokens = [];
          for (let i = 0; i < wordCount; i++) {
            tokens.push('w' + String(i).padStart(TOKEN_LEN - 1, '0'));
          }
          const halfLines = Math.ceil(wordCount / perHalfLine);
          generated.push({
            input: tokens.join(' '),
            lineWidth,
            composed: Math.ceil(halfLines / 2),
          });
        }
      }

      const cases = [...fixed, ...generated];
      const oddCases = cases.filter(c => c.composed % 2 === 1 && c.composed >= 3);
      if (oddCases.length < 20) {
        throw new Error(`Expected at least 20 odd composed-line cases, got ${oddCases.length}`);
      }

      for (const { input, lineWidth, composed } of cases) {
        if (composed < 2) continue; // single composed line: input returned unchanged
        const inputWords = input.split(/\s+/).sort();

        for (let trial = 0; trial < 10; trial++) {
          const result = cutUp(input, 'quadrant', { lineWidth });
          const rows = result.split('\n');
          const where = `lineWidth ${lineWidth}, ${composed} composed lines, input "${input}"`;

          if (rows.length !== composed) {
            throw new Error(
              `${where}: expected ${composed} rows, got ${rows.length}:\n${JSON.stringify(rows)}`
            );
          }
          const blankRow = rows.findIndex(row => row.trim() === '');
          if (blankRow !== -1) {
            throw new Error(`${where}: row ${blankRow} is blank:\n${JSON.stringify(rows)}`);
          }
          const outputWords = result.split(/\s+/).filter(w => w.length > 0).sort();
          if (JSON.stringify(outputWords) !== JSON.stringify(inputWords)) {
            throw new Error(`${where}: output words differ from input words:\n${JSON.stringify(rows)}`);
          }
        }
      }
    },
  },
];

/**
 * Runs all quadrantWordIntegrityTestCases and logs pass/fail per case plus a summary.
 * @returns {boolean} True if every test case passed.
 */
function runQuadrantWordIntegrityTests() {
  console.log('\n=== QUADRANT WORD INTEGRITY TESTS ===\n');

  let passed = 0;
  let failed = 0;

  quadrantWordIntegrityTestCases.forEach(test => {
    try {
      test.check();
      console.log(`✓ PASS: ${test.name}`);
      passed++;
    } catch (err) {
      console.log(`✗ FAIL: ${test.name}`);
      console.log(`  Error: ${err.message}\n`);
      failed++;
    }
  });

  console.log(`\n=== SUMMARY ===`);
  console.log(`Passed: ${passed}`);
  console.log(`Failed: ${failed}`);
  console.log(`Total: ${passed + failed}`);

  return failed === 0;
}

// Cases for the pure export helpers behind the "Download .txt" button
// (src/export.js). The Blob/anchor download itself is DOM-only and needs a
// manual browser check. Dates are built from local components so the
// expected filenames hold in any timezone.
const EXPORT_TEST_DATE = new Date(2026, 0, 2, 3, 4, 5);

const exportTestCases = [
  {
    name: 'export filename is zero-padded local timestamp ending in .txt',
    check: () => {
      const name = buildExportFilename(EXPORT_TEST_DATE);
      if (name !== 'cut-up-2026-01-02-030405.txt') {
        throw new Error(`Unexpected filename: "${name}"`);
      }
      const late = buildExportFilename(new Date(2026, 11, 31, 23, 59, 58));
      if (late !== 'cut-up-2026-12-31-235958.txt') {
        throw new Error(`Unexpected filename: "${late}"`);
      }
    },
  },
  {
    name: 'export payload content is the text unchanged (spacing, blank lines, unicode)',
    check: () => {
      const quadrantOutput = cutUp('a1 b2 c3 d4 e5 f6 g7 h8 i9 j10', 'quadrant', { lineWidth: 10 });
      const inputs = [
        quadrantOutput,
        '  leading and trailing spaces  \n\n\nafter blank lines\n',
        'em dash \u2014 caf\u00e9 \u65e5\u672c\r\nCRLF line',
      ];
      inputs.forEach(text => {
        const original = text.slice();
        const payload = buildExportPayload(text, EXPORT_TEST_DATE);
        if (payload.content !== original) {
          throw new Error(`Content changed: ${JSON.stringify(payload.content)} !== ${JSON.stringify(original)}`);
        }
        if (text !== original) {
          throw new Error('Input text was mutated');
        }
        if (payload.filename !== buildExportFilename(EXPORT_TEST_DATE)) {
          throw new Error(`Unexpected payload filename: "${payload.filename}"`);
        }
        if (payload.mimeType !== 'text/plain;charset=utf-8') {
          throw new Error(`Unexpected MIME type: "${payload.mimeType}"`);
        }
      });
    },
  },
  {
    name: 'export helpers do not mutate the date',
    check: () => {
      const date = new Date(EXPORT_TEST_DATE.getTime());
      buildExportPayload('text', date);
      if (date.getTime() !== EXPORT_TEST_DATE.getTime()) {
        throw new Error('Date was mutated');
      }
    },
  },
];

/**
 * Runs all exportTestCases and logs pass/fail per case plus a summary.
 * @returns {boolean} True if every test case passed.
 */
function runExportTests() {
  console.log('\n=== EXPORT TESTS ===\n');

  let passed = 0;
  let failed = 0;

  exportTestCases.forEach(test => {
    try {
      test.check();
      console.log(`✓ PASS: ${test.name}`);
      passed++;
    } catch (err) {
      console.log(`✗ FAIL: ${test.name}`);
      console.log(`  Error: ${err.message}\n`);
      failed++;
    }
  });

  console.log(`\n=== SUMMARY ===`);
  console.log(`Passed: ${passed}`);
  console.log(`Failed: ${failed}`);
  console.log(`Total: ${passed + failed}`);

  return failed === 0;
}

// Undo/redo history (#45, src/history.js). Written against HISTORY_LIMIT, not
// a literal 1, so they still hold if the limit is raised. Button clicks and
// the disabled states in a real page are browser-only.
const historyTestCases = [
  {
    name: 'record, undo and redo round-trip the text',
    check: () => {
      const history = record(createHistory(), 'before');
      const undone = undo(history, 'after');
      if (undone?.text !== 'before') {
        throw new Error(`undo returned ${JSON.stringify(undone?.text)}, expected "before"`);
      }
      if (undone.history.undo.length !== 0 || undone.history.redo.length !== 1) {
        throw new Error(`after undo: ${JSON.stringify(undone.history)}`);
      }
      const redone = redo(undone.history, undone.text);
      if (redone?.text !== 'after') {
        throw new Error(`redo returned ${JSON.stringify(redone?.text)}, expected "after"`);
      }
      if (redone.history.undo.length !== 1 || redone.history.redo.length !== 0) {
        throw new Error(`after redo: ${JSON.stringify(redone.history)}`);
      }
      if (undo(redone.history, redone.text)?.text !== 'before') {
        throw new Error('undo after redo did not return "before"');
      }
    },
  },
  {
    name: 'a new record clears the redo stack',
    check: () => {
      const undone = undo(record(createHistory(), 'a'), 'b');
      const history = record(undone.history, 'c');
      if (history.redo.length !== 0) {
        throw new Error(`redo stack not cleared: ${JSON.stringify(history.redo)}`);
      }
      if (redo(history, 'd') !== null) {
        throw new Error('redo after a new record should return nothing');
      }
    },
  },
  {
    name: 'each stack keeps at most HISTORY_LIMIT entries, dropping the oldest first',
    check: () => {
      const texts = Array.from({ length: HISTORY_LIMIT + 2 }, (_, i) => `text ${i}`);
      let history = texts.reduce((acc, text) => record(acc, text), createHistory());
      if (JSON.stringify(history.undo) !== JSON.stringify(texts.slice(-HISTORY_LIMIT))) {
        throw new Error(`undo stack ${JSON.stringify(history.undo)}, expected the newest ${HISTORY_LIMIT}`);
      }
      // Undo everything, newest first, then check redo is capped the same way.
      let current = 'current';
      const restored = [];
      for (let step = undo(history, current); step; step = undo(history, current)) {
        restored.push(step.text);
        history = step.history;
        current = step.text;
      }
      if (JSON.stringify(restored) !== JSON.stringify(texts.slice(-HISTORY_LIMIT).reverse())) {
        throw new Error(`undo restored ${JSON.stringify(restored)}`);
      }
      if (history.redo.length !== HISTORY_LIMIT) {
        throw new Error(`redo stack has ${history.redo.length} entries, expected ${HISTORY_LIMIT}`);
      }
      const step = undo({ undo: ['x'], redo: Array(HISTORY_LIMIT).fill('old') }, 'newest');
      if (step.history.redo.length !== HISTORY_LIMIT || step.history.redo.at(-1) !== 'newest') {
        throw new Error(`redo at the limit: ${JSON.stringify(step.history.redo)}`);
      }
    },
  },
  {
    name: 'undo and redo on empty stacks return nothing',
    check: () => {
      const empty = createHistory();
      if (undo(empty, 'text') !== null || redo(empty, 'text') !== null) {
        throw new Error('expected null from undo/redo on an empty history');
      }
    },
  },
  {
    name: 'history functions do not mutate the history passed in',
    check: () => {
      const history = record(createHistory(), 'a');
      const snapshot = JSON.stringify(history);
      record(history, 'b');
      const undone = undo(history, 'c');
      const undoneSnapshot = JSON.stringify(undone.history);
      redo(undone.history, 'a');
      if (JSON.stringify(history) !== snapshot || JSON.stringify(undone.history) !== undoneSnapshot) {
        throw new Error('a history object was mutated');
      }
    },
  },
  {
    name: 'Undo and Redo buttons start disabled and are wired in src/ui.js',
    check: () => {
      const html = readRepoFile('index.html');
      ['undoButton', 'redoButton'].forEach(id => {
        const tag = html.match(new RegExp(`<button id="${id}"[^>]*>`))?.[0];
        if (!tag || !/\sdisabled[\s>]/.test(tag)) {
          throw new Error(`#${id} is missing or not disabled on load`);
        }
      });
      const ui = readRepoFile('src/ui.js');
      if (!/from '\.\/history\.js'/.test(ui)) {
        throw new Error('src/ui.js does not use src/history.js');
      }
      if (/\bHISTORY_LIMIT\b/.test(ui)) {
        throw new Error('src/ui.js should not depend on HISTORY_LIMIT');
      }
    },
  },
];

/**
 * Runs all historyTestCases and logs pass/fail per case plus a summary.
 * @returns {boolean} True if every test case passed.
 */
function runHistoryTests() {
  console.log('\n=== HISTORY TESTS ===\n');

  let passed = 0;
  let failed = 0;

  historyTestCases.forEach(test => {
    try {
      test.check();
      console.log(`✓ PASS: ${test.name}`);
      passed++;
    } catch (err) {
      console.log(`✗ FAIL: ${test.name}`);
      console.log(`  Error: ${err.message}\n`);
      failed++;
    }
  });

  console.log(`\n=== SUMMARY ===`);
  console.log(`Passed: ${passed}`);
  console.log(`Failed: ${failed}`);
  console.log(`Total: ${passed + failed}`);

  return failed === 0;
}

// Static checks for help living in a <dialog> in index.html (issue #39)
// instead of a separate help page. Opening, closing, Esc and focus
// return are browser-only and need a manual check in a real browser.
const REPO_ROOT = new URL('../../', import.meta.url);
const readRepoFile = path => readFileSync(new URL(path, REPO_ROOT), 'utf8');
// Split so this file doesn't match its own search for the old page.
const OLD_HELP_PAGE = 'help' + '.html';
const HELP_SECTION_HEADINGS = [
  '<h2>About Cut-Up Techniques</h2>',
  '<h3>Quadrant Cut (2D)</h3>',
  '<h3>Fold-In</h3>',
  '<h3>Line Shuffle</h3>',
  '<h3>Sentence Shuffle</h3>',
  '<h3>Word Scramble</h3>',
  '<h3>Tips</h3>',
];
const HELP_WORDS_BEFORE_TRIM = 621;

const helpDialogTestCases = [
  {
    name: 'the separate help page is gone',
    check: () => {
      if (existsSync(new URL(OLD_HELP_PAGE, REPO_ROOT))) {
        throw new Error(`${OLD_HELP_PAGE} still exists`);
      }
    },
  },
  {
    name: 'index.html has a help dialog holding every help section',
    check: () => {
      const html = readRepoFile('index.html');
      const dialog = html.match(/<dialog id="helpDialog"[\s\S]*?<\/dialog>/);
      if (!dialog) {
        throw new Error('no <dialog id="helpDialog"> in index.html');
      }
      if (!dialog[0].includes('<form method="dialog">')) {
        throw new Error('help dialog has no <form method="dialog"> close button');
      }
      const missing = HELP_SECTION_HEADINGS.filter(heading => !dialog[0].includes(heading));
      if (missing.length > 0) {
        throw new Error(`help dialog is missing: ${missing.join(', ')}`);
      }
      if ((dialog[0].match(/class="method-help"/g) || []).length !== 5) {
        throw new Error('help dialog should have exactly five method sections');
      }
    },
  },
  {
    // Issue #57: the help must stay at most half its word count before the trim.
    name: 'help text is trimmed and does not mention Clean Whitespace',
    check: () => {
      const content = readRepoFile('index.html').match(/<div class="help-content">([\s\S]*?)<\/dialog>/)[1];
      const words = content.replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean);
      if (words.length > HELP_WORDS_BEFORE_TRIM / 2) {
        throw new Error(`help has ${words.length} words, expected at most ${HELP_WORDS_BEFORE_TRIM / 2}`);
      }
      if (/clean whitespace/i.test(content)) {
        throw new Error('help still mentions Clean Whitespace');
      }
    },
  },
  {
    // Issue #57: the old example only reordered whole lines.
    name: 'the Quadrant help example moves whole quarters of the input',
    check: () => {
      const section = readRepoFile('index.html').match(/<h3>Quadrant Cut \(2D\)<\/h3>[\s\S]*?<\/div>\s*<\/div>\s*<\/div>/)[0];
      const [input, output] = [...section.matchAll(/<pre>([\s\S]*?)<\/pre>/g)].map(m => m[1].split('\n'));
      const midCol = Math.floor(Number(section.match(/width (\d+)/)[1]) / 2);
      const quarters = lines => {
        const half = lines.length / 2;
        const cut = rows => [rows.map(l => l.slice(0, midCol).trim()), rows.map(l => l.slice(midCol).trim())];
        return [...cut(lines.slice(0, half)), ...cut(lines.slice(half))].map(q => q.join('|'));
      };
      const before = quarters(input);
      const after = quarters(output);
      if ([...before].sort().join('/') !== [...after].sort().join('/')) {
        throw new Error('output is not the four input quarters rearranged');
      }
      if (before.some((quarter, i) => quarter === after[i])) {
        throw new Error('example should move every quarter');
      }
    },
  },
  {
    name: 'the Help button opens the dialog as a modal',
    check: () => {
      const ui = readRepoFile('src/ui.js');
      if (!ui.includes('helpDialog.showModal()')) {
        throw new Error('src/ui.js does not call helpDialog.showModal()');
      }
    },
  },
  {
    name: 'no tracked file links to the old help page',
    check: () => {
      const grep = spawnSync('git', ['grep', '-l', '-F', OLD_HELP_PAGE], { cwd: REPO_ROOT, encoding: 'utf8' });
      // git grep exits 1 when nothing matches; anything else is a match or an error.
      if (grep.status !== 1) {
        throw new Error(`still referenced in: ${grep.stdout.trim() || grep.stderr.trim()}`);
      }
    },
  },
];

/**
 * Runs all helpDialogTestCases and logs pass/fail per case plus a summary.
 * @returns {boolean} True if every test case passed.
 */
function runHelpDialogTests() {
  console.log('\n=== HELP DIALOG TESTS ===\n');

  let passed = 0;
  let failed = 0;

  helpDialogTestCases.forEach(test => {
    try {
      test.check();
      console.log(`✓ PASS: ${test.name}`);
      passed++;
    } catch (err) {
      console.log(`✗ FAIL: ${test.name}`);
      console.log(`  Error: ${err.message}\n`);
      failed++;
    }
  });

  console.log(`\n=== SUMMARY ===`);
  console.log(`Passed: ${passed}`);
  console.log(`Failed: ${failed}`);
  console.log(`Total: ${passed + failed}`);

  return failed === 0;
}

// Static checks on the restyle (#40). Contrast, focus rings and sideways
// scrolling are browser-only and need a manual check in a real browser.
const COLOR_LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(|\b(?:white|black|red|green|blue|gray|grey|silver|navy|maroon|orange|yellow|purple|transparent|currentcolor)\b(?!-)/i;

// The stylesheet with its :root block and comments removed.
function stylesOutsideRoot() {
  return readRepoFile('src/style.css')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/:root\s*\{[^}]*\}/, '');
}

// The icon-only text actions (#63), in toolbar order, with the name each
// button's title and aria-label must carry.
const TEXT_ACTION_BUTTONS = [
  ['undoButton', 'Undo'],
  ['redoButton', 'Redo'],
  ['copyButton', 'Copy'],
  ['clearButton', 'Clear'],
  ['downloadButton', 'Download .txt'],
];

const styleTestCases = [
  {
    name: 'no color literal outside :root in src/style.css',
    check: () => {
      const hits = stylesOutsideRoot().split('\n').filter(line => COLOR_LITERAL.test(line));
      if (hits.length > 0) {
        throw new Error(`color literals outside :root: ${hits.map(line => line.trim()).join(' | ')}`);
      }
    },
  },
  {
    name: 'every font-family and border-radius outside :root is a custom property',
    check: () => {
      const hits = stylesOutsideRoot().match(/(?:font-family|border-radius)\s*:[^;]*;/g)
        ?.filter(decl => !/:\s*var\(--[\w-]+\)\s*;/.test(decl)) ?? [];
      if (hits.length > 0) {
        throw new Error(`not a custom property: ${hits.join(' | ')}`);
      }
    },
  },
  {
    name: 'the textarea stays monospace and the stylesheet loads nothing external',
    check: () => {
      const css = readRepoFile('src/style.css');
      if (!/--font-mono:[^;]*\bmonospace;/.test(css)) {
        throw new Error('--font-mono does not end in the generic monospace family');
      }
      if (!/textarea\s*\{[^}]*font-family:\s*var\(--font-mono\)/.test(css)) {
        throw new Error('textarea does not use var(--font-mono)');
      }
      if (/@import|@font-face|url\(/.test(css)) {
        throw new Error('src/style.css loads an external resource');
      }
    },
  },
  {
    name: 'every element id src/ui.js looks up exists in index.html',
    check: () => {
      const html = readRepoFile('index.html');
      const ids = [...readRepoFile('src/ui.js').matchAll(/getElementById\('([^']+)'\)/g)].map(m => m[1]);
      const missing = ids.filter(id => !html.includes(`id="${id}"`));
      if (ids.length === 0 || missing.length > 0) {
        throw new Error(`missing ids: ${missing.join(', ') || '(no lookups found)'}`);
      }
    },
  },
  // Toolbar groups (#41, #63). Layout at 375px and 1280px is browser-only.
  {
    name: 'the controls form four labeled groups holding the right controls',
    check: () => {
      const html = readRepoFile('index.html');
      const expected = {
        Technique: ['data-method="quadrant"', 'data-method="fold-in"', 'data-method="line-shuffle"',
          'data-method="sentence-shuffle"', 'data-method="word-scramble"'],
        Format: ['id="widthSlider"', 'id="wrapButton"'],
        Source: ['id="wikipediaButton"'],
        Text: TEXT_ACTION_BUTTONS.map(([id]) => `id="${id}"`),
      };
      // Each group runs from its opening tag to the next group or the end of the panel.
      const groups = [...html.matchAll(/role="group" aria-labelledby="(\w+)"([\s\S]*?)(?=role="group"|<div class="input-panel)/g)];
      if (groups.length !== 4) {
        throw new Error(`expected 4 role="group" elements, found ${groups.length}`);
      }
      groups.forEach(([, labelId, body], index) => {
        const label = body.match(new RegExp(`id="${labelId}"[^>]*>([^<]+)<`))?.[1];
        const wanted = Object.keys(expected)[index];
        if (label !== wanted) {
          throw new Error(`group ${index + 1} is named "${label}", expected "${wanted}"`);
        }
        const missing = expected[wanted].filter(attr => !body.includes(attr));
        if (missing.length > 0) {
          throw new Error(`${wanted} group is missing: ${missing.join(', ')}`);
        }
      });
      // The Text group's buttons appear in the listed order.
      const textGroup = groups[3][2];
      const order = [...textGroup.matchAll(/<button id="(\w+)"/g)].map(m => m[1]);
      const wantedOrder = TEXT_ACTION_BUTTONS.map(([id]) => id);
      if (order.join() !== wantedOrder.join()) {
        throw new Error(`Text group buttons are ${order.join(', ')}, expected ${wantedOrder.join(', ')}`);
      }
    },
  },
  // Icon-only text actions (#63). Tooltips, clipboard and 44px targets are browser-only.
  {
    name: 'each text action is an icon button named by title and aria-label, and Copy and Clear are wired',
    check: () => {
      const html = readRepoFile('index.html');
      TEXT_ACTION_BUTTONS.forEach(([id, name]) => {
        const [, tag, inner] = html.match(new RegExp(`(<button id="${id}"[^>]*>)([\\s\\S]*?)</button>`)) ?? [];
        if (!tag) {
          throw new Error(`#${id} is missing`);
        }
        if (!tag.includes(`title="${name}"`) || !tag.includes(`aria-label="${name}"`)) {
          throw new Error(`#${id} needs title and aria-label "${name}"`);
        }
        if (!/<svg[^>]*currentColor/.test(inner) || inner.replace(/<svg[\s\S]*?<\/svg>/g, '').trim() !== '') {
          throw new Error(`#${id} should hold only an inline currentColor <svg>`);
        }
      });
      const ui = readRepoFile('src/ui.js');
      if (!/copyButton\.addEventListener\('click'/.test(ui) || !/navigator\.clipboard\.writeText\(/.test(ui)) {
        throw new Error('src/ui.js does not wire copyButton to navigator.clipboard.writeText');
      }
      if (!/clearButton\.addEventListener\('click', \(\) => setInputText\(''\)\)/.test(ui)) {
        throw new Error("src/ui.js does not wire clearButton to setInputText('')");
      }
      if (!/id="copyStatus"[^>]*role="status"/.test(html)) {
        throw new Error('#copyStatus is missing or not a role="status" live region');
      }
    },
  },
  {
    name: 'no method button is pressed on load and a click marks only the clicked one',
    check: () => {
      const buttons = readRepoFile('index.html').match(/<button class="btn btn-method"[^>]*>/g) ?? [];
      if (buttons.length !== 5 || !buttons.every(tag => tag.includes('aria-pressed="false"'))) {
        throw new Error('every method button should start with aria-pressed="false"');
      }
      if (!/setAttribute\('aria-pressed'/.test(readRepoFile('src/ui.js'))) {
        throw new Error('src/ui.js does not set aria-pressed on the method buttons after a click');
      }
      if (!/\.btn-method\[aria-pressed="true"\]\s*\{/.test(readRepoFile('src/style.css'))) {
        throw new Error('src/style.css has no distinct style for the pressed method button');
      }
    },
  },
];

/**
 * Runs all styleTestCases and logs pass/fail per case plus a summary.
 * @returns {boolean} True if every test case passed.
 */
function runStyleTests() {
  console.log('\n=== STYLE TESTS ===\n');

  let passed = 0;
  let failed = 0;

  styleTestCases.forEach(test => {
    try {
      test.check();
      console.log(`✓ PASS: ${test.name}`);
      passed++;
    } catch (err) {
      console.log(`✗ FAIL: ${test.name}`);
      console.log(`  Error: ${err.message}\n`);
      failed++;
    }
  });

  console.log(`\n=== SUMMARY ===`);
  console.log(`Passed: ${passed}`);
  console.log(`Failed: ${failed}`);
  console.log(`Total: ${passed + failed}`);

  return failed === 0;
}

export {
  runRegressionTests,
  runSmartWrapTests,
  runReassembleTests,
  runQuadrantWordIntegrityTests,
  runExportTests,
  runHistoryTests,
  runHelpDialogTests,
  runStyleTests,
};

// Only auto-run when this file is executed directly (e.g. `node
// test-regression.js`), not when imported by another test module.
if (import.meta.url === `file://${process.argv[1]}`) {
  const regressionSuccess = runRegressionTests();
  const smartWrapSuccess = runSmartWrapTests();
  const reassembleSuccess = runReassembleTests();
  const quadrantWordIntegritySuccess = runQuadrantWordIntegrityTests();
  const exportSuccess = runExportTests();
  const historySuccess = runHistoryTests();
  const helpDialogSuccess = runHelpDialogTests();
  const styleSuccess = runStyleTests();
  process.exit(
    regressionSuccess && smartWrapSuccess && reassembleSuccess && quadrantWordIntegritySuccess &&
      exportSuccess && historySuccess && helpDialogSuccess && styleSuccess
      ? 0
      : 1
  );
}
