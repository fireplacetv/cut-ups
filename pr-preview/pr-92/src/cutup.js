import {
  DEFAULT_LINE_WIDTH,
  METHOD_TO_UNIT,
  MIN_LINE_WIDTH,
  MIN_WRAP_WIDTH,
  SENTENCE_ABBREVIATIONS,
} from './constants.js';

const ABBREVIATIONS = new Set(SENTENCE_ABBREVIATIONS.map(word => word.toLowerCase()));

// Shows a bad argument in an error message; quotes strings so '80' and 80
// read differently.
function describeArgument(value) {
  return typeof value === 'string' ? JSON.stringify(value) : String(value);
}

/**
 * Whether the character at index i ends a sentence: a terminator (. ! ?)
 * followed by whitespace or end-of-string, unless the word it ends is in
 * SENTENCE_ABBREVIATIONS ("Dr.") or the next non-space character is a
 * lowercase letter ("Wait... then go.").
 * @param {string} text
 * @param {number} i
 * @returns {boolean}
 */
function endsSentenceAt(text, i) {
  if (!'.!?'.includes(text[i])) return false;

  let next = i + 1;
  if (next < text.length && !/\s/.test(text[next])) return false;
  while (next < text.length && /\s/.test(text[next])) next++;
  if (next < text.length && /\p{Ll}/u.test(text[next])) return false;

  let wordStart = i;
  while (wordStart > 0 && !/\s/.test(text[wordStart - 1])) wordStart--;
  return !ABBREVIATIONS.has(text.slice(wordStart, i + 1).toLowerCase());
}

/**
 * Splits text into an array of chunks for a given unit.
 * @param {string} text - Source text.
 * @param {'word'|'line'|'sentence'} unit - Granularity to split on.
 * @returns {string[]} Chunks in original order; empty array for empty/blank input.
 * @throws {Error} If unit is not 'word', 'line' or 'sentence' (for non-blank text).
 */
function tokenize(text, unit) {
  if (!text || !text.trim()) {
    return [];
  }

  switch (unit) {
    case 'word':
      return text.split(/\s+/).filter(w => w.length > 0);

    case 'line':
      return text.split('\n');

    case 'sentence': {
      // Walk character by character and end a sentence wherever
      // endsSentenceAt() says so: at a terminator (. ! ?) followed by
      // whitespace or end-of-string, except after an abbreviation from
      // SENTENCE_ABBREVIATIONS ("Dr. Smith") or before a lowercase letter
      // ("Wait... then go."). A period inside a token ("3.5") is not followed
      // by whitespace, so it never ends a sentence.
      const sentences = [];
      let current = '';
      for (let i = 0; i < text.length; i++) {
        current += text[i];
        if (endsSentenceAt(text, i)) {
          sentences.push(current.trim());
          current = '';
        }
      }
      if (current.trim()) {
        sentences.push(current.trim());
      }
      // Wrapped text has line breaks inside its sentences; collapsing every
      // whitespace run keeps them from scattering once sentences are shuffled.
      return sentences.filter(s => s.length > 0).map(s => s.replace(/\s+/g, ' '));
    }

    default:
      throw new Error(`tokenize(): unit must be 'word', 'line' or 'sentence', got ${describeArgument(unit)}`);
  }
}

/**
 * Returns a new array containing the same chunks in random order
 * (Fisher-Yates shuffle). Does not mutate the input array.
 * @param {Array} chunks
 * @returns {Array} Shuffled copy of chunks.
 */
function shuffle(chunks) {
  const arr = [...chunks];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Pre-processes text for quadrantCut2D() so its column cut (at
 * Math.floor(lineWidth / 2)) never lands in the middle of a word, and so
 * the fragments it produces never get glued together with no separator
 * once quadrantCut2D() shuffles and reassembles them.
 *
 * Wraps to one less than half of lineWidth first — since smartWrap() never
 * breaks a word, every resulting half-line already ends on a word boundary,
 * and the reserved column guarantees a half-line that fits in one column
 * (see below) is short enough that padding it out always adds at least one
 * real space. Half-lines are then paired up two at a time: the left half of
 * each pair is padded with spaces out to exactly halfWidth, the right half
 * is appended directly after it, and a single guaranteed space is appended
 * after that. Appending (rather than slicing to width) is what keeps the
 * right half intact — quadrantCut2D()'s slice at midCol only ever cuts
 * *before* it, at column halfWidth, never through it, no matter how long
 * it is.
 *
 * The two guaranteed spaces (one after the left half, one at the very end
 * of the line) are what make the result safe to shuffle. quadrantCut2D()
 * slices each composed line into a left fragment (chars before halfWidth)
 * and a right fragment (chars from halfWidth on, including the trailing
 * space we appended), shuffles the four resulting quadrants as whole
 * groups, and reassembles rows by directly concatenating whichever
 * fragment lands in each position - so any left fragment can end up next
 * to any right fragment from a *different* original row. Without a
 * guaranteed trailing space on *both* fragment types, a right fragment at
 * least halfWidth characters long (e.g. one holding an overlong word) would
 * have nothing added by quadrantCut2D()'s own padEnd(midCol) if it landed
 * in the first position of a reassembled row, and would glue directly onto
 * whatever followed it (e.g. "epsilon" + "zeta" -> "epsilonzeta"). Because
 * every composed line here always ends in a real space, every right
 * fragment does too, so that can't happen; the left half's own guaranteed
 * space (from the reserved column) covers the equivalent case for left
 * fragments the same way.
 *
 * A half-line that is itself one word too long to fit in halfWidth can't be
 * used as the *left* half of a pair — its own length would already carry
 * past column halfWidth, so the cut would land inside it instead of before
 * it. Such a half-line is used as a lone *right* half instead, paired with
 * a blank left column, so it starts exactly at column halfWidth and — like
 * any right half — is never cut into. The half-line that would have paired
 * with it is carried over to pair with the next one instead, so nothing is
 * dropped.
 *
 * @param {string} text - Source text.
 * @param {number} lineWidth - Target full width that will be passed to quadrantCut2D.
 * @returns {string[]} Composed full-width lines, ready for quadrantCut2D().
 */
function prepareQuadrantLines(text, lineWidth) {
  const halfWidth = Math.floor(lineWidth / 2);
  // One column shorter than halfWidth, so padEnd(halfWidth) below always has
  // at least one space to add for any half-line that fits within it.
  const contentWidth = Math.max(halfWidth - 1, 1);
  const halfLines = smartWrap(text, contentWidth).split('\n');

  const composed = [];
  let i = 0;
  while (i < halfLines.length) {
    const left = halfLines[i];

    if (left.length >= halfWidth) {
      // A single word too long to fit left of the cut. Put it in the right
      // slot instead (with a blank left) so it starts exactly at column
      // halfWidth rather than straddling it, and try the next half-line
      // again as a fresh left.
      composed.push(''.padEnd(halfWidth) + left + ' ');
      i += 1;
    } else {
      const right = halfLines[i + 1] || '';
      composed.push(left.padEnd(halfWidth) + right + ' ');
      i += 2;
    }
  }

  return composed;
}

/**
 * Splits text into four quadrants (top-left/top-right/bottom-left/bottom-right)
 * by row and column midpoints, shuffles the quadrants, then reassembles them
 * back into full-width rows.
 *
 * Callers should pass lines produced by prepareQuadrantLines() rather than a
 * plain smartWrap()+split('\n'), so the column cut at midCol lands on a word
 * boundary instead of splitting a word (see prepareQuadrantLines() for how).
 *
 * With an odd number of lines, the last line is held out of the shuffle and
 * appended unchanged as the last row (B-001). Splitting all N lines would
 * give the bottom half one more line than the top; every quadrant would
 * then be padded to that length, producing N + 1 rows with a blank cell
 * mid-block and sometimes a fully blank row. Holding the line out keeps all
 * four quadrants the same height, so the output has exactly N rows. The
 * held-out line keeps prepareQuadrantLines()'s trailing space, and it is
 * its own row, so it cannot glue onto a neighbor.
 *
 * @param {string[]} lines - Text split into lines (see prepareQuadrantLines()).
 * @param {number} lineWidth - Character width used to find the column midpoint.
 * @returns {string[]} Reassembled lines with quadrants shuffled.
 */
function quadrantCut2D(lines, lineWidth) {
  if (lines.length < 2) return lines;

  const heldOut = lines.length % 2 === 1 ? lines[lines.length - 1] : null;
  const gridLines = heldOut === null ? lines : lines.slice(0, -1);

  const midRow = Math.floor(gridLines.length / 2);
  const topLines = gridLines.slice(0, midRow);
  const bottomLines = gridLines.slice(midRow);

  const topLeft = [];
  const topRight = [];
  const bottomLeft = [];
  const bottomRight = [];

  const midCol = Math.floor(lineWidth / 2);

  for (const line of topLines) {
    topLeft.push(line.slice(0, midCol));
    topRight.push(line.slice(midCol));
  }

  for (const line of bottomLines) {
    bottomLeft.push(line.slice(0, midCol));
    bottomRight.push(line.slice(midCol));
  }

  const quadrants = [topLeft, topRight, bottomLeft, bottomRight];
  const shuffled = shuffle(quadrants);

  const result = [];
  const maxLines = Math.max(...shuffled.map(q => q.length));

  for (let i = 0; i < maxLines; i++) {
    let row = '';
    row += (shuffled[0][i] || '').padEnd(midCol);
    row += (shuffled[1][i] || '').padEnd(midCol);
    result.push(row);
  }

  for (let i = 0; i < maxLines; i++) {
    let row = '';
    row += (shuffled[2][i] || '').padEnd(midCol);
    row += (shuffled[3][i] || '').padEnd(midCol);
    result.push(row);
  }

  if (heldOut !== null) result.push(heldOut);

  return result;
}

/**
 * Interleaves the first and second halves of chunks (Burroughs/Gysin
 * "fold-in": first[0], second[0], first[1], second[1], ...). Preserves
 * every chunk, just reorders them, so chunk count is always unchanged.
 * @param {Array} chunks
 * @returns {Array} Interleaved chunks; returned as-is if fewer than 2.
 */
function foldIn(chunks) {
  if (chunks.length < 2) return chunks;

  const mid = Math.floor(chunks.length / 2);
  const first = chunks.slice(0, mid);
  const second = chunks.slice(mid);

  const result = [];
  const maxLen = Math.max(first.length, second.length);

  for (let i = 0; i < maxLen; i++) {
    if (i < first.length) result.push(first[i]);
    if (i < second.length) result.push(second[i]);
  }

  return result;
}

/**
 * Joins chunks back into a single string using the separator appropriate
 * for the given unit (mirrors how tokenize() split them).
 * @param {string[]} chunks
 * @param {'word'|'line'|'sentence'|'quadrant'|'segment'} unit
 * @returns {string} Joined text; empty string for empty input.
 * @throws {Error} If unit is not one of the five above (for non-empty chunks).
 */
function reassemble(chunks, unit) {
  if (chunks.length === 0) return '';

  switch (unit) {
    case 'word':
      return chunks.join(' ');
    case 'line':
      return chunks.join('\n');
    case 'sentence':
      return chunks.join(' ');
    case 'quadrant':
      // quadrantCut2D() returns one string per grid row; rows join like lines.
      return chunks.join('\n');
    case 'segment':
      return chunks.join('');
    default:
      throw new Error(
        `reassemble(): unit must be 'word', 'line', 'sentence', 'quadrant' or 'segment', got ${describeArgument(unit)}`
      );
  }
}

/**
 * Applies a cut-up method to text: tokenizes into the method's unit,
 * transforms the chunks (shuffle, fold-in, or 2D quadrant split), then
 * reassembles into a string.
 * @param {string} text - Source text.
 * @param {'quadrant'|'fold-in'|'line-shuffle'|'sentence-shuffle'|'word-scramble'} method
 * @param {{lineWidth?: number}} [options] - lineWidth (an integer >= 4) is
 *   used by 'quadrant', which uses it (via prepareQuadrantLines()) to build
 *   lines whose column midpoint always falls on a word boundary before
 *   splitting into a 2D grid, and by the line methods ('fold-in',
 *   'line-shuffle'), which first wrap lines longer than it (via
 *   wrapLongLines()) so a paragraph on one line still has lines to cut, and
 *   by 'sentence-shuffle' and 'word-scramble', whose joined result is wrapped
 *   to it the same way. It is validated for every method.
 * @returns {string} Transformed text. Empty/blank input and single-chunk
 *   input are returned unchanged (see "Key Invariants" in CLAUDE.md).
 * @throws {Error} If text is not a string; or, for non-blank text, if method
 *   is not a recognized cut-up method or lineWidth is not an integer >= 4.
 */
function cutUp(text, method, options = {}) {
  const { lineWidth = DEFAULT_LINE_WIDTH } = options;

  if (typeof text !== 'string') {
    throw new Error(`cutUp(): text must be a string, got ${describeArgument(text)}`);
  }

  if (!text.trim()) {
    return text;
  }

  const unit = METHOD_TO_UNIT[method];
  if (!unit) {
    throw new Error(`Unknown method: ${method}`);
  }

  if (!Number.isInteger(lineWidth) || lineWidth < MIN_LINE_WIDTH) {
    throw new Error(
      `cutUp(): lineWidth must be an integer >= ${MIN_LINE_WIDTH}, got ${describeArgument(lineWidth)}`
    );
  }

  let chunks;

  // Quadrant uses lines as its unit, and needs them pre-processed so its
  // column midpoint always falls on a word boundary (see prepareQuadrantLines()).
  if (method === 'quadrant') {
    chunks = prepareQuadrantLines(text, lineWidth);
    if (chunks.length < 2) {
      return text;
    }
    chunks = quadrantCut2D(chunks, lineWidth);
  } else {
    const source = unit === 'line' ? wrapLongLines(text, lineWidth) : text;
    chunks = tokenize(source, unit);
    if (chunks.length < 2) {
      return text;
    }

    let result;
    switch (method) {
      case 'fold-in':
        result = foldIn(chunks);
        break;
      case 'line-shuffle':
      case 'sentence-shuffle':
      case 'word-scramble':
        result = shuffle(chunks);
        break;
      default:
        result = chunks;
    }
    chunks = result;
  }

  const joined = reassemble(chunks, unit);
  // Sentences and words rejoin on one line, so wrap them like the line methods' input.
  return unit === 'sentence' || unit === 'word' ? wrapLongLines(joined, lineWidth) : joined;
}

/**
 * Word-wraps text to a maximum width without breaking words mid-word, and
 * tidies whitespace. Within a paragraph, existing line breaks are treated as
 * soft and words are reflowed freely, so narrow lines get combined into wider
 * ones as well as wide lines split into narrower ones, and any run of
 * whitespace between words collapses to a single space. Double line breaks
 * are paragraph boundaries and are never joined across. Paragraphs holding
 * only whitespace are dropped, so the output has no whitespace-only lines,
 * no leading or trailing blank lines, and never two blank lines in a row.
 * @param {string} text
 * @param {number} width - Max characters per output line; an integer >= 1.
 * @returns {string} Re-wrapped text; empty text is returned as-is.
 * @throws {Error} If text is not a string or width is not an integer >= 1.
 */
function smartWrap(text, width) {
  if (typeof text !== 'string') {
    throw new Error(`smartWrap(): text must be a string, got ${describeArgument(text)}`);
  }
  if (!Number.isInteger(width) || width < MIN_WRAP_WIDTH) {
    throw new Error(
      `smartWrap(): width must be an integer >= ${MIN_WRAP_WIDTH}, got ${describeArgument(width)}`
    );
  }
  if (!text) return text;

  const paragraphs = text.split(/\n{2,}/).filter(paragraph => paragraph.trim().length > 0);

  const wrappedParagraphs = paragraphs.map(paragraph => {
    const words = paragraph.split(/\s+/).filter(word => word.length > 0);

    const wrappedLines = [];
    let currentLine = '';

    for (const word of words) {
      if (currentLine.length === 0) {
        currentLine = word;
      } else if ((currentLine + ' ' + word).length <= width) {
        currentLine += ' ' + word;
      } else {
        wrappedLines.push(currentLine);
        currentLine = word;
      }
    }

    if (currentLine) wrappedLines.push(currentLine);
    return wrappedLines.join('\n');
  });

  return wrappedParagraphs.join('\n\n');
}

/**
 * Wraps every line longer than width at word boundaries, each on its own as
 * smartWrap(line, width) would. Lines of width characters or fewer, blank
 * lines and the breaks between them are kept exactly; short lines are never
 * joined. A word longer than width stays whole on a line of its own.
 * @param {string} text
 * @param {number} width - Max characters per wrapped line; an integer >= 1.
 * @returns {string} Text with its long lines wrapped; empty text is returned as-is.
 */
function wrapLongLines(text, width) {
  return text
    .split('\n')
    .map(line => (line.length > width ? smartWrap(line, width) : line))
    .join('\n');
}

export { cutUp, tokenize, smartWrap, wrapLongLines, reassemble };
