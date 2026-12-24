// "Random Wikisource" (#119): a random page of public-domain literature from
// Wikisource's MediaWiki API, called from the browser with `origin=*`, so no
// backend or key is needed. Its text comes from `action=parse` HTML, cleaned
// to plain text here: `prop=extracts`, which Random Wikipedia uses, returns
// empty text on Wikisource (checked 2026-12-20).

import { tokenize } from './cutup.js';
import { WIKISOURCE_MIN_WORDS, WIKISOURCE_MAX_PAGES } from './constants.js';
import { decodeHtmlEntities } from './html.js';
import { selectSectionsForMinimum } from './wikipedia.js';

const WIKISOURCE_API_BASE = 'https://en.wikisource.org/w/api.php';

// Elements that never hold the work's text: styles and scripts, tables
// (contents, licence boxes), and figures.
const DROPPED_TAGS = new Set(['style', 'script', 'noscript', 'table', 'figure', 'math']);
// Classes that mark what isn't the work's text: the header and navigation
// (ws-noexport, noprint), [edit] links, footnote markers and lists, licence
// boxes, page numbers and image frames.
const DROPPED_CLASSES = new Set([
  'ws-noexport', 'noprint', 'ws-header', 'wst-header', 'mw-editsection',
  'reference', 'references', 'reflist', 'mw-references-wrap', 'mw-cite-backlink',
  'licenseContainer', 'licenseBanner', 'pagenum', 'ws-pagenum', 'mw-empty-elt', 'thumb', 'gallery',
]);
// Tags that start or end a paragraph. <br> ends only a line (poems).
const BLOCK_TAGS = new Set([
  'p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'ul', 'ol', 'dl', 'dd', 'dt',
  'blockquote', 'pre', 'center', 'section', 'hr', 'tr',
]);
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
// A comment, or a tag with its name and attributes (quoted values may hold ">").
const TOKEN_PATTERN = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
// Placeholders for line and paragraph breaks while the white space of the
// HTML source, which means nothing, is collapsed.
const LINE_BREAK = '\u0001';
const PARAGRAPH_BREAK = '\u0002';

function isDropped(name, attributes) {
  if (DROPPED_TAGS.has(name)) {
    return true;
  }
  const classes = /\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attributes);
  if (classes && (classes[1] ?? classes[2]).split(/\s+/).some(c => DROPPED_CLASSES.has(c))) {
    return true;
  }
  return /\bstyle\s*=\s*["'][^"']*display\s*:\s*none/i.test(attributes);
}

/**
 * Turns Wikisource `action=parse` HTML into plain text: paragraphs separated
 * by one blank line, and lines broken with <br> (poems) kept as lines. The
 * header, navigation and licence boxes, [edit] links, tables, footnote
 * markers and lists, hidden elements and zero-width spaces are removed,
 * entities are decoded and no tags remain. MediaWiki's output is
 * well-formed, so each removed element ends where its tags balance.
 * @param {string} html
 * @returns {string} The text, or '' if nothing is left.
 */
export function wikisourceHtmlToText(html) {
  const parts = [];
  let skipDepth = 0;
  let cursor = 0;
  TOKEN_PATTERN.lastIndex = 0;
  let match;
  while ((match = TOKEN_PATTERN.exec(html)) !== null) {
    if (skipDepth === 0) {
      parts.push(html.slice(cursor, match.index));
    }
    cursor = TOKEN_PATTERN.lastIndex;
    const [token, closing, rawName, attributes = ''] = match;
    if (!rawName) {
      continue; // a comment
    }
    const name = rawName.toLowerCase();
    const opensElement = !closing && !VOID_TAGS.has(name) && !token.endsWith('/>');
    if (skipDepth > 0) {
      if (opensElement) {
        skipDepth++;
      } else if (closing && !VOID_TAGS.has(name)) {
        skipDepth--;
      }
      continue;
    }
    if (!closing && isDropped(name, attributes)) {
      skipDepth = opensElement ? 1 : 0;
      continue;
    }
    if (name === 'br') {
      parts.push(LINE_BREAK);
    } else if (BLOCK_TAGS.has(name)) {
      parts.push(PARAGRAPH_BREAK);
    }
  }
  if (skipDepth === 0) {
    parts.push(html.slice(cursor));
  }

  const text = decodeHtmlEntities(parts.join('').replace(/[ \t\n\r\f]+/g, ' ')).replace(/[\u200B\uFEFF\u00AD]/g, '');
  return text
    .split(PARAGRAPH_BREAK)
    .map(paragraph => paragraph
      .split(LINE_BREAK)
      .map(line => line.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .join('\n'))
    .filter(Boolean)
    .join('\n\n');
}

/**
 * The heading line for a page: its title with the `/` between a work and
 * its parts shown as ` — `, e.g. "How the Other Half Lives — Chapter XXI".
 * @param {string} title
 * @returns {string}
 */
export function wikisourceHeading(title) {
  return title.split('/').map(part => part.trim()).filter(Boolean).join(' — ');
}

async function requestJson(fetchImpl, params) {
  const query = new URLSearchParams({ format: 'json', formatversion: '2', origin: '*', ...params });
  const response = await fetchImpl(`${WIKISOURCE_API_BASE}?${query.toString()}`);
  if (!response.ok) {
    throw new Error(`Wikisource API request failed with status ${response.status}`);
  }
  return response.json();
}

/**
 * Fetches one random main-namespace Wikisource page and its plain text, in
 * two requests: a random page (`list=random`), then its HTML (`action=parse`,
 * `prop=text`).
 * @param {object} [options]
 * @param {typeof fetch} [options.fetchImpl] - Injectable fetch for testing.
 * @returns {Promise<{title: string, text: string}>} Rejects on a non-OK
 *   response, a missing page, or a page with no text after cleanup.
 */
export async function fetchWikisourcePage({ fetchImpl = fetch } = {}) {
  const random = await requestJson(fetchImpl, {
    action: 'query', list: 'random', rnnamespace: '0', rnlimit: '1', rnfilterredir: 'nonredirects',
  });
  const picked = random?.query?.random?.[0];
  if (!picked) {
    throw new Error('Wikisource returned no random page');
  }
  const data = await requestJson(fetchImpl, {
    action: 'parse', pageid: String(picked.id), prop: 'text', disableeditsection: '1', disablelimitreport: '1',
  });
  if (data?.error || typeof data?.parse?.text !== 'string') {
    throw new Error(`Wikisource could not return "${picked.title}": ${data?.error?.code ?? 'no text'}`);
  }
  const text = wikisourceHtmlToText(data.parse.text);
  if (!text) {
    throw new Error(`"${picked.title}" has no text after cleanup`);
  }
  return { title: data.parse.title ?? picked.title, text };
}

const countWords = paragraph => tokenize(paragraph.body, 'word').length;

/**
 * Fetches a random Wikisource page and returns ready-to-insert text: the
 * heading line (wikisourceHeading), a blank line, then consecutive
 * paragraphs from a random start until there are at least `minWords` words,
 * or the whole page if it is shorter (see selectSectionsForMinimum). A page
 * under `minWords` means another is tried, up to `maxPages`; if none reaches
 * it, the longest is returned, as Random Wikipedia does.
 * @param {object} [options]
 * @param {typeof fetch} [options.fetchImpl] - Injectable fetch for testing.
 * @param {() => number} [options.random] - Injectable RNG for testing.
 * @param {number} [options.maxPages]
 * @param {number} [options.minWords]
 * @returns {Promise<{title: string, text: string, wordCount: number}>}
 */
export async function fetchRandomWikisourceText({
  fetchImpl = fetch,
  random = Math.random,
  maxPages = WIKISOURCE_MAX_PAGES,
  minWords = WIKISOURCE_MIN_WORDS,
} = {}) {
  let lastError;
  let longest = null;
  for (let attempt = 0; attempt < maxPages; attempt++) {
    try {
      const { title, text } = await fetchWikisourcePage({ fetchImpl });
      const paragraphs = text.split('\n\n').map(body => ({ body }));
      const selected = selectSectionsForMinimum(paragraphs, minWords, random);
      const wordCount = selected.reduce((total, paragraph) => total + countWords(paragraph), 0);
      if (longest && wordCount <= longest.wordCount) {
        continue;
      }
      const body = selected.map(paragraph => paragraph.body).join('\n\n');
      longest = { title, text: `${wikisourceHeading(title)}\n\n${body}`, wordCount };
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
  throw lastError || new Error('Could not fetch a random Wikisource page');
}
