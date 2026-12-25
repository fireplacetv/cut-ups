// "Random Federal Register" (#120): abstracts of US government rules and
// notices from the last FEDERAL_REGISTER_DAYS days, from the Federal
// Register's JSON API, which allows browser requests with no key. Abstracts
// only: the full-text URLs (raw_text_url, body_html_url) sent automated
// requests to a bot-block page (checked 2026-12-20). Works of the US federal
// government are public domain (17 U.S.C. § 105).

import { tokenize } from './cutup.js';
import { FEDERAL_REGISTER_MIN_WORDS, FEDERAL_REGISTER_DAYS, FEDERAL_REGISTER_PAGE_SIZE } from './constants.js';
import { cleanInlineText } from './html.js';

const FEDERAL_REGISTER_API = 'https://www.federalregister.gov/api/v1/documents.json';
// Only the fields an insert uses.
const FIELDS = ['title', 'abstract', 'type', 'agencies', 'publication_date'];

const pad = n => String(n).padStart(2, '0');

/**
 * The first publication date asked for: `today` minus `days` days, in local
 * time, as YYYY-MM-DD.
 * @param {Date} today
 * @param {number} [days]
 * @returns {string}
 */
export function federalRegisterStartDate(today, days = FEDERAL_REGISTER_DAYS) {
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - days);
  return `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`;
}

/**
 * A document's heading line: "<title> (<agency>, <type>, YYYY-MM-DD)", where
 * the agency is the first in `agencies` with a name, or
 * "<title> (<type>, YYYY-MM-DD)" if none has one. Entities are decoded.
 * @param {{title: string, type: string, publication_date: string, agencies?: Array<{name?: string}>}} doc
 * @returns {string}
 */
export function federalRegisterHeading(doc) {
  const agency = (Array.isArray(doc.agencies) ? doc.agencies : []).map(a => cleanInlineText(a?.name)).find(Boolean);
  const details = [agency, cleanInlineText(doc.type), cleanInlineText(doc.publication_date)].filter(Boolean);
  return `${cleanInlineText(doc.title)} (${details.join(', ')})`;
}

async function requestPage(fetchImpl, startDate, page) {
  const params = new URLSearchParams();
  FIELDS.forEach(field => params.append('fields[]', field));
  params.set('per_page', String(FEDERAL_REGISTER_PAGE_SIZE));
  params.set('page', String(page));
  params.set('order', 'newest');
  params.set('conditions[publication_date][gte]', startDate);
  const response = await fetchImpl(`${FEDERAL_REGISTER_API}?${params.toString()}`);
  if (!response.ok) {
    throw new Error(`Federal Register API request failed with status ${response.status}`);
  }
  const data = await response.json();
  return { ...data, results: Array.isArray(data?.results) ? data.results : [] };
}

// A shuffled copy (Fisher-Yates), so the input is not changed.
function shuffled(items, random) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * Fetches recent Federal Register documents and returns ready-to-insert
 * text: distinct random documents, each a heading line
 * (federalRegisterHeading), a blank line and its abstract, separated by
 * blank lines, until the text has at least `minWords` words or the results
 * run out. Documents without an abstract are skipped.
 *
 * At most 2 requests: the newest page, which also gives the page count, then
 * a random page, so a document from any day in the window can be chosen. The
 * random page's documents are used first, then the newest page's.
 * @param {object} [options]
 * @param {typeof fetch} [options.fetchImpl] - Injectable fetch for testing.
 * @param {() => number} [options.random] - Injectable RNG for testing.
 * @param {Date} [options.today] - Injectable date for testing.
 * @param {number} [options.minWords]
 * @returns {Promise<{text: string, wordCount: number}>} Rejects on a non-OK
 *   response, no results, or no result with an abstract.
 */
export async function fetchRandomFederalRegisterText({
  fetchImpl = fetch,
  random = Math.random,
  today = new Date(),
  minWords = FEDERAL_REGISTER_MIN_WORDS,
} = {}) {
  const startDate = federalRegisterStartDate(today);
  const newest = await requestPage(fetchImpl, startDate, 1);
  if (!newest.count || newest.results.length === 0) {
    throw new Error(`The Federal Register returned no documents since ${startDate}`);
  }
  const page = 1 + Math.floor(random() * Math.max(1, Number(newest.total_pages) || 1));
  const picked = page === 1 ? newest : await requestPage(fetchImpl, startDate, page);
  const candidates = [...shuffled(picked.results, random), ...(page === 1 ? [] : shuffled(newest.results, random))];

  const blocks = [];
  const used = new Set();
  let wordCount = 0;
  for (const doc of candidates) {
    const abstract = cleanInlineText(doc?.abstract);
    const heading = abstract ? federalRegisterHeading(doc) : '';
    // A document can be on both pages if new ones were published between the requests.
    if (!abstract || used.has(`${heading}\n${abstract}`)) {
      continue;
    }
    used.add(`${heading}\n${abstract}`);
    blocks.push(`${heading}\n\n${abstract}`);
    wordCount = tokenize(blocks.join('\n\n'), 'word').length;
    if (wordCount >= minWords) {
      break;
    }
  }
  if (blocks.length === 0) {
    throw new Error('No Federal Register document in the results had an abstract');
  }
  return { text: blocks.join('\n\n'), wordCount };
}
