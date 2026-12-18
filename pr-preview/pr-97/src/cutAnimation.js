import {
  CUT_ANIMATION_MS,
  CUT_ANIMATION_STEPS,
  CUT_SPLIT_GAP_PX,
  CUT_SPLIT_MIN_SCALE,
  MAX_MOVING_PIECES,
  TYPEWRITER_MS,
} from './constants.js';

// Plays a cut over the textarea (#82), from a plan made by planCutUp(). The
// textarea already holds the result: this only draws on top of it, in a
// display-only layer, and never reads which technique ran. The caller picks
// the style. Nothing here touches the DOM until playCutAnimation() runs, so
// the module imports in Node.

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

/**
 * The style a cut plays in: the one asked for, unless more pieces are on
 * screen than can be followed as they move, when the result is typed instead.
 * @param {'move'|'typewriter'} style
 * @param {number} visiblePieceCount - Pieces on screen, a group counting as one.
 * @returns {'move'|'typewriter'}
 */
export function chooseAnimationStyle(style, visiblePieceCount) {
  return visiblePieceCount > MAX_MOVING_PIECES ? 'typewriter' : style;
}

/**
 * Plays a cut over the textarea, which must already hold plan.after. The
 * textarea is hidden (not removed) while the layer shows, and comes back
 * when the animation ends or skip() is called.
 * @param {HTMLTextAreaElement} textarea
 * @param {{before: string, after: string, pieces: {from: number[], to: number[], group: string|null}[]}} plan
 * @param {'move'|'typewriter'} style - Before chooseAnimationStyle().
 * @returns {{skip: function(): void}} skip() ends it at once; safe to call
 *   more than once and after it has ended.
 */
export function playCutAnimation(textarea, plan, style) {
  const { layer, stage, view } = buildLayer(textarea);
  let frame = null;
  let ended = false;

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
    textarea.removeEventListener('scroll', follow);
    layer.remove();
    textarea.classList.remove(UNDER_LAYER_CLASS);
  }

  try {
    const tick = layOut(stage, view, plan, style, layer);
    textarea.classList.add(UNDER_LAYER_CLASS);
    textarea.addEventListener('scroll', follow, { passive: true });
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

// The layer, laid exactly over the textarea with its border and background,
// and a stage inside it where the textarea's text would be at its scroll position.
function buildLayer(textarea) {
  const computed = getComputedStyle(textarea);
  const parent = textarea.parentElement;
  const box = textarea.getBoundingClientRect();
  const parentBox = parent.getBoundingClientRect();
  const px = property => parseFloat(computed[property]) || 0;

  const layer = document.createElement('div');
  layer.className = 'cut-layer';
  layer.setAttribute('aria-hidden', 'true');
  for (const property of BOX_PROPERTIES) {
    layer.style[property] = computed[property];
  }
  Object.assign(layer.style, {
    left: `${box.left - parentBox.left - parent.clientLeft}px`,
    top: `${box.top - parentBox.top - parent.clientTop}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
  });

  const borders = px('borderLeftWidth') + px('borderRightWidth');
  const scrollbar = textarea.offsetWidth - textarea.clientWidth - borders;
  const stage = document.createElement('div');
  stage.className = 'cut-stage';
  for (const property of TEXT_PROPERTIES) {
    stage.style[property] = computed[property];
  }
  Object.assign(stage.style, {
    left: `${px('paddingLeft')}px`,
    top: `${px('paddingTop')}px`,
    width: `${box.width - borders - scrollbar - px('paddingLeft') - px('paddingRight')}px`,
    transform: `translate(${-textarea.scrollLeft}px, ${-textarea.scrollTop}px)`,
  });

  layer.append(stage);
  textarea.after(layer);
  // The part of the stage on screen, in the stage's own coordinates.
  const top = textarea.scrollTop - px('paddingTop');
  return { layer, stage, view: { top, bottom: top + textarea.clientHeight } };
}

// Lays out what the layer shows and returns its tick(elapsed), which draws
// the moment `elapsed` ms in and returns true once the animation is over.
function layOut(stage, view, plan, style, layer) {
  const byTo = [...plan.pieces].sort((a, b) => a.to[0] - b.to[0]);
  const afterText = addText(stage, plan.after);

  let chosen = style;
  let moving = null;
  if (style === 'move') {
    const beforeText = addText(stage, plan.before);
    const origin = stage.getBoundingClientRect();
    const beforeAt = charPositions(beforeText, origin);
    const afterAt = charPositions(afterText, origin);
    const shown = new Set([
      ...visiblePieces(plan.pieces, piece => piece.from, beforeAt, view),
      ...visiblePieces(byTo, piece => piece.to, afterAt, view),
    ]);
    chosen = chooseAnimationStyle(style, new Set([...shown].map(piece => piece.group ?? piece)).size);
    if (chosen === 'move') {
      moving = plan.pieces.filter(piece => shown.has(piece)).map(piece => ({
        piece,
        fragments: fragmentsOf(plan, piece, beforeAt, afterAt),
      }));
    }
    beforeText.remove();
  }
  layer.dataset.style = chosen;

  if (chosen === 'typewriter') {
    const origin = stage.getBoundingClientRect();
    afterText.classList.remove('cut-measure');
    const spans = typeOut(afterText, plan.after, visiblePieces(byTo, piece => piece.to, charPositions(afterText, origin), view));
    return typewriterTick(spans);
  }
  afterText.remove();
  return moveTick(stage, layer, moving);
}

// A block of text laid out as the textarea lays it out, hidden until shown.
// Each line is a block of its own, which lays out the same as one text (a
// line break always starts a new line) and keeps every measurement local
// to its line, so measuring doesn't slow down as the text grows.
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

const isSpace = character => /\s/.test(character);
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

function pieceElement(piece) {
  const el = document.createElement('span');
  el.className = 'cut-piece';
  el.dataset.from = piece.from.join(',');
  el.dataset.to = piece.to.join(',');
  if (piece.group !== null) {
    el.dataset.group = piece.group;
  }
  return el;
}

// Typewriter: the result, with the pieces on screen hidden until typed.
function typeOut(block, after, visible) {
  const content = document.createDocumentFragment();
  const spans = [];
  let cursor = 0;
  for (const piece of visible) {
    content.append(after.slice(cursor, piece.to[0]));
    const span = pieceElement(piece);
    span.classList.add('cut-pending');
    span.textContent = after.slice(piece.to[0], piece.to[1]);
    content.append(span);
    spans.push(span);
    cursor = piece.to[1];
  }
  content.append(after.slice(cursor));
  block.replaceChildren(content);
  return spans;
}

// Types the pieces on screen in `to` order, evenly over TYPEWRITER_MS.
function typewriterTick(spans) {
  let typed = 0;
  return elapsed => {
    const due = Math.min(spans.length, Math.ceil((elapsed / TYPEWRITER_MS) * spans.length));
    for (; typed < due; typed++) {
      spans[typed].classList.remove('cut-pending');
    }
    return elapsed >= TYPEWRITER_MS;
  };
}

const ease = t => 0.5 - Math.cos(Math.PI * Math.min(Math.max(t, 0), 1)) / 2;
const mix = (from, to, t) => from + (to - from) * t;

// Move: every run of text is drawn where it was before the cut; the pieces
// part, each group about its own center; then each run travels to where it
// is in the result, and rests there until the layer goes.
function moveTick(stage, layer, moving) {
  // Where a run's top-left corner is, from where its first character is.
  const probe = document.createElement('span');
  probe.className = 'cut-fragment';
  probe.textContent = 'M';
  stage.append(probe);
  const offset = charRect(document.createRange(), probe.firstChild, 0, stage.getBoundingClientRect());
  probe.remove();

  const units = new Map();
  const runs = [];
  for (const { piece, fragments } of moving) {
    const el = pieceElement(piece);
    const key = piece.group ?? piece;
    if (!units.has(key)) {
      units.set(key, { runs: [], tint: units.size % 2 });
    }
    const unit = units.get(key);
    el.classList.add(`cut-tint-${unit.tint}`);
    for (const fragment of fragments) {
      const run = document.createElement('span');
      run.className = 'cut-fragment';
      run.textContent = fragment.text;
      const from = { x: fragment.before.x - offset.x, y: fragment.before.y - offset.y };
      run.style.left = `${from.x}px`;
      run.style.top = `${from.y}px`;
      el.append(run);
      const entry = { el: run, from, to: { x: fragment.after.x - offset.x, y: fragment.after.y - offset.y }, unit };
      unit.runs.push(entry);
      runs.push(entry);
    }
    stage.append(el);
  }

  // Each group draws in about its own center, which opens a gap around it.
  for (const unit of units.values()) {
    const sizes = unit.runs.map(run => ({ w: run.el.offsetWidth, h: run.el.offsetHeight }));
    const left = Math.min(...unit.runs.map(run => run.from.x));
    const top = Math.min(...unit.runs.map(run => run.from.y));
    const right = Math.max(...unit.runs.map((run, i) => run.from.x + sizes[i].w));
    const bottom = Math.max(...unit.runs.map((run, i) => run.from.y + sizes[i].h));
    const scale = Math.min(Math.max(1 - (2 * CUT_SPLIT_GAP_PX) / Math.max(Math.min(right - left, bottom - top), 1), CUT_SPLIT_MIN_SCALE), 1);
    const center = { x: (left + right) / 2, y: (top + bottom) / 2 };
    unit.scale = scale;
    for (const run of unit.runs) {
      run.split = { x: center.x + (run.from.x - center.x) * scale, y: center.y + (run.from.y - center.y) * scale };
    }
  }

  const { split, move, join } = CUT_ANIMATION_STEPS;
  let shownStep = null;
  return elapsed => {
    const t = elapsed / CUT_ANIMATION_MS;
    const step = t < split ? 'show' : t < move ? 'split' : t < join ? 'move' : 'join';
    if (step !== shownStep) {
      layer.dataset.step = step;
      shownStep = step;
    }
    for (const run of runs) {
      if (step === 'join' && run.landed) {
        continue;
      }
      run.landed = step === 'join';
      let at = run.from;
      let scale = 1;
      if (step === 'split') {
        const k = ease((t - split) / (move - split));
        at = { x: mix(run.from.x, run.split.x, k), y: mix(run.from.y, run.split.y, k) };
        scale = mix(1, run.unit.scale, k);
      } else if (step === 'move') {
        const k = ease((t - move) / (join - move));
        at = { x: mix(run.split.x, run.to.x, k), y: mix(run.split.y, run.to.y, k) };
        scale = mix(run.unit.scale, 1, k);
      } else if (step === 'join') {
        // Placed with no transform, so its glyphs are drawn exactly as the
        // textarea's are and nothing shifts when the layer goes.
        run.el.style.transform = '';
        run.el.style.left = `${run.to.x}px`;
        run.el.style.top = `${run.to.y}px`;
        continue;
      }
      run.el.style.transform = `translate(${at.x - run.from.x}px, ${at.y - run.from.y}px) scale(${scale})`;
    }
    return t >= 1;
  };
}
