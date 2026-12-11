// Client-side integration with Wikipedia's MediaWiki API for the "Random
// Wikipedia Article" insert feature. Everything here runs in the browser —
// the API supports anonymous cross-origin requests via the `origin=*`
// query param, so no backend or API key is needed.

import { tokenize } from './cutup.js';
import { WIKIPEDIA_MIN_WORDS, WIKIPEDIA_MAX_ARTICLES, WIKIPEDIA_MIN_SECTION_CHARS } from './constants.js';

const WIKIPEDIA_API_BASE = 'https://en.wikipedia.org/w/api.php';

// Section headings that are typically citation/link lists rather than
// prose, and make poor cut-up source material.
const BOILERPLATE_HEADINGS = new Set([
  'see also',
  'references',
  'external links',
  'further reading',
  'notes',
  'bibliography',
  'sources',
  'citations',
]);

// Wikipedia's plain-text extracts (explaintext + exsectionformat=wiki) mark
// headings inline as `== Heading ==`, `=== Subheading ===`, etc. (`=` is
// reserved for the page title, so the lowest heading level is `==`).
const HEADING_PATTERN = /^(={2,6})\s*(.+?)\s*\1\s*$/gm;

/**
 * Splits a Wikipedia plain-text extract into sections on its `==` headings.
 * The first section (before any heading) has `heading: null` and represents
 * the article's lead/intro. Each other section's `body` is just the text
 * under that heading, not including any nested subsections.
 * @param {string} extractText - Plain text from the `extracts` API prop.
 * @returns {Array<{heading: string|null, level: number, body: string}>}
 */
export function parseWikipediaSections(extractText) {
  const sections = [];
  let heading = null;
  let level = 0;
  let cursor = 0;

  HEADING_PATTERN.lastIndex = 0;
  let match;
  while ((match = HEADING_PATTERN.exec(extractText)) !== null) {
    const body = extractText.slice(cursor, match.index).trim();
    sections.push({ heading, level, body });
    level = match[1].length - 1;
    heading = match[2];
    cursor = HEADING_PATTERN.lastIndex;
  }
  sections.push({ heading, level, body: extractText.slice(cursor).trim() });

  return sections;
}

/**
 * Filters out sections with no usable prose: empty bodies, boilerplate
 * headings (References, See also, ...), and very short scraps.
 * @param {Array<{heading: string|null, level: number, body: string}>} sections
 * @returns {Array<{heading: string|null, level: number, body: string}>}
 */
export function filterUsableSections(sections) {
  return sections.filter(section => {
    if (section.body.length < WIKIPEDIA_MIN_SECTION_CHARS) {
      return false;
    }
    if (section.heading && BOILERPLATE_HEADINGS.has(section.heading.toLowerCase())) {
      return false;
    }
    return true;
  });
}

/**
 * Picks one section at random.
 * @param {Array<object>} sections
 * @param {() => number} [random] - Injectable RNG for testing, defaults to Math.random.
 * @returns {object|null} A random section, or null if the list is empty.
 */
export function pickRandomSection(sections, random = Math.random) {
  if (sections.length === 0) {
    return null;
  }
  return sections[Math.floor(random() * sections.length)];
}

function countWords(section) {
  return tokenize(section.body, 'word').length;
}

/**
 * Picks a random starting section and grows a contiguous run of whole
 * sections around it until the run has at least `minWords` words: first the
 * sections after the start, in order, then (if the article ends first) the
 * sections before it. Returns the run in article order; if the whole article
 * is shorter than `minWords`, returns every section.
 * @param {Array<{heading: string|null, level: number, body: string}>} sections
 * @param {number} minWords
 * @param {() => number} [random] - Injectable RNG for testing, defaults to Math.random.
 * @returns {Array<object>} Selected sections (empty if `sections` is empty).
 */
export function selectSectionsForMinimum(sections, minWords, random = Math.random) {
  if (sections.length === 0) {
    return [];
  }
  let start = Math.floor(random() * sections.length);
  let end = start + 1;
  let words = countWords(sections[start]);
  while (words < minWords && end < sections.length) {
    words += countWords(sections[end]);
    end++;
  }
  while (words < minWords && start > 0) {
    start--;
    words += countWords(sections[start]);
  }
  return sections.slice(start, end);
}

/**
 * Fetches a random Wikipedia article (main namespace only) and its plain
 * text, split into sections. Uses a single MediaWiki API request
 * (`generator=random` + `prop=extracts`).
 * @param {object} [options]
 * @param {typeof fetch} [options.fetchImpl] - Injectable fetch for testing.
 * @returns {Promise<{title: string, pageUrl: string, sections: Array<object>}>}
 */
export async function fetchRandomWikipediaArticle({ fetchImpl = fetch } = {}) {
  const params = new URLSearchParams({
    action: 'query',
    format: 'json',
    origin: '*',
    generator: 'random',
    grnnamespace: '0',
    grnlimit: '1',
    prop: 'extracts',
    explaintext: '1',
    exsectionformat: 'wiki',
  });

  const response = await fetchImpl(`${WIKIPEDIA_API_BASE}?${params.toString()}`);
  if (!response.ok) {
    throw new Error(`Wikipedia API request failed with status ${response.status}`);
  }

  const data = await response.json();
  const pages = data && data.query && data.query.pages;
  const page = pages && Object.values(pages)[0];
  if (!page || typeof page.extract !== 'string' || !page.extract.trim()) {
    throw new Error('Wikipedia API returned no article text');
  }

  const sections = filterUsableSections(parseWikipediaSections(page.extract));
  return {
    title: page.title,
    pageUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(page.title.replace(/ /g, '_'))}`,
    sections,
  };
}

/**
 * Fetches a random Wikipedia article and returns ready-to-insert text: a
 * heading line naming the article (and the first section, if not the lead)
 * followed by a blank line and the prose of whole, consecutive sections from
 * that one article, with at least `minWords` words (see
 * selectSectionsForMinimum). If an article is too short (or has no usable
 * sections, e.g. disambiguation pages), another article is tried, up to
 * `maxAttempts` articles; if none reaches the minimum, the longest is
 * returned rather than throwing. Sections from different articles are never mixed.
 * @param {object} [options]
 * @param {typeof fetch} [options.fetchImpl] - Injectable fetch for testing.
 * @param {() => number} [options.random] - Injectable RNG for testing.
 * @param {number} [options.maxAttempts]
 * @param {number} [options.minWords]
 * @returns {Promise<{title: string, pageUrl: string, heading: string|null, text: string, wordCount: number}>}
 */
export async function fetchRandomWikipediaText({
  fetchImpl = fetch,
  random = Math.random,
  maxAttempts = WIKIPEDIA_MAX_ARTICLES,
  minWords = WIKIPEDIA_MIN_WORDS,
} = {}) {
  let lastError;
  let longest = null;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const { title, pageUrl, sections } = await fetchRandomWikipediaArticle({ fetchImpl });
      const selected = selectSectionsForMinimum(sections, minWords, random);
      if (selected.length === 0) {
        lastError = new Error(`"${title}" had no usable text; trying another article`);
        continue;
      }
      const wordCount = selected.reduce((total, section) => total + countWords(section), 0);
      if (longest && wordCount <= longest.wordCount) {
        continue;
      }
      const { heading } = selected[0];
      const label = heading ? `${title} — ${heading}` : title;
      const body = selected.map(section => section.body).join('\n\n');
      longest = { title, pageUrl, heading, text: `${label}\n\n${body}`, wordCount };
      if (wordCount >= minWords) {
        return longest;
      }
    } catch (error) {
      lastError = error;
    }
  }
  if (longest) {
    return longest;
  }
  throw lastError || new Error('Could not fetch a random Wikipedia article');
}

/**
 * Appends newly fetched source text after the existing input, separated by
 * one blank line, so several sources can be built up and cut together.
 * Trailing whitespace on the existing text is trimmed before the separator;
 * if the existing text is empty or whitespace-only, the added text stands alone.
 * @param {string} existing - Current textarea contents.
 * @param {string} added - Text to append.
 * @returns {string}
 */
export function appendSourceText(existing, added) {
  const kept = existing.trimEnd();
  return kept ? `${kept}\n\n${added}` : added;
}
