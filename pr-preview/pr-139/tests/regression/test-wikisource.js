// Random Wikisource (#119): the HTML cleanup, the heading line, the requests
// and the paragraph selection in src/wikisource.js. No network: every request
// goes to a fake fetchImpl, and the RNG is injected.
import { readFileSync } from 'node:fs';
import {
  wikisourceHtmlToText,
  wikisourceHeading,
  fetchWikisourcePage,
  fetchRandomWikisourceText,
} from '../../src/wikisource.js';
import { WIKISOURCE_MIN_WORDS, WIKISOURCE_MAX_PAGES } from '../../src/constants.js';

const fixture = name => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
// Cut from the live action=parse output for How the Other Half Lives/Chapter XXI.
const PROSE = fixture('wikisource-prose.json');
// A poem in Wikisource's markup, with everything the cleanup removes.
const POEM = fixture('wikisource-poem.json');

const countWords = text => text.split(/\s+/).filter(Boolean).length;
const words = (n, prefix) => Array.from({ length: n }, (_, i) => `${prefix}${i}`).join(' ');
const paragraphsHtml = bodies => `<div class="mw-parser-output"><div class="ws-header ws-noexport">Header</div>${bodies.map(b => `<p>${b}\n</p>`).join('')}</div>`;

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

/**
 * A fake fetch serving random pages in turn: `pages` is a list of
 * { title, html } (or { status } for a non-OK parse response, or
 * { missing: true } for a parse error). Records every URL it is asked for.
 * `randomStatus` makes the random-page request itself fail.
 */
function fakeFetch(pages, { randomStatus = 200 } = {}) {
  let next = 0;
  const byId = new Map();
  const respond = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
  const fetchImpl = async url => {
    fetchImpl.urls.push(url);
    const params = new URL(url).searchParams;
    if (params.get('list') === 'random') {
      if (randomStatus !== 200) {
        return respond(randomStatus, {});
      }
      if (next >= pages.length) {
        return respond(200, { query: { random: [] } });
      }
      const id = 1000 + next;
      byId.set(String(id), pages[next]);
      next++;
      return respond(200, { query: { random: [{ id, ns: 0, title: byId.get(String(id)).title ?? 'Untitled' }] } });
    }
    const page = byId.get(params.get('pageid')) ?? [...byId.values()].find(p => p.title === params.get('page'));
    if (!page || page.missing) {
      return respond(200, { error: { code: 'missingtitle', info: "The page you specified doesn't exist." } });
    }
    if (page.status) {
      return respond(page.status, {});
    }
    return respond(200, { parse: { title: page.title, pageid: 1, text: page.html } });
  };
  fetchImpl.urls = [];
  return fetchImpl;
}

const parseUrls = urls => urls.filter(url => new URL(url).searchParams.get('action') === 'parse');

const cleanupTests = [
  {
    name: 'prose: [edit], the header and navigation, styles and comments are removed; no tags, entities or U+200B remain; paragraphs are separated by one blank line',
    run: () => {
      const text = wikisourceHtmlToText(PROSE.parse.text);
      assert(!text.includes('[edit]') && !/\bedit\b/.test(text), `"[edit]" is still in ${JSON.stringify(text.slice(0, 200))}`);
      assert(!text.includes('<') && !text.includes('>'), `a tag remains in ${JSON.stringify(text.slice(0, 200))}`);
      assert(!/&(#\d+|#x[0-9a-f]+|[a-z]+);/i.test(text), 'an HTML entity remains');
      assert(!text.includes('\u200B'), 'a zero-width space remains');
      for (const header of ['Jacob Riis', 'Chapter XXII', 'Chapter XX\n', '←', '→', 'mw-parser-output', 'NewPP']) {
        assert(!text.includes(header), `header, navigation or report text "${header}" remains`);
      }
      const paragraphs = text.split('\n\n');
      assert(paragraphs.length === 3, `expected the heading and 2 paragraphs, got ${paragraphs.length}: ${JSON.stringify(paragraphs.map(p => p.slice(0, 40)))}`);
      assert(paragraphs[0] === 'Chapter XXI: Pauperism in the Tenements', `the first paragraph is ${JSON.stringify(paragraphs[0])}`);
      assert(paragraphs[1].startsWith('The case referred to furnished an apt illustration') && paragraphs[1].endsWith('misery in the attic.'), `the second paragraph is ${JSON.stringify(paragraphs[1].slice(0, 80))}`);
      assert(paragraphs[2].startsWith('A volume might be written') && paragraphs[2].endsWith('no work, nothing to eat.'), `the third paragraph is ${JSON.stringify(paragraphs[2].slice(0, 80))}`);
      assert(paragraphs.every(p => !p.includes('\n') && p === p.trim() && !/ {2}/.test(p)), 'a prose paragraph has a line break or stray spaces');
    },
  },
  {
    name: 'poem: each verse line stays its own line, stanzas are separated by a blank line, entities are decoded',
    run: () => {
      const text = wikisourceHtmlToText(POEM.parse.text);
      const lines = text.split('\n');
      for (const verse of ['Because I could not stop for Death –', 'He kindly stopped for me –', 'And Immortality.', "Since then – 'tis Centuries – and yet", 'I first surmised the Horses’ Heads', 'Were toward Eternity –']) {
        assert(lines.includes(verse), `the verse line ${JSON.stringify(verse)} is not a line of its own in ${JSON.stringify(text.slice(0, 300))}`);
      }
      const stanzas = text.split('\n\n').filter(p => p.startsWith('Because I could not stop for Death –\n') || p.startsWith('We slowly') || p.startsWith('Since then'));
      assert(stanzas.length === 3 && stanzas.every(s => s.split('\n').length === 4), `the stanzas are ${JSON.stringify(stanzas)}`);
      assert(text.includes('"quoted" text & an ampersand.'), 'entities in the note are not decoded');
    },
  },
  {
    name: 'poem: tables, footnote markers and lists, hidden text, the licence box, the header, [edit] and U+200B are removed',
    run: () => {
      const text = wikisourceHtmlToText(POEM.parse.text);
      for (const gone of ['Contents', 'Page 1', '[1]', 'First published 1890', '↑', 'hidden metadata', 'public domain', 'Public domain', 'Previous', 'Emily Dickinson', '[edit]', 'edit', '\u200B', '<', '>']) {
        assert(!text.includes(gone), `${JSON.stringify(gone)} is still in ${JSON.stringify(text)}`);
      }
      assert(!/&(#\d+|#x[0-9a-f]+|[a-z]+);/i.test(text), `an HTML entity remains in ${JSON.stringify(text)}`);
      // A zero-width space is not a space: removing it joins what it sat between.
      assert(text.includes('A note between the poem and its footnotes with a zerowidth space'), `the zero-width spaces were not removed cleanly: ${JSON.stringify(text)}`);
    },
  },
  {
    name: 'the input HTML string is returned as text without being changed, and empty HTML gives empty text',
    run: () => {
      const html = POEM.parse.text;
      const before = `${html}`;
      wikisourceHtmlToText(html);
      assert(html === before, 'the HTML changed');
      assert(wikisourceHtmlToText('') === '' && wikisourceHtmlToText('<div class="ws-noexport">x</div>') === '', 'empty or header-only HTML did not give empty text');
    },
  },
];

const headingTests = [
  {
    name: 'the heading joins the title\'s "/" parts with " — "',
    run: () => {
      assert(wikisourceHeading('How the Other Half Lives/Chapter XXI') === 'How the Other Half Lives — Chapter XXI', `got ${JSON.stringify(wikisourceHeading('How the Other Half Lives/Chapter XXI'))}`);
      assert(wikisourceHeading('Sword Blades and Poppy Seed/Miscast I') === 'Sword Blades and Poppy Seed — Miscast I', 'the poem title is wrong');
      assert(wikisourceHeading('A/B/C') === 'A — B — C', `got ${JSON.stringify(wikisourceHeading('A/B/C'))}`);
      assert(wikisourceHeading('The Raven') === 'The Raven', 'a title with no "/" changed');
    },
  },
  {
    name: 'the inserted text is the heading line, a blank line, then the body',
    run: async () => {
      const fetchImpl = fakeFetch([{ title: PROSE.parse.title, html: PROSE.parse.text }]);
      const { text } = await fetchRandomWikisourceText({ fetchImpl, random: () => 0 });
      const [heading, blank, ...body] = text.split('\n');
      assert(heading === 'How the Other Half Lives — Chapter XXI' && blank === '', `the insert starts ${JSON.stringify(text.slice(0, 80))}`);
      assert(body.length > 0 && body[0].length > 0, 'the body is empty');
    },
  },
];

const requestTests = [
  {
    name: 'every request goes to en.wikisource.org with origin=*; the text comes from action=parse with prop=text, never prop=extracts',
    run: async () => {
      const fetchImpl = fakeFetch([{ title: PROSE.parse.title, html: PROSE.parse.text }]);
      await fetchRandomWikisourceText({ fetchImpl, random: () => 0 });
      assert(fetchImpl.urls.length === 2, `expected 2 requests for one page, got ${fetchImpl.urls.length}`);
      for (const url of fetchImpl.urls) {
        const parsed = new URL(url);
        assert(parsed.origin === 'https://en.wikisource.org' && parsed.pathname === '/w/api.php', `a request went to ${url}`);
        assert(parsed.searchParams.get('origin') === '*', `${url} has no origin=*`);
        assert(!url.includes('extracts'), `${url} uses extracts`);
      }
      const [random] = fetchImpl.urls.map(url => new URL(url).searchParams);
      assert(random.get('list') === 'random' && random.get('rnnamespace') === '0', `the first request does not ask for a random main-namespace page: ${fetchImpl.urls[0]}`);
      const parses = parseUrls(fetchImpl.urls);
      assert(parses.length === 1 && new URL(parses[0]).searchParams.get('prop') === 'text', `the text request is ${parses.join(', ')}`);
    },
  },
  {
    name: `short pages: at most ${WIKISOURCE_MAX_PAGES} pages are tried, with at most 2 requests each, and the longest is used`,
    run: async () => {
      assert(WIKISOURCE_MAX_PAGES === 3 && WIKISOURCE_MIN_WORDS === 150, `#119 asks for 3 pages and 150 words, constants.js has ${WIKISOURCE_MAX_PAGES} and ${WIKISOURCE_MIN_WORDS}`);
      const pages = [
        { title: 'Short/A', html: paragraphsHtml([words(30, 'a')]) },
        { title: 'Short/B', html: paragraphsHtml([words(50, 'b'), words(40, 'bb')]) },
        { title: 'Short/C', html: paragraphsHtml([words(20, 'c')]) },
        { title: 'Unused', html: paragraphsHtml([words(300, 'u')]) },
      ];
      const fetchImpl = fakeFetch(pages);
      const result = await fetchRandomWikisourceText({ fetchImpl, random: () => 0 });
      assert(fetchImpl.urls.length <= 2 * WIKISOURCE_MAX_PAGES, `${fetchImpl.urls.length} requests for ${WIKISOURCE_MAX_PAGES} pages`);
      assert(parseUrls(fetchImpl.urls).length === WIKISOURCE_MAX_PAGES, `${parseUrls(fetchImpl.urls).length} pages were fetched, not ${WIKISOURCE_MAX_PAGES}`);
      assert(result.text === `Short — B\n\n${words(50, 'b')}\n\n${words(40, 'bb')}`, `expected all of the longest page, got ${JSON.stringify(result.text.slice(0, 120))}`);
    },
  },
  {
    name: 'a short page then a long one: the long one is used and no third page is fetched',
    run: async () => {
      const long = words(WIKISOURCE_MIN_WORDS + 10, 'l');
      const fetchImpl = fakeFetch([
        { title: 'Stub', html: paragraphsHtml([words(20, 's')]) },
        { title: 'Long', html: paragraphsHtml([long]) },
        { title: 'Unused', html: paragraphsHtml([words(300, 'u')]) },
      ]);
      const result = await fetchRandomWikisourceText({ fetchImpl, random: () => 0 });
      assert(result.text === `Long\n\n${long}`, `got ${JSON.stringify(result.text.slice(0, 80))}`);
      assert(fetchImpl.urls.length === 4, `expected 4 requests for 2 pages, got ${fetchImpl.urls.length}`);
    },
  },
];

const selectionTests = [
  {
    name: `the body is consecutive paragraphs from a random start with at least ${WIKISOURCE_MIN_WORDS} words`,
    run: async () => {
      const bodies = [words(45, 'p'), words(70, 'q'), words(25, 'r'), words(90, 's'), words(20, 't'), words(60, 'v')];
      for (const r of [0, 0.2, 0.4, 0.6, 0.8, 0.99]) {
        const fetchImpl = fakeFetch([{ title: 'Work/Part', html: paragraphsHtml(bodies) }]);
        const { text } = await fetchRandomWikisourceText({ fetchImpl, random: () => r });
        const [heading, ...paragraphs] = text.split('\n\n');
        assert(heading === 'Work — Part', `random=${r}: the heading is ${JSON.stringify(heading)}`);
        const start = bodies.indexOf(paragraphs[0]);
        assert(start >= 0 && JSON.stringify(paragraphs) === JSON.stringify(bodies.slice(start, start + paragraphs.length)), `random=${r}: the body is not consecutive whole paragraphs`);
        assert(countWords(paragraphs.join(' ')) >= WIKISOURCE_MIN_WORDS, `random=${r}: the body has ${countWords(paragraphs.join(' '))} words`);
      }
    },
  },
  {
    name: 'a start past the middle moves on from there, not from the first paragraph',
    run: async () => {
      const bodies = [words(160, 'a'), words(160, 'b'), words(160, 'c')];
      const fetchImpl = fakeFetch([{ title: 'Work', html: paragraphsHtml(bodies) }]);
      const { text } = await fetchRandomWikisourceText({ fetchImpl, random: () => 0.5 });
      assert(text === `Work\n\n${bodies[1]}`, `random=0.5 gave ${JSON.stringify(text.slice(0, 40))}, not the middle paragraph alone`);
    },
  },
  {
    name: 'the real prose page gives consecutive real paragraphs with at least the minimum',
    run: async () => {
      const paragraphs = wikisourceHtmlToText(PROSE.parse.text).split('\n\n');
      const fetchImpl = fakeFetch([{ title: PROSE.parse.title, html: PROSE.parse.text }]);
      const { text } = await fetchRandomWikisourceText({ fetchImpl, random: () => 0 });
      const body = text.split('\n\n').slice(1);
      assert(JSON.stringify(body) === JSON.stringify(paragraphs.slice(0, body.length)), 'the body is not the page\'s first paragraphs in order');
      assert(countWords(body.join(' ')) >= WIKISOURCE_MIN_WORDS, `the body has ${countWords(body.join(' '))} words`);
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
    name: 'a non-OK response rejects, for the random page and for its text',
    run: async () => {
      await rejects(fetchWikisourcePage({ fetchImpl: fakeFetch([{ title: 'A', html: paragraphsHtml([words(200, 'a')]) }], { randomStatus: 503 }) }), 'a 503 for the random page');
      await rejects(fetchWikisourcePage({ fetchImpl: fakeFetch([{ title: 'A', status: 500 }]) }), 'a 500 for the page text');
      await rejects(fetchRandomWikisourceText({ fetchImpl: fakeFetch([{ title: 'A', status: 500 }, { title: 'B', status: 500 }, { title: 'C', status: 500 }]), random: () => 0 }), 'three 500s');
    },
  },
  {
    name: 'a missing page rejects: no random page, or a parse error',
    run: async () => {
      await rejects(fetchWikisourcePage({ fetchImpl: fakeFetch([]) }), 'an empty random list');
      await rejects(fetchWikisourcePage({ fetchImpl: fakeFetch([{ title: 'Gone', missing: true }]) }), 'a missingtitle error');
      await rejects(fetchRandomWikisourceText({ fetchImpl: fakeFetch([{ title: 'Gone', missing: true }, { title: 'Gone', missing: true }, { title: 'Gone', missing: true }]), random: () => 0 }), 'three missing pages');
    },
  },
  {
    name: 'an empty body rejects: a page with nothing left after the cleanup',
    run: async () => {
      const empty = { title: 'Empty', html: '<div class="mw-parser-output"><div class="ws-noexport">Header only</div><table><tr><td>x</td></tr></table></div>' };
      await rejects(fetchWikisourcePage({ fetchImpl: fakeFetch([empty]) }), 'a header-only page');
      await rejects(fetchRandomWikisourceText({ fetchImpl: fakeFetch([empty, empty, empty]), random: () => 0 }), 'three header-only pages');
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
    await runSuite('WIKISOURCE HTML CLEANUP TESTS', cleanupTests),
    await runSuite('WIKISOURCE HEADING TESTS', headingTests),
    await runSuite('WIKISOURCE REQUEST TESTS', requestTests),
    await runSuite('WIKISOURCE SELECTION TESTS', selectionTests),
    await runSuite('WIKISOURCE REJECTION TESTS', rejectTests),
  ];
  process.exit(results.every(Boolean) ? 0 : 1);
}
