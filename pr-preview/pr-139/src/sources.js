// Everywhere the Random button can insert text from (#118), in the order its
// menu lists them. Each source has an id, the name the button and menu show,
// a fetch function that resolves to `{ text }`, and the status texts shown
// while it loads and when it fails. A new source is one more entry here.

import { fetchRandomWikipediaText } from './wikipedia.js';
import { fetchRandomWikisourceText } from './wikisource.js';
import { fetchRandomFederalRegisterText } from './federalregister.js';

export const SOURCES = [
  {
    id: 'wikipedia',
    name: 'Wikipedia',
    fetchText: fetchRandomWikipediaText,
    loadingText: 'Loading random article…',
    errorText: 'Could not load a Wikipedia article. Try again.',
  },
  {
    id: 'wikisource',
    name: 'Wikisource',
    fetchText: fetchRandomWikisourceText,
    loadingText: 'Loading random text…',
    errorText: 'Could not load a Wikisource text. Try again.',
  },
  {
    id: 'federal-register',
    name: 'Federal Register',
    fetchText: fetchRandomFederalRegisterText,
    loadingText: 'Loading Federal Register…',
    errorText: 'Could not load from the Federal Register. Try again.',
  },
];

/**
 * @param {string} id
 * @returns {object|undefined} The source with that id.
 */
export function findSource(id) {
  return SOURCES.find(source => source.id === id);
}
