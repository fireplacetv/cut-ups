// Random Federal Register (#120): the requests, the document choice and the
// heading lines in src/federalregister.js. No network: every request goes to a
// fake fetchImpl, and the RNG and "today" are injected.
import {
  federalRegisterStartDate,
  federalRegisterHeading,
  fetchRandomFederalRegisterText,
} from '../../src/federalregister.js';
import { FEDERAL_REGISTER_MIN_WORDS } from '../../src/constants.js';

const API = 'https://www.federalregister.gov/api/v1/documents.json';
const FIELDS = ['title', 'abstract', 'type', 'agencies', 'publication_date'];
const TODAY = new Date(2026, 11, 24, 15, 30);
const countWords = text => text.split(/\s+/).filter(Boolean).length;
const words = (n, prefix) => Array.from({ length: n }, (_, i) => `${prefix}${i}`).join(' ');

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

// `count` documents, newest first, a few a day back from 2026-12-24, each with
// an abstract of `abstractWords` words unless `abstractFor` says otherwise.
function makeDocuments(count, { abstractWords = 40, abstractFor = () => undefined } = {}) {
  return Array.from({ length: count }, (_, i) => {
    const day = new Date(2026, 11, 24 - Math.floor(i / 4));
    const date = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
    const custom = abstractFor(i);
    return {
      title: `Document ${i}`,
      type: i % 2 ? 'Notice' : 'Rule',
      publication_date: date,
      agencies: [{ raw_name: 'AGENCY', name: `Agency ${i}` }],
      abstract: custom === undefined ? words(abstractWords, `d${i}w`) : custom,
    };
  });
}

/**
 * A fake documents.json endpoint over `documents` (newest first): it pages
 * them by per_page and page as the API does, and records every URL.
 */
function fakeFetch(documents, { status = 200 } = {}) {
  const fetchImpl = async url => {
    fetchImpl.urls.push(url);
    if (status !== 200) {
      return { ok: false, status, json: async () => ({}) };
    }
    const params = new URL(url).searchParams;
    const perPage = Number(params.get('per_page') ?? 20);
    const page = Number(params.get('page') ?? 1);
    const results = documents.slice((page - 1) * perPage, page * perPage);
    const body = { count: documents.length, total_pages: Math.ceil(documents.length / perPage), results };
    return { ok: true, status: 200, json: async () => (documents.length ? body : { count: 0, total_pages: 0 }) };
  };
  fetchImpl.urls = [];
  return fetchImpl;
}

// The inserted documents: each block is a heading line, a blank line and an abstract.
function blocksOf(text) {
  const parts = text.split('\n\n');
  assert(parts.length % 2 === 0, `the insert is not heading/abstract pairs: ${JSON.stringify(text.slice(0, 200))}`);
  const blocks = [];
  for (let i = 0; i < parts.length; i += 2) {
    blocks.push({ heading: parts[i], abstract: parts[i + 1] });
  }
  return blocks;
}

const requestTests = [
  {
    name: 'the request asks for documents from the last 30 days (local time) and only the fields it uses',
    run: async () => {
      const fetchImpl = fakeFetch(makeDocuments(10));
      await fetchRandomFederalRegisterText({ fetchImpl, random: () => 0, today: TODAY });
      for (const url of fetchImpl.urls) {
        const parsed = new URL(url);
        assert(`${parsed.origin}${parsed.pathname}` === API, `a request went to ${url}`);
        assert(parsed.searchParams.get('conditions[publication_date][gte]') === '2026-11-24', `${url} does not start at 2026-11-24`);
        const fields = parsed.searchParams.getAll('fields[]');
        assert(fields.slice().sort().join() === FIELDS.slice().sort().join(), `${url} asks for the fields ${fields.join(', ')}`);
        assert(!/raw_text_url|body_html_url|full_text/.test(decodeURIComponent(url)), `${url} asks for full text`);
      }
    },
  },
  {
    name: 'the start date is today minus 30 days in local time, across month and year ends',
    run: () => {
      const cases = [
        [new Date(2026, 11, 24), '2026-11-24'],
        [new Date(2026, 0, 15, 23, 59), '2025-12-16'],
        [new Date(2026, 2, 10, 0, 1), '2026-02-08'],
        [new Date(2028, 2, 1), '2028-01-31'],
      ];
      for (const [today, expected] of cases) {
        assert(federalRegisterStartDate(today) === expected, `for ${today.toString()} got ${federalRegisterStartDate(today)}, not ${expected}`);
      }
    },
  },
  {
    name: 'no click sends more than 2 requests, and a document beyond the first page and the newest day can be picked',
    run: async () => {
      const documents = makeDocuments(200);
      const newest = documents[0].publication_date;
      let pickedOlder = false;
      for (const r of [0, 0.1, 0.35, 0.5, 0.75, 0.99]) {
        const fetchImpl = fakeFetch(documents);
        const { text } = await fetchRandomFederalRegisterText({ fetchImpl, random: () => r, today: TODAY });
        assert(fetchImpl.urls.length <= 2, `random=${r}: ${fetchImpl.urls.length} requests`);
        const pages = fetchImpl.urls.map(url => Number(new URL(url).searchParams.get('page') ?? 1));
        const titles = blocksOf(text).map(b => b.heading.split(' (')[0]);
        const indexes = titles.map(t => Number(t.replace('Document ', '')));
        const perPage = Number(new URL(fetchImpl.urls[0]).searchParams.get('per_page'));
        if (indexes.some(i => i >= perPage) && blocksOf(text).every(b => !b.heading.endsWith(`${newest})`))) {
          pickedOlder = true;
          assert(pages.some(p => p > 1), `random=${r}: a document past the first page was picked without asking for its page`);
        }
      }
      assert(pickedOlder, 'no random value picked documents beyond the first page and the newest day');
    },
  },
];

const choiceTests = [
  {
    name: 'documents with an empty or missing abstract are skipped, and none is used twice in one insert',
    run: async () => {
      // Only every fourth document (i % 4 === 3) has an abstract: the others' is null, missing or blank.
      const documents = makeDocuments(12, { abstractWords: 30, abstractFor: i => (i % 4 === 3 ? undefined : [null, '', '   '][i % 4]) });
      documents.forEach((doc, i) => { if (i % 4 === 1) { delete doc.abstract; } });
      for (const r of [0, 0.3, 0.6, 0.99]) {
        const fetchImpl = fakeFetch(documents);
        const { text } = await fetchRandomFederalRegisterText({ fetchImpl, random: () => r, today: TODAY });
        const blocks = blocksOf(text);
        const indexes = blocks.map(b => Number(b.heading.split(' (')[0].replace('Document ', '')));
        assert(indexes.every(i => i % 4 === 3), `random=${r}: a document without an abstract was used: ${indexes.join(', ')}`);
        assert(new Set(indexes).size === indexes.length, `random=${r}: a document was used twice: ${indexes.join(', ')}`);
        assert(blocks.every(b => b.abstract.trim().length > 0), `random=${r}: an empty abstract was inserted`);
      }
    },
  },
  {
    name: `documents are added until there are at least ${FEDERAL_REGISTER_MIN_WORDS} words, and no more`,
    run: async () => {
      assert(FEDERAL_REGISTER_MIN_WORDS === 150, `#120 asks for 150 words, constants.js has ${FEDERAL_REGISTER_MIN_WORDS}`);
      for (const r of [0, 0.5, 0.99]) {
        const fetchImpl = fakeFetch(makeDocuments(40, { abstractWords: 40 }));
        const { text } = await fetchRandomFederalRegisterText({ fetchImpl, random: () => r, today: TODAY });
        const blocks = blocksOf(text);
        assert(countWords(text) >= FEDERAL_REGISTER_MIN_WORDS, `random=${r}: ${countWords(text)} words`);
        const withoutLast = blocks.slice(0, -1).map(b => `${b.heading}\n\n${b.abstract}`).join('\n\n');
        assert(countWords(withoutLast) < FEDERAL_REGISTER_MIN_WORDS, `random=${r}: ${blocks.length} documents, but ${blocks.length - 1} already had ${countWords(withoutLast)} words`);
      }
    },
  },
  {
    name: 'when the results run out before the minimum, every document with an abstract is used',
    run: async () => {
      const fetchImpl = fakeFetch(makeDocuments(3, { abstractWords: 20 }));
      const { text } = await fetchRandomFederalRegisterText({ fetchImpl, random: () => 0.4, today: TODAY });
      const indexes = blocksOf(text).map(b => b.heading.split(' (')[0]).sort();
      assert(indexes.join() === 'Document 0,Document 1,Document 2', `got ${indexes.join(', ')}`);
    },
  },
];

const headingTests = [
  {
    name: 'the heading line is "<title> (<agency>, <type>, YYYY-MM-DD)", with the first agency that has a name',
    run: () => {
      const doc = { title: 'Safety Zone; Lower Mississippi River', type: 'Rule', publication_date: '2026-12-03', agencies: [{ raw_name: 'HOMELAND SECURITY DEPARTMENT' }, { raw_name: 'COAST GUARD', name: '' }, { name: 'Coast Guard' }, { name: 'Other' }] };
      const heading = federalRegisterHeading(doc);
      assert(heading === 'Safety Zone; Lower Mississippi River (Coast Guard, Rule, 2026-12-03)', `got ${JSON.stringify(heading)}`);
    },
  },
  {
    name: 'with no agency name the heading line is "<title> (<type>, YYYY-MM-DD)"',
    run: () => {
      for (const agencies of [[], [{ raw_name: 'X', name: '' }, { raw_name: 'Y' }], undefined, null]) {
        const heading = federalRegisterHeading({ title: 'Sunshine Act Meetings', type: 'Notice', publication_date: '2026-12-01', agencies });
        assert(heading === 'Sunshine Act Meetings (Notice, 2026-12-01)', `agencies ${JSON.stringify(agencies)} gave ${JSON.stringify(heading)}`);
      }
    },
  },
  {
    name: 'HTML entities in titles and abstracts are decoded, and an insert starts with the heading line then a blank line',
    run: async () => {
      const documents = [{
        title: 'Fish &amp; Wildlife &#8220;Plan&#8221;', type: 'Proposed Rule', publication_date: '2026-12-10', agencies: [{ name: 'Fish and Wildlife Service' }],
        abstract: `The Service&#8217;s proposal &mdash; with &lt;150&gt; words: ${words(160, 'a')}`,
      }];
      const { text } = await fetchRandomFederalRegisterText({ fetchImpl: fakeFetch(documents), random: () => 0, today: TODAY });
      const [heading, blank, abstract] = text.split('\n');
      assert(heading === 'Fish & Wildlife “Plan” (Fish and Wildlife Service, Proposed Rule, 2026-12-10)', `the heading is ${JSON.stringify(heading)}`);
      assert(blank === '', 'no blank line after the heading');
      assert(abstract.startsWith('The Service’s proposal — with <150> words: a0 a1'), `the abstract is ${JSON.stringify(abstract.slice(0, 80))}`);
    },
  },
];

async function rejects(promise, what) {
  try {
    await promise;
  } catch {
    return;
  }
  throw new Error(`${what} did not reject`);
}

const rejectTests = [
  {
    name: 'a non-OK response rejects',
    run: async () => {
      await rejects(fetchRandomFederalRegisterText({ fetchImpl: fakeFetch(makeDocuments(5), { status: 500 }), random: () => 0, today: TODAY }), 'a 500');
    },
  },
  {
    name: 'zero results rejects',
    run: async () => {
      await rejects(fetchRandomFederalRegisterText({ fetchImpl: fakeFetch([]), random: () => 0, today: TODAY }), 'zero results');
    },
  },
  {
    name: 'results that all lack an abstract reject',
    run: async () => {
      const documents = makeDocuments(30, { abstractFor: i => [null, '', ' '][i % 3] });
      await rejects(fetchRandomFederalRegisterText({ fetchImpl: fakeFetch(documents), random: () => 0.7, today: TODAY }), 'no abstracts');
    },
  },
];

async function runSuite(heading, tests) {
  console.log(`\n=== ${heading} ===\n`);
  let failed = 0;
  for (const test of tests) {
    try {
      await test.run();
      console.log(`✓ PASS: ${test.name}`);
    } catch (err) {
      console.log(`✗ FAIL: ${test.name}`);
      console.log(`  Error: ${err.message}\n`);
      failed++;
    }
  }
  console.log(`\n=== SUMMARY ===\nPassed: ${tests.length - failed}\nFailed: ${failed}\nTotal: ${tests.length}`);
  return failed === 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const results = [
    await runSuite('FEDERAL REGISTER REQUEST TESTS', requestTests),
    await runSuite('FEDERAL REGISTER DOCUMENT CHOICE TESTS', choiceTests),
    await runSuite('FEDERAL REGISTER HEADING TESTS', headingTests),
    await runSuite('FEDERAL REGISTER REJECTION TESTS', rejectTests),
  ];
  process.exit(results.every(Boolean) ? 0 : 1);
}
