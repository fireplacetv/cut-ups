import * as cutupModule from '../../src/cutup.js';
import { buildExportFilename, buildExportPayload } from '../../src/export.js';
import { createHistory, record, undo, redo } from '../../src/history.js';
import { HISTORY_LIMIT, METHODS, METHOD_TO_UNIT, DEFAULT_INPUT_TEXT, SENTENCE_ABBREVIATIONS } from '../../src/constants.js';
import { readFileSync } from 'node:fs';
import * as constants from '../../src/constants.js';
import { SOURCES } from '../../src/sources.js';
import { getSelectedSource, setSelectedSource } from '../../src/state.js';
import { fetchRandomWikipediaText } from '../../src/wikipedia.js';

// Loaded here rather than imported at the top, so a missing module fails only
// its own tests. Importing it in Node, where there is no DOM, must not throw.
const cutAnimationModule = await import('../../src/cutAnimation.js').catch(error => ({ loadError: error }));

// Read through the module namespace so a missing export fails only the tests
// that use it, not the whole file at import time.
const { cutUp, tokenize, smartWrap, reassemble, wrapLongLines } = cutupModule;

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
    // Fold-In's tooltip says it "Interleaves the lines of the two halves"
    // (#85), so the description can't drift from what the code does.
    name: 'fold-in interleaves the lines of the two halves: lines 1..4 give 1 3 2 4',
    input: '1\n2\n3\n4',
    method: 'fold-in',
    expected: '1\n3\n2\n4',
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
    // Wrap Text reflows Quadrant's spaced-out rows into even lines.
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
// and gluing words together across rows. Quadrant's rows now join through the
// 'line' unit (#133), and the old 'quadrant' unit throws. See tests below for
// the direct reassemble() check and an integration check that
// cutUp('quadrant') produces real line breaks.
const reassembleTestCases = [
  {
    name: "reassemble no longer accepts a 'quadrant' unit; Quadrant's rows join with newlines through its METHOD_TO_UNIT unit, 'line' (#133)",
    check: () => {
      expectValidationError(() => reassemble(['row1', 'row2', 'row3'], 'quadrant'), 'unit');
      let message = null;
      try {
        reassemble(['a', 'b'], 'segment');
      } catch (err) {
        message = err.message;
      }
      if (message === null || !["'word'", "'line'", "'sentence'"].every(name => message.includes(name))) {
        throw new Error(`Expected reassemble(..., 'segment') to throw naming 'word', 'line' and 'sentence', got: ${message}`);
      }
      if (METHOD_TO_UNIT.quadrant !== 'line') {
        throw new Error(`Expected METHOD_TO_UNIT.quadrant to be 'line', got ${JSON.stringify(METHOD_TO_UNIT.quadrant)}`);
      }
      const result = reassemble(['row1', 'row2', 'row3'], METHOD_TO_UNIT.quadrant);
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

// Quadrant (#99) cuts the lines of wrapLongLines(text, lineWidth) down the
// middle, moves the cut around any word it would split, and lays the four
// quadrants out as a 2x2 grid of whole blocks, padded so every quadrant keeps
// its shape (the owner's review on PR #110). PRs #21 and #28 fixed split words and glued words in
// the old padded layout; these cases keep them fixed. Every line is cut, the
// last one too, so an odd count can give one more row (the owner's second
// comment on PR #110 replaced #28's held-out last line).
// The seeded runs cut random texts at every width from 4 to 120 and check
// every whitespace-separated token of the output is one of the known
// vocabulary words - a split or glued token won't match any of them. The
// vocabulary words are chosen so no two can concatenate into a third: this is
// not an exhaustive check, but exact-match golden strings aren't possible
// since quadrantCut2D()'s quadrant shuffle is randomized.
const QUADRANT_VOCAB = [
  'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta',
  'iota', 'kappa', 'lambda', 'sigma', 'omega', 'quokka', 'narwhal',
];
const QUADRANT_WIDTHS = Array.from({ length: 120 - 4 + 1 }, (_, i) => 4 + i);
const QUADRANT_SEEDS = [1, 2, 3];

function randomQuadrantText(wordCount) {
  const words = [];
  for (let i = 0; i < wordCount; i++) {
    words.push(QUADRANT_VOCAB[Math.floor(Math.random() * QUADRANT_VOCAB.length)]);
  }
  return words.join(' ');
}

// Random-vocabulary text with line breaks of its own, as a person might type
// or paste it: blank lines, whitespace-only lines, leading and trailing
// spaces, doubled spaces and tabs between words, and lines of any length.
// Quadrant takes it as it is (owner on PR #110), so every character of it
// must come through.
function randomQuadrantLines(wordCount) {
  const spaces = () => ' '.repeat(1 + Math.floor(Math.random() * 4));
  return randomQuadrantText(wordCount).split(' ').reduce((text, word, i) => {
    if (i === 0) return word;
    const r = Math.random();
    let gap = ' ';
    if (r < 0.05) gap = '\n\n';
    else if (r < 0.08) gap = `\n${spaces()}\n`;
    else if (r < 0.25) gap = `${Math.random() < 0.3 ? spaces() : ''}\n${Math.random() < 0.3 ? spaces() : ''}`;
    else if (r < 0.3) gap = '  ';
    else if (r < 0.32) gap = '\t';
    return text + gap + word;
  }, '');
}

// Calls check once per seeded run: each seed, each width from 4 to 120, and
// texts long enough to make several lines: one already broken into lines of
// at most lineWidth, and one with lines of its own of any length. Quadrant
// cuts both as they are.
function forEachQuadrantRun(check) {
  for (const seed of QUADRANT_SEEDS) {
    withSeededRandom(seed, () => {
      for (const lineWidth of QUADRANT_WIDTHS) {
        for (let trial = 0; trial < 3; trial++) {
          const wordCount = Math.ceil(lineWidth / 2) + 10 + trial * 15;
          for (const input of [wrapLongLines(randomQuadrantText(wordCount), lineWidth), randomQuadrantLines(wordCount)]) {
            const plan = cutupModule.planCutUp(input, 'quadrant', { lineWidth });
            check({ input, lineWidth, plan, result: plan.after, where: `seed ${seed}, lineWidth ${lineWidth}, input ${JSON.stringify(input)}` });
          }
        }
      }
    });
  }
}

// Each line of plan.before's left and right fragment, read from the pieces
// and their groups; '' where a line has no such piece.
function quadrantFragments(plan) {
  const fragments = plan.before.split('\n').map(() => ({ left: '', right: '' }));
  for (const piece of plan.pieces) {
    if (piece.group === null) continue;
    const { line } = lineAndColumn(plan.before, piece.from[0]);
    fragments[line][piece.group.endsWith('-left') ? 'left' : 'right'] = sliceOf(plan.before, piece.from);
  }
  return fragments;
}

// Every order of items.
const orderingsOf = items => (items.length <= 1 ? [items] : items.flatMap((item, i) => orderingsOf([...items.slice(0, i), ...items.slice(i + 1)]).map(rest => [item, ...rest])));

// The result Quadrant gives for text with the quadrants (0 top-left, 1
// top-right, 2 bottom-left, 3 bottom-right) in `slots` (top-left, top-right,
// bottom-left, bottom-right), worked out here from the rules rather than from
// cutup.js (owner on PR #110). The lines are the text's own, each cut at
// quadrantCutColumnsForTest() with nothing trimmed. Each quadrant is a block:
// a left one from column 0, a right one from its smallest cut column among
// its non-empty fragments, so every character keeps its column in its block.
// The right column starts at W + 1, W being the widest row of the left
// column, and each grid row is as tall as its taller block. Padding goes only
// before a right cell's row, so no row ends in padding.
function quadrantLayoutForTest(text, slots) {
  const lines = text.split('\n');
  const cuts = quadrantCutColumnsForTest(lines);
  const top = Math.floor(lines.length / 2);
  const blocks = [[], [], [], []];
  lines.forEach((line, r) => {
    const q = r < top ? 0 : 2;
    blocks[q].push(line.slice(0, cuts[r]));
    blocks[q + 1].push({ text: line.slice(cuts[r]), cut: cuts[r] });
  });
  for (const q of [1, 3]) {
    const edge = Math.min(...blocks[q].filter(f => f.text !== '').map(f => f.cut));
    blocks[q] = blocks[q].map(f => (f.text === '' ? '' : ' '.repeat(f.cut - edge) + f.text));
  }
  const [topLeft, topRight, bottomLeft, bottomRight] = slots.map(q => blocks[q]);
  const column = 1 + Math.max(0, ...[...topLeft, ...bottomLeft].map(row => row.length));
  const rows = [];
  for (const [left, right] of [[topLeft, topRight], [bottomLeft, bottomRight]]) {
    for (let i = 0; i < Math.max(left.length, right.length); i++) {
      const [l, r] = [left[i] ?? '', right[i] ?? ''];
      rows.push(r === '' ? l : l.padEnd(column) + r);
    }
  }
  return rows.join('\n');
}

// Checks plan is Quadrant's cut of `input` as it is: before is the input, the
// result is one of the 24 layouts quadrantLayoutForTest() allows (so every
// quadrant moved as one block and every character kept its column in it),
// and the result holds every character of the input, spaces and tabs
// included, plus padding spaces only.
function checkQuadrantAsIs(input, plan, where) {
  if (plan.before !== input) {
    throw new Error(`${where}: before is ${JSON.stringify(plan.before)}, not the input as it is`);
  }
  if (input.split('\n').length < 2) {
    if (plan.after !== input) throw new Error(`${where}: one line, but the result is not the input`);
    return;
  }
  const layouts = orderingsOf([0, 1, 2, 3]).map(slots => quadrantLayoutForTest(input, slots));
  if (!layouts.includes(plan.after)) {
    throw new Error(`${where}: the result is not the input's quadrants as whole blocks in a grid: ${JSON.stringify(plan.after)}`);
  }
  const counts = text => [...text.replace(/\n/g, '')].reduce((map, c) => map.set(c, (map.get(c) ?? 0) + 1), new Map());
  const [given, got] = [counts(input), counts(plan.after)];
  for (const c of new Set([...given.keys(), ...got.keys()])) {
    const [had, has] = [given.get(c) ?? 0, got.get(c) ?? 0];
    if (c === ' ' ? has < had : has !== had) {
      throw new Error(`${where}: the input has ${had} of ${JSON.stringify(c)}, the result ${has}: ${JSON.stringify(plan.after)}`);
    }
  }
}

// The outputs the owner approved on PR #110, each with the random numbers
// that make shuffle() put the quadrants (A top-left, B top-right, C
// bottom-left, D bottom-right) in its slots: top-left, top-right, then
// bottom-left, bottom-right. Taking the text as it is (owner on PR #110)
// moved the cut to half the median line length (owner on PR #110) and kept
// the spaces at each cut, so the outputs are those layouts with the new cut.
// The first is the help example in index.html.
const QUADRANT_FIVE_LINES = [
  'one two three four five six seven',
  'eight nine ten eleven twelve',
  'thirteen fourteen fifteen sixteen',
  'seventeen eighteen nineteen twenty',
  'twenty-one twenty-two twenty-three',
].join('\n');
const QUADRANT_GRID_EXAMPLES = [
  {
    name: 'the help example (median line length 30.5, cut column 15), slots D A / B C',
    input: 'The cat sat on the mat and slept\nin the sun. The dog ran in the\npark until dark, then went home\nto sleep.',
    random: [0.6, 0.5, 0.1],
    output: [
      ' then went home   The cat sat on ',
      '                  in the sun. The',
      'the mat and slept park until dark,',
      ' dog ran in the   to sleep.',
    ].join('\n'),
  },
  {
    name: 'five lines (median line length 33, cut column 16), slots D A / B C',
    input: QUADRANT_FIVE_LINES,
    random: [0.6, 0.5, 0.1],
    output: [
      ' fifteen sixteen   one two three four',
      '  nineteen twenty  eight nine ten ',
      '     twenty-three',
      '    five six seven thirteen fourteen',
      'eleven twelve      seventeen eighteen',
      '                   twenty-one twenty-two',
    ].join('\n'),
  },
  {
    name: 'five lines (median line length 33, cut column 16), slots C B / A D',
    input: QUADRANT_FIVE_LINES,
    random: [0.9, 0.1, 0.6],
    output: [
      'thirteen fourteen         five six seven',
      'seventeen eighteen    eleven twelve',
      'twenty-one twenty-two',
      'one two three four     fifteen sixteen',
      'eight nine ten          nineteen twenty',
      '                           twenty-three',
    ].join('\n'),
  },
  {
    // Leading, trailing and doubled spaces, a tab and a whitespace-only line,
    // all kept where they were in their quadrant (median of the three lines
    // with text 14, cut column 7; the whitespace-only line goes left whole).
    name: 'text with leading, trailing and doubled spaces, a tab and a whitespace-only line, slots D A / B C',
    input: '  lead  and  double\ntrail here   \n    \nlast  line\tend',
    random: [0.6, 0.5, 0.1],
    output: [
      `${' '.repeat(14)}  lead `,
      `line\tend${' '.repeat(6)}trail `,
      '  and  double     ',
      `here   ${' '.repeat(7)}last  `,
    ].join('\n'),
  },
];

// Replaces Math.random with a fixed list of numbers while fn runs.
function withRandomSequence(numbers, fn) {
  const realRandom = Math.random;
  let next = 0;
  Math.random = () => {
    if (next >= numbers.length) throw new Error('withRandomSequence(): ran out of numbers');
    return numbers[next++];
  };
  try {
    return fn();
  } finally {
    Math.random = realRandom;
  }
}

// Fixed inputs and each line's expected left fragment, and right fragment
// where it matters, as the words on each side (the pieces). Quadrant cuts at
// half the median length of the lines with text (owner on PR #110), so each
// text ends with one more line of 20 characters than it has lines with text:
// those make the median 20 and the cut column 10, as the line width of 20
// did before. The added lines are not checked.
function withCutColumn10(text) {
  const counted = text.split('\n').filter(line => /\S/.test(line)).length;
  return [text, ...Array(counted + 1).fill(`last ${'x'.repeat(15)}`)].join('\n');
}
const QUADRANT_CUT_CASES = [
  {
    name: '(a) a cut on a space stays at midCol',
    text: 'sunlit sea and sand\nwarm winds blow by',
    left: ['sunlit sea', 'warm winds'],
    right: ['and sand', 'blow by'],
  },
  {
    name: '(b) a word mostly left of midCol goes left',
    text: 'the elephants ran\nbeside the river',
    left: ['the elephants', 'beside the'],
    right: ['ran', 'river'],
  },
  {
    name: '(c) a word mostly right of midCol goes right',
    text: 'a cat sauntered by\nbeside the river',
    left: ['a cat', 'beside the'],
    right: ['sauntered by', 'river'],
  },
  {
    name: "(d) a tie follows the previous line's cut left",
    text: 'a cat sauntered by\none two gold six',
    left: ['a cat', 'one two'],
    right: ['sauntered by', 'gold six'],
  },
  {
    name: "(d) a tie follows the previous line's cut right",
    text: 'the elephants ran\none two gold six',
    left: ['the elephants', 'one two gold'],
    right: ['ran', 'six'],
  },
  {
    name: '(e) a tie on the first line goes left',
    text: 'one two gold six\nbeside the river',
    left: ['one two gold', 'beside the'],
  },
  {
    name: '(e) a tie after a blank line goes left',
    text: 'a cat sauntered by\n\none two gold six\nbeside the river',
    left: ['a cat', '', 'one two gold', 'beside the'],
  },
  {
    name: '(e) a tie after a line no longer than midCol goes left',
    text: 'a cat sauntered by\nshort\none two gold six\nbeside the river',
    left: ['a cat', 'short', 'one two gold', 'beside the'],
  },
  {
    name: '(f) a line shorter than midCol has an empty right half',
    text: 'short\nbeside the river',
    left: ['short', 'beside the'],
    right: ['', 'river'],
  },
  {
    name: '(g) a single word longer than lineWidth stays whole on one side',
    text: 'supercalifragilisticexpialidocious\nbeside the river',
    left: ['', 'beside the'],
    right: ['supercalifragilisticexpialidocious', 'river'],
  },
  {
    name: '(h) short lines with a blank line between them are cut where they are, never joined',
    text: 'the cat sat down\non the old mat\n\nand then it slept\nall day long',
    left: ['the cat sat', 'on the old', '', 'and then it'],
    right: ['down', 'mat', '', 'slept'],
    beforeIsInput: true,
  },
];

const quadrantWordIntegrityTestCases = [
  {
    name: 'quadrant never splits or glues words and keeps every word, over seeded runs at widths 4 to 120',
    check: () => {
      const vocabSet = new Set(QUADRANT_VOCAB);
      forEachQuadrantRun(({ input, result, where }) => {
        const tokens = result.split(/\s+/).filter(t => t.length > 0);
        const corrupted = tokens.find(token => !vocabSet.has(token));
        if (corrupted !== undefined) {
          throw new Error(`${where}: corrupted token "${corrupted}" in output ${JSON.stringify(result)}`);
        }
        if (!sameWords(input, result)) {
          throw new Error(`${where}: output words differ from input words: ${JSON.stringify(result)}`);
        }
      });
    },
  },
  {
    // The line-count invariant in CLAUDE.md for Quadrant: one row per line of
    // the input as it is (owner on PR #110), or with an odd count n, n or
    // n + 1 (the owner's second comment on PR #110): the bottom quadrants
    // take the last line, so they are a row taller than the top ones, and a
    // grid row holding one of each is as tall as the taller.
    name: 'quadrant output has one row per line of the input as it is, or with an odd count n, n or n + 1 rows and sometimes n + 1, over seeded runs at widths 4 to 120',
    check: () => {
      let grown = 0;
      forEachQuadrantRun(({ input, result, where }) => {
        const n = input.split('\n').length;
        const rows = result.split('\n').length;
        const allowed = n % 2 === 0 || n < 2 ? [n] : [n, n + 1];
        if (!allowed.includes(rows)) {
          throw new Error(`${where}: ${rows} rows from ${n} lines, expected ${allowed.join(' or ')}: ${JSON.stringify(result)}`);
        }
        if (rows === n + 1) grown++;
      });
      if (grown === 0) throw new Error('no odd line count ever gave n + 1 rows, so the last line never joined the bottom quadrants');
    },
  },
  {
    name: 'quadrant takes the text as it is: before is the input, the result is its quadrants as whole blocks in a 2x2 grid with every character at its column in its block, no row ends in padding, and every input character, spaces and tabs included, is kept, over seeded runs at widths 4 to 120',
    check: () => {
      forEachQuadrantRun(({ input, plan, where }) => checkQuadrantAsIs(input, plan, where));
    },
  },
  {
    name: 'quadrant does not wrap lines longer than the line width: before is the text, and the rows follow its own lines',
    check: () => {
      const text = 'a line of words that is far longer than twenty\nanother line that runs well past the width\nand a third line, also longer than twenty';
      const plan = withSeededRandom(5, () => cutupModule.planCutUp(text, 'quadrant', { lineWidth: 20 }));
      if (plan.before !== text) throw new Error(`before is ${JSON.stringify(plan.before)}, not the text`);
      const rows = plan.after.split('\n').length;
      if (rows !== 3 && rows !== 4) throw new Error(`${rows} rows from 3 lines: ${JSON.stringify(plan.after)}`);
      checkQuadrantAsIs(text, plan, 'width 20');
    },
  },
  ...[
    {
      // Lines of 30 characters, a blank and a whitespace-only line, which
      // don't count: the cut column is 15, not 10 or 40.
      name: 'quadrant cuts at half the median length of the lines with text, whatever the line width: the same text at widths 20 and 80 is cut the same',
      lines: ['the first line has thirty char', 'another line with thirty chars', '', '   ', 'and this one is thirty as well', 'a last line that is thirty too'],
      midCol: 15,
    },
    {
      // Four lines of 40 and one of 4: the median is 40 (cut column 20),
      // where the mean, 32.8, would give 16.
      name: 'quadrant cuts at half the median line length, not the mean: four long lines and one very short one, at widths 20 and 80',
      lines: [
        'a long line of forty characters, exactly',
        'another line forty characters long here.',
        'the third line, forty characters as well',
        'and a fourth line of forty characters ok',
        'tiny',
      ],
      midCol: 20,
    },
    {
      // An even count of lines with text, 6, 30, 36 and 80 long: the median
      // is the mean of the middle two, 33 (cut column 16), not 30 or 36
      // (15 or 18), and not the mean, 38 (19). The blank line doesn't count.
      name: 'quadrant cuts at half the median line length, with an even count of lines the mean of the middle two, at widths 20 and 80',
      lines: [
        'a cat.',
        'the second line is thirty long',
        '',
        'a third line that is thirty-six char',
        'and the longest line is eighty characters long, much longer than the other three',
      ],
      midCol: 16,
    },
  ].map(({ name, lines, midCol }) => ({
    name,
    check: () => {
      if (quadrantMidColumnForTest(lines) !== midCol) {
        throw new Error(`the test's cut column is ${quadrantMidColumnForTest(lines)}, expected ${midCol}`);
      }
      const text = lines.join('\n');
      const cuts = quadrantCutColumnsForTest(lines);
      const plans = [20, 80].map(lineWidth => withSeededRandom(9, () => cutupModule.planCutUp(text, 'quadrant', { lineWidth })));
      for (const plan of plans) {
        const lefts = quadrantFragments(plan).map(f => f.left);
        const expected = lines.map((line, r) => line.slice(0, cuts[r]).trim());
        if (JSON.stringify(lefts) !== JSON.stringify(expected)) {
          throw new Error(`left fragments are ${JSON.stringify(lefts)}, expected ${JSON.stringify(expected)} (cut column ${midCol})`);
        }
      }
      if (plans[0].after !== plans[1].after) {
        throw new Error(`widths 20 and 80 give different results:\n${plans[0].after}\n---\n${plans[1].after}`);
      }
    },
  })),
  {
    name: 'quadrant run on its own output four times keeps every character as it is, and each result is a whole-block grid of the text it cut',
    check: () => {
      let text = '  The cat sat on the mat and slept\nin the sun.  The dog ran in the  \n\npark until dark, then went home\n\tto sleep.';
      withSeededRandom(11, () => {
        for (let run = 1; run <= 4; run++) {
          const plan = cutupModule.planCutUp(text, 'quadrant', { lineWidth: 20 });
          checkQuadrantAsIs(text, plan, `run ${run}`);
          text = plan.after;
        }
      });
    },
  },
  ...QUADRANT_GRID_EXAMPLES.map(({ name, input, random, output }) => ({
    name: `quadrant grid of whole blocks, as the owner approved on PR #110, with the text as it is: ${name}`,
    check: () => {
      for (const lineWidth of [20, 80]) {
        const result = withRandomSequence(random, () => cutUp(input, 'quadrant', { lineWidth }));
        if (result !== output) {
          throw new Error(`at width ${lineWidth}, got\n${JSON.stringify(result)}\nexpected\n${JSON.stringify(output)}`);
        }
      }
    },
  })),
  ...QUADRANT_CUT_CASES.map(({ name, text: given, left, right, beforeIsInput }) => ({
    name: `quadrant cut at column 10: ${name}`,
    check: () => {
      const text = withCutColumn10(given);
      for (const seed of PLAN_SEEDS) {
        const plan = withSeededRandom(seed, () => cutupModule.planCutUp(text, 'quadrant', { lineWidth: 20 }));
        if (beforeIsInput && plan.before !== text) {
          throw new Error(`before is ${JSON.stringify(plan.before)}, expected the input ${JSON.stringify(text)}`);
        }
        const fragments = quadrantFragments(plan).slice(0, left.length);
        const lefts = fragments.map(f => f.left);
        if (JSON.stringify(lefts) !== JSON.stringify(left)) {
          throw new Error(`left fragments are ${JSON.stringify(lefts)}, expected ${JSON.stringify(left)} (before: ${JSON.stringify(plan.before)})`);
        }
        const rights = fragments.map(f => f.right);
        if (right && JSON.stringify(rights) !== JSON.stringify(right)) {
          throw new Error(`right fragments are ${JSON.stringify(rights)}, expected ${JSON.stringify(right)} (before: ${JSON.stringify(plan.before)})`);
        }
      }
    },
  })),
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
      // Quadrant takes its text as it is, so it is given lines to cut.
      const quadrantOutput = cutUp('a1 b2 c3\nd4 e5 f6\ng7 h8 i9 j10', 'quadrant', { lineWidth: 10 });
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
// a literal 1, so they still hold if the limit is raised. The Undo and Redo
// buttons are checked in tests/browser/test-browser.js.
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
      if (JSON.stringify(history.undo.map(entry => entry.text)) !== JSON.stringify(texts.slice(-HISTORY_LIMIT))) {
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
      const entry = text => ({ text, animation: null });
      const step = undo({ undo: [entry('x')], redo: Array(HISTORY_LIMIT).fill(entry('old')) }, 'newest');
      if (step.history.redo.length !== HISTORY_LIMIT || step.history.redo.at(-1).text !== 'newest') {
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
  // Each step can carry an animation (#96), which history.js stores and hands
  // back without looking inside it.
  {
    name: 'record() stores each entry as { text, animation }, with null when no animation is given',
    check: () => {
      const animation = { plan: { before: 'a', after: 'b', pieces: [] } };
      const withAnimation = record(createHistory(), 'before', animation);
      const entry = withAnimation.undo.at(-1);
      if (entry?.text !== 'before' || entry.animation !== animation) {
        throw new Error(`record() with an animation stored ${JSON.stringify(entry)}`);
      }
      const without = record(createHistory(), 'before').undo.at(-1);
      if (without?.text !== 'before' || without.animation !== null) {
        throw new Error(`record() without an animation stored ${JSON.stringify(without)}`);
      }
      const explicitNull = record(createHistory(), 'before', null).undo.at(-1);
      if (explicitNull?.animation !== null) {
        throw new Error(`record() with null stored ${JSON.stringify(explicitNull)}`);
      }
    },
  },
  {
    name: 'undo() and redo() return the animation stored with the step, which moves with its text between the stacks',
    check: () => {
      const animation = { plan: { before: 'before', after: 'after', pieces: [] } };
      const undone = undo(record(createHistory(), 'before', animation), 'after');
      if (undone?.text !== 'before' || undone.animation !== animation) {
        throw new Error(`undo() returned ${JSON.stringify(undone && { text: undone.text, animation: undone.animation })}`);
      }
      const onRedo = undone.history.redo.at(-1);
      if (undone.history.undo.length !== 0 || onRedo?.text !== 'after' || onRedo.animation !== animation) {
        throw new Error(`after undo the stacks are ${JSON.stringify(undone.history)}`);
      }
      const redone = redo(undone.history, undone.text);
      if (redone?.text !== 'after' || redone.animation !== animation) {
        throw new Error(`redo() returned ${JSON.stringify(redone && { text: redone.text, animation: redone.animation })}`);
      }
      const onUndo = redone.history.undo.at(-1);
      if (redone.history.redo.length !== 0 || onUndo?.text !== 'before' || onUndo.animation !== animation) {
        throw new Error(`after redo the stacks are ${JSON.stringify(redone.history)}`);
      }
      const plain = undo(record(createHistory(), 'x'), 'y');
      if (plain.animation !== null || redo(plain.history, plain.text).animation !== null) {
        throw new Error('a step recorded without an animation came back with one');
      }
    },
  },
  {
    name: 'with animations, each stack still keeps at most its limit of entries, the limit being the last parameter of record(), undo() and redo()',
    check: () => {
      const animations = [0, 1, 2, 3].map(i => ({ plan: { id: i } }));
      const limit = 2;
      let history = animations.reduce((acc, animation, i) => record(acc, `text ${i}`, animation, limit), createHistory());
      if (history.undo.length !== limit || history.undo[0].animation !== animations[2] || history.undo[1].animation !== animations[3]) {
        throw new Error(`the undo stack is ${JSON.stringify(history.undo)}, expected the newest ${limit}`);
      }
      let current = 'current';
      for (let step = undo(history, current, limit); step; step = undo(history, current, limit)) {
        history = step.history;
        current = step.text;
      }
      if (history.redo.length !== limit || history.redo.map(entry => entry.animation).join() !== [animations[3], animations[2]].join()) {
        throw new Error(`the redo stack is ${JSON.stringify(history.redo)}, expected ${limit} entries`);
      }
      const capped = redo({ undo: Array(limit).fill({ text: 'old', animation: null }), redo: [{ text: 'next', animation: animations[0] }] }, 'now', limit);
      if (capped.history.undo.length !== limit || capped.history.undo.at(-1).text !== 'now' || capped.history.undo.at(-1).animation !== animations[0]) {
        throw new Error(`redo at the limit: ${JSON.stringify(capped.history.undo)}`);
      }
      const defaultLimit = animations.reduce((acc, animation, i) => record(acc, `text ${i}`, animation), createHistory());
      if (defaultLimit.undo.length !== Math.min(HISTORY_LIMIT, animations.length)) {
        throw new Error(`with no limit passed the undo stack has ${defaultLimit.undo.length} entries, expected HISTORY_LIMIT (${HISTORY_LIMIT})`);
      }
    },
  },
  {
    name: 'record(), undo() and redo() with animations mutate neither the history nor the animation passed in',
    check: () => {
      const animation = { plan: { before: 'a b', after: 'b a', pieces: [{ from: [0, 1], to: [2, 3], group: null }] } };
      const animationSnapshot = JSON.stringify(animation);
      const history = record(createHistory(), 'a b', animation);
      const snapshot = JSON.stringify(history);
      record(history, 'c', { plan: null });
      const undone = undo(history, 'b a');
      const undoneSnapshot = JSON.stringify(undone.history);
      redo(undone.history, 'a b');
      if (JSON.stringify(history) !== snapshot || JSON.stringify(undone.history) !== undoneSnapshot) {
        throw new Error('a history object was mutated');
      }
      if (JSON.stringify(animation) !== animationSnapshot) {
        throw new Error('the animation was mutated');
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

// Design-token rules from the restyle (#40): colors, fonts and radii are set
// once in :root. How the page looks and behaves is checked in a real browser
// by tests/browser/test-browser.js, not by matching source text.
const COLOR_LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(|\b(?:white|black|red|green|blue|gray|grey|silver|navy|maroon|orange|yellow|purple|transparent|currentcolor)\b(?!-)/i;

// The stylesheet with its :root block and comments removed.
function stylesOutsideRoot() {
  return readFileSync(new URL('../../src/style.css', import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/:root\s*\{[^}]*\}/, '');
}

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

/**
 * Runs `cases` (each `{ name, check }`) under a heading and logs pass/fail
 * per case plus a summary.
 * @returns {boolean} True if every case passed.
 */
function runCheckCases(heading, cases) {
  console.log(`\n=== ${heading} ===\n`);

  let passed = 0;
  let failed = 0;

  cases.forEach(test => {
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

// Input validation (#43, part 1). Each bad argument must throw a deliberate
// validation Error that names the argument, not an incidental TypeError from
// calling a string method on a non-string (e.g. "text.trim is not a function").
function expectValidationError(fn, argName) {
  let thrown = null;
  try {
    fn();
  } catch (err) {
    thrown = err;
  }
  if (thrown === null) {
    throw new Error(`expected an Error naming "${argName}", but nothing was thrown`);
  }
  if (thrown.constructor !== Error) {
    throw new Error(`expected a validation Error, got ${thrown.constructor.name}: ${thrown.message}`);
  }
  if (!thrown.message.includes(argName)) {
    throw new Error(`expected the message to name "${argName}", got: ${thrown.message}`);
  }
}

function describeValue(value) {
  if (typeof value === 'string') return `'${value}'`;
  if (value !== null && typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

// Enough lines, sentences and words that every method gets past its
// single-chunk early return.
const VALIDATION_TEXT = 'One two three. Four five six.\nSeven eight nine. Ten eleven twelve.\nThirteen fourteen.';
const BAD_TEXTS = [null, undefined, 42, {}];
const BAD_LINE_WIDTHS = [0, -1, 3, 2.5, NaN, Infinity, '80'];
const BAD_WRAP_WIDTHS = [0, -1, 2.5, NaN, Infinity, '80'];

const inputValidationTestCases = [
  ...BAD_TEXTS.map(text => ({
    name: `cutUp throws on text ${describeValue(text)}`,
    check: () => expectValidationError(() => cutUp(text, 'word-scramble'), 'text'),
  })),
  ...METHODS.flatMap(method => BAD_LINE_WIDTHS.map(lineWidth => ({
    name: `cutUp ${method} throws on lineWidth ${describeValue(lineWidth)}`,
    check: () => expectValidationError(() => cutUp(VALIDATION_TEXT, method, { lineWidth }), 'lineWidth'),
  }))),
  ...BAD_TEXTS.map(text => ({
    name: `smartWrap throws on text ${describeValue(text)}`,
    check: () => expectValidationError(() => smartWrap(text, 20), 'text'),
  })),
  ...BAD_WRAP_WIDTHS.map(width => ({
    name: `smartWrap throws on width ${describeValue(width)}`,
    check: () => expectValidationError(() => smartWrap(VALIDATION_TEXT, width), 'width'),
  })),
  ...['quadrant', 'segment', 'words', undefined].map(unit => ({
    name: `tokenize throws on unit ${describeValue(unit)}`,
    check: () => expectValidationError(() => tokenize(VALIDATION_TEXT, unit), 'unit'),
  })),
  // 'quadrant' and 'segment' were removed in #133.
  ...['quadrant', 'segment', 'paragraph', 'words', undefined].map(unit => ({
    name: `reassemble throws on unit ${describeValue(unit)}`,
    check: () => expectValidationError(() => reassemble(['a', 'b'], unit), 'unit'),
  })),

  // Accepted boundary values.
  ...METHODS.map(method => ({
    name: `cutUp ${method} accepts lineWidth 4 and keeps every word`,
    check: () => {
      const result = cutUp(VALIDATION_TEXT, method, { lineWidth: 4 });
      if (countWords(result) !== countWords(VALIDATION_TEXT)) {
        throw new Error(`word count ${countWords(VALIDATION_TEXT)} -> ${countWords(result)}: "${result}"`);
      }
    },
  })),
  {
    name: 'smartWrap accepts width 1 (one word per line)',
    check: () => {
      const result = smartWrap('ab cd ef', 1);
      if (result !== 'ab\ncd\nef') {
        throw new Error(`expected one word per line, got: ${JSON.stringify(result)}`);
      }
    },
  },
  {
    name: 'tokenize accepts word, line and sentence',
    check: () => {
      for (const unit of ['word', 'line', 'sentence']) {
        if (tokenize(VALIDATION_TEXT, unit).length < 2) {
          throw new Error(`tokenize(..., '${unit}') returned fewer than 2 chunks`);
        }
      }
    },
  },
  {
    name: 'reassemble accepts word, line and sentence',
    check: () => {
      // Sentences join with line breaks: Sentence Shuffle puts each on its own line (#98).
      const expected = { word: 'a b', line: 'a\nb', sentence: 'a\nb' };
      for (const [unit, joined] of Object.entries(expected)) {
        const result = reassemble(['a', 'b'], unit);
        if (result !== joined) {
          throw new Error(`reassemble(..., '${unit}') gave ${JSON.stringify(result)}, expected ${JSON.stringify(joined)}`);
        }
      }
    },
  },
  ...['', '   \n  '].flatMap(text => METHODS.map(method => ({
    name: `cutUp ${method} returns ${JSON.stringify(text)} unchanged`,
    check: () => {
      const result = cutUp(text, method, { lineWidth: 40 });
      if (result !== text) {
        throw new Error(`expected ${JSON.stringify(text)}, got ${JSON.stringify(result)}`);
      }
    },
  }))),
  {
    name: "smartWrap returns '' unchanged",
    check: () => {
      if (smartWrap('', 20) !== '') throw new Error('expected empty string');
    },
  },
];

// Sentence detection (#43, #106): a terminator (. ! ?) followed by whitespace
// or the end of the text ends a sentence, whatever comes next, unless the word
// it ends is in SENTENCE_ABBREVIATIONS. A period inside a token ("3.5") doesn't.
// There is no rule for initials, so "William S." ends a sentence (#106).
// Expected arrays are the issues' exact spec.
const SENTENCE_DETECTION_CASES = [
  { input: 'Dr. Smith came. He left.', expected: ['Dr. Smith came.', 'He left.'] },
  { input: 'Use e.g. this one. Ok.', expected: ['Use e.g. this one.', 'Ok.'] },
  { input: 'Wait... then go. Done.', expected: ['Wait...', 'then go.', 'Done.'] },
  { input: 'Wait... Then go.', expected: ['Wait...', 'Then go.'] },
  { input: 'Pi is 3.5 today. Yes.', expected: ['Pi is 3.5 today.', 'Yes.'] },
  { input: 'Is it? yes. No!', expected: ['Is it?', 'yes.', 'No!'] },
  { input: 'It ended. then it began.', expected: ['It ended.', 'then it began.'] },
  { input: 'William S. Burroughs wrote.', expected: ['William S.', 'Burroughs wrote.'] },
];

// Chained cut-ups (#106): cuts keep every word whole, so every terminator
// survives, and each one must still end a sentence after any number of cuts.
const CHAINED_CUTS = 20;
const CHAINED_CUT_RUNS = 20;
const ABBREVIATIONS_FOR_TEST = new Set(SENTENCE_ABBREVIATIONS.map(word => word.toLowerCase()));

// Sentences the text should have: one per word ending in . ! or ? that isn't
// an abbreviation, plus one if any non-whitespace follows the last such word.
function expectedSentenceCountForTest(text) {
  const words = text.split(/\s+/).filter(word => word.length > 0);
  let count = 0;
  let wordsAfterLastEnd = 0;
  for (const word of words) {
    if (/[.!?]$/.test(word) && !ABBREVIATIONS_FOR_TEST.has(word.toLowerCase())) {
      count++;
      wordsAfterLastEnd = 0;
    } else {
      wordsAfterLastEnd++;
    }
  }
  return count + (wordsAfterLastEnd > 0 ? 1 : 0);
}

function checkChainedCuts(pickMethod) {
  for (let run = 0; run < CHAINED_CUT_RUNS; run++) {
    let text = DEFAULT_INPUT_TEXT;
    for (let cut = 1; cut <= CHAINED_CUTS; cut++) {
      const method = pickMethod();
      text = cutUp(text, method);
      const expected = expectedSentenceCountForTest(text);
      const actual = tokenize(text, 'sentence').length;
      if (actual !== expected) {
        throw new Error(
          `run ${run + 1}, cut ${cut} (${method}): expected ${expected} sentences, got ${actual} in ${JSON.stringify(text)}`
        );
      }
    }
  }
}

// Every ordering of `items`, so a shuffled output can be matched exactly
// against the expected sentences without re-tokenizing it.
function permutations(items) {
  if (items.length <= 1) return [items];
  return items.flatMap((item, i) =>
    permutations([...items.slice(0, i), ...items.slice(i + 1)]).map(rest => [item, ...rest]));
}

const SENTENCE_SHUFFLE_RUNS = 50;

// Sentence Shuffle doesn't reformat the text (#98, PR #104): it keeps the line
// breaks, and breaks a line only where a sentence starts partway along it,
// padding the new line with spaces so every character keeps its column.
// Worked out here from tokenize()'s sentences rather than by cutup.js's own
// walk, so the tests don't check the layout against itself.

// Where each sentence of text starts: its first non-whitespace character.
function sentenceStartsForTest(text) {
  const starts = [];
  let i = 0;
  for (const sentence of tokenize(text, 'sentence')) {
    const chars = withoutSpace(sentence);
    while (/\s/.test(text[i])) i++;
    starts.push(i);
    for (let k = 0; k < chars.length; i++) {
      if (!/\s/.test(text[i])) k++;
    }
  }
  return starts;
}

function sentenceLayoutForTest(text) {
  let layout = '';
  let copied = 0;
  for (const start of sentenceStartsForTest(text)) {
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    if (/\S/.test(text.slice(lineStart, start))) {
      layout += text.slice(copied, start) + '\n' + ' '.repeat(start - lineStart);
      copied = start;
    }
  }
  return layout + text.slice(copied);
}

const sentenceDetectionTestCases = [
  ...SENTENCE_DETECTION_CASES.map(({ input, expected }) => ({
    name: `tokenize sentence: ${JSON.stringify(input)}`,
    check: () => {
      const result = tokenize(input, 'sentence');
      if (JSON.stringify(result) !== JSON.stringify(expected)) {
        throw new Error(`expected ${JSON.stringify(expected)}, got ${JSON.stringify(result)}`);
      }
    },
  })),
  ...SENTENCE_DETECTION_CASES.map(({ input, expected }) => ({
    name: `sentence-shuffle keeps the same sentences, each on its own line with its characters in their columns: ${JSON.stringify(input)}`,
    check: () => {
      // One-line inputs: every sentence after the first starts partway along
      // the line, so each goes on its own line, padded to its column (#98).
      const lines = sentenceLayoutForTest(input).split('\n');
      if (JSON.stringify(lines.map(line => line.trim())) !== JSON.stringify(expected)) {
        throw new Error(`the test layout ${JSON.stringify(lines)} is not the sentences ${JSON.stringify(expected)}`);
      }
      const allowed = new Set(permutations(lines).map(order => order.join('\n')));
      for (let run = 0; run < SENTENCE_SHUFFLE_RUNS; run++) {
        const result = cutUp(input, 'sentence-shuffle');
        if (!allowed.has(result)) {
          throw new Error(`output is not a reordering of ${JSON.stringify(expected)}: ${JSON.stringify(result)}`);
        }
      }
    },
  })),
  ...METHODS.map(method => ({
    name: `${CHAINED_CUTS} ${method} cuts in a row on DEFAULT_INPUT_TEXT keep a sentence for every terminator (#106)`,
    check: () => checkChainedCuts(() => method),
  })),
  {
    name: `${CHAINED_CUTS} cuts in a row with a random method on DEFAULT_INPUT_TEXT keep a sentence for every terminator (#106)`,
    check: () => checkChainedCuts(() => METHODS[Math.floor(Math.random() * METHODS.length)]),
  },
  {
    name: 'Mr., Mrs., Ms., St., vs. and i.e. do not end a sentence',
    check: () => {
      const input = 'Mr. Lee met Mrs. Lee. Ms. Kay saw St. Paul. It was A vs. B. Fine, i.e. good.';
      const expected = ['Mr. Lee met Mrs. Lee.', 'Ms. Kay saw St. Paul.', 'It was A vs. B.', 'Fine, i.e. good.'];
      const result = tokenize(input, 'sentence');
      if (JSON.stringify(result) !== JSON.stringify(expected)) {
        throw new Error(`expected ${JSON.stringify(expected)}, got ${JSON.stringify(result)}`);
      }
    },
  },
];

// Wrapping long lines (#89). wrapLongLines() wraps text as it enters the text
// area and Word Scramble's result. Fold-In and Line Shuffle cut the text as it
// is, its own lines, with nothing wrapped first (#111).

// Greedy word wrap of one line, written here independently of src/cutup.js so
// the line-count checks below don't test wrapLongLines() against itself.
function wrapLineForTest(line, width) {
  const lines = [];
  let current = '';
  for (const word of line.split(/\s+/).filter(w => w.length > 0)) {
    if (!current) {
      current = word;
    } else if (current.length + 1 + word.length <= width) {
      current += ' ' + word;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

// The text with every line longer than width wrapped, other lines untouched.
function wrapTextForTest(text, width) {
  return text.split('\n').flatMap(line => (line.length > width ? wrapLineForTest(line, width) : [line])).join('\n');
}

function sortedWords(text) {
  return text.split(/\s+/).filter(w => w.length > 0).sort();
}

function sameWords(a, b) {
  return JSON.stringify(sortedWords(a)) === JSON.stringify(sortedWords(b));
}

// The lines of a and b are the same multiset: each line character for character.
function sameLines(a, b) {
  return JSON.stringify(a.split('\n').sort()) === JSON.stringify(b.split('\n').sort());
}

function longestLine(text) {
  return Math.max(...text.split('\n').map(line => line.length));
}

const LONG_LINE = 'The cut-up technique is a literary and visual art method where text is cut into pieces and rearranged.';
const LINE_METHODS = ['fold-in', 'line-shuffle'];
const LINE_METHOD_RUNS = 20;

const longLineWrapTestCases = [
  {
    name: 'wrapLongLines splits a long line at word boundaries, as smartWrap would, with no line over width',
    check: () => {
      const result = wrapLongLines(LONG_LINE, 30);
      if (result !== smartWrap(LONG_LINE, 30)) {
        throw new Error(`expected smartWrap's wrap of the line, got ${JSON.stringify(result)}`);
      }
      if (longestLine(result) > 30) throw new Error(`a line is over 30: ${JSON.stringify(result)}`);
      if (result.split('\n').length < 3) throw new Error(`expected at least 3 lines: ${JSON.stringify(result)}`);
      if (!sameWords(result, LONG_LINE)) throw new Error(`words changed: ${JSON.stringify(result)}`);
    },
  },
  {
    name: 'wrapLongLines keeps short lines, blank lines and the breaks between them exactly',
    check: () => {
      const input = 'short one\n\n  indented  \nx\n   \n\n\nlast line';
      const result = wrapLongLines(input, 30);
      if (result !== input) throw new Error(`expected unchanged, got ${JSON.stringify(result)}`);
      const lineOfWidth = 'a'.repeat(10) + ' ' + 'b'.repeat(19);
      if (wrapLongLines(lineOfWidth, 30) !== lineOfWidth) throw new Error('a line of exactly width was wrapped');
    },
  },
  {
    name: 'wrapLongLines wraps only the long lines and never joins short ones',
    check: () => {
      const input = `one\ntwo\n\n${LONG_LINE}\nthree`;
      const expected = `one\ntwo\n\n${smartWrap(LONG_LINE, 30)}\nthree`;
      const result = wrapLongLines(input, 30);
      if (result !== expected) throw new Error(`expected ${JSON.stringify(expected)}, got ${JSON.stringify(result)}`);
    },
  },
  {
    name: 'wrapLongLines keeps a word longer than width whole on a line of its own',
    check: () => {
      const result = wrapLongLines('a supercalifragilistic b', 10);
      if (result !== 'a\nsupercalifragilistic\nb') throw new Error(`got ${JSON.stringify(result)}`);
    },
  },
  {
    name: 'wrapLongLines returns empty text as-is and does not mutate its input',
    check: () => {
      if (wrapLongLines('', 30) !== '') throw new Error('empty text was not returned as-is');
      const input = `${LONG_LINE}\n\n${LONG_LINE}`;
      const copy = `${LONG_LINE}\n\n${LONG_LINE}`;
      wrapLongLines(input, 30);
      if (input !== copy) throw new Error('input changed');
    },
  },
  ...LINE_METHODS.map(method => ({
    name: `${method}: one line longer than lineWidth ('aaa bbb ccc ddd eee fff ggg hhh' at width 7) is returned unchanged, not wrapped first (#111)`,
    check: () => {
      const line = 'aaa bbb ccc ddd eee fff ggg hhh';
      const plan = cutupModule.planCutUp(line, method, { lineWidth: 7 });
      if (plan.before !== line) throw new Error(`before is ${JSON.stringify(plan.before)}`);
      if (plan.after !== line) throw new Error(`expected unchanged, got ${JSON.stringify(plan.after)}`);
    },
  })),
  {
    name: 'Fold-In on DEFAULT_INPUT_TEXT as the page loads it (wrapped to 80) changes it into more than 3 lines, none over 80',
    check: () => {
      const loaded = wrapTextForTest(DEFAULT_INPUT_TEXT, 80);
      const result = cutUp(loaded, 'fold-in', { lineWidth: 80 });
      if (result === loaded) throw new Error('Fold-In returned the input unchanged');
      const lines = result.split('\n').length;
      if (lines <= 3) throw new Error(`only ${lines} lines: ${JSON.stringify(result)}`);
      if (longestLine(result) > 80) throw new Error(`a line is ${longestLine(result)} characters`);
    },
  },
  {
    name: "Fold-In still folds 'a\\nb\\nc\\nd' to 'a\\nc\\nb\\nd', and a second Fold-In keeps the line count",
    check: () => {
      const once = cutUp('a\nb\nc\nd', 'fold-in', { lineWidth: 80 });
      if (once !== 'a\nc\nb\nd') throw new Error(`got ${JSON.stringify(once)}`);
      const twice = cutUp(once, 'fold-in', { lineWidth: 80 });
      if (twice.split('\n').length !== 4) throw new Error(`second Fold-In gave ${JSON.stringify(twice)}`);
      const folded = cutUp(DEFAULT_INPUT_TEXT, 'fold-in', { lineWidth: 80 });
      const refolded = cutUp(folded, 'fold-in', { lineWidth: 80 });
      if (refolded.split('\n').length !== folded.split('\n').length) {
        throw new Error(`second Fold-In of the default text: ${folded.split('\n').length} -> ${refolded.split('\n').length} lines`);
      }
    },
  },
  ...LINE_METHODS.flatMap(method => [40, 80].map(width => ({
    name: `${method} at width ${width} on DEFAULT_INPUT_TEXT keeps every word, and its lines are the input's own lines, none wrapped (#111)`,
    check: () => {
      for (let run = 0; run < LINE_METHOD_RUNS; run++) {
        const result = cutUp(DEFAULT_INPUT_TEXT, method, { lineWidth: width });
        if (!sameWords(result, DEFAULT_INPUT_TEXT)) throw new Error(`words changed: ${JSON.stringify(result)}`);
        if (!sameLines(result, DEFAULT_INPUT_TEXT)) throw new Error(`the lines changed: ${JSON.stringify(result)}`);
      }
    },
  }))),
  // Fold-In and Line Shuffle cut the text as it is (#111, the owner's rule on
  // PR #110: never edit the text before performing a method).
  ...LINE_METHODS.map(method => ({
    name: `${method}: a 120-character line at width 40 gives before === text, comes through whole and unchanged, and the line count is the input's (#111)`,
    check: () => {
      const long = Array(12).fill('abcdefghi').join(' ').padEnd(120, '.');
      if (long.length !== 120) throw new Error('test line is not 120 characters');
      const text = `first short line\n${long}\nthird line\nfourth line`;
      for (const seed of [1, 2, 3, 4, 5]) {
        const plan = withSeededRandom(seed, () => cutupModule.planCutUp(text, method, { lineWidth: 40 }));
        if (plan.before !== text) throw new Error(`before is ${JSON.stringify(plan.before)}, not the text`);
        const lines = plan.after.split('\n');
        if (!lines.includes(long)) throw new Error(`the long line is not whole in the output: ${JSON.stringify(plan.after)}`);
        if (lines.length !== 4) throw new Error(`expected 4 lines, got ${lines.length}: ${JSON.stringify(plan.after)}`);
        if (!sameLines(plan.after, text)) throw new Error(`the lines changed: ${JSON.stringify(plan.after)}`);
      }
    },
  })),
  ...LINE_METHODS.map(method => ({
    name: `${method}: leading, trailing and doubled inner spaces and a whitespace-only line come through character for character, with a line over the width (#111)`,
    check: () => {
      const text = '  leading spaces here\ntrailing spaces here   \ndoubled  inner   spaces and a line longer than the width\n   \n\tlast\tline  ';
      for (const seed of [1, 2, 3, 4, 5]) {
        const plan = withSeededRandom(seed, () => cutupModule.planCutUp(text, method, { lineWidth: 20 }));
        if (plan.before !== text) throw new Error(`before is ${JSON.stringify(plan.before)}, not the text`);
        if (!sameLines(plan.after, text)) throw new Error(`the lines changed: ${JSON.stringify(plan.after)}`);
      }
      if (method === 'fold-in') {
        const folded = cutUp(text, 'fold-in', { lineWidth: 20 });
        const lines = text.split('\n');
        const expected = [lines[0], lines[2], lines[1], lines[3], lines[4]].join('\n');
        if (folded !== expected) throw new Error(`expected ${JSON.stringify(expected)}, got ${JSON.stringify(folded)}`);
      }
    },
  })),
  ...LINE_METHODS.map(method => ({
    name: `${method}: over seeded runs at widths 4 to 120, before is the text and the output's lines are text.split('\\n') as a multiset (#111)`,
    check: () => {
      let longerThanWidth = 0;
      for (let width = 4; width <= 120; width += 4) {
        for (const seed of [width, width + 1000]) {
          withSeededRandom(seed, () => {
            const text = randomQuadrantLines(20 + Math.floor(Math.random() * 60));
            if (longestLine(text) > width) longerThanWidth++;
            const plan = cutupModule.planCutUp(text, method, { lineWidth: width });
            if (plan.before !== text) throw new Error(`at width ${width}, before is ${JSON.stringify(plan.before)}, not ${JSON.stringify(text)}`);
            if (!sameLines(plan.after, text)) {
              throw new Error(`at width ${width}, the lines of ${JSON.stringify(text)} became ${JSON.stringify(plan.after)}`);
            }
          });
        }
      }
      if (longerThanWidth === 0) throw new Error('no input had a line longer than the width');
    },
  })),
  ...[40, 80].map(width => ({
    name: `word-scramble at width ${width} on wrapped DEFAULT_INPUT_TEXT returns more than one line, none over ${width}, with the same words`,
    check: () => {
      const wrapped = wrapTextForTest(DEFAULT_INPUT_TEXT, width);
      for (let run = 0; run < LINE_METHOD_RUNS; run++) {
        const result = cutUp(wrapped, 'word-scramble', { lineWidth: width });
        const lines = result.split('\n').length;
        if (lines <= 1) throw new Error(`only ${lines} line: ${JSON.stringify(result)}`);
        if (longestLine(result) > width) throw new Error(`a line is ${longestLine(result)} characters`);
        if (!sameWords(result, wrapped)) throw new Error(`words changed: ${JSON.stringify(result)}`);
      }
    },
  })),
  // Sentence Shuffle keeps the text's line breaks and doesn't wrap (#98, PR #104).
  ...[40, 80].map(width => ({
    name: `sentence-shuffle at width ${width} on wrapped DEFAULT_INPUT_TEXT keeps the line count of its layout, no line over ${width}, the same words and sentence count`,
    check: () => {
      const wrapped = wrapTextForTest(DEFAULT_INPUT_TEXT, width);
      const layoutLines = sentenceLayoutForTest(wrapped).split('\n').length;
      for (let run = 0; run < LINE_METHOD_RUNS; run++) {
        const result = cutUp(wrapped, 'sentence-shuffle', { lineWidth: width });
        const lines = result.split('\n').length;
        if (lines !== layoutLines) throw new Error(`${lines} lines, the layout has ${layoutLines}: ${JSON.stringify(result)}`);
        if (longestLine(result) > width) throw new Error(`a line is ${longestLine(result)} characters`);
        if (!sameWords(result, wrapped)) throw new Error(`words changed: ${JSON.stringify(result)}`);
        if (countSentences(result) !== countSentences(wrapped)) {
          throw new Error(`sentence count ${countSentences(wrapped)} -> ${countSentences(result)}`);
        }
      }
    },
  })),
  {
    name: 'sentence-shuffle on DEFAULT_INPUT_TEXT: lineWidth 20 and 80 give the same layout and, with the same random sequence, the same result (no wrap)',
    check: () => {
      for (const seed of [1, 2, 3]) {
        const narrow = withSeededRandom(seed, () => cutupModule.planCutUp(DEFAULT_INPUT_TEXT, 'sentence-shuffle', { lineWidth: 20 }));
        const wide = withSeededRandom(seed, () => cutupModule.planCutUp(DEFAULT_INPUT_TEXT, 'sentence-shuffle', { lineWidth: 80 }));
        if (narrow.before !== wide.before) {
          throw new Error(`the layouts differ: ${JSON.stringify(narrow.before)} at 20, ${JSON.stringify(wide.before)} at 80`);
        }
        if (narrow.after !== wide.after) throw new Error(`the results differ: ${JSON.stringify(narrow.after)} at 20, ${JSON.stringify(wide.after)} at 80`);
        if (longestLine(narrow.after) <= 20) throw new Error(`at width 20 no line is longer than 20: ${JSON.stringify(narrow.after)}`);
      }
    },
  },
  {
    name: "tokenize(text, 'sentence') collapses whitespace runs inside a sentence to one space",
    check: () => {
      const result = tokenize('One two\nthree.  Four\n\n five   six.', 'sentence');
      const expected = ['One two three.', 'Four five six.'];
      if (JSON.stringify(result) !== JSON.stringify(expected)) {
        throw new Error(`expected ${JSON.stringify(expected)}, got ${JSON.stringify(result)}`);
      }
    },
  },
  ...[
    ['quadrant', 'The quick brown fox'],
    ['fold-in', 'The quick brown fox jumps over the dog.'],
    ['line-shuffle', 'The quick brown fox jumps over the dog.'],
    ['sentence-shuffle', 'The quick brown fox jumps over the dog.'],
    ['word-scramble', 'fox'],
  ].map(([method, line]) => ({
    name: `${method} returns a single chunk on one line of lineWidth characters or fewer unchanged, and empty input as empty`,
    check: () => {
      const width = 40;
      if (line.length > width) throw new Error('test line is too long');
      const result = cutUp(line, method, { lineWidth: width });
      if (result !== line) throw new Error(`expected unchanged, got ${JSON.stringify(result)}`);
      if (cutUp('', method, { lineWidth: width }) !== '') throw new Error('empty input did not return empty');
    },
  })),
];

// The Random button's sources (#118): one list, each entry complete, so a
// later source is added by appending one entry. Wikisource (#119) and the
// Federal Register (#120) follow Wikipedia.
const sourceTestCases = [
  {
    name: 'every source has an id, a display name, a fetch function, its loading text and its error text; ids are unique',
    check: () => {
      for (const source of SOURCES) {
        for (const key of ['id', 'name', 'loadingText', 'errorText']) {
          if (typeof source[key] !== 'string' || !source[key]) throw new Error(`${JSON.stringify(source.id)} has no ${key}`);
        }
        if (typeof source.fetchText !== 'function') throw new Error(`${source.id} has no fetch function`);
      }
      const ids = SOURCES.map(s => s.id);
      if (new Set(ids).size !== ids.length) throw new Error(`duplicate source ids: ${ids.join(', ')}`);
    },
  },
  {
    name: 'the sources are Wikipedia, Wikisource and Federal Register, in that order, with their status texts',
    check: () => {
      const expected = [
        ['wikipedia', 'Wikipedia', 'Loading random article…', 'Could not load a Wikipedia article. Try again.'],
        ['wikisource', 'Wikisource', 'Loading random text…', 'Could not load a Wikisource text. Try again.'],
        ['federal-register', 'Federal Register', 'Loading Federal Register…', 'Could not load from the Federal Register. Try again.'],
      ];
      const actual = SOURCES.map(s => [s.id, s.name, s.loadingText, s.errorText]);
      if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`the sources are ${JSON.stringify(actual)}`);
      if (SOURCES[0].fetchText !== fetchRandomWikipediaText) throw new Error('Wikipedia does not fetch with fetchRandomWikipediaText');
    },
  },
  {
    name: 'the selected source defaults to wikipedia; setSelectedSource() takes every listed id and rejects any other',
    check: () => {
      if (getSelectedSource() !== 'wikipedia') throw new Error(`the default source is ${getSelectedSource()}`);
      try {
        for (const { id } of SOURCES) {
          if (setSelectedSource(id) !== id || getSelectedSource() !== id) throw new Error(`setSelectedSource('${id}') did not select it`);
        }
        for (const bad of ['guardian', '', undefined, 'Wikipedia']) {
          let threw = false;
          try { setSelectedSource(bad); } catch { threw = true; }
          if (!threw) throw new Error(`setSelectedSource(${JSON.stringify(bad)}) did not throw`);
        }
      } finally {
        setSelectedSource('wikipedia');
      }
    },
  },
];

function runSourceTests() {
  return runCheckCases('RANDOM SOURCE LIST TESTS', sourceTestCases);
}

function runLongLineWrapTests() {
  return runCheckCases('LONG LINE WRAP TESTS', longLineWrapTestCases);
}

function runInputValidationTests() {
  return runCheckCases('INPUT VALIDATION TESTS', inputValidationTestCases);
}

function runSentenceDetectionTests() {
  return runCheckCases('SENTENCE DETECTION TESTS', sentenceDetectionTestCases);
}

// The cut plan (#95): planCutUp() describes each cut as pieces of text moving
// from `before` to `after`, so the animation (#82) can show what happened.
// The generic checks loop over METHODS, so a new technique is covered by them
// with no new test.

// The inputs generate-golden-masters.js uses (it runs on import, so they are
// copied here), plus the cases where finding a piece's position is easiest to
// get wrong.
const GOLDEN_MASTER_INPUTS = [
  'The quick brown fox jumps over the lazy dog',
  'Hello world. This is a test. It should work.',
  'one\ntwo\nthree\nfour\nfive',
  'apple banana cherry',
  'First sentence. Second sentence. Third sentence.',
  'a\nb\nc\nd',
  '',
];
const PLAN_INPUTS = [
  ...GOLDEN_MASTER_INPUTS.map(text => ({ name: JSON.stringify(text.slice(0, 30)), text })),
  { name: 'duplicate lines', text: 'same line\nother line\nsame line\nsame line\nother line\nlast line' },
  { name: 'repeated words', text: 'the the the cat the the. The cat the the! the cat cat the?' },
  { name: 'blank and space-only lines', text: 'first\n\nsecond\n   \nthird\nfourth' },
  { name: 'an odd line count for Quadrant', text: Array.from({ length: 7 }, (_, i) => `line ${i} has a few words in it`).join('\n'), lineWidth: 30 },
  { name: 'a word longer than half the width at width 15', text: 'alpha extraordinary beta gamma delta epsilon zeta eta theta iota kappa lambda', lineWidth: 15 },
  { name: 'the default text', text: DEFAULT_INPUT_TEXT },
  { name: 'the default text at width 15', text: DEFAULT_INPUT_TEXT, lineWidth: 15 },
];
const QUADRANT_GROUPS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
const PLAN_SEEDS = [1, 2, 3, 42, 1234];
// Quadrant's nominal cut column (owner on PR #110): half the median length
// of the lines that aren't blank or whitespace-only (with an even count, the
// mean of the middle two), at least 1.
function quadrantMidColumnForTest(lines) {
  const lengths = lines.filter(line => /\S/.test(line)).map(line => line.length).sort((a, b) => a - b);
  const middle = Math.floor(lengths.length / 2);
  const median = lengths.length % 2 === 1 ? lengths[middle] : (lengths[middle - 1] + lengths[middle]) / 2;
  return Math.max(1, Math.floor(median / 2));
}

// The column Quadrant cuts each line at (#99), worked out here from the rule
// rather than from cutup.js: midCol, unless that falls inside a word, when the
// cut moves to whichever end of the word is closer; on a tie, to the end
// closer to the previous line's cut, or after the word if there is none to
// compare (first line, blank line, or a line no longer than midCol) or both
// ends are equally close. A line no longer than midCol, or blank or only
// whitespace, is cut at its end.
function quadrantCutColumnsForTest(lines) {
  const mid = quadrantMidColumnForTest(lines);
  let previous = null;
  return lines.map(line => {
    if (line.length <= mid || !line.trim()) {
      previous = null;
      return line.length;
    }
    let cut = mid;
    if (/\S/.test(line[mid - 1]) && /\S/.test(line[mid])) {
      const start = line.slice(0, mid).search(/\S+$/);
      const end = mid + line.slice(mid).search(/\s|$/);
      if (mid - start !== end - mid) {
        cut = mid - start < end - mid ? start : end;
      } else {
        cut = previous !== null && Math.abs(start - previous) < Math.abs(end - previous) ? start : end;
      }
    }
    previous = cut;
    return cut;
  });
}

// A small deterministic stand-in for Math.random (a linear congruential
// generator), so two calls can be given the same random sequence.
function withSeededRandom(seed, fn) {
  const realRandom = Math.random;
  let state = seed >>> 0;
  Math.random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
  try {
    return fn();
  } finally {
    Math.random = realRandom;
  }
}

const withoutSpace = text => text.replace(/\s+/g, '');
const sliceOf = (text, [start, end]) => text.slice(start, end);
// The line (0-based) and column a character position falls on.
function lineAndColumn(text, position) {
  const lines = text.slice(0, position).split('\n');
  return { line: lines.length - 1, column: lines[lines.length - 1].length };
}

function checkNoOverlap(ranges, what) {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i][0] < sorted[i - 1][1]) {
      throw new Error(`${what} ranges overlap: [${sorted[i - 1]}] and [${sorted[i]}]`);
    }
  }
}

// Every non-whitespace character of text lies in one of the ranges.
function checkCovered(text, ranges, what) {
  const covered = new Array(text.length).fill(false);
  for (const [start, end] of ranges) {
    for (let i = start; i < end; i++) covered[i] = true;
  }
  for (let i = 0; i < text.length; i++) {
    if (!/\s/.test(text[i]) && !covered[i]) {
      throw new Error(`character ${i} (${JSON.stringify(text[i])}) of ${what} is in no piece: ...${JSON.stringify(text.slice(Math.max(0, i - 10), i + 10))}...`);
    }
  }
}

// Every method cuts the text as it is (owner on PR #110): Fold-In and Line
// Shuffle its own lines, nothing wrapped first (#111). Sentence Shuffle's
// sentences are highlighted where they are in the text, then moved and padded
// (#98, owner's comment on PR #104).
function expectedBefore(text) {
  return text;
}

// The groups a piece should have, from where its `from` range starts in `before`.
function checkGroups(plan, method, lineWidth) {
  const lines = plan.before.split('\n');
  for (const piece of plan.pieces) {
    const { line, column } = lineAndColumn(plan.before, piece.from[0]);
    let expected = null;
    if (method === 'fold-in') {
      expected = line < Math.floor(lines.length / 2) ? 'first' : 'second';
    } else if (method === 'quadrant') {
      // Every line is cut; the top quadrants take floor(n / 2) lines and the
      // bottom ones the rest, the last line included.
      const cut = quadrantCutColumnsForTest(lines)[line];
      expected = `${line < Math.floor(lines.length / 2) ? 'top' : 'bottom'}-${column < cut ? 'left' : 'right'}`;
    }
    if (piece.group !== expected) {
      throw new Error(`the piece at line ${line}, column ${column} of before has group ${JSON.stringify(piece.group)}, expected ${JSON.stringify(expected)}`);
    }
  }
}

function checkPlan(text, method, lineWidth) {
  const original = String(text);
  const plan = cutupModule.planCutUp(text, method, { lineWidth });
  if (text !== original) throw new Error('planCutUp() changed its input');
  if (plan.input !== text) throw new Error(`input is ${JSON.stringify(plan.input)}, not the text passed in`);
  if (plan.pieces.length === 0) {
    if (plan.before !== text || plan.after !== text) {
      throw new Error(`no pieces, but before/after are not the input: ${JSON.stringify(plan.before)} / ${JSON.stringify(plan.after)}`);
    }
    if (text.trim() && withoutSpace(text)) {
      // Only text with fewer than 2 units to cut may have no pieces.
      const unit = METHOD_TO_UNIT[method];
      const count = unit === 'quadrant'
        ? text.split('\n').length
        : tokenize(text, unit).length;
      if (count >= 2) throw new Error(`${count} units to cut, but no pieces`);
    }
    return plan;
  }
  const before = expectedBefore(text);
  if (plan.before !== before) {
    throw new Error(`before is ${JSON.stringify(plan.before)}, expected ${JSON.stringify(before)}`);
  }
  checkPlanPieces(plan);
  checkGroups(plan, method, lineWidth);
  return plan;
}

// The checks every plan passes whatever made it: each piece reads the same in
// both texts (ignoring whitespace), no two ranges overlap, and every
// non-whitespace character of both texts is in a piece.
function checkPlanPieces(plan) {
  for (const piece of plan.pieces) {
    const from = sliceOf(plan.before, piece.from);
    const to = sliceOf(plan.after, piece.to);
    if (!withoutSpace(from)) throw new Error(`piece [${piece.from}] -> [${piece.to}] is empty or whitespace: ${JSON.stringify(from)}`);
    if (withoutSpace(from) !== withoutSpace(to)) {
      throw new Error(`piece [${piece.from}] -> [${piece.to}] reads ${JSON.stringify(from)} in before but ${JSON.stringify(to)} in after`);
    }
  }
  checkNoOverlap(plan.pieces.map(p => p.from), 'from');
  checkNoOverlap(plan.pieces.map(p => p.to), 'to');
  checkCovered(plan.before, plan.pieces.map(p => p.from), 'before');
  checkCovered(plan.after, plan.pieces.map(p => p.to), 'after');
}

// The example from the owner's comment on PR #104, and the padded layout it
// asked for, as the sentence blocks that get shuffled.
const OWNER_SENTENCE_EXAMPLE = [
  'This is one sentence that spans across multiple lines. This is another sentence',
  'that also spans multiple lines and additionally does not start on the left',
  'margin, so when we cut it, we should not reformat this line except to padd the',
  'left margin so the characters do not move. Here we have a third sentence and',
  "again it's individual characters should maintain their horizontal position",
  'during the sentence cut-up method.',
].join('\n');
const OWNER_SENTENCE_EXAMPLE_BLOCKS = [
  ['This is one sentence that spans across multiple lines. '],
  [
    ' '.repeat(55) + 'This is another sentence',
    'that also spans multiple lines and additionally does not start on the left',
    'margin, so when we cut it, we should not reformat this line except to padd the',
    'left margin so the characters do not move. ',
  ],
  [
    ' '.repeat(43) + 'Here we have a third sentence and',
    "again it's individual characters should maintain their horizontal position",
    'during the sentence cut-up method.',
  ],
];
const OWNER_SENTENCE_EXAMPLE_LAYOUT = OWNER_SENTENCE_EXAMPLE_BLOCKS.flat().join('\n');
const SENTENCE_LAYOUT_INPUTS = [
  ...GOLDEN_MASTER_INPUTS.map(text => ({ name: JSON.stringify(text.slice(0, 30)), text })),
  { name: 'the default text', text: DEFAULT_INPUT_TEXT },
  { name: 'the default text wrapped at 40', text: wrapTextForTest(DEFAULT_INPUT_TEXT, 40) },
  { name: 'the PR #104 example', text: OWNER_SENTENCE_EXAMPLE },
  { name: 'blank lines before and between sentences', text: '\n  \nFirst one.  Second\n  one.\n\n   Third!   Fourth?\n' },
];

// Joins the lines of `layout` back into the input's lines, checking that the
// only change is a line break, plus spaces out to the column, just before a
// sentence that starts partway along a line.
function checkOnlyBreaksAdded(input, layout) {
  const starts = new Set(sentenceStartsForTest(input));
  const layoutLines = layout.split('\n');
  let j = 0;
  let offset = 0;
  for (const line of input.split('\n')) {
    let joined = layoutLines[j++];
    if (joined === undefined || !line.startsWith(joined)) {
      throw new Error(`line ${j - 1} of the layout, ${JSON.stringify(joined)}, does not start input line ${JSON.stringify(line)}`);
    }
    while (joined !== line) {
      const next = layoutLines[j++];
      const column = joined.length;
      if (next === undefined || next.slice(0, column) !== ' '.repeat(column) || next.length === column
          || !line.startsWith(joined + next.slice(column))) {
        throw new Error(`line ${j - 1} of the layout, ${JSON.stringify(next)}, is not input line ${JSON.stringify(line)} from column ${column}, padded with spaces`);
      }
      if (!starts.has(offset + column)) throw new Error(`a line break was added at column ${column} of ${JSON.stringify(line)}, where no sentence starts`);
      if (!/\S/.test(joined)) throw new Error(`a line break was added after only whitespace in ${JSON.stringify(line)}`);
      joined += next.slice(column);
    }
    offset += line.length + 1;
  }
  if (j !== layoutLines.length) throw new Error(`the layout has ${layoutLines.length - j} more lines than the input`);
}

// Sentence Shuffle highlights the sentences where they are in the text, then
// moves them into the padded layout, shuffled (#98, owner's comment on PR #104).
function checkSentencePlan(text) {
  const original = String(text);
  const plan = cutupModule.planCutUp(text, 'sentence-shuffle', { lineWidth: 40 });
  if (text !== original) throw new Error('planCutUp() changed its input');
  const sentenceCount = tokenize(text, 'sentence').length;
  if (sentenceCount < 2) {
    if (plan.pieces.length !== 0 || plan.before !== text || plan.after !== text) {
      throw new Error(`${sentenceCount} sentences, but a cut: ${JSON.stringify(plan)}`);
    }
    return plan;
  }
  const { before, after } = plan;
  // Nothing is reformatted before the sentences are highlighted.
  if (before !== text) throw new Error(`before is not the input:\n${before}\nexpected\n${text}`);

  // The layout the sentences land in, worked out here: every sentence starts
  // its own line; that line up to the next sentence's is its block. Lines
  // before the first sentence stay on top.
  const layout = sentenceLayoutForTest(text);
  checkOnlyBreaksAdded(text, layout);
  const layoutLines = layout.split('\n');
  const startLines = sentenceStartsForTest(layout).map(start => {
    const { line, column } = lineAndColumn(layout, start);
    if (/\S/.test(layoutLines[line].slice(0, column))) throw new Error(`a sentence starts partway along line ${line} of the layout: ${JSON.stringify(layoutLines[line])}`);
    return line;
  });
  const top = layoutLines.slice(0, startLines[0]);
  const blocks = startLines.map((line, k) => layoutLines.slice(line, k + 1 < startLines.length ? startLines[k + 1] : layoutLines.length));

  // Each sentence in the input, from its first to its last non-whitespace character.
  const starts = sentenceStartsForTest(text);
  const ends = starts.map((start, k) => text.slice(0, k + 1 < starts.length ? starts[k + 1] : text.length).trimEnd().length);

  if (plan.pieces.length !== sentenceCount) throw new Error(`${plan.pieces.length} pieces for ${sentenceCount} sentences`);
  const afterLines = after.split('\n');
  const landed = plan.pieces.map((piece, k) => {
    if (piece.from[0] !== starts[k] || piece.from[1] !== ends[k]) {
      throw new Error(`piece ${k} is [${piece.from}] in before, its sentence is [${starts[k]},${ends[k]}] in the input`);
    }
    const { line: toLine, column: toColumn } = lineAndColumn(after, piece.to[0]);
    if (/\S/.test(afterLines[toLine].slice(0, toColumn))) throw new Error(`piece ${k} starts partway along line ${toLine} of after: ${JSON.stringify(afterLines[toLine])}`);
    if (piece.to[1] - piece.to[0] !== piece.from[1] - piece.from[0]) {
      throw new Error(`piece ${k} is ${piece.from[1] - piece.from[0]} characters long in before, ${piece.to[1] - piece.to[0]} in after`);
    }
    // Every character keeps its column, and the whole sentence moves by the
    // same number of lines: straight up or down, with no sideways move.
    let lines = null;
    for (let offset = 0; piece.from[0] + offset < piece.from[1]; offset++) {
      const b = piece.from[0] + offset;
      const a = piece.to[0] + offset;
      if (/\s/.test(before[b])) continue;
      const at = lineAndColumn(before, b);
      const to = lineAndColumn(after, a);
      if (after[a] !== before[b] || to.column !== at.column) {
        throw new Error(`${JSON.stringify(before[b])} of sentence ${k} is at column ${at.column} in before, but after has ${JSON.stringify(after[a])} at column ${to.column}`);
      }
      lines ??= to.line - at.line;
      if (to.line - at.line !== lines) throw new Error(`sentence ${k} moves by ${lines} lines, but its ${JSON.stringify(before[b])} at ${b} by ${to.line - at.line}`);
    }
    return { toLine, lines: blocks[k] };
  }).sort((x, y) => x.toLine - y.toLine);

  let line = top.length;
  for (const block of landed) {
    if (block.toLine !== line) throw new Error(`a sentence lands on line ${block.toLine} of after, its block starts on line ${line}`);
    line += block.lines.length;
  }
  const expectedAfter = [...top, ...landed.flatMap(block => block.lines)].join('\n');
  if (after !== expectedAfter) throw new Error(`after is not the layout's sentence blocks reordered:\n${after}\nexpected\n${expectedAfter}`);
  if (afterLines.length !== layoutLines.length) throw new Error(`after has ${afterLines.length} lines, the layout ${layoutLines.length}`);
  const longest = longestLine(text);
  if (longestLine(after) > longest) throw new Error(`a line of after is ${longestLine(after)} characters, longer than the input's longest (${longest})`);
  if (!sameWords(after, text)) throw new Error(`words changed: ${JSON.stringify(after)}`);
  if (countSentences(after) !== countSentences(text)) throw new Error(`sentence count ${countSentences(text)} -> ${countSentences(after)}`);
  return plan;
}
// Whether the pieces land in a different order from the one they start in.
const reorders = plan => plan.pieces.some((piece, i) => i > 0 && piece.to[0] < plan.pieces[i - 1].to[0]);

const planTestCases = [
  {
    name: 'planCutUp() is exported',
    check: () => {
      if (typeof cutupModule.planCutUp !== 'function') throw new Error('src/cutup.js does not export planCutUp()');
    },
  },
  ...METHODS.flatMap(method => PLAN_INPUTS.map(({ name, text, lineWidth = 80 }) => ({
    name: `${method} on ${name} at width ${lineWidth}: with the same random sequence, cutUp() equals planCutUp().after`,
    check: () => {
      for (const seed of PLAN_SEEDS) {
        const cut = withSeededRandom(seed, () => cutUp(text, method, { lineWidth }));
        const plan = withSeededRandom(seed, () => cutupModule.planCutUp(text, method, { lineWidth }));
        if (cut !== plan.after) {
          throw new Error(`seed ${seed}: cutUp() gave ${JSON.stringify(cut)}, planCutUp().after ${JSON.stringify(plan.after)}`);
        }
      }
    },
  }))),
  ...METHODS.flatMap(method => PLAN_INPUTS.map(({ name, text, lineWidth = 80 }) => ({
    name: `${method} on ${name} at width ${lineWidth}: before is the layout cut (the text itself for Sentence Shuffle), and the pieces cover both texts exactly once, in their groups`,
    check: () => {
      for (const seed of PLAN_SEEDS) {
        withSeededRandom(seed, () => checkPlan(text, method, lineWidth));
      }
    },
  }))),
  {
    name: 'Fold-In on a 5-line input: the lines of after come from lines 0, 2, 1, 3, 4 of before',
    check: () => {
      const text = 'line zero\nline one\nline two\nline three\nline four';
      const plan = checkPlan(text, 'fold-in', 80);
      const sources = [...plan.pieces]
        .sort((a, b) => a.to[0] - b.to[0])
        .map(piece => lineAndColumn(plan.before, piece.from[0]).line);
      if (sources.join() !== '0,2,1,3,4') throw new Error(`the lines of after come from lines ${sources.join(', ')}`);
      const groups = plan.pieces.map(p => p.group).join();
      if (groups !== 'first,first,second,second,second') throw new Error(`groups are ${groups}`);
    },
  },
  {
    // No line is held out (the owner's second comment on PR #110, which
    // replaced PR #28's held-out last line).
    name: 'Quadrant with an odd line count: every piece is in one of the four groups, and the last line is cut into bottom-left and bottom-right',
    check: () => {
      const { text, lineWidth } = PLAN_INPUTS.find(input => input.name === 'an odd line count for Quadrant');
      for (const seed of PLAN_SEEDS) {
        const plan = withSeededRandom(seed, () => checkPlan(text, 'quadrant', lineWidth));
        const lines = plan.before.split('\n');
        if (lines.length % 2 !== 1) throw new Error(`before has ${lines.length} lines, expected an odd count`);
        const groups = new Set(plan.pieces.map(p => p.group));
        if (QUADRANT_GROUPS.some(g => !groups.has(g)) || groups.size !== 4) {
          throw new Error(`groups are ${[...groups].join(', ')}`);
        }
        const last = plan.pieces.filter(p => lineAndColumn(plan.before, p.from[0]).line === lines.length - 1).map(p => p.group);
        if (last.join() !== 'bottom-left,bottom-right') {
          throw new Error(`the last line's pieces have groups ${JSON.stringify(last)}, expected bottom-left and bottom-right`);
        }
      }
    },
  },
  // Sentence Shuffle (#98, PR #104): the sentences are highlighted where they
  // are in the text, then move straight up or down into a layout that keeps
  // the line breaks and puts a sentence that starts partway along a line on
  // its own line, padded so its characters keep their columns.
  {
    name: "sentence-shuffle on the PR #104 example: before is the example as it is, and after is the owner's padded layout with its sentence blocks shuffled verbatim",
    check: () => {
      if (sentenceLayoutForTest(OWNER_SENTENCE_EXAMPLE) !== OWNER_SENTENCE_EXAMPLE_LAYOUT) {
        throw new Error(`the test layout is\n${sentenceLayoutForTest(OWNER_SENTENCE_EXAMPLE)}\nexpected\n${OWNER_SENTENCE_EXAMPLE_LAYOUT}`);
      }
      const allowed = new Set(permutations(OWNER_SENTENCE_EXAMPLE_BLOCKS).map(order => order.flat().join('\n')));
      let reordered = false;
      for (const seed of PLAN_SEEDS) {
        const plan = withSeededRandom(seed, () => cutupModule.planCutUp(OWNER_SENTENCE_EXAMPLE, 'sentence-shuffle', { lineWidth: 40 }));
        if (plan.before !== OWNER_SENTENCE_EXAMPLE) throw new Error(`seed ${seed}: before is\n${plan.before}\nexpected the example as it is`);
        if (!allowed.has(plan.after)) throw new Error(`seed ${seed}: after is not the padded layout's blocks reordered:\n${plan.after}`);
        if (reorders(plan)) reordered = true;
      }
      if (!reordered) throw new Error('no seed reordered the sentences');
    },
  },
  ...SENTENCE_LAYOUT_INPUTS.map(({ name, text }) => ({
    name: `sentence-shuffle on ${name}: before is the input itself, each piece runs from its sentence in the input to its sentence in after, every character keeps its column, and after is the padded layout's sentence blocks reordered verbatim`,
    check: () => {
      let reordered = false;
      for (const seed of PLAN_SEEDS) {
        const plan = withSeededRandom(seed, () => checkSentencePlan(text));
        if (reorders(plan)) reordered = true;
      }
      if (tokenize(text, 'sentence').length >= 2 && !reordered) throw new Error('no seed reordered the sentences');
    },
  })),
];

// Inputs with nothing to cut: no pieces, and before, after and input are equal.
const PLAN_NO_OP_CASES = [
  ...METHODS.flatMap(method => ['', '   ', ' \n \n'].map(text => ({ method, text, why: `blank text ${JSON.stringify(text)}` }))),
  { method: 'fold-in', text: 'just one line', why: 'one line' },
  { method: 'line-shuffle', text: 'just one line', why: 'one line' },
  { method: 'sentence-shuffle', text: 'Only one sentence here.', why: 'one sentence' },
  { method: 'sentence-shuffle', text: 'No terminator at all', why: 'one sentence without a terminator' },
  { method: 'word-scramble', text: 'hello', why: 'one word' },
  { method: 'word-scramble', text: '  hello\n', why: 'one word with whitespace around it' },
  { method: 'quadrant', text: 'tiny text', why: 'one line' },
];
const planNoOpTestCases = PLAN_NO_OP_CASES.map(({ method, text, why }) => ({
  name: `${method} on ${why}: no pieces, and before, after and input are the text`,
  check: () => {
    const plan = cutupModule.planCutUp(text, method, { lineWidth: 80 });
    if (plan.pieces.length !== 0) throw new Error(`${plan.pieces.length} pieces`);
    for (const key of ['input', 'before', 'after']) {
      if (plan[key] !== text) throw new Error(`${key} is ${JSON.stringify(plan[key])}, not ${JSON.stringify(text)}`);
    }
  },
}));

// Undo plays a cut backwards from its plan reversed (#96): the pieces run
// from where they are after the cut back to where they were before it.
const planFields = plan => JSON.stringify({ before: plan.before, after: plan.after, pieces: plan.pieces });
const reversePlanTestCases = [
  {
    name: 'reversePlan() is exported',
    check: () => {
      if (typeof cutupModule.reversePlan !== 'function') throw new Error('src/cutup.js does not export reversePlan()');
    },
  },
  ...METHODS.flatMap(method => PLAN_INPUTS.map(({ name, text, lineWidth = 80 }) => ({
    name: `${method} on ${name} at width ${lineWidth}: the reversed plan runs from after to before with each piece's from and to swapped and its group kept, passes the generic plan checks, reverses back to the plan, and leaves the plan as it was`,
    check: () => {
      for (const seed of PLAN_SEEDS) {
        const plan = withSeededRandom(seed, () => cutupModule.planCutUp(text, method, { lineWidth }));
        const snapshot = JSON.stringify(plan);
        const reversed = cutupModule.reversePlan(plan);
        if (JSON.stringify(plan) !== snapshot) throw new Error(`seed ${seed}: reversePlan() changed the plan passed in`);
        if (reversed.before !== plan.after || reversed.after !== plan.before) {
          throw new Error(`seed ${seed}: the reversed plan's before/after are not the plan's after/before`);
        }
        if (reversed.pieces.length !== plan.pieces.length) {
          throw new Error(`seed ${seed}: ${reversed.pieces.length} reversed pieces for ${plan.pieces.length}`);
        }
        reversed.pieces.forEach((piece, i) => {
          const original = plan.pieces[i];
          if (piece.from.join() !== original.to.join() || piece.to.join() !== original.from.join() || piece.group !== original.group) {
            throw new Error(`seed ${seed}: reversed piece ${i} is ${JSON.stringify(piece)}, from ${JSON.stringify(original)}`);
          }
        });
        try {
          // As in checkPlan(), a plan with no pieces is a cut with nothing to
          // cut: its texts are equal and there is nothing to cover.
          if (plan.pieces.length === 0) {
            if (reversed.before !== reversed.after) throw new Error('no pieces, but before and after differ');
          } else {
            checkPlanPieces(reversed);
          }
        } catch (error) {
          throw new Error(`seed ${seed}: the reversed plan: ${error.message}`);
        }
        const twice = cutupModule.reversePlan(reversed);
        if (planFields(twice) !== planFields(plan)) {
          throw new Error(`seed ${seed}: reversing twice gave ${planFields(twice).slice(0, 200)}`);
        }
        if (JSON.stringify(plan) !== snapshot) throw new Error(`seed ${seed}: changing or reversing the reversed plan changed the plan`);
      }
    },
  }))),
  {
    name: 'reversePlan() shares no arrays with the plan passed in, so changing one cannot change the other',
    check: () => {
      const plan = withSeededRandom(1, () => cutupModule.planCutUp('one\ntwo\nthree\nfour\nfive', 'fold-in', { lineWidth: 80 }));
      const snapshot = JSON.stringify(plan);
      const reversed = cutupModule.reversePlan(plan);
      if (reversed.pieces === plan.pieces) throw new Error('the reversed plan shares its pieces array');
      for (const piece of reversed.pieces) {
        piece.from[0] = -1;
        piece.to[0] = -1;
      }
      if (JSON.stringify(plan) !== snapshot) throw new Error('changing the reversed pieces changed the plan');
    },
  },
];

// The cut animation (#82): one staged animation for every technique, slowed
// down at the owner's request on PR #97. A cut with lines draws them first,
// highlights the pieces and clears the lines before the pieces move; a cut
// without lines plays no line stages. Each stage's length is its own
// constant, and each total follows from its list.
const LINE_STAGES = ['draw-lines', 'lines-drawn', 'clear-lines', 'lines-cleared'];
const CUT_STAGE_LISTS = [
  {
    list: 'CUT_STAGES_WITH_LINES',
    total: 'CUT_STAGES_WITH_LINES_MS',
    stages: [
      ['draw-lines', 'CUT_LINE_DRAW_MS'], ['lines-drawn', 'CUT_LINE_PAUSE_MS'],
      ['highlight', 'CUT_HIGHLIGHT_MS'], ['highlighted', 'CUT_HIGHLIGHT_PAUSE_MS'],
      ['clear-lines', 'CUT_LINE_CLEAR_MS'], ['lines-cleared', 'CUT_LINE_PAUSE_MS'],
      ['move', 'CUT_MOVE_MS'], ['moved', 'CUT_MOVE_PAUSE_MS'], ['clear', 'CUT_CLEAR_MS'],
    ],
  },
  {
    list: 'CUT_STAGES_WITHOUT_LINES',
    total: 'CUT_STAGES_WITHOUT_LINES_MS',
    stages: [
      ['highlight', 'CUT_HIGHLIGHT_MS'], ['highlighted', 'CUT_HIGHLIGHT_PAUSE_MS'],
      ['move', 'CUT_MOVE_MS'], ['moved', 'CUT_MOVE_PAUSE_MS'], ['clear', 'CUT_CLEAR_MS'],
    ],
  },
];
const cutAnimationTestCases = [
  {
    name: 'src/cutAnimation.js imports in Node, with no DOM, and exports playCutAnimation()',
    check: () => {
      if (cutAnimationModule.loadError) throw new Error(`import failed: ${cutAnimationModule.loadError.message}`);
      if (typeof cutAnimationModule.playCutAnimation !== 'function') throw new Error('no playCutAnimation() export');
    },
  },
  ...CUT_STAGE_LISTS.map(({ list, total, stages }) => ({
    name: `${list} plays its stages in order, each of positive length from its own constant, and ${total} is their sum`,
    check: () => {
      const expected = stages.map(([name, key]) => {
        const ms = constants[key];
        if (!Number.isFinite(ms) || ms <= 0) throw new Error(`${key} is ${ms}`);
        return `${name} ${ms}`;
      });
      const actual = (constants[list] ?? []).map(stage => `${stage.name} ${stage.ms}`);
      if (actual.join() !== expected.join()) throw new Error(`${list} is [${actual.join(', ')}], expected [${expected.join(', ')}]`);
      const sum = constants[list].reduce((acc, stage) => acc + stage.ms, 0);
      if (constants[total] !== sum) throw new Error(`${total} is ${constants[total]}, the stages add up to ${sum}`);
    },
  })),
  {
    name: 'a cut without lines plays no line stages, and CUT_ANIMATION_MS is the longer of the two sequences',
    check: () => {
      const lineStages = (constants.CUT_STAGES_WITHOUT_LINES ?? []).filter(stage => LINE_STAGES.includes(stage.name));
      if (lineStages.length > 0) throw new Error(`the stages without lines include ${lineStages.map(stage => stage.name).join(', ')}`);
      const longest = Math.max(constants.CUT_STAGES_WITH_LINES_MS, constants.CUT_STAGES_WITHOUT_LINES_MS);
      if (constants.CUT_ANIMATION_MS !== longest) throw new Error(`CUT_ANIMATION_MS is ${constants.CUT_ANIMATION_MS}, the longer sequence ${longest}`);
      if ('CUT_ANIMATION_STAGES' in constants) throw new Error('constants.js still exports CUT_ANIMATION_STAGES, the single stage list');
    },
  },
  {
    name: 'every technique plays the same animation: no per-technique style, typewriter or fallback is left',
    check: () => {
      const left = ['CUT_ANIMATION_STYLE', 'DEFAULT_CUT_ANIMATION_STYLE', 'TYPEWRITER_MS', 'MAX_MOVING_PIECES'].filter(key => key in constants);
      if (left.length > 0) throw new Error(`still exported from constants.js: ${left.join(', ')}`);
      if ('chooseAnimationStyle' in cutAnimationModule) throw new Error('cutAnimation.js still exports chooseAnimationStyle()');
    },
  },
];

function runCutAnimationTests() {
  return runCheckCases('CUT ANIMATION TESTS', cutAnimationTestCases);
}

function runPlanTests() {
  return runCheckCases('CUT PLAN TESTS', [...planTestCases, ...planNoOpTestCases, ...reversePlanTestCases]);
}

export {
  runRegressionTests,
  runSmartWrapTests,
  runReassembleTests,
  runQuadrantWordIntegrityTests,
  runExportTests,
  runHistoryTests,
  runStyleTests,
  runInputValidationTests,
  runSentenceDetectionTests,
  runLongLineWrapTests,
  runPlanTests,
  runCutAnimationTests,
  runSourceTests,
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
  const styleSuccess = runStyleTests();
  const inputValidationSuccess = runInputValidationTests();
  const sentenceDetectionSuccess = runSentenceDetectionTests();
  const longLineWrapSuccess = runLongLineWrapTests();
  const planSuccess = runPlanTests();
  const cutAnimationSuccess = runCutAnimationTests();
  const sourceSuccess = runSourceTests();
  process.exit(
    regressionSuccess && smartWrapSuccess && reassembleSuccess && quadrantWordIntegritySuccess &&
      exportSuccess && historySuccess && styleSuccess && inputValidationSuccess && sentenceDetectionSuccess &&
      longLineWrapSuccess && planSuccess && cutAnimationSuccess && sourceSuccess
      ? 0
      : 1
  );
}
