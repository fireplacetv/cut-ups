// Helpers shared by the Random sources (Wikipedia, Wikisource, Federal
// Register) and the UI that inserts their text (#134).

import { tokenize } from './cutup.js';

/**
 * @param {string} text
 * @returns {number} The number of words in text, as Word Scramble counts them.
 */
export function countWords(text) {
  return tokenize(text, 'word').length;
}

/**
 * Picks a random starting section and grows a contiguous run of whole
 * sections around it until the run has at least `minWords` words: first the
 * sections after the start, in order, then (if the text ends first) the
 * sections before it. Returns the run in its original order; if every
 * section together is shorter than `minWords`, returns every section.
 * @param {Array<{body: string}>} sections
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
  let words = countWords(sections[start].body);
  while (words < minWords && end < sections.length) {
    words += countWords(sections[end].body);
    end++;
  }
  while (words < minWords && start > 0) {
    start--;
    words += countWords(sections[start].body);
  }
  return sections.slice(start, end);
}

/**
 * Runs `attempt` up to `maxAttempts` times and keeps the candidate with the
 * most words: it returns as soon as one has at least `minWords`, and
 * otherwise returns the longest once the attempts run out. An attempt that
 * throws counts as a try; if every attempt throws, the last error is thrown
 * (or `failureMessage`, if there were no attempts).
 * @template {{wordCount: number}} T
 * @param {object} options
 * @param {() => Promise<T>} options.attempt - Fetches and builds one candidate.
 * @param {number} options.maxAttempts
 * @param {number} options.minWords
 * @param {string} options.failureMessage
 * @returns {Promise<T>}
 */
export async function fetchLongestAttempt({ attempt, maxAttempts, minWords, failureMessage }) {
  let lastError;
  let longest = null;
  for (let i = 0; i < maxAttempts; i++) {
    try {
      const candidate = await attempt();
      if (longest && candidate.wordCount <= longest.wordCount) {
        continue;
      }
      longest = candidate;
      if (candidate.wordCount >= minWords) {
        return longest;
      }
    } catch (error) {
      lastError = error;
    }
  }
  if (longest) {
    return longest;
  }
  throw lastError || new Error(failureMessage);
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
