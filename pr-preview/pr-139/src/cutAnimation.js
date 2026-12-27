import { CUT_LINE_PX, CUT_STAGES_WITH_LINES, CUT_STAGES_WITHOUT_LINES, CUT_TINT_COUNT } from './constants.js';

// Plays a cut over the textarea (#82), from a plan made by planCutUp(). The
// textarea already holds the result: this only draws on top of it, in a
// display-only layer, and never reads which technique ran. A cut with lines
// along the cuts between its groups plays CUT_STAGES_WITH_LINES: the lines
// are drawn, the pieces are highlighted where they were, the lines clear,
// the pieces move to where they land, and the highlight clears. A cut
// without lines plays CUT_STAGES_WITHOUT_LINES, the same without the line
// stages. Nothing here touches the DOM until playCutAnimation() runs, so the
// module imports in Node.

// The textarea's text properties, copied onto the layer so its text is laid
// out exactly as the textarea's is.
const TEXT_PROPERTIES = [
  'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontStretch', 'fontVariant', 'fontKerning',
  'fontFeatureSettings', 'lineHeight', 'letterSpacing', 'wordSpacing', 'tabSize', 'textTransform',
  'textIndent', 'textAlign', 'whiteSpace', 'overflowWrap', 'wordBreak', 'direction', 'color',
];
const SIDES = ['Top', 'Right', 'Bottom', 'Left'];
const CORNERS = ['TopLeft', 'TopRight', 'BottomRight', 'BottomLeft'];
const BOX_PROPERTIES = [
  ...SIDES.flatMap(side => [`border${side}Width`, `border${side}Style`, `border${side}Color`]),
  ...CORNERS.map(corner => `border${corner}Radius`),
  'backgroundColor',
];
// On #input while the layer covers it: hidden, but still in the page with its name and value.
const UNDER_LAYER_CLASS = 'under-cut-layer';

// A list of stages with the moment each starts, in ms after the cut, and how long they take in all.
function timelineOf(list) {
  const stages = list.reduce((acc, { name, ms }) => {
    const start = acc.length === 0 ? 0 : acc[acc.length - 1].start + acc[acc.length - 1].ms;
    return [...acc, { name, ms, start }];
  }, []);
  const last = stages[stages.length - 1];
  return { stages, total: last.start + last.ms, index: name => stages.findIndex(stage => stage.name === name) };
}
const WITH_LINES = timelineOf(CUT_STAGES_WITH_LINES);
const WITHOUT_LINES = timelineOf(CUT_STAGES_WITHOUT_LINES);

/**
 * Plays a cut over the textarea, which must already hold plan.after. The
 * textarea is hidden (not removed) while the layer shows, and comes back
 * when the animation ends or skip() is called. A change to the textarea's
 * width ends it too, as its text is then laid out anew. A change to its
 * height alone (a phone's address bar, a taller window) refits the layer
 * and lays the cut out again for what the textarea now shows, at the same
 * moment and in the same stages.
 * @param {HTMLTextAreaElement} textarea
 * @param {{before: string, after: string, pieces: {from: number[], to: number[], group: string|null}[]}} plan
 * @returns {{skip: function(): void}} skip() ends it at once; safe to call
 *   more than once and after it has ended.
 */
export function playCutAnimation(textarea, plan) {
  const { layer, stage } = buildLayer(textarea);
  const width = { outer: textarea.offsetWidth, inner: textarea.clientWidth };
  let height = textarea.clientHeight;
  let frame = null;
  let ended = false;
  let resizes = null;
  let scene = null;
  let start = 0;

  // The layer follows the textarea if it is scrolled (by a wheel, which
  // passes through the layer) while it plays.
  const follow = () => {
    stage.style.transform = `translate(${-textarea.scrollLeft}px, ${-textarea.scrollTop}px)`;
  };

  function end() {
    if (ended) {
      return;
    }
    ended = true;
    cancelAnimationFrame(frame);
    resizes?.disconnect();
    textarea.removeEventListener('scroll', follow);
    layer.remove();
    textarea.classList.remove(UNDER_LAYER_CLASS);
  }

  try {
    scene = layOut(stage, viewOf(textarea), plan, layer);
    textarea.classList.add(UNDER_LAYER_CLASS);
    textarea.addEventListener('scroll', follow, { passive: true });
    resizes = new ResizeObserver(() => {
      if (textarea.offsetWidth !== width.outer || textarea.clientWidth !== width.inner) {
        end();
        return;
      }
      placeLayer(layer, textarea);
      if (textarea.clientHeight === height) {
        return;
      }
      // Only what was on screen was measured and drawn, so the rows a taller
      // textarea shows would stay empty. The text's layout is the same, so
      // laying it out again for the new view costs one more click's worth.
      height = textarea.clientHeight;
      stage.replaceChildren();
      follow();
      scene = layOut(stage, viewOf(textarea), plan, layer, scene.timeline);
      if (scene.tick(performance.now() - start)) {
        end();
      }
    });
    resizes.observe(textarea);
    start = performance.now();
    const step = () => {
      if (scene.tick(performance.now() - start)) {
        end();
      } else {
        frame = requestAnimationFrame(step);
      }
    };
    step();
  } catch (error) {
    end();
    throw error;
  }

  return { skip: end };
}

// Lays the layer exactly over the textarea's border box.
function placeLayer(layer, textarea) {
  const parent = textarea.parentElement;
  const box = textarea.getBoundingClientRect();
  const parentBox = parent.getBoundingClientRect();
  Object.assign(layer.style, {
    left: `${box.left - parentBox.left - parent.clientLeft}px`,
    top: `${box.top - parentBox.top - parent.clientTop}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
  });
}

// The layer, laid exactly over the textarea with its border and background,
// and a stage inside it where the textarea's text would be at its scroll position.
function buildLayer(textarea) {
  const computed = getComputedStyle(textarea);
  const box = textarea.getBoundingClientRect();
  const px = property => parseFloat(computed[property]) || 0;

  const layer = document.createElement('div');
  layer.className = 'cut-layer';
  layer.setAttribute('aria-hidden', 'true');
  for (const property of BOX_PROPERTIES) {
    layer.style[property] = computed[property];
  }
  placeLayer(layer, textarea);

  const borders = px('borderLeftWidth') + px('borderRightWidth');
  const scrollbar = textarea.offsetWidth - textarea.clientWidth - borders;
  const stage = document.createElement('div');
  stage.className = 'cut-stage';
  for (const property of TEXT_PROPERTIES) {
    stage.style[property] = computed[property];
  }
  const width = box.width - borders - scrollbar - px('paddingLeft') - px('paddingRight');
  Object.assign(stage.style, {
    left: `${px('paddingLeft')}px`,
    top: `${px('paddingTop')}px`,
    width: `${width}px`,
    transform: `translate(${-textarea.scrollLeft}px, ${-textarea.scrollTop}px)`,
  });

  layer.append(stage);
  textarea.after(layer);
  return { layer, stage };
}

// The rows of the stage on screen, in the stage's own coordinates.
function viewOf(textarea) {
  const top = textarea.scrollTop - (parseFloat(getComputedStyle(textarea).paddingTop) || 0);
  return { top, bottom: top + textarea.clientHeight };
}

// Lays out what the layer shows and returns its timeline, the stages it
// plays (with lines if there are any to draw, unless `timeline` fixes them),
// and its tick(elapsed), which draws the moment `elapsed` ms in and returns
// true once the animation is over. Only the pieces on screen before or
// after the cut are measured and drawn, so a long text costs little more
// than a short one: a horizontal cut line also measures one box per line,
// to find the widest row.
function layOut(stage, view, plan, layer, timeline = null) {
  const byFrom = [...plan.pieces].sort((a, b) => a.from[0] - b.from[0]);
  const byTo = [...plan.pieces].sort((a, b) => a.to[0] - b.to[0]);
  const beforeText = addText(stage, plan.before);
  const afterText = addText(stage, plan.after);
  const origin = stage.getBoundingClientRect();
  const beforeAt = charPositions(beforeText, origin);
  const afterAt = charPositions(afterText, origin);
  const shown = new Set([
    ...visiblePieces(byFrom, piece => piece.from, beforeAt, view),
    ...visiblePieces(byTo, piece => piece.to, afterAt, view),
  ]);
  const tints = tintsOf(byFrom);
  const moving = byFrom.filter(piece => shown.has(piece)).map(piece => ({
    piece,
    tint: tints.get(piece),
    fragments: fragmentsOf(plan, piece, beforeAt, afterAt),
  }));
  const found = cutLines(plan.before, byFrom, beforeAt, view, () => widestRow(beforeText, origin));
  beforeText.remove();
  afterText.remove();
  const chosen = timeline ?? (found.length > 0 ? WITH_LINES : WITHOUT_LINES);
  // Lines found only after a resize have no stages to be drawn in.
  const lines = chosen.index('draw-lines') === -1 ? [] : found;
  return { timeline: chosen, tick: stagedTick(stage, layer, moving, lines, chosen) };
}

// A block of text laid out as the textarea lays it out, hidden. Each line
// is a block of its own, which lays out the same as one text (a line break
// always starts a new line) and keeps every measurement local to its line,
// so measuring doesn't slow down as the text grows.
function addText(stage, text) {
  const block = document.createElement('div');
  block.className = 'cut-text cut-measure';
  const lines = [];
  let start = 0;
  for (const line of text.split('\n')) {
    const el = document.createElement('div');
    // An empty line still takes a line's height, as it does in the textarea.
    el.append(line || document.createElement('br'));
    lines.push({ start, node: el.firstChild, text: line });
    block.append(el);
    start += line.length + 1;
  }
  stage.append(block);
  block.lines = lines;
  return block;
}

// Where a character of a text node is, relative to origin.
function charRect(range, node, offset, origin) {
  range.setStart(node, offset);
  range.setEnd(node, offset + 1);
  const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
  return { x: rect.left - origin.left, right: rect.right - origin.left, y: rect.top - origin.top, bottom: rect.bottom - origin.top };
}

// Where each character of a block from addText() is, by its position in the text.
function charPositions(block, origin) {
  const { lines } = block;
  const range = document.createRange();
  return offset => {
    let low = 0;
    let high = lines.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (lines[mid].start <= offset) {
        low = mid;
      } else {
        high = mid - 1;
      }
    }
    return charRect(range, lines[low].node, offset - lines[low].start, origin);
  };
}

// How far the widest row of a block from addText() reaches, relative to
// origin: the right edge of its rightmost character that is not a space.
function widestRow(block, origin) {
  const range = document.createRange();
  let right = 0;
  for (const { node, text } of block.lines) {
    const first = text.search(/\S/);
    if (first === -1) {
      continue;
    }
    range.setStart(node, first);
    range.setEnd(node, text.trimEnd().length);
    // One box per row the line takes.
    for (const rect of range.getClientRects()) {
      right = Math.max(right, rect.right - origin.left);
    }
  }
  return right;
}

// The pieces, sorted by rangeOf(piece)[0], that are at least partly on
// screen. Positions grow through the text, so a binary search finds the
// first one; long texts are not measured off screen.
function visiblePieces(pieces, rangeOf, at, view) {
  let low = 0;
  let high = pieces.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (at(rangeOf(pieces[mid])[1] - 1).bottom <= view.top) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  const visible = [];
  for (let i = low; i < pieces.length && at(rangeOf(pieces[i])[0]).y < view.bottom; i++) {
    visible.push(pieces[i]);
  }
  return visible;
}

// Each piece's highlight color, 0 to CUT_TINT_COUNT - 1. The pieces of a
// group share one; groups and ungrouped pieces take the colors in turn, in
// the order they come in the text, so neighbors never match.
function tintsOf(byFrom) {
  const turns = new Map();
  const tints = new Map();
  for (const piece of byFrom) {
    const key = piece.group ?? piece;
    if (!turns.has(key)) {
      turns.set(key, turns.size % CUT_TINT_COUNT);
    }
    tints.set(piece, turns.get(key));
  }
  return tints;
}

const isSpace = character => /\s/.test(character);
const firstText = (text, start) => {
  let i = start;
  while (isSpace(text[i])) i++;
  return i;
};
const lastText = (text, end) => {
  let i = end - 1;
  while (isSpace(text[i])) i--;
  return i;
};

// The lines along the cuts between groups in `before`, in stage coordinates.
// Only pieces with a group count, each in the row (line of `before`) its
// text starts on. Where no group of the rows above is in the rows below, a
// horizontal line runs between them, from the text's left edge to the right
// edge of its widest row, rowsRight(), even past the text area's side, as the
// text area scrolls sideways instead of wrapping (#112) and the layer clips
// what it can't show. All the rows above and below count,
// not just the two either side: a Quadrant result cut again has rows that
// hold one side only, and a left-only row next to a right-only row is not a
// cut (owner on the PR #110 preview). Fold-In's halves and Quadrant's top and
// bottom each meet at one such place, as they did under the old rule. Two pieces side by side in a row with
// different groups (Quadrant's cut down the middle) are cut apart by one
// connected line, from the top of the first row to the bottom of the last
// (the owner's comment on PR #110): see verticalCut(). Only the rows on
// screen, and one either side for the cuts at its edges, are measured.
function cutLines(before, byFrom, at, view, rowsRight) {
  const rows = [];
  let rowEnd = -1;
  for (const piece of byFrom) {
    if (piece.group === null) {
      continue;
    }
    const start = firstText(before, piece.from[0]);
    if (start > rowEnd) {
      rowEnd = before.indexOf('\n', start);
      rowEnd = rowEnd === -1 ? before.length : rowEnd;
      rows.push([]);
    }
    rows[rows.length - 1].push(piece);
  }
  // The rows with a horizontal cut above them, from the groups alone, so
  // nothing is measured off screen.
  const cutAbove = new Set();
  const below = new Map();
  for (let i = rows.length - 1; i > 0; i--) {
    for (const piece of rows[i]) below.set(piece.group, (below.get(piece.group) ?? 0) + 1);
  }
  const above = new Set();
  for (let i = 1; i < rows.length; i++) {
    for (const piece of rows[i - 1]) above.add(piece.group);
    if (![...above].some(group => below.get(group) > 0)) {
      cutAbove.add(rows[i]);
    }
    for (const piece of rows[i]) below.set(piece.group, below.get(piece.group) - 1);
  }
  const rowTop = row => at(firstText(before, row[0].from[0])).y;
  const rowBottom = row => at(lastText(before, row[row.length - 1].from[1])).bottom;
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (rowBottom(rows[mid]) <= view.top) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  let next = low;
  while (next < rows.length && rowTop(rows[next]) < view.bottom) next++;
  rows.splice(next + 1);
  rows.splice(0, Math.max(low - 1, 0));

  const lines = [];
  let width = null;
  for (let i = 1; i < rows.length; i++) {
    if (!cutAbove.has(rows[i])) {
      continue;
    }
    const lastAbove = at(lastText(before, rows[i - 1][rows[i - 1].length - 1].from[1]));
    const firstBelow = at(firstText(before, rows[i][0].from[0]));
    const y = (lastAbove.bottom + firstBelow.y) / 2;
    width ??= rowsRight();
    lines.push({ orientation: 'horizontal', left: 0, top: y - CUT_LINE_PX / 2, width, height: CUT_LINE_PX });
  }

  return [...lines, ...verticalCut(before, rows, at, rowTop, rowBottom)];
}

// The cut between pieces side by side in the rows of cutLines(), as one
// connected line: a vertical part through each row's cut, through the
// character before the row's first piece of another group (the space
// between them), and where two rows in a row are cut at different places, a
// step across at the boundary between them, joining the part above to the
// part below. A row with no cut, such as one whose other half is blank,
// carries the line on straight, moved just clear of its text if it would
// cross it. No row with a cut, no line.
function verticalCut(before, rows, at, rowTop, rowBottom) {
  // Which side of the cut each group's pieces are on, from the rows with one.
  const sides = new Map();
  const cuts = rows.map(row => {
    const j = row.findIndex((piece, k) => k > 0 && piece.group !== row[k - 1].group);
    if (j === -1) {
      return null;
    }
    row.forEach((piece, k) => sides.set(piece.group, k < j ? 'before' : 'after'));
    const offset = firstText(before, row[j].from[0]);
    const first = at(offset);
    const previous = at(offset - 1);
    return Math.round(previous.y) === Math.round(first.y) ? (previous.x + first.x) / 2 : first.x;
  });
  let x = cuts.find(cut => cut !== null);
  if (x === undefined) {
    return [];
  }
  const xs = rows.map((row, i) => {
    if (cuts[i] !== null) {
      x = cuts[i];
      return x;
    }
    let clear = x;
    for (const piece of row) {
      const first = at(firstText(before, piece.from[0]));
      const last = at(lastText(before, piece.from[1]));
      const gap = (last.right - last.x) / 2;
      if (sides.get(piece.group) === 'before') {
        clear = Math.max(clear, last.right + gap);
      } else if (sides.get(piece.group) === 'after') {
        clear = Math.max(Math.min(clear, first.x - gap), CUT_LINE_PX / 2);
      }
    }
    return clear;
  });

  const lines = [];
  let part = { x: xs[0], top: rowTop(rows[0]) };
  for (let i = 1; i < rows.length; i++) {
    if (Math.abs(xs[i] - part.x) < 1) {
      continue;
    }
    const y = (rowBottom(rows[i - 1]) + rowTop(rows[i])) / 2;
    lines.push({ orientation: 'vertical', left: part.x - CUT_LINE_PX / 2, top: part.top, width: CUT_LINE_PX, height: y - part.top });
    const left = Math.min(part.x, xs[i]);
    lines.push({ orientation: 'step', left: left - CUT_LINE_PX / 2, top: y - CUT_LINE_PX / 2, width: Math.abs(xs[i] - part.x) + CUT_LINE_PX, height: CUT_LINE_PX });
    part = { x: xs[i], top: y };
  }
  const bottom = rowBottom(rows[rows.length - 1]);
  lines.push({ orientation: 'vertical', left: part.x - CUT_LINE_PX / 2, top: part.top, width: CUT_LINE_PX, height: bottom - part.top });
  return lines;
}

// Two measured characters on one line, the same distance apart in both texts.
const sameLine = (first, last, firstAfter, lastAfter) => Math.round(first.y) === Math.round(last.y)
  && Math.round(firstAfter.y) === Math.round(lastAfter.y)
  && Math.abs((last.x - first.x) - (lastAfter.x - firstAfter.x)) < 1;

// Splits a piece into runs of text that sit on one line both before and
// after the cut, with the same spacing in both, so each run can move
// rigidly from where it was to exactly where it lands. A piece that stays
// on one line is one run. Only the ends of each word are measured, unless
// a word too long for its line was broken inside it.
function fragmentsOf(plan, piece, beforeAt, afterAt) {
  const { before, after } = plan;
  // The piece's non-space characters, paired across the two texts, cut into
  // words wherever either text has a space.
  const words = [];
  let a = piece.to[0];
  for (let b = piece.from[0]; b < piece.from[1]; b++) {
    if (isSpace(before[b])) {
      continue;
    }
    while (isSpace(after[a])) a++;
    const startsWord = words.length === 0 || isSpace(before[b - 1]) || isSpace(after[a - 1]);
    if (startsWord) {
      words.push([]);
    }
    words[words.length - 1].push({ b, a });
    a++;
  }

  // Each word as one or more runs that keep to a line in both texts.
  const measure = ({ b, a }) => ({ b, a, before: beforeAt(b), after: afterAt(a) });
  const runs = [];
  for (const word of words) {
    const first = measure(word[0]);
    const last = word.length > 1 ? measure(word[word.length - 1]) : first;
    if (sameLine(first.before, last.before, first.after, last.after)) {
      runs.push({ first, last });
    } else {
      for (const pair of word) {
        const char = measure(pair);
        runs.push({ first: char, last: char });
      }
    }
  }

  // Runs join into one fragment while they stay on one line together, with
  // the same space between them in both texts.
  const fragments = [];
  for (const run of runs) {
    const current = fragments[fragments.length - 1];
    const joins = current
      && sameLine(current.first.before, run.first.before, current.first.after, run.first.after)
      && before.slice(current.last.b + 1, run.first.b) === after.slice(current.last.a + 1, run.first.a);
    if (joins) {
      current.last = run.last;
    } else {
      fragments.push({ ...run });
    }
  }
  // A fragment runs on over the spaces to the next one of the piece when that
  // starts later on the same line of `before`, so the highlight covers the
  // spaces between a piece's words even where the text after the cut wraps
  // it differently and it moves as several fragments (owner on the PR #110
  // preview). The spaces move with the words before them.
  return fragments.map(({ first, last }, k) => {
    const next = fragments[k + 1];
    const runsOn = next !== undefined
      && Math.round(next.first.before.y) === Math.round(first.before.y)
      && !before.slice(last.b + 1, next.first.b).includes('\n');
    const end = runsOn ? next.first.b : last.b + 1;
    return { text: before.slice(first.b, end), before: first.before, after: first.after };
  });
}

function pieceElement(piece, tint) {
  const el = document.createElement('span');
  el.className = `cut-piece cut-tint-${tint}`;
  el.dataset.from = piece.from.join(',');
  el.dataset.to = piece.to.join(',');
  if (piece.group !== null) {
    el.dataset.group = piece.group;
  }
  return el;
}

const ease = t => 0.5 - Math.cos(Math.PI * Math.min(Math.max(t, 0), 1)) / 2;
const mix = (from, to, t) => from + (to - from) * t;

// Draws every run of text where it was before the cut, and the cut lines
// undrawn, and returns the tick that plays the timeline's stages over them.
function stagedTick(stage, layer, moving, lines, timeline) {
  // Where a run's top-left corner is, from where its first character is.
  const probe = document.createElement('span');
  probe.className = 'cut-fragment';
  probe.textContent = 'M';
  stage.append(probe);
  const offset = charRect(document.createRange(), probe.firstChild, 0, stage.getBoundingClientRect());
  probe.remove();

  const runs = [];
  for (const { piece, tint, fragments } of moving) {
    const el = pieceElement(piece, tint);
    for (const fragment of fragments) {
      const run = document.createElement('span');
      run.className = 'cut-fragment';
      run.textContent = fragment.text;
      const from = { x: fragment.before.x - offset.x, y: fragment.before.y - offset.y };
      run.style.left = `${from.x}px`;
      run.style.top = `${from.y}px`;
      el.append(run);
      runs.push({ el: run, from, to: { x: fragment.after.x - offset.x, y: fragment.after.y - offset.y } });
    }
    stage.append(el);
  }

  const lineElements = lines.map(line => {
    const el = document.createElement('div');
    el.className = 'cut-line';
    el.dataset.cutLine = line.orientation;
    Object.assign(el.style, { left: `${line.left}px`, top: `${line.top}px`, width: `${line.width}px`, height: `${line.height}px` });
    stage.append(el);
    return el;
  });

  const { stages, total } = timeline;
  const [DRAW_LINES, HIGHLIGHT, CLEAR_LINES, MOVE, CLEAR] = ['draw-lines', 'highlight', 'clear-lines', 'move', 'clear'].map(timeline.index);
  // Only what changes is written, so the pauses cost next to nothing.
  const shown = { stage: null, highlight: null, drawn: null, lines: null, landed: false };
  return elapsed => {
    if (elapsed >= total) {
      return true;
    }
    let index = stages.length - 1;
    while (stages[index].start > elapsed) index--;
    const { name, start, ms } = stages[index];
    const k = ease((elapsed - start) / ms);
    // How far through the stage at `of` the animation is: 0 before it, 1 after it.
    const through = of => (index < of ? 0 : index === of ? k : 1);
    if (name !== shown.stage) {
      layer.dataset.stage = name;
      shown.stage = name;
    }

    const highlight = through(HIGHLIGHT) - through(CLEAR);
    if (highlight !== shown.highlight) {
      layer.style.setProperty('--cut-highlight', String(highlight));
      shown.highlight = highlight;
    }

    if (lineElements.length > 0) {
      const drawn = through(DRAW_LINES);
      if (drawn !== shown.drawn) {
        for (const el of lineElements) {
          el.style.transform = el.dataset.cutLine === 'vertical' ? `scaleY(${drawn})` : `scaleX(${drawn})`;
        }
        shown.drawn = drawn;
      }
      const opacity = 1 - through(CLEAR_LINES);
      if (opacity !== shown.lines) {
        layer.style.setProperty('--cut-lines', String(opacity));
        shown.lines = opacity;
      }
    }

    if (index === MOVE) {
      for (const run of runs) {
        run.el.style.transform = `translate(${mix(0, run.to.x - run.from.x, k)}px, ${mix(0, run.to.y - run.from.y, k)}px)`;
      }
    } else if (index > MOVE && !shown.landed) {
      // Placed with no transform, so its glyphs are drawn exactly as the
      // textarea's are and nothing shifts when the layer goes.
      for (const run of runs) {
        run.el.style.transform = '';
        run.el.style.left = `${run.to.x}px`;
        run.el.style.top = `${run.to.y}px`;
      }
      shown.landed = true;
    }
    return false;
  };
}
