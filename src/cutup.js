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
 * followed by whitespace or end-of-string, whatever comes next ("Wait... then
 * go." is two sentences), unless the word it ends is in
 * SENTENCE_ABBREVIATIONS ("Dr."). The rule looks only at the word itself, not
 * at the word after it, so cut-ups, which keep every word whole, keep every
 * sentence boundary and can be chained (#106).
 * @param {string} text
 * @param {number} i
 * @returns {boolean}
 */
function endsSentenceAt(text, i) {
  if (!'.!?'.includes(text[i])) return false;

  const next = i + 1;
  if (next < text.length && !/\s/.test(text[next])) return false;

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
      // endsSentenceAt() says so: at every terminator (. ! ?) followed by
      // whitespace or end-of-string, except after an abbreviation from
      // SENTENCE_ABBREVIATIONS ("Dr. Smith"). A period inside a token ("3.5")
      // is not followed by whitespace, so it never ends a sentence.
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
 * Quadrant's nominal cut column (owner on PR #110): the middle of the median
 * line, half the median length of the lines that aren't blank or only
 * whitespace (with an even count, the mean of the middle two), at least 1.
 * The median, not the mean, so one very short or very long line doesn't pull
 * the cut away from the middle of the others. The text is cut as it is, so
 * its own lines set the column, not the line-width setting.
 * @param {string[]} lines - The text's lines, at least one with text.
 * @returns {number}
 */
function quadrantMidColumn(lines) {
  const lengths = lines.filter(line => /\S/.test(line)).map(line => line.length).sort((a, b) => a - b);
  const middle = Math.floor(lengths.length / 2);
  const median = lengths.length % 2 === 1 ? lengths[middle] : (lengths[middle - 1] + lengths[middle]) / 2;
  return Math.max(1, Math.floor(median / 2));
}

/**
 * Where Quadrant cuts one line (#99): down the middle of the page, at
 * midCol, unless that would split a word. Then the cut jags to whichever end
 * of the word is closer to midCol, so the word goes to the side that holds
 * more of its characters, and a word is never split, whatever its length.
 * A line no longer than midCol, or blank or only whitespace, goes left whole.
 *
 * On a tie (the word's two ends equally far from midCol) the cut goes to the
 * end closer to the previous line's cut, so the cut runs down the page as
 * straight as the words allow. With no previous cut to compare (the first
 * line, a blank line, or a line no longer than midCol), or one at midCol
 * itself (equally close to both ends), the word goes left.
 *
 * Nothing is trimmed (owner on PR #110): the two fragments are the line
 * before and after the cut, every space and tab kept.
 * @param {string} line - One line of the text, as it is.
 * @param {number} midCol - quadrantMidColumn() of the text's lines.
 * @param {number|null} previousCut - The previous line's tieCut.
 * @returns {{left: string, right: string, column: number, tieCut: number|null}}
 *   The two fragments; the column the line is cut at; and the cut the next
 *   line's tie compares with (null when this line has none to compare).
 */
function cutQuadrantLine(line, midCol, previousCut) {
  if (line.length <= midCol || !/\S/.test(line)) {
    return { left: line, right: '', column: line.length, tieCut: null };
  }

  let cut = midCol;
  if (/\S/.test(line[midCol - 1]) && /\S/.test(line[midCol])) {
    let start = midCol - 1;
    while (start > 0 && /\S/.test(line[start - 1])) start--;
    let end = midCol + 1;
    while (end < line.length && /\S/.test(line[end])) end++;

    const toStart = midCol - start;
    const toEnd = end - midCol;
    if (toStart !== toEnd) {
      cut = toStart < toEnd ? start : end;
    } else {
      const followsLeft = previousCut !== null && Math.abs(start - previousCut) < Math.abs(end - previousCut);
      cut = followsLeft ? start : end;
    }
  }

  return { left: line.slice(0, cut), right: line.slice(cut), column: cut, tieCut: cut };
}

/**
 * One quadrant as a block of text (the owner's review on PR #110): one row
 * per line it was cut from, each fragment at the column it had in its line,
 * less the block's left edge, so every character keeps its place within the
 * quadrant. A left quadrant's edge is column 0; a right quadrant's is its
 * smallest cut column, so its jagged left edge stays as indentation. A line
 * whose fragment is empty is a blank row.
 * @param {{text: string, start: number}[]} fragments - As cut, row by row,
 *   with the column each starts at in its line.
 * @param {boolean} isRight - Whether it is a right quadrant.
 * @returns {string[]} The block's rows: padding, then the fragment as it is.
 */
function quadrantBlock(fragments, isRight) {
  const placed = fragments.filter(fragment => fragment.text !== '');
  const edge = isRight && placed.length > 0 ? Math.min(...placed.map(fragment => fragment.start)) : 0;
  return fragments.map(({ text, start }) => (text === '' ? '' : ' '.repeat(start - edge) + text));
}

/**
 * Lays four quadrant blocks out as a 2x2 grid of whole blocks. The right
 * column starts one column past the widest row of the left column, on every
 * row, so each block moves as one unit and the output can be wider than the
 * input. W, the widest row of the left column, counts the spaces its
 * fragments end with, so at least one padding space always comes between the
 * columns and no two words can glue together. Each grid row is as tall as
 * its taller block; a shorter block sits at the top of its cell. Padding goes
 * only before a right cell's row, so a row ends with the input's own
 * characters (its spaces included) and never with padding; a row with
 * nothing in either cell is blank.
 * @param {string[][]} blocks - The blocks' rows (quadrantBlock()) in their
 *   slots: top-left, top-right, bottom-left, bottom-right.
 * @returns {string[]} The rows of the grid.
 */
function layOutQuadrantGrid([topLeft, topRight, bottomLeft, bottomRight]) {
  const column = 1 + Math.max(0, ...[...topLeft, ...bottomLeft].map(row => row.length));
  const rows = [];
  for (const [left, right] of [[topLeft, topRight], [bottomLeft, bottomRight]]) {
    for (let i = 0; i < Math.max(left.length, right.length); i++) {
      const [leftRow, rightRow] = [left[i] ?? '', right[i] ?? ''];
      rows.push(rightRow === '' ? leftRow : leftRow.padEnd(column) + rightRow);
    }
  }
  return rows;
}

/**
 * Splits lines into four quadrants (top-left/top-right/bottom-left/
 * bottom-right) by row and by a jagged cut down the middle (see
 * cutQuadrantLine()), makes each quadrant a block that keeps its shape
 * (quadrantBlock()), shuffles the blocks into the four slots, and lays them
 * out as a 2x2 grid of whole blocks (layOutQuadrantGrid()). Lines are never
 * interleaved: each quadrant moves as one unit, every fragment by the same
 * rows and columns (the owner's review on PR #110). Every fragment is trimmed
 * and whole words only, and at least one space separates the two columns, so
 * no two words can glue together (#99, which replaced the padded half-width
 * columns of PRs #21 and #28 with a jagged cut through the lines as they are).
 * The lines are the text's own, taken as they are, and the cut column is
 * quadrantMidColumn() (owner on PR #110); the only characters added are
 * padding spaces.
 *
 * Every line is cut, the last one too (the owner's second comment on PR
 * #110, which replaced PR #28's held-out last line). With n lines the top
 * quadrants take floor(n / 2) of them and the bottom ones the rest, so with
 * an odd count the bottom quadrants are a row taller. The blocks still
 * shuffle freely, and each grid row is as tall as its taller block. So the
 * output has n rows, or n + 1 when n is odd and each grid row holds one top
 * and one bottom quadrant.
 *
 * For planCutUp() it also reports the cut as chunks: each line's left and
 * right fragment in order, with the order they appear in the result and the
 * quadrant each came from.
 *
 * @param {string[]} lines - The text's lines, as they are.
 * @returns {{rows: string[], chunks: string[], order: number[], groups: (string|null)[]}}
 *   rows: the reassembled lines with quadrants shuffled. chunks: the
 *   fragments in `lines` order; order: their indices in `rows` order;
 *   groups: each chunk's quadrant (null only when there is nothing to cut).
 */
function quadrantCut2D(lines) {
  if (lines.length < 2) return { rows: lines, chunks: lines, order: lines.map((_, i) => i), groups: lines.map(() => null) };

  const midRow = Math.floor(lines.length / 2);
  const midCol = quadrantMidColumn(lines);

  // Chunk 2r is line r's left fragment and 2r + 1 its right fragment; each
  // quadrant is a list of chunk indices.
  const chunks = [];
  const groups = [];
  const starts = [];
  const quadrants = [[], [], [], []];
  let previousCut = null;
  lines.forEach((line, r) => {
    const half = r < midRow ? 'top' : 'bottom';
    const q = r < midRow ? 0 : 2;
    const { left, right, column, tieCut } = cutQuadrantLine(line, midCol, previousCut);
    previousCut = tieCut;
    quadrants[q].push(chunks.length);
    chunks.push(left);
    groups.push(`${half}-left`);
    starts.push(0);
    quadrants[q + 1].push(chunks.length);
    chunks.push(right);
    groups.push(`${half}-right`);
    starts.push(column);
  });

  const blocks = quadrants.map((quadrant, q) => quadrantBlock(quadrant.map(i => ({ text: chunks[i], start: starts[i] })), q % 2 === 1));
  const slots = shuffle([0, 1, 2, 3]);
  const rows = layOutQuadrantGrid(slots.map(q => blocks[q]));

  const order = [];
  for (const [left, right] of [[quadrants[slots[0]], quadrants[slots[1]]], [quadrants[slots[2]], quadrants[slots[3]]]]) {
    for (let i = 0; i < Math.max(left.length, right.length); i++) {
      order.push(...[left[i], right[i]].filter(index => index !== undefined));
    }
  }

  return { rows, chunks, order, groups };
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
    case 'sentence':
      // Sentence Shuffle's chunks are blocks of whole lines (see layOutSentences()).
      return chunks.join('\n');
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
 * reassembles into a string. The same as planCutUp(...).after.
 * @param {string} text - Source text.
 * @param {'quadrant'|'fold-in'|'line-shuffle'|'sentence-shuffle'|'word-scramble'} method
 * @param {{lineWidth?: number}} [options] - lineWidth (an integer >= 4) is
 *   used only by 'word-scramble', whose joined result is wrapped to it (via
 *   wrapLongLines()). No method edits the text before cutting it (owner on
 *   PR #110): the line methods ('fold-in', 'line-shuffle') cut its own lines
 *   and wrap nothing first (#111), so a paragraph on one line has nothing to
 *   cut; 'sentence-shuffle' keeps the text's line breaks; and 'quadrant'
 *   cuts at the middle of its median line. It is validated for every method.
 * @returns {string} Transformed text. Empty/blank input and single-chunk
 *   input are returned unchanged (see "Key Invariants" in CLAUDE.md).
 * @throws {Error} If text is not a string; or, for non-blank text, if method
 *   is not a recognized cut-up method or lineWidth is not an integer >= 4.
 */
function cutUp(text, method, options = {}) {
  return planCutUp(text, method, options).after;
}

/**
 * Applies a cut-up method like cutUp(), and describes the cut as pieces of
 * text moving from the layout it cut to the result, so the cut can be shown
 * as it happens (#82). cutUp() is built on it, so the two can't differ.
 *
 * Each technique only reports its chunks in `before` order, the order they
 * take in the result and the group each moves with; locatePieces() finds
 * every piece's position in both texts.
 * @param {string} text - Source text.
 * @param {string} method - As for cutUp().
 * @param {{lineWidth?: number}} [options] - As for cutUp().
 * @returns {{input: string, before: string, after: string,
 *   pieces: {from: number[], to: number[], group: string|null}[]}}
 *   input: the text passed in. before: the text the pieces start from,
 *   which for every method is the text itself, since no method edits it
 *   before cutting (owner on PR #110, #111). For Sentence Shuffle the
 *   sentences are highlighted where they are, and they land in after already
 *   laid out with each sentence starting its own line (see
 *   layOutSentences()).
 *   after: the result, as cutUp() returns it.
 *   pieces: [start, end) character positions of each piece in `before` and
 *   in `after`, in `before` order, with the group of pieces that move
 *   together (Fold-In's halves, Quadrant's quadrants) or null. Whitespace-only
 *   chunks are not pieces. With nothing to cut, before and after are the
 *   input and there are no pieces.
 * @throws {Error} As for cutUp().
 */
function planCutUp(text, method, options = {}) {
  const { lineWidth = DEFAULT_LINE_WIDTH } = options;

  if (typeof text !== 'string') {
    throw new Error(`cutUp(): text must be a string, got ${describeArgument(text)}`);
  }

  const noCut = { input: text, before: text, after: text, pieces: [] };
  if (!text.trim()) {
    return noCut;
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

  let before;
  let after;
  let cut;

  // Quadrant cuts the text as it is, its own lines with every space kept, each
  // down the middle with a jagged cut that never splits a word (see
  // quadrantCut2D()). Nothing is wrapped first (owner on PR #110), so one long
  // line has nothing to cut.
  if (method === 'quadrant') {
    before = text;
    const lines = text.split('\n');
    if (lines.length < 2) {
      return noCut;
    }
    cut = quadrantCut2D(lines);
    after = reassemble(cut.rows, unit);
  } else {
    let chunks;
    let top = [];
    if (unit === 'sentence') {
      // The sentences start where they are in the text, so nothing reformats
      // before they are highlighted, and land in after as blocks of whole
      // lines. Each character keeps its column in both, so each sentence
      // moves straight up or down as one block (#98).
      ({ top, blocks: chunks } = layOutSentences(text));
      before = text;
    } else {
      // Fold-In and Line Shuffle cut the text's own lines, nothing wrapped
      // first (#111), so a paragraph on one line has nothing to cut.
      before = text;
      chunks = tokenize(before, unit);
    }
    if (chunks.length < 2) {
      return noCut;
    }

    // The techniques reorder chunk indices; that draws the same random
    // numbers as reordering the chunks, so the result is the same.
    const indices = chunks.map((_, i) => i);
    let order;
    let groups = null;
    switch (method) {
      case 'fold-in': {
        order = foldIn(indices);
        const mid = Math.floor(chunks.length / 2);
        groups = indices.map(i => (i < mid ? 'first' : 'second'));
        break;
      }
      case 'line-shuffle':
      case 'sentence-shuffle':
      case 'word-scramble':
        order = shuffle(indices);
        break;
      default:
        order = indices;
    }
    cut = { chunks, order, groups };

    const joined = reassemble(order.map(i => chunks[i]), unit);
    if (unit === 'word') {
      // Words rejoin on one line, so wrap them like the line methods' input.
      after = wrapLongLines(joined, lineWidth);
    } else if (unit === 'sentence') {
      after = [...top, joined].join('\n');
    } else {
      after = joined;
    }
  }

  return { input: text, before, after, pieces: locatePieces(before, after, cut) };
}

/**
 * The cut a plan describes, run backwards, so Undo can play it (#96): each
 * piece runs from where it is in `after` back to where it was in `before`,
 * keeping its group. The pieces stay in the plan's order, so reversing twice
 * gives the plan back; the animation sorts them for itself. Returns new
 * arrays, so the plan passed in can't be changed through the result.
 * @param {{before: string, after: string, pieces: {from: number[], to: number[], group: string|null}[]}} plan
 * @returns {{before: string, after: string, pieces: {from: number[], to: number[], group: string|null}[]}}
 */
function reversePlan(plan) {
  return {
    before: plan.after,
    after: plan.before,
    pieces: plan.pieces.map(({ from, to, group }) => ({ from: [...to], to: [...from], group })),
  };
}

/**
 * Sentence Shuffle's result layout (#98): the text with its line breaks kept,
 * and a line break just before each sentence that starts partway along a
 * line. The new line is padded with one space per character before the
 * sentence on its old line, so every character keeps its column, and the
 * whitespace after the previous sentence stays where it was. Nothing else is
 * reformatted. Sentences end where tokenize(text, 'sentence') ends them
 * (endsSentenceAt()). The cut starts from the text itself and the sentences
 * land in this layout (see planCutUp()).
 *
 * Each sentence then starts its own line, and its block runs to the line
 * before the next sentence's, so blank lines stay with the sentence above.
 * @param {string} text - Non-blank text.
 * @returns {{top: string[], blocks: string[]}} top: the layout's lines above
 *   the first sentence (blank), which stay on top. blocks: each sentence's
 *   lines, joined with '\n', in order.
 */
function layOutSentences(text) {
  // A sentence starts at the first non-whitespace character after the end of
  // the one before it.
  const starts = [];
  let atSentenceStart = true;
  for (let i = 0; i < text.length; i++) {
    if (atSentenceStart && !/\s/.test(text[i])) {
      starts.push(i);
      atSentenceStart = false;
    }
    if (endsSentenceAt(text, i)) atSentenceStart = true;
  }

  let layout = '';
  let copied = 0;
  const startsInLayout = [];
  for (const start of starts) {
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    if (/\S/.test(text.slice(lineStart, start))) {
      layout += text.slice(copied, start) + '\n' + ' '.repeat(start - lineStart);
      copied = start;
    }
    startsInLayout.push(layout.length + start - copied);
  }
  layout += text.slice(copied);

  const lines = layout.split('\n');
  const startLines = startsInLayout.map(position => layout.slice(0, position).split('\n').length - 1);
  const blocks = startLines.map((line, k) => lines.slice(line, startLines[k + 1] ?? lines.length).join('\n'));
  return { top: lines.slice(0, startLines[0]), blocks };
}

/**
 * Finds where `chunk` next appears in `text` at or after `from`, ignoring
 * whitespace: its non-whitespace characters, in order, with any whitespace
 * between them. Chunks are searched in the order they appear in the text,
 * so a repeated line or word is matched to its own occurrence.
 * @returns {number[]} [start, end): the first and one past the last
 *   non-whitespace character matched.
 * @throws {Error} If it isn't found, which would be a bug in a technique.
 */
function findIgnoringWhitespace(text, chunk, from) {
  const wanted = chunk.replace(/\s+/g, '');
  for (let start = from; start < text.length; start++) {
    if (/\s/.test(text[start])) continue;
    let i = start;
    let k = 0;
    let end = start;
    while (k < wanted.length && i < text.length) {
      if (/\s/.test(text[i])) {
        i++;
      } else if (text[i] === wanted[k]) {
        k++;
        i++;
        end = i;
      } else {
        break;
      }
    }
    if (k === wanted.length) return [start, end];
  }
  throw new Error(`planCutUp(): ${JSON.stringify(chunk)} not found after position ${from}`);
}

/**
 * The positions of every piece of a cut, shared by all the techniques.
 * Searches forward through `before` in chunk order and through `after` in
 * the new order, so no technique computes positions itself. Chunks that are
 * only whitespace or empty (Quadrant's empty halves, blank lines) are not pieces.
 * @param {string} before
 * @param {string} after
 * @param {{chunks: string[], order: number[], groups: (string|null)[]|null}} cut
 *   The chunks in `before` order, their indices in `after` order, and each
 *   chunk's group (or null for none).
 * @returns {{from: number[], to: number[], group: string|null}[]} In `before` order.
 */
function locatePieces(before, after, { chunks, order, groups }) {
  const isPiece = i => /\S/.test(chunks[i]);
  const to = new Map();
  let cursor = 0;
  for (const i of order) {
    if (!isPiece(i)) continue;
    const range = findIgnoringWhitespace(after, chunks[i], cursor);
    to.set(i, range);
    cursor = range[1];
  }

  const pieces = [];
  cursor = 0;
  chunks.forEach((chunk, i) => {
    if (!isPiece(i)) return;
    const from = findIgnoringWhitespace(before, chunk, cursor);
    cursor = from[1];
    pieces.push({ from, to: to.get(i), group: groups ? groups[i] : null });
  });
  return pieces;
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

export { cutUp, planCutUp, reversePlan, tokenize, smartWrap, wrapLongLines, reassemble };
