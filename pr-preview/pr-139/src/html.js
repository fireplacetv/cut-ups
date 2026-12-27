// Text from HTML for the Random sources (#119, #120). Pure string work, so it
// runs the same in the browser and in the Node tests, which have no DOM.

// The named entities MediaWiki and the Federal Register put in their text.
// Others are rare there; an unknown one is left as it is.
const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ndash: '–', mdash: '—', hellip: '…', minus: '−',
  lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„',
  laquo: '«', raquo: '»', lsaquo: '‹', rsaquo: '›',
  larr: '←', rarr: '→', uarr: '↑', darr: '↓',
  middot: '·', bull: '•', dagger: '†', Dagger: '‡', prime: '′', Prime: '″',
  sect: '§', para: '¶', copy: '©', reg: '®', trade: '™', deg: '°',
  times: '×', divide: '÷', frac14: '¼', frac12: '½', frac34: '¾',
  ensp: ' ', emsp: ' ', thinsp: ' ', shy: '\u00AD', zwj: '\u200D', zwnj: '\u200C',
  aacute: 'á', agrave: 'à', acirc: 'â', auml: 'ä', atilde: 'ã', aring: 'å', aelig: 'æ',
  ccedil: 'ç', eacute: 'é', egrave: 'è', ecirc: 'ê', euml: 'ë',
  iacute: 'í', igrave: 'ì', icirc: 'î', iuml: 'ï', ntilde: 'ñ',
  oacute: 'ó', ograve: 'ò', ocirc: 'ô', ouml: 'ö', otilde: 'õ', oslash: 'ø', oelig: 'œ',
  uacute: 'ú', ugrave: 'ù', ucirc: 'û', uuml: 'ü', yacute: 'ý', yuml: 'ÿ', szlig: 'ß',
  Aacute: 'Á', Agrave: 'À', Acirc: 'Â', Auml: 'Ä', Eacute: 'É', Egrave: 'È', Ouml: 'Ö', Uuml: 'Ü', Ccedil: 'Ç', Ntilde: 'Ñ',
};

/**
 * Decodes HTML character references: named ones in NAMED_ENTITIES, and
 * decimal and hex numeric ones. A no-break space becomes a plain space, so
 * the text wraps and cuts like any other.
 * @param {string} text
 * @returns {string}
 */
export function decodeHtmlEntities(text) {
  return text
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/gi, (match, ref) => {
      if (ref[0] === '#') {
        const code = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
        return code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : match;
      }
      return NAMED_ENTITIES[ref] ?? match;
    })
    .replace(/\u00A0/g, ' ');
}

/**
 * Decoded text on one line: entities decoded, runs of white space (line
 * breaks included) made one space, and the ends trimmed. null and undefined
 * give ''.
 * @param {string|null|undefined} text
 * @returns {string}
 */
export function cleanInlineText(text) {
  return decodeHtmlEntities(String(text ?? '')).replace(/\s+/g, ' ').trim();
}
