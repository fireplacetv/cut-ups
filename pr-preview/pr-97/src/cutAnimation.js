import { CUT_ANIMATION_MS, CUT_ANIMATION_STAGES, CUT_LINE_PX, CUT_TINT_COUNT } from './constants.js';

// Plays a cut over the textarea (#82), from a plan made by planCutUp(). The
// textarea already holds the result: this only draws on top of it, in a
// display-only layer, and never reads which technique ran. Every cut plays
// the same stages (CUT_ANIMATION_STAGES): its pieces are highlighted where
// they were, lines are drawn along the cuts between groups, the pieces move
// to where they land, and the highlight clears. Nothing here touches the DOM
// until playCutAnimation() runs, so the module imports in Node.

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

// Each stage with the moment it starts, in ms after the cut.
const STAGES = CUT_ANIMATION_STAGES.reduce((stages, { name, ms }) => {
  const start = stages.length === 0 ? 0 : stages[stages.length - 1].start + stages[stages.length - 1].ms;
  return [...stages, { name, ms, start }];
}, []);
const stageIndex = name => STAGES.findIndex(stage => stage.name === name);
const DRAW_LINES = stageIndex('draw-lines');
const MOVE = stageIndex('move');

/**
 * Plays a cut over the textarea, which must already hold plan.after. The
 * textarea is hidden (not removed) while the layer shows, and comes back
 * when the animation ends or skip() is called. A change to the textarea's
 * width ends it too, as its text is then laid out anew; a change to its
 * height alone (a phone's address bar) only refits the layer.
 * @param {HTMLTextAreaElement} textarea
 * @param {{before: string, after: string, pieces: {from: number[], to: number[], group: string|null}[]}} plan
 * @returns {{skip: function(): void}} skip() ends it at once; safe to call
 *   more than once and after it has ended.
 */
export function playCutAnimation(textarea, plan) {
  const { layer, stage, view } = buildLayer(textarea);
  const width = { outer: textarea.offsetWidth, inner: textarea.clientWidth };
  let frame = null;
  let ended = false;
  let resizes = null;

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
    const tick = layOut(stage, view, plan, layer);
    textarea.classList.add(UNDER_LAYER_CLASS);
    textarea.addEventListener('scroll', follow, { passive: true });
    resizes = new ResizeObserver(() => {
      if (textarea.offsetWidth !== width.outer || textarea.clientWidth !== width.inner) {
        end();
      } else {
        placeLayer(layer, textarea);
      }
    });
    resizes.observe(textarea);
    const start = performance.now();
    const step = () => {
      if (tick(performance.now() - start)) {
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
  // The part of the stage on screen, in the stage's own coordinates.
  const top = textarea.scrollTop - px('paddingTop');
  return { layer, stage, view: { top, bottom: top + textarea.clientHeight, width } };
}

// Lays out what the layer shows and returns its tick(elapsed), which draws
// the moment `elapsed` ms in and returns true once the animation is over.
// Only the pieces on screen before or after the cut are measured and drawn,
// so a long text costs no more than a short one.
function layOut(stage, view, plan, layer) {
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
  const lines = cutLines(plan.before, byFrom, beforeAt, view);
  beforeText.remove();
  afterText.remove();
  return stagedTick(stage, layer, moving, lines);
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
    lines.push({ start, node: el.firstChild });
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
  return { x: rect.left - origin.left, y: rect.top - origin.top, bottom: rect.bottom - origin.top };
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
// text starts on. Two rows in a row whose pieces share no group have a
// horizontal line between them, across the text. Two pieces side by side in
// a row with different groups have a vertical line between them, through
// the character before the second (the space between them), and it runs on
// through the next rows that have the same cut in the same place. Only the
// rows on screen, and one either side for the cuts at its edges, are measured.
function cutLines(before, byFrom, at, view) {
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
  for (let i = 1; i < rows.length; i++) {
    const above = new Set(rows[i - 1].map(piece => piece.group));
    if (rows[i].some(piece => above.has(piece.group))) {
      continue;
    }
    const lastAbove = at(lastText(before, rows[i - 1][rows[i - 1].length - 1].from[1]));
    const firstBelow = at(firstText(before, rows[i][0].from[0]));
    const y = (lastAbove.bottom + firstBelow.y) / 2;
    lines.push({ orientation: 'horizontal', left: 0, top: y - CUT_LINE_PX / 2, width: view.width, height: CUT_LINE_PX });
  }

  let open = [];
  for (const row of rows) {
    const cuts = [];
    for (let j = 1; j < row.length; j++) {
      if (row[j].group === row[j - 1].group) {
        continue;
      }
      const offset = firstText(before, row[j].from[0]);
      const first = at(offset);
      const previous = at(offset - 1);
      const x = Math.round(previous.y) === Math.round(first.y) ? (previous.x + first.x) / 2 : first.x;
      cuts.push({ x, top: first.y, bottom: first.bottom });
    }
    // A row with no cut, such as one whose other half is blank, leaves the lines running on.
    if (cuts.length === 0) {
      continue;
    }
    open = cuts.map(cut => {
      const line = open.find(candidate => Math.abs(candidate.x - cut.x) < 1);
      if (line) {
        line.bottom = cut.bottom;
        return line;
      }
      const created = { orientation: 'vertical', x: cut.x, top: cut.top, bottom: cut.bottom };
      lines.push(created);
      return created;
    });
  }
  return lines.map(line => (line.orientation === 'horizontal' ? line : {
    orientation: 'vertical', left: line.x - CUT_LINE_PX / 2, top: line.top, width: CUT_LINE_PX, height: line.bottom - line.top,
  }));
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
  return fragments.map(({ first, last }) => ({ text: before.slice(first.b, last.b + 1), before: first.before, after: first.after }));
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
// undrawn, and returns the tick that plays the stages over them.
function stagedTick(stage, layer, moving, lines) {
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

  // Only what changes is written, so the pauses cost next to nothing.
  const shown = { stage: null, highlight: null, drawn: null, landed: false };
  return elapsed => {
    if (elapsed >= CUT_ANIMATION_MS) {
      return true;
    }
    let index = STAGES.length - 1;
    while (STAGES[index].start > elapsed) index--;
    const { name, start, ms } = STAGES[index];
    const k = ease((elapsed - start) / ms);
    if (name !== shown.stage) {
      layer.dataset.stage = name;
      shown.stage = name;
    }

    const highlight = name === 'highlight' ? k : name === 'clear' ? 1 - k : 1;
    if (highlight !== shown.highlight) {
      layer.style.setProperty('--cut-highlight', String(highlight));
      shown.highlight = highlight;
    }

    const drawn = index < DRAW_LINES ? 0 : index === DRAW_LINES ? k : 1;
    if (drawn !== shown.drawn) {
      for (const el of lineElements) {
        el.style.transform = el.dataset.cutLine === 'horizontal' ? `scaleX(${drawn})` : `scaleY(${drawn})`;
      }
      shown.drawn = drawn;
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
