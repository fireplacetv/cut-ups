import {
  parseWikipediaSections,
  filterUsableSections,
  pickRandomSection,
  selectSectionsForMinimum,
  fetchRandomWikipediaText,
  appendSourceText,
} from '../../src/wikipedia.js';
import { WIKIPEDIA_MIN_WORDS } from '../../src/constants.js';

// These cover the network-free logic in src/wikipedia.js. fetchRandomWikipediaText
// is tested with a fake fetchImpl and an injected RNG, so no network is used.

const testCases = [
  {
    name: 'plain text with no headings is a single lead section',
    input: 'Just a lead paragraph with no headings at all.',
    check: (sections) => {
      if (sections.length !== 1) {
        throw new Error(`Expected 1 section, got ${sections.length}`);
      }
      if (sections[0].heading !== null) {
        throw new Error(`Expected null heading for lead, got ${JSON.stringify(sections[0].heading)}`);
      }
      if (sections[0].body !== 'Just a lead paragraph with no headings at all.') {
        throw new Error(`Unexpected lead body: "${sections[0].body}"`);
      }
    },
  },
  {
    name: 'splits lead and top-level headings',
    input: 'Lead text here.\n\n== History ==\nHistory text here.\n\n== Legacy ==\nLegacy text here.',
    check: (sections) => {
      if (sections.length !== 3) {
        throw new Error(`Expected 3 sections, got ${sections.length}`);
      }
      const [lead, history, legacy] = sections;
      if (lead.heading !== null || lead.body !== 'Lead text here.') {
        throw new Error(`Unexpected lead section: ${JSON.stringify(lead)}`);
      }
      if (history.heading !== 'History' || history.body !== 'History text here.') {
        throw new Error(`Unexpected history section: ${JSON.stringify(history)}`);
      }
      if (legacy.heading !== 'Legacy' || legacy.body !== 'Legacy text here.') {
        throw new Error(`Unexpected legacy section: ${JSON.stringify(legacy)}`);
      }
    },
  },
  {
    name: 'nested subsections split into their own entries, excluded from parent body',
    input: 'Lead text.\n\n== Career ==\nCareer intro.\n\n=== Early career ===\nEarly text.\n\n=== Later career ===\nLater text.',
    check: (sections) => {
      if (sections.length !== 4) {
        throw new Error(`Expected 4 sections, got ${sections.length}`);
      }
      const [, career, early, later] = sections;
      if (career.level !== 1 || career.body !== 'Career intro.') {
        throw new Error(`Unexpected career section: ${JSON.stringify(career)}`);
      }
      if (early.level !== 2 || early.heading !== 'Early career' || early.body !== 'Early text.') {
        throw new Error(`Unexpected early-career section: ${JSON.stringify(early)}`);
      }
      if (later.level !== 2 || later.heading !== 'Later career' || later.body !== 'Later text.') {
        throw new Error(`Unexpected later-career section: ${JSON.stringify(later)}`);
      }
    },
  },
  {
    name: 'empty extract yields a single empty lead section',
    input: '',
    check: (sections) => {
      if (sections.length !== 1 || sections[0].heading !== null || sections[0].body !== '') {
        throw new Error(`Expected single empty lead section, got ${JSON.stringify(sections)}`);
      }
    },
  },
];

/**
 * Runs all parseWikipediaSections test cases and logs pass/fail per case plus a summary.
 * @returns {boolean} True if every test case passed.
 */
function runParseSectionsTests() {
  console.log('\n=== WIKIPEDIA SECTION PARSING TESTS ===\n');

  let passed = 0;
  let failed = 0;

  testCases.forEach(test => {
    try {
      const sections = parseWikipediaSections(test.input);
      test.check(sections);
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

const filterTestCases = [
  {
    name: 'drops boilerplate headings like References and See also',
    input: [
      { heading: null, level: 0, body: 'A lead paragraph that is long enough to count as usable prose text.' },
      { heading: 'References', level: 1, body: 'Smith, J. (2020). Some Book. Publisher.' },
      { heading: 'See also', level: 1, body: 'Related Topic; Another Topic' },
    ],
    expectedHeadings: [null],
  },
  {
    name: 'drops sections shorter than the minimum length',
    input: [
      { heading: null, level: 0, body: 'This lead paragraph is long enough to be usable as cut-up source text.' },
      { heading: 'Stub', level: 1, body: 'Too short.' },
    ],
    expectedHeadings: [null],
  },
  {
    name: 'keeps ordinary prose sections with headings',
    input: [
      { heading: null, level: 0, body: 'A lead paragraph that is long enough to count as usable prose text.' },
      { heading: 'History', level: 1, body: 'A detailed history section with plenty of usable prose content here.' },
    ],
    expectedHeadings: [null, 'History'],
  },
];

/**
 * Runs all filterUsableSections test cases and logs pass/fail per case plus a summary.
 * @returns {boolean} True if every test case passed.
 */
function runFilterUsableSectionsTests() {
  console.log('\n=== WIKIPEDIA SECTION FILTERING TESTS ===\n');

  let passed = 0;
  let failed = 0;

  filterTestCases.forEach(test => {
    try {
      const result = filterUsableSections(test.input);
      const headings = result.map(s => s.heading);
      if (JSON.stringify(headings) !== JSON.stringify(test.expectedHeadings)) {
        throw new Error(`Expected headings ${JSON.stringify(test.expectedHeadings)}, got ${JSON.stringify(headings)}`);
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

/**
 * Runs pickRandomSection test cases and logs pass/fail per case plus a summary.
 * @returns {boolean} True if every test case passed.
 */
function runPickRandomSectionTests() {
  console.log('\n=== WIKIPEDIA RANDOM SECTION PICKING TESTS ===\n');

  let passed = 0;
  let failed = 0;

  const pickTests = [
    {
      name: 'returns null for an empty list',
      check: () => {
        const result = pickRandomSection([]);
        if (result !== null) {
          throw new Error(`Expected null, got ${JSON.stringify(result)}`);
        }
      },
    },
    {
      name: 'uses the injected RNG to pick deterministically',
      check: () => {
        const sections = [{ heading: 'A' }, { heading: 'B' }, { heading: 'C' }];
        const result = pickRandomSection(sections, () => 0.99);
        if (result.heading !== 'C') {
          throw new Error(`Expected last section "C", got ${JSON.stringify(result)}`);
        }
        const first = pickRandomSection(sections, () => 0);
        if (first.heading !== 'A') {
          throw new Error(`Expected first section "A", got ${JSON.stringify(first)}`);
        }
      },
    },
  ];

  pickTests.forEach(test => {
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

const appendTestCases = [
  { name: 'empty existing text: added text goes in alone', existing: '', added: 'Title\n\nBody.', expected: 'Title\n\nBody.' },
  { name: 'whitespace-only existing text: no leading blank lines', existing: '  \n\n\t ', added: 'Title\n\nBody.', expected: 'Title\n\nBody.' },
  { name: 'existing text without a trailing newline gets one blank line', existing: 'Original text.', added: 'Title\n\nBody.', expected: 'Original text.\n\nTitle\n\nBody.' },
  { name: 'existing trailing newlines and spaces are trimmed to one blank line', existing: '  Original text.\n\n\n  ', added: 'Title\n\nBody.', expected: '  Original text.\n\nTitle\n\nBody.' },
  { name: 'two appends in a row keep both sources and the original', existing: appendSourceText('Original.', 'A\n\nFirst.'), added: 'B\n\nSecond.', expected: 'Original.\n\nA\n\nFirst.\n\nB\n\nSecond.' },
];

/**
 * Runs appendSourceText test cases and logs pass/fail per case plus a summary.
 * @returns {boolean} True if every test case passed.
 */
function runAppendSourceTextTests() {
  console.log('\n=== APPEND SOURCE TEXT TESTS ===\n');

  let passed = 0;
  let failed = 0;

  appendTestCases.forEach(test => {
    try {
      const { existing, added, expected } = test;
      const result = appendSourceText(existing, added);
      if (result !== expected) {
        throw new Error(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(result)}`);
      }
      if (test.existing !== existing || test.added !== added) {
        throw new Error('Input strings were mutated');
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

// Builds a body of exactly `count` distinct words, e.g. words(3, 'a') -> 'a0 a1 a2.'
function words(count, tag) {
  return `${Array.from({ length: count }, (_, i) => `${tag}${i}`).join(' ')}.`;
}

function countWords(text) {
  return text.split(/\s+/).filter(Boolean).length;
}

// Builds a plain-text extract (as the MediaWiki API returns it) from a lead
// body and a list of [heading, body] pairs.
function extract(lead, sections = []) {
  return [lead, ...sections.map(([heading, body]) => `== ${heading} ==\n${body}`)].join('\n\n');
}

// Fake fetch that serves one article per call, in order, and records calls.
function fakeFetch(articles) {
  const fetchImpl = async () => {
    const { title, extract: text } = articles[fetchImpl.calls++];
    return { ok: true, json: async () => ({ query: { pages: { 1: { title, extract: text } } } }) };
  };
  fetchImpl.calls = 0;
  return fetchImpl;
}

// Splits inserted text into its title line and the paragraphs after it.
function splitInsert(text) {
  const [label, ...paragraphs] = text.split('\n\n');
  return { label, paragraphs, bodyWords: countWords(paragraphs.join(' ')) };
}

const fetchTextTests = [
  {
    name: 'a long section is returned alone',
    run: async () => {
      const lead = words(WIKIPEDIA_MIN_WORDS + 20, 'lead');
      const fetchImpl = fakeFetch([{ title: 'Long', extract: extract(lead, [['History', words(200, 'h')]]) }]);
      const result = await fetchRandomWikipediaText({ fetchImpl, random: () => 0 });
      if (result.text !== `Long\n\n${lead}`) {
        throw new Error(`Expected only the lead section, got ${JSON.stringify(result.text.slice(0, 80))}...`);
      }
      if (fetchImpl.calls !== 1) {
        throw new Error(`Expected 1 fetch, got ${fetchImpl.calls}`);
      }
    },
  },
  {
    name: 'short sections are combined in order until the minimum is reached',
    run: async () => {
      const bodies = [words(60, 'a'), words(60, 'b'), words(60, 'c'), words(60, 'd')];
      const fetchImpl = fakeFetch([{ title: 'Short', extract: extract(bodies[0], [['B', bodies[1]], ['C', bodies[2]], ['D', bodies[3]]]) }]);
      const result = await fetchRandomWikipediaText({ fetchImpl, random: () => 0 });
      const { label, paragraphs, bodyWords } = splitInsert(result.text);
      if (label !== 'Short' || JSON.stringify(paragraphs) !== JSON.stringify(bodies.slice(0, 3))) {
        throw new Error(`Expected lead + B + C, got ${JSON.stringify(result.text.slice(0, 80))}...`);
      }
      if (bodyWords < WIKIPEDIA_MIN_WORDS) {
        throw new Error(`Expected at least ${WIKIPEDIA_MIN_WORDS} words, got ${bodyWords}`);
      }
    },
  },
  {
    name: 'a start near the end adds earlier sections, kept in article order',
    run: async () => {
      const bodies = [words(60, 'a'), words(60, 'b'), words(60, 'c'), words(60, 'd')];
      const fetchImpl = fakeFetch([{ title: 'Short', extract: extract(bodies[0], [['B', bodies[1]], ['C', bodies[2]], ['D', bodies[3]]]) }]);
      const result = await fetchRandomWikipediaText({ fetchImpl, random: () => 0.99 });
      const { label, paragraphs } = splitInsert(result.text);
      if (label !== 'Short — B' || JSON.stringify(paragraphs) !== JSON.stringify(bodies.slice(1))) {
        throw new Error(`Expected B + C + D, got ${JSON.stringify(result.text.slice(0, 80))}...`);
      }
    },
  },
  {
    name: 'a stub then a long article: the long article is used',
    run: async () => {
      const longLead = words(WIKIPEDIA_MIN_WORDS, 'long');
      const fetchImpl = fakeFetch([
        { title: 'Stub', extract: words(30, 'stub') },
        { title: 'Long', extract: longLead },
        { title: 'Unused', extract: words(300, 'unused') },
      ]);
      const result = await fetchRandomWikipediaText({ fetchImpl, random: () => 0 });
      if (result.title !== 'Long' || result.text !== `Long\n\n${longLead}`) {
        throw new Error(`Expected the long article alone, got ${JSON.stringify(result.text.slice(0, 80))}...`);
      }
      if (fetchImpl.calls !== 2) {
        throw new Error(`Expected 2 fetches, got ${fetchImpl.calls}`);
      }
    },
  },
  {
    name: 'three stubs: the longest is used and no error is thrown',
    run: async () => {
      const fetchImpl = fakeFetch([
        { title: 'Stub A', extract: words(30, 'a') },
        { title: 'Stub B', extract: extract(words(40, 'b'), [['More', words(40, 'bb')]]) },
        { title: 'Stub C', extract: words(50, 'c') },
      ]);
      const result = await fetchRandomWikipediaText({ fetchImpl, random: () => 0.5 });
      if (result.title !== 'Stub B' || result.text !== `Stub B\n\n${words(40, 'b')}\n\n${words(40, 'bb')}`) {
        throw new Error(`Expected all of "Stub B" (80 words), got ${JSON.stringify(result.text)}`);
      }
      if (fetchImpl.calls !== 3) {
        throw new Error(`Expected 3 fetches, got ${fetchImpl.calls}`);
      }
    },
  },
  {
    name: 'sections are never cut mid-text and articles are never mixed',
    run: async () => {
      const bodies = [words(45, 'p'), words(70, 'q'), words(25, 'r'), words(90, 's'), words(20, 't')];
      const article = extract(bodies[0], bodies.slice(1).map((body, i) => [`H${i + 1}`, body]));
      for (const r of [0, 0.2, 0.4, 0.6, 0.8, 0.99]) {
        const fetchImpl = fakeFetch([{ title: 'Mixed', extract: article }]);
        const result = await fetchRandomWikipediaText({ fetchImpl, random: () => r });
        const { paragraphs, bodyWords } = splitInsert(result.text);
        const start = bodies.indexOf(paragraphs[0]);
        const expected = bodies.slice(start, start + paragraphs.length);
        if (start < 0 || JSON.stringify(paragraphs) !== JSON.stringify(expected)) {
          throw new Error(`random=${r}: output is not a run of whole consecutive sections`);
        }
        if (bodyWords < WIKIPEDIA_MIN_WORDS) {
          throw new Error(`random=${r}: expected at least ${WIKIPEDIA_MIN_WORDS} words, got ${bodyWords}`);
        }
      }
    },
  },
  {
    name: 'selectSectionsForMinimum: empty input gives [] and input is not mutated',
    run: async () => {
      if (selectSectionsForMinimum([], 150, () => 0).length !== 0) {
        throw new Error('Expected [] for no sections');
      }
      const sections = [{ heading: null, level: 0, body: words(10, 'x') }, { heading: 'Y', level: 1, body: words(10, 'y') }];
      const before = JSON.stringify(sections);
      selectSectionsForMinimum(sections, 150, () => 0.99);
      if (JSON.stringify(sections) !== before) {
        throw new Error('Input sections were mutated');
      }
    },
  },
];

/**
 * Runs fetchRandomWikipediaText / selectSectionsForMinimum tests with a fake
 * fetch (no network) and logs pass/fail per case plus a summary.
 * @returns {Promise<boolean>} True if every test case passed.
 */
async function runFetchRandomWikipediaTextTests() {
  console.log('\n=== RANDOM WIKIPEDIA TEXT MINIMUM-LENGTH TESTS ===\n');

  let passed = 0;
  let failed = 0;

  for (const test of fetchTextTests) {
    try {
      await test.run();
      console.log(`✓ PASS: ${test.name}`);
      passed++;
    } catch (err) {
      console.log(`✗ FAIL: ${test.name}`);
      console.log(`  Error: ${err.message}\n`);
      failed++;
    }
  }

  console.log(`\n=== SUMMARY ===`);
  console.log(`Passed: ${passed}`);
  console.log(`Failed: ${failed}`);
  console.log(`Total: ${passed + failed}`);

  return failed === 0;
}

export {
  runParseSectionsTests,
  runFilterUsableSectionsTests,
  runPickRandomSectionTests,
  runAppendSourceTextTests,
  runFetchRandomWikipediaTextTests,
};

if (import.meta.url === `file://${process.argv[1]}`) {
  const parseSuccess = runParseSectionsTests();
  const filterSuccess = runFilterUsableSectionsTests();
  const pickSuccess = runPickRandomSectionTests();
  const appendSuccess = runAppendSourceTextTests();
  const fetchTextSuccess = await runFetchRandomWikipediaTextTests();
  process.exit(parseSuccess && filterSuccess && pickSuccess && appendSuccess && fetchTextSuccess ? 0 : 1);
}
