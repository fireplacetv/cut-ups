// Browser checks for the real page, run headless in CI on every PR.
// Every request to another site is aborted, so no test depends on the network.
//
// Run with every suite, in Docker: ./tests/docker-tests.sh
// Without Docker, setup once: npm run setup --prefix tests/browser
//                 then run:   node tests/browser/test-browser.js
// Where the browser download is blocked, set CHROMIUM_PATH first (see launch-options.js).
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { launchOptions } from './launch-options.js';
import {
  METHODS, DEFAULT_INPUT_TEXT, COPY_STATUS_CLEAR_MS,
  WIDTH_SLIDER_MIN, WIDTH_SLIDER_MAX, WIDTH_BUTTON_STEP, TOOLTIP_LONG_PRESS_MS, TOOLTIP_HOVER_DELAY_MS,
} from '../../src/constants.js';
// Read through the namespace, so constants a change has yet to add fail only the tests that use them.
import * as CONSTANTS from '../../src/constants.js';
import { cutUp, planCutUp, smartWrap, tokenize, wrapLongLines } from '../../src/cutup.js';

// How long a Random source's error stays up (#118 renamed it from WIKIPEDIA_STATUS_CLEAR_MS).
const { SOURCE_STATUS_CLEAR_MS } = CONSTANTS;

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const MIME_TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
// The bar's steps (#74): 375 is a small phone, where the bar scrolls; 768 has the
// techniques' short names and - / +; 1024 the techniques' names and the slider;
// 1280 and 1600 every name.
const VIEWPORT_WIDTHS = [375, 768, 1024, 1280, 1600];
// One status line plus padding is about 54px at 375px. #55's bug made it 144px.
const MAX_STATUS_HEIGHT_PX = 80;
const MIN_TARGET_PX = 44;
// Playwright's iPhone 13 Mini viewport: the phone layout applies at 600px and below.
const PHONE = { width: 375, height: 629 };
const DESKTOP = { width: 1280, height: 900 };
// Every size the bottom bar is tested at (#74): a small phone, a tablet upright
// and on its side, and two desktops.
const BAR_VIEWPORTS = [PHONE, { width: 768, height: 1024 }, { width: 1024, height: 768 }, DESKTOP, { width: 1600, height: 900 }];
// Short screens (#91), where the header gives way to the text and Help moves
// into the bar: Playwright's iPhone 13 Mini on its side, and the largest iPhone
// on its side. Every BAR_VIEWPORTS size is taller than SHORT_SCREEN.
const SHORT_SCREEN = '(max-height: 500px)';
const SHORT_VIEWPORTS = [{ width: 712, height: 327 }, { width: 932, height: 430 }];
const SHORT_PHONE = SHORT_VIEWPORTS[0];
const isShort = viewport => viewport.height <= 500;
// Where every button shows its full name and line width is the slider (#74).
const WIDE_VIEWPORTS = BAR_VIEWPORTS.filter(v => v.width >= 1280);
// Wider than a phone, where the page also fits the screen (#75).
const FIT_VIEWPORTS = [{ width: 768, height: 1024 }, { width: 1024, height: 768 }, DESKTOP];
const MAX_PHONE_HEADER_PX = 56;
const MAX_PHONE_BAR_PX = 64;
// Where the bar scrolls, the control cut off at its right edge shows at least
// this much, so it reads as cut off rather than as a stray line behind the fade.
const MIN_CUT_OFF_SHOWN_PX = 12;
// The bar fits without scrolling from here up (#74): a tablet upright and wider.
const MIN_UNSCROLLED_BAR_WIDTH = 768;
// Part way through a long press, before the tooltip may show.
const BEFORE_LONG_PRESS_MS = 300;
// The bar that holds every control, docked to the bottom of the screen at every
// width (#74), and the part of it that scrolls sideways where it doesn't fit.
const BAR = '.control-bar';
const BAR_SCROLLER = '.controls-panel';
// The bar's six sections, left to right, which is also the page's order (#84):
// the format before the cuts it governs, and Clear on its own at the end. Line
// width is the slider where the bar has room and - / + where it doesn't.
// help: short screens (#91) start the bar with a Help section of its own.
const barSections = (slider, { help = false } = {}) => [
  ...(help ? [['barHelpButton']] : []),
  ['undoButton', 'redoButton'],
  ['sourceButton', 'sourceMenuButton'],
  [...(slider ? ['widthSlider'] : ['widthNarrower', 'widthWider']), 'wrapButton'],
  METHODS,
  ['copyButton', 'downloadButton'],
  ['clearButton'],
];
// Each section's group name, in the same order.
const BAR_SECTION_NAMES = ['History', 'Source', 'Format', 'Technique', 'Output', 'Clear'];
// The section names at a viewport: with "Help" first on short screens only (#91).
const barSectionNames = viewport => (isShort(viewport) ? ['Help', ...BAR_SECTION_NAMES] : BAR_SECTION_NAMES);
const COUNT_WORDS = { 5: 'five', 6: 'six', 7: 'seven' };
// What each button shows beside its icon at 1280px and up, in the bar's order.
const FULL_LABELS = {
  undoButton: 'Undo', redoButton: 'Redo', sourceButton: 'Random Wikipedia', sourceMenuButton: '', wrapButton: 'Wrap Text',
  quadrant: 'Quadrant', 'fold-in': 'Fold-In', 'line-shuffle': 'Lines', 'sentence-shuffle': 'Sentences', 'word-scramble': 'Words',
  copyButton: 'Copy', downloadButton: 'Download', clearButton: 'Clear',
};
// The techniques' short names under their icons on phones.
const SHORT_LABELS = { quadrant: 'Quad', 'fold-in': 'Fold', 'line-shuffle': 'Lines', 'sentence-shuffle': 'Sent.', 'word-scramble': 'Words' };
// Each control's full name, which its tooltip shows (#74).
const FULL_NAMES = {
  undoButton: 'Undo', redoButton: 'Redo', sourceButton: 'Random Wikipedia', sourceMenuButton: 'Choose source',
  quadrant: 'Quadrant', 'fold-in': 'Fold-In', 'line-shuffle': 'Line Shuffle', 'sentence-shuffle': 'Sentence Shuffle', 'word-scramble': 'Word Scramble',
  widthSlider: 'Line width', widthNarrower: 'Narrower lines', widthWider: 'Wider lines', wrapButton: 'Wrap Text',
  copyButton: 'Copy', clearButton: 'Clear', downloadButton: 'Download .txt',
};
// Each bar control's full tooltip text, where it is more than its name (#85):
// a technique's name and a one-line description of what it does, and Clear's
// undo hint, each after a line break. Every other tooltip is FULL_NAMES alone.
const TOOLTIP_TEXT = {
  quadrant: 'Quadrant\nShuffles the four quarters of the text',
  'fold-in': 'Fold-In\nInterleaves the lines of the two halves',
  'line-shuffle': 'Line Shuffle\nShuffles the order of the lines',
  'sentence-shuffle': 'Sentence Shuffle\nShuffles the order of the sentences',
  'word-scramble': 'Word Scramble\nShuffles the order of the words',
  clearButton: 'Clear\nUndo brings it back',
};
// Every bar control's aria-label, which #85's tooltips leave as they were.
// The slider has none: its <label> names it.
const ARIA_LABELS = {
  undoButton: 'Undo', redoButton: 'Redo', sourceButton: 'Random Wikipedia', sourceMenuButton: 'Choose source',
  widthNarrower: 'Narrower lines', widthWider: 'Wider lines', wrapButton: 'Wrap Text',
  quadrant: 'Quadrant: wraps text into a 2D grid and shuffles the 4 quadrants',
  'fold-in': 'Fold-In: splits text by lines and interleaves them together',
  'line-shuffle': 'Line Shuffle: cuts text into lines and randomly shuffles them',
  'sentence-shuffle': 'Sentence Shuffle: cuts text into sentences and randomly shuffles them',
  'word-scramble': 'Word Scramble: cuts text into words and randomly shuffles them',
  copyButton: 'Copy', downloadButton: 'Download .txt', clearButton: 'Clear',
};
const STATUSES = ['sourceStatus', 'copyStatus'];
const LONG_TEXT = Array(10).fill(DEFAULT_INPUT_TEXT).join('\n\n');
// The textarea's share of the screen on phones (#75), and how close it sits to the header and the bar.
const MIN_PHONE_TEXT_SHARE = 0.7;
const MAX_PHONE_TEXT_GAP_PX = 16;
// Below 16px iOS zooms the page when the textarea is focused.
const MIN_PHONE_TEXT_FONT_PX = 16;
const TEXT_ACTION_BUTTONS = ['undoButton', 'redoButton', 'copyButton', 'clearButton', 'downloadButton'].map(id => [id, FULL_NAMES[id]]);

// The selector for a control named by its id, or by data-method for a technique.
const control = id => (METHODS.includes(id) ? `[data-method="${id}"]` : `#${id}`);

function startServer() {
  const server = createServer(async (req, res) => {
    // normalize() of an absolute path folds away every `..`, so this stays inside REPO_ROOT.
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
    try {
      const body = await readFile(join(REPO_ROOT, path));
      res.writeHead(200, { 'Content-Type': MIME_TYPES[extname(path)] ?? 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// Opens a page with every non-local request aborted, so every Random source
// shows its error status and no test depends on the network.
// clock: run the page's timers on Playwright's fake clock, which only moves when the test moves it.
// clock: 'paused' also stops it following real time, which an installed clock otherwise does, so a
// test can look at an animation at exactly the moment it chooses (#82).
// reducedMotion: 'reduce' to ask for no animation, as prefers-reduced-motion does.
async function openPage(browser, baseUrl, { width = 1280, height = 900, path = '/index.html', hasTouch = false, clock = false, reducedMotion = 'no-preference' } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch, reducedMotion });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseUrl });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  const externalRequests = [];
  page.on('pageerror', err => errors.push(err.message));
  page.on('console', msg => {
    // An aborted source fetch logs errors on purpose; a failed local file does not.
    const expected = /^(Wikipedia|Wikisource|Federal Register) fetch error/.test(msg.text()) || !msg.location().url.startsWith(baseUrl);
    if (msg.type() === 'error' && !expected) {
      errors.push(msg.text());
    }
  });
  await page.route('**/*', route => {
    if (route.request().url().startsWith(baseUrl)) {
      return route.continue();
    }
    externalRequests.push(route.request().url());
    return route.abort();
  });
  // Every page starts from the same random sequence, so each test sees the same
  // cuts on every run. Quadrant's shuffle can leave all four quarters in place
  // (1 time in 24), and on text whose lines are already clean that returns the
  // text as it was, which plays no animation (#99); a test that seeds its own
  // sequence (seedPageRandom()) replaces this one.
  await page.addInitScript(([source, seed]) => { Math.random = (0, eval)(source)(seed); }, [SEEDED_RANDOM.toString(), PAGE_RANDOM_SEED]);
  await page.goto(`${baseUrl}${path}`);
  if (path === '/index.html') {
    await page.waitForFunction(() => document.getElementById('input').value.length > 0);
  }
  if (clock) {
    await page.clock.install();
  }
  if (clock === 'paused') {
    await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1);
  }
  return { page, context, errors, externalRequests };
}

// The button is disabled while the fetch runs, then shows the error status.
// The error clears itself after SOURCE_STATUS_CLEAR_MS, so the test must
// set clock: true: on a slow runner the real timer could clear it before the
// test has looked at it.
async function showWikipediaStatus(page) {
  await page.click('#sourceButton');
  await page.waitForFunction(() => !document.getElementById('sourceButton').disabled);
  assert(await sourceStatusText(page) === WIKIPEDIA_ERROR, `the status reads "${await sourceStatusText(page)}" after a failed fetch`);
}

// Holds every Wikipedia request from now on until release() is called, then
// aborts it, so Random Wikipedia stays loading for as long as a test needs.
async function holdWikipedia(page) {
  let release;
  const released = new Promise(resolve => { release = resolve; });
  await page.route(url => url.hostname.endsWith('wikipedia.org'), async route => {
    await released;
    await route.abort();
  });
  return release;
}

const WIKIPEDIA_ERROR = 'Could not load a Wikipedia article. Try again.';
const WIKIPEDIA_LOADING = 'Loading random article…';
const statusText = (page, id) => page.textContent(`#${id}`);
const sourceStatusText = page => statusText(page, 'sourceStatus');

// The Wikipedia error is still up just before SOURCE_STATUS_CLEAR_MS, and gone at it.
async function checkErrorClears(page, when) {
  await page.clock.runFor(SOURCE_STATUS_CLEAR_MS - 100);
  assert(await sourceStatusText(page) === WIKIPEDIA_ERROR, `${when}: the error cleared before it could be read (status: "${await sourceStatusText(page)}")`);
  await page.clock.runFor(100);
  assert(await sourceStatusText(page) === '', `${when}: the status still reads "${await sourceStatusText(page)}" ${SOURCE_STATUS_CLEAR_MS}ms after the error`);
}

async function checkLayout(page, when) {
  const { scrollWidth, innerWidth, offscreen, statusHeight } = await page.evaluate(layerSelector => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
    // Anything past the right edge, which `overflow-x: hidden` would hide
    // from the scrollWidth check (#50's status was off-screen). The
    // exceptions are content of a sideways-scrolling container that is itself
    // on screen, such as the bar (#74), as far as scrolling it reaches, and
    // content of the cut layer, which clips it (#112).
    // A fixed element (or one inside a fixed element) below the scroller
    // doesn't move when it scrolls, so it gets no exception.
    offscreen: [...document.body.querySelectorAll('*')]
      .filter(el => el.getClientRects().length > 0 && el.getBoundingClientRect().right > window.innerWidth + 0.5)
      .filter(el => {
        for (let a = el; a.parentElement; a = a.parentElement) {
          if (getComputedStyle(a).position === 'fixed') {
            return true;
          }
          // The cut layer clips what it draws to the text area's box, which
          // checkLayerInsideText() checks, so a piece of a line wider than the
          // text area (#112) shows nothing past the layer's side.
          if (a.matches(layerSelector)) {
            return a.getBoundingClientRect().right > window.innerWidth + 0.5;
          }
          const s = a.parentElement;
          const scrolls = ['auto', 'scroll'].includes(getComputedStyle(s).overflowX) && s.scrollWidth > s.clientWidth;
          if (scrolls) {
            const room = s.scrollWidth - s.clientWidth - s.scrollLeft;
            const sRight = s.getBoundingClientRect().right;
            return sRight > window.innerWidth + 0.5 || el.getBoundingClientRect().right - room > sRight + 0.5;
          }
        }
        return true;
      })
      .map(el => el.id || el.className || el.tagName),
    statusHeight: document.getElementById('sourceStatus').getBoundingClientRect().height,
  }), CUT_LAYER);
  assert(scrollWidth <= innerWidth, `${when}: page is ${scrollWidth}px wide in a ${innerWidth}px viewport`);
  assert(offscreen.length === 0, `${when}: past the right edge: ${offscreen.join(', ')}`);
  assert(statusHeight <= MAX_STATUS_HEIGHT_PX, `${when}: status is ${statusHeight}px tall`);
}

// Bounding box of an element, or null when it has no box (display: none).
function box(page, selector) {
  return page.$eval(selector, el => {
    if (el.getClientRects().length === 0) {
      return null;
    }
    const { top, bottom, left, right, width, height } = el.getBoundingClientRect();
    return { top, bottom, left, right, width, height };
  });
}

// The bar's displayed buttons and inputs in page order, with their boxes,
// visible text and whether their icon shows.
function barControls(page) {
  return page.$eval(BAR_SCROLLER, el => [...el.querySelectorAll('button, input')]
    .filter(c => c.getClientRects().length > 0)
    .map(c => {
      const { top, bottom, left, right, width, height } = c.getBoundingClientRect();
      const icon = c.querySelector('svg')?.getBoundingClientRect();
      // Its words, leaving out the icon (Words' icon is drawn with SVG letters).
      const text = [...c.childNodes]
        .filter(n => n.nodeName.toLowerCase() !== 'svg')
        .map(n => (n.nodeType === Node.TEXT_NODE ? n.textContent : n.checkVisibility() ? n.innerText : ''))
        .join('').trim();
      return {
        id: c.id || c.dataset.method, top, bottom, left, right, width, height,
        text, icon: !!icon && icon.width > 0 && icon.height > 0,
        fits: c.scrollWidth <= c.clientWidth, enabled: !c.disabled,
        // Where it sits in the bar's scrolled content, so it doesn't depend on scrollLeft.
        x: left + el.scrollLeft,
      };
    }));
}

// The one tooltip on screen, or null when none is.
function visibleTooltip(page) {
  return page.evaluate(() => {
    const shown = [...document.querySelectorAll('[role="tooltip"]')].filter(el => el.checkVisibility());
    if (shown.length !== 1) {
      return shown.length === 0 ? null : { count: shown.length };
    }
    const { top, bottom, left, right } = shown[0].getBoundingClientRect();
    return { count: 1, text: shown[0].innerText.trim(), top, bottom, left, right };
  });
}

// The text a control's tooltip shows: TOOLTIP_TEXT, or else its full name.
async function tooltipTextFor(page, id) {
  // The slider's tooltip is its <label>, which also shows the width.
  if (id === 'widthSlider') {
    return `${FULL_NAMES[id]}: ${await page.inputValue('#widthSlider')}ch`;
  }
  return TOOLTIP_TEXT[id] ?? FULL_NAMES[id];
}

// Waits for a tooltip that reads exactly the control's text, line break and
// all, and checks no line wraps, it is hidden from screen readers, and it is
// fully on screen above the bar. A technique's aria-label goes on to describe
// it for screen readers; its tooltip is its name and a description (#79, #85).
async function checkTooltipFor(page, id, when) {
  const expected = await tooltipTextFor(page, id);
  const lines = expected.split('\n');
  try {
    // innerText keeps the line break as it is shown.
    await page.waitForFunction(n => [...document.querySelectorAll('[role="tooltip"]')]
      .some(el => el.checkVisibility() && el.innerText.trim() === n), expected, { timeout: 2000 });
  } catch {
    const tip = await visibleTooltip(page);
    throw new Error(`${when}: no tooltip for ${id} reading exactly ${JSON.stringify(expected)} (showing: ${tip ? JSON.stringify(tip.text) : 'none'})`);
  }
  const { tips, barTop, viewport, label } = await page.evaluate(([barSel, controlSel]) => ({
    tips: [...document.querySelectorAll('[role="tooltip"]')].filter(el => el.checkVisibility()).map(el => {
      const { top, bottom, left, right } = el.getBoundingClientRect();
      // The rows its text takes on screen: more than its lines means a line wrapped.
      const rows = new Set();
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const range = document.createRange();
        range.selectNodeContents(walker.currentNode);
        [...range.getClientRects()].filter(r => r.width > 0).forEach(r => rows.add(Math.round(r.top)));
      }
      return { text: el.innerText.trim(), rows: rows.size, hidden: el.closest('[aria-hidden="true"]') !== null, top, bottom, left, right };
    }),
    barTop: document.querySelector(barSel).getBoundingClientRect().top,
    viewport: { innerWidth: window.innerWidth, innerHeight: window.innerHeight },
    label: document.querySelector(controlSel).getAttribute('aria-label'),
  }), [BAR, control(id)]);
  assert(tips.length === 1, `${when}: ${tips.length} tooltips are showing`);
  const [tip] = tips;
  assert(tip.text === expected, `${when}: the tooltip reads ${JSON.stringify(tip.text)}, not ${JSON.stringify(expected)}`);
  assert(tip.rows === lines.length, `${when}: the tooltip's ${lines.length} line(s) take ${tip.rows} rows, so a line wraps`);
  assert(tip.hidden, `${when}: the tooltip is not aria-hidden, so screen readers read it`);
  assert(label === null || METHODS.includes(id) || lines[0] === label, `${when}: the tooltip's name is "${lines[0]}", the aria-label "${label}"`);
  checkInViewport(tip, viewport, 'the tooltip', when);
  assert(tip.bottom <= barTop + 0.5, `${when}: the tooltip ends at ${tip.bottom}px, below the bar's top at ${barTop}px`);
}

// The middle of a bar control, scrolled on screen first as a swipe would
// where the bar is cut off at the right edge.
async function centerOf(page, id) {
  await page.$eval(control(id), el => el.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
  const target = await box(page, control(id));
  return { x: target.left + target.width / 2, y: target.top + target.height / 2 };
}

// Holds a touch on a control past TOOLTIP_LONG_PRESS_MS, checking no tooltip
// shows before then, that its tooltip shows after, and that it hides once
// the touch ends. Needs a page with hasTouch and clock.
async function longPress(page, cdp, id) {
  const point = await centerOf(page, id);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  await page.clock.runFor(BEFORE_LONG_PRESS_MS);
  assert(await visibleTooltip(page) === null, `${BEFORE_LONG_PRESS_MS}ms into a press on ${id}, before the long press, a tooltip shows "${(await visibleTooltip(page))?.text}"`);
  await page.clock.runFor(TOOLTIP_LONG_PRESS_MS);
  await checkTooltipFor(page, id, `long press on ${id}`);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await checkNoTooltip(page, `after the long press on ${id} ended`);
  await page.clock.runFor(300);
}

function checkInViewport(rect, { innerWidth, innerHeight }, what, when) {
  assert(rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight,
    `${when}: ${what} (${rect.left},${rect.top})-(${rect.right},${rect.bottom}) is not inside the ${innerWidth}x${innerHeight} viewport`);
}

const nextFrame = page => page.evaluate(() => new Promise(requestAnimationFrame));

// Presses Tab from `start` until focus leaves the bar, and returns each bar
// control it reached, with where it was on screen once a frame had passed.
async function tabThroughBar(page, start) {
  await page.focus(start);
  const reached = [];
  // Bounded, so focus that never leaves the bar fails a test instead of hanging.
  for (let i = 0; i <= barSections(false, { help: true }).flat().length; i++) {
    await page.keyboard.press('Tab');
    await nextFrame(page);
    const focused = await page.evaluate(sel => {
      const el = document.activeElement;
      const { left, right } = el.getBoundingClientRect();
      return { id: el.id || el.dataset.method, inBar: document.querySelector(sel).contains(el), left, right };
    }, BAR);
    if (!focused.inBar) {
      break;
    }
    reached.push(focused);
  }
  return reached;
}

// Presses Tab until focus is on the bar control `id`, checking the tooltip of
// each control it passes on the way. Bounded, like tabThroughBar().
async function tabTo(page, id) {
  for (let i = 0; i <= barSections(false).flat().length; i++) {
    await page.keyboard.press('Tab');
    const focused = await page.evaluate(() => document.activeElement.id || document.activeElement.dataset.method);
    await checkTooltipFor(page, focused, `Tab to ${focused}`);
    if (focused === id) {
      return;
    }
  }
  throw new Error(`Tab never reached ${id}`);
}

async function checkNoTooltip(page, when) {
  try {
    await page.waitForFunction(() => ![...document.querySelectorAll('[role="tooltip"]')].some(el => el.checkVisibility()), null, { timeout: 2000 });
  } catch {
    throw new Error(`${when}: a tooltip still shows "${(await visibleTooltip(page))?.text}"`);
  }
}

// The name Chromium itself gives an element, from its accessibility tree.
// Playwright's own role engine still finds a name from a display: none
// <label for>, which Chromium drops, so it can't be used for this. Compare
// case-insensitively: a displayed label's CSS uppercase is in the name.
async function accessibleName(page, selector) {
  const cdp = await page.context().newCDPSession(page);
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
  const { nodes } = await cdp.send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false });
  await cdp.detach();
  return nodes[0]?.name?.value;
}

async function checkPageDoesNotScroll(page, when) {
  const { scrollHeight, innerHeight } = await page.evaluate(() => ({
    scrollHeight: document.documentElement.scrollHeight, innerHeight: window.innerHeight,
  }));
  assert(scrollHeight <= innerHeight, `${when}: the page is ${scrollHeight}px tall in a ${innerHeight}px viewport`);
}

// minShare: the least share of the screen the textarea must take, checked on phones only.
// On short screens the header is not shown (#91), so the text starts at the top of the screen.
async function checkTextFillsScreen(page, when, { minShare = MIN_PHONE_TEXT_SHARE } = {}) {
  const [header, bar, text] = [await box(page, '.app-header'), await box(page, BAR), await box(page, '#input')];
  const { innerHeight, short } = await page.evaluate(query => ({ innerHeight: window.innerHeight, short: matchMedia(query).matches }), SHORT_SCREEN);
  assert(header || short, `${when}: the header is not displayed`);
  const above = header ? header.bottom : 0;
  assert(Math.abs(text.top - above) <= MAX_PHONE_TEXT_GAP_PX, `${when}: the text starts at ${text.top}px, ${header ? 'the header ends' : 'the screen starts'} at ${above}px`);
  assert(text.bottom <= bar.top && bar.top - text.bottom <= MAX_PHONE_TEXT_GAP_PX, `${when}: the text ends at ${text.bottom}px, the bar starts at ${bar.top}px`);
  assert(text.height >= minShare * innerHeight, `${when}: the text is ${text.height}px tall in a ${innerHeight}px viewport`);
}

function overlapVertically(a, b) {
  return a.top < b.bottom && b.top < a.bottom;
}

// The text area scrolls sideways instead of wrapping a line for display (#112).
// One line far wider than the text area at any width, with spaces it could wrap at.
const WIDE_LINE = Array(30).fill('wide line').join(' ');
const WIDE_TEXT = `${WIDE_LINE}\nshort line`;
// Enough short lines that the text area scrolls down whatever it holds, so
// scrollHeight measures the text and not the text area's own height.
const ROW_FILLER = Array(80).fill('x');
// Lines of up to 200 characters, wider than the text area at any width, so Quadrant's result is too.
const WIDE_QUADRANT_TEXT = wrapLongLines(Array(150).fill('alpha beta gamma delta epsilon').join(' '), 200);

// How #input shows its current text: whether it scrolls sideways, and its
// scrollHeight next to that of the same number of one-character lines, which
// match only when every line of the text takes one row. Its value is put back.
function textRows(page) {
  return page.evaluate(filler => {
    const input = document.getElementById('input');
    const text = input.value;
    const { scrollWidth, clientWidth } = input;
    input.value = [text, ...filler].join('\n');
    const height = input.scrollHeight;
    input.value = [...text.split('\n').map(() => 'x'), ...filler].join('\n');
    const oneRowEach = input.scrollHeight;
    input.value = text;
    return { scrollWidth, clientWidth, height, oneRowEach };
  }, ROW_FILLER);
}

// Each line of #input's text takes one row, and the longest scrolls the text area sideways.
async function checkNoSoftWrap(page, when) {
  const rows = await textRows(page);
  assert(rows.scrollWidth > rows.clientWidth, `${when}: the text area does not scroll sideways (scrollWidth ${rows.scrollWidth}px, clientWidth ${rows.clientWidth}px)`);
  assert(rows.height === rows.oneRowEach, `${when}: the text is ${rows.height}px tall, ${rows.oneRowEach}px with one row per line, so a line wraps`);
}

// Long lines are wrapped on load, paste, Random Wikipedia and line cuts (#89).
const LONG_PARAGRAPH = 'Pasted prose usually arrives as one long line per paragraph, so it has to be wrapped to the line width before the line methods can cut it into anything worth shuffling.';
const longestLine = text => Math.max(...text.split('\n').map(line => line.length));
const wordsOf = text => text.split(/\s+/).filter(Boolean).join(' ');

// Moves the line width slider (hidden below 1280px, but still the one source of the width).
async function setWidth(page, width) {
  await page.$eval('#widthSlider', (slider, value) => {
    slider.value = String(value);
    slider.dispatchEvent(new Event('input'));
  }, width);
  assert(await page.textContent('#widthValue') === String(width), `the width shows ${await page.textContent('#widthValue')}, not ${width}`);
}

// A Wikipedia API response with one article whose lead is a single long line.
const MOCK_ARTICLE_TITLE = 'Mock Article';
const MOCK_ARTICLE_LEAD = Array(12).fill('The mock article has one long line per paragraph, as Wikipedia extracts do.').join(' ');
async function mockWikipedia(page) {
  await page.route(url => url.hostname.endsWith('wikipedia.org'), route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    headers: { 'Access-Control-Allow-Origin': '*' },
    body: JSON.stringify({ query: { pages: { 1: { title: MOCK_ARTICLE_TITLE, extract: MOCK_ARTICLE_LEAD } } } }),
  }));
}

// The Random button's sources, in the order its menu lists them (#118, #119,
// #120), each with the host its requests go to and its status texts.
const SOURCES = [
  { name: 'Wikipedia', host: 'wikipedia.org', loading: WIKIPEDIA_LOADING, error: WIKIPEDIA_ERROR },
  { name: 'Wikisource', host: 'wikisource.org', loading: 'Loading random text…', error: 'Could not load a Wikisource text. Try again.' },
  { name: 'Federal Register', host: 'federalregister.gov', loading: 'Loading Federal Register…', error: 'Could not load from the Federal Register. Try again.' },
];
const sourceNamed = name => SOURCES.find(s => s.name === name);
const hostOf = url => new URL(url).hostname;

// The source menu as the page shows it (#118): how many menus are displayed,
// the chevron's aria-expanded, the open menu's box, and each item's name,
// aria-checked, box and whether it is the topmost element at its center.
function sourceMenuState(page) {
  return page.evaluate(() => {
    const rect = el => { const { top, bottom, left, right, width, height } = el.getBoundingClientRect(); return { top, bottom, left, right, width, height }; };
    const menus = [...document.querySelectorAll('[role="menu"]')].filter(m => m.checkVisibility());
    const menu = menus[0];
    const active = document.activeElement;
    return {
      count: menus.length,
      expanded: document.getElementById('sourceMenuButton').getAttribute('aria-expanded'),
      box: menu ? rect(menu) : null,
      items: menu ? [...menu.querySelectorAll('[role="menuitemradio"]')].map(item => {
        const r = rect(item);
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return { name: item.textContent.trim(), checked: item.getAttribute('aria-checked'), ...r, topmost: !!hit && item.contains(hit) };
      }) : [],
      focus: active?.getAttribute('role') === 'menuitemradio' ? `item:${active.textContent.trim()}` : active?.id ?? '',
    };
  });
}

async function openSourceMenu(page) {
  await page.click('#sourceMenuButton');
  const state = await sourceMenuState(page);
  assert(state.count === 1 && state.expanded === 'true', `after a click on the chevron ${state.count} menus show and aria-expanded is "${state.expanded}"`);
  return state;
}

async function checkSourceMenuClosed(page, when) {
  const state = await sourceMenuState(page);
  assert(state.count === 0, `${when}: the source menu still shows`);
  assert(state.expanded === 'false', `${when}: the chevron's aria-expanded is "${state.expanded}"`);
  return state;
}

const sourceControlsEnabled = () => !document.getElementById('sourceButton').disabled && !document.getElementById('sourceMenuButton').disabled;

// Call before choosing from the source menu (#118) with the mouse or the
// keyboard. The returned check(name, how) asserts that choosing `name` only
// selected it: the menu closed, focus is on #sourceButton, which reads
// "Random <name>" as its label and aria-label, and nothing was inserted (the
// text and Undo are as they were, no request went out, #sourceStatus is
// empty and the source controls are enabled).
async function watchSourceChoice(page) {
  const text = await page.inputValue('#input');
  const undoDisabled = await page.isDisabled('#undoButton');
  const requests = [];
  const onRequest = request => {
    if (hostOf(request.url()) !== '127.0.0.1') {
      requests.push(request.url());
    }
  };
  page.on('request', onRequest);
  return async (name, how) => {
    const when = `after choosing ${name} ${how}`;
    const state = await checkSourceMenuClosed(page, when);
    assert(await sourceStatusText(page) === '', `${when} the status reads "${await sourceStatusText(page)}", but choosing inserts nothing`);
    assert(await page.evaluate(sourceControlsEnabled), `${when} a source control is disabled, as if a fetch had started`);
    assert(await page.inputValue('#input') === text, `${when} the text changed, but choosing inserts nothing`);
    assert(await page.isDisabled('#undoButton') === undoDisabled, `${when} Undo went from ${undoDisabled ? 'disabled' : 'enabled'} to ${undoDisabled ? 'enabled' : 'disabled'}`);
    page.off('request', onRequest);
    assert(requests.length === 0, `${when} requested ${requests.join(', ')}, but choosing inserts nothing`);
    const label = await page.$eval('#sourceButton', el => ({ text: el.querySelector('.btn-label')?.innerText.trim(), aria: el.getAttribute('aria-label') }));
    const expected = `Random ${name}`;
    assert(label.text === expected && label.aria === expected, `${when} #sourceButton shows "${label.text}" and is named "${label.aria}"`);
    assert(state.focus === 'sourceButton', `${when} focus is on "${state.focus || 'the page'}", not #sourceButton`);
  };
}

// Chooses a source from the menu with the mouse and checks that only selected it.
async function chooseSource(page, name) {
  const checkChoice = await watchSourceChoice(page);
  await openSourceMenu(page);
  await page.getByRole('menuitemradio', { name, exact: true }).click();
  await checkChoice(name, 'from the menu');
}

// Clicks #sourceButton and waits for its insert to finish.
async function insertFromSource(page) {
  await page.click('#sourceButton');
  await page.waitForFunction(sourceControlsEnabled);
}

// Records every request to another site, aborted or not. startServer() listens on 127.0.0.1.
function recordExternalRequests(page) {
  const urls = [];
  page.on('request', request => {
    if (hostOf(request.url()) !== '127.0.0.1') {
      urls.push(request.url());
    }
  });
  return urls;
}

// Holds every request to `host` from now on until release() is called, then
// aborts it, as holdWikipedia() does.
async function holdHost(page, host) {
  let release;
  const released = new Promise(resolve => { release = resolve; });
  await page.route(url => url.hostname.endsWith(host), async route => {
    await released;
    await route.abort();
  });
  return release;
}

const fulfillJson = (route, body) => route.fulfill({
  status: 200,
  contentType: 'application/json',
  headers: { 'Access-Control-Allow-Origin': '*' },
  body: JSON.stringify(body),
});

// A Wikisource page (#119) whose one paragraph is a single long line of more
// than WIKISOURCE_MIN_WORDS words, under a header the cleanup removes.
const MOCK_WIKISOURCE_TITLE = 'Mock Work/Chapter One';
const MOCK_WIKISOURCE_HEADING = 'Mock Work — Chapter One';
const MOCK_WIKISOURCE_PARAGRAPH = Array(17).fill('The mock chapter is one long line, as Wikisource paragraphs are.').join(' ');
async function mockWikisource(page) {
  await page.route(url => url.hostname.endsWith('wikisource.org'), route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get('list') === 'random') {
      return fulfillJson(route, { query: { random: [{ id: 7, ns: 0, title: MOCK_WIKISOURCE_TITLE }] } });
    }
    return fulfillJson(route, {
      parse: {
        title: MOCK_WIKISOURCE_TITLE,
        pageid: 7,
        text: `<div class="mw-parser-output"><div class="ws-header ws-noexport">Mock Work by Nobody</div><p>${MOCK_WIKISOURCE_PARAGRAPH}\n</p></div>`,
      },
    });
  });
}

// Two Federal Register documents (#120) whose abstracts are each under
// FEDERAL_REGISTER_MIN_WORDS words, so an insert takes both.
const MOCK_ABSTRACT = Array(9).fill('The mock abstract is plain prose, as Federal Register abstracts are.').join(' ');
const MOCK_FEDERAL_REGISTER_DOCUMENTS = [
  { title: 'Mock Rule', type: 'Rule', publication_date: '2026-12-01', agencies: [{ name: 'Mock Agency' }], abstract: MOCK_ABSTRACT },
  { title: 'Mock Notice', type: 'Notice', publication_date: '2026-12-02', agencies: [{ name: 'Other Agency' }], abstract: MOCK_ABSTRACT },
];
const MOCK_FEDERAL_REGISTER_BLOCKS = [
  `Mock Rule (Mock Agency, Rule, 2026-12-01) ${MOCK_ABSTRACT}`,
  `Mock Notice (Other Agency, Notice, 2026-12-02) ${MOCK_ABSTRACT}`,
];
async function mockFederalRegister(page) {
  await page.route(url => url.hostname.endsWith('federalregister.gov'), route => fulfillJson(route, {
    count: MOCK_FEDERAL_REGISTER_DOCUMENTS.length, total_pages: 1, results: MOCK_FEDERAL_REGISTER_DOCUMENTS,
  }));
}

// Chooses `name` from the menu, which inserts nothing, then clicks
// #sourceButton and checks the insert went after the text already there,
// wrapped to the line width, and that one Undo removes it. Returns the text
// the insert added.
async function checkInsertFromChosenSource(page, name) {
  const original = await page.inputValue('#input');
  await chooseSource(page, name);
  await insertFromSource(page);
  const text = await page.inputValue('#input');
  const prefix = `${original.trimEnd()}\n\n`;
  assert(text.startsWith(prefix), `the ${name} insert did not append after the text: ${JSON.stringify(text.slice(0, 200))}`);
  const added = text.slice(prefix.length);
  assert(longestLine(added) <= DEFAULT_WIDTH, `an appended line is ${longestLine(added)} characters, over the ${DEFAULT_WIDTH} line width`);
  await page.click('#undoButton');
  assert(await page.inputValue('#input') === original, `one Undo did not restore the text from before the ${name} insert`);
  assert(await page.isDisabled('#undoButton'), `Undo is still enabled after undoing the ${name} insert`);
  return added;
}

// With `name` chosen from the menu (which inserts nothing) and the request
// aborted, #sourceButton shows the source's error in the status, still up
// just before SOURCE_STATUS_CLEAR_MS and gone at it. Needs clock: true.
async function checkSourceErrorClears(page, name) {
  const { error } = sourceNamed(name);
  await chooseSource(page, name);
  await insertFromSource(page);
  assert(await sourceStatusText(page) === error, `after a failed ${name} fetch the status reads "${await sourceStatusText(page)}", not "${error}"`);
  await page.clock.runFor(SOURCE_STATUS_CLEAR_MS - 100);
  assert(await sourceStatusText(page) === error, `the ${name} error cleared before it could be read (status: "${await sourceStatusText(page)}")`);
  await page.clock.runFor(100);
  assert(await sourceStatusText(page) === '', `the status still reads "${await sourceStatusText(page)}" ${SOURCE_STATUS_CLEAR_MS}ms after the ${name} error`);
}

// Each cut plays over the text (#82): a display-only layer over #input, with
// an element per piece that carries the piece's `from` and `to` ranges, and
// a line drawn along each cut between groups (its value says which way it runs).
const CUT_LAYER = '.cut-layer';
const CUT_LINE = '[data-cut-line]';
// Time to wait past an animation's end before checking it has ended.
const ANIMATION_MARGIN_MS = 200;
// A little past a moment the fake clock moves to, so its last animation frame before it has run.
const FRAME_MARGIN_MS = 50;
// How far, in px, a piece may sit from where the text puts the same characters.
const POSITION_TOLERANCE_PX = 1.5;
// Body text on every highlight tint meets WCAG AA for normal text.
const MIN_TINT_CONTRAST = 4.5;
// Any two of the highlight tints and the text area's background stay apart
// in grayscale (#105): their WCAG contrast ratio is at least this.
const MIN_TINT_SEPARATION = 1.25;
const TINT_COUNT = 4;
const DEFAULT_WIDTH = 80;
const withoutSpace = text => text.replace(/\s+/g, '');
// About 3,000 words, in paragraphs as the page would hold them.
const WORDS_3000 = Array(35).fill(DEFAULT_INPUT_TEXT).join('\n\n');
// Quadrant, Fold-In and Line Shuffle cut the text as it is (owner on PR #110,
// #111), and the default text is two paragraphs on one line each, so their
// cut tests use the default text as the page loads it and Wrap Text leaves it
// at the default width: nine lines to cut.
const LINES_TEXT = wrapLongLines(DEFAULT_INPUT_TEXT, DEFAULT_WIDTH);
const CUTS_LINES = ['quadrant', 'fold-in', 'line-shuffle'];
const cutLineTextFor = method => (CUTS_LINES.includes(method) ? LINES_TEXT : DEFAULT_INPUT_TEXT);
// The cut lines each technique gives on cutLineTextFor(method) at the default width:
// one between Fold-In's halves; Quadrant's row cut, and its jagged column cut
// (#99) as one connected line (the owner's comment on PR #110): a vertical
// part for each of its eight rows, since each row's cut falls at a different
// column from the row above (the last line, no longer than the cut column,
// has no right half and runs past the cut above it, so the line steps clear
// of it), joined by a step at each of the seven row boundaries between them;
// and none for techniques whose pieces have no groups.
const EXPECTED_CUT_LINES = {
  'fold-in': { horizontal: 1, vertical: 0, step: 0 },
  quadrant: { horizontal: 1, vertical: 8, step: 7 },
  'line-shuffle': { horizontal: 0, vertical: 0, step: 0 },
  'sentence-shuffle': { horizontal: 0, vertical: 0, step: 0 },
  'word-scramble': { horizontal: 0, vertical: 0, step: 0 },
};
// Quadrant's groups, in the order its rows put them back: top-left and
// top-right side by side, then bottom-left and bottom-right.
const QUADRANTS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
// Every ordering of items.
const orderings = items => (items.length <= 1 ? [items] : items.flatMap((item, i) => orderings([...items.slice(0, i), ...items.slice(i + 1)]).map(rest => [item, ...rest])));
// Which groups sit above, below, left of and right of the cuts between them.
const GROUP_SIDES = {
  above: ['first', 'top-left', 'top-right'],
  below: ['second', 'bottom-left', 'bottom-right'],
  left: ['top-left', 'bottom-left'],
  right: ['top-right', 'bottom-right'],
};

// The stages of a cut's animation in order, each from its own constant. A cut
// with lines (as the owner asked on PR #97) draws them first, then highlights
// the pieces and clears the lines before they move; a cut without lines skips
// the line stages, so nothing plays with nothing happening.
const CUT_STAGES_WITH_LINES = [
  ['draw-lines', 'CUT_LINE_DRAW_MS'],
  ['lines-drawn', 'CUT_LINE_PAUSE_MS'],
  ['highlight', 'CUT_HIGHLIGHT_MS'],
  ['highlighted', 'CUT_HIGHLIGHT_PAUSE_MS'],
  ['clear-lines', 'CUT_LINE_CLEAR_MS'],
  ['lines-cleared', 'CUT_LINE_PAUSE_MS'],
  ['move', 'CUT_MOVE_MS'],
  ['moved', 'CUT_MOVE_PAUSE_MS'],
  ['clear', 'CUT_CLEAR_MS'],
];
const CUT_STAGES_WITHOUT_LINES = [
  ['highlight', 'CUT_HIGHLIGHT_MS'],
  ['highlighted', 'CUT_HIGHLIGHT_PAUSE_MS'],
  ['move', 'CUT_MOVE_MS'],
  ['moved', 'CUT_MOVE_PAUSE_MS'],
  ['clear', 'CUT_CLEAR_MS'],
];
const cutLineCount = method => EXPECTED_CUT_LINES[method].horizontal + EXPECTED_CUT_LINES[method].vertical + EXPECTED_CUT_LINES[method].step;
const hasCutLines = method => cutLineCount(method) > 0;
// The page's highlight tints, its text area's background (`paper`) and text
// color (`ink`), as RGB. Each tint has its `name` and is `shown` as drawn
// over the paper, or is null when its variable is not defined.
async function readTints(page) {
  const { tints, paper, ink } = await page.evaluate(count => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const rgba = color => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = 'transparent';
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data];
    };
    const input = getComputedStyle(document.getElementById('input'));
    const root = getComputedStyle(document.documentElement);
    return {
      tints: Array.from({ length: count }, (_, i) => {
        const value = root.getPropertyValue(`--cut-tint-${i + 1}`).trim();
        return { name: `--cut-tint-${i + 1}`, tint: value ? rgba(value) : null };
      }),
      paper: rgba(input.backgroundColor),
      ink: rgba(input.color),
    };
  }, TINT_COUNT);
  // The tint as drawn over the text area's background.
  const over = (color, under) => [0, 1, 2].map(i => color[i] * (color[3] / 255) + under[i] * (1 - color[3] / 255));
  return {
    tints: tints.map(({ name, tint }) => ({ name, shown: tint && over(tint, paper) })),
    paper: paper.slice(0, 3),
    ink: ink.slice(0, 3),
  };
}
// WCAG relative luminance of an RGB color.
function luminance(rgb) {
  const [r, g, b] = rgb.map(c => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
// WCAG contrast ratio between two RGB colors.
function contrast(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}
// The stages `method` plays on DEFAULT_INPUT_TEXT (or, given true or false,
// the stages of a cut with or without lines), with when each starts, its
// middle and its end in ms after the click, in the order they play, and the
// total. Read when a test runs, so a missing constant fails only the tests
// that use it. The page's own lists must say the same.
function cutStages(method) {
  const withLines = typeof method === 'boolean' ? method : hasCutLines(method);
  const [list, pageList, totalKey] = withLines
    ? [CUT_STAGES_WITH_LINES, CONSTANTS.CUT_STAGES_WITH_LINES, 'CUT_STAGES_WITH_LINES_MS']
    : [CUT_STAGES_WITHOUT_LINES, CONSTANTS.CUT_STAGES_WITHOUT_LINES, 'CUT_STAGES_WITHOUT_LINES_MS'];
  const stages = {};
  let at = 0;
  for (const [name, key] of list) {
    const ms = CONSTANTS[key];
    assert(Number.isFinite(ms) && ms > 0, `${key} is ${ms}`);
    stages[name] = { start: at, mid: at + ms / 2, end: at + ms };
    at += ms;
  }
  const expected = list.map(([name, key]) => `${name} ${CONSTANTS[key]}`).join(', ');
  const actual = (pageList ?? []).map(stage => `${stage.name} ${stage.ms}`).join(', ');
  assert(actual === expected, `constants.js lists the stages ${withLines ? 'with' : 'without'} lines as [${actual}], expected [${expected}]`);
  assert(CONSTANTS[totalKey] === at, `${totalKey} is ${CONSTANTS[totalKey]}, the stages add up to ${at}`);
  assert(CONSTANTS.CUT_ANIMATION_MS === Math.max(CONSTANTS.CUT_STAGES_WITH_LINES_MS, CONSTANTS.CUT_STAGES_WITHOUT_LINES_MS),
    `CUT_ANIMATION_MS is ${CONSTANTS.CUT_ANIMATION_MS}, not the longer of the two sequences`);
  return { stages, names: list.map(([name]) => name), total: at };
}

// Records, in the page, every stage a cut layer shows from now on, in order.
async function watchStages(page) {
  await page.evaluate(selector => {
    window.cutStagesSeen = [];
    window.cutStageWatcher?.disconnect();
    const note = el => {
      const stage = el.dataset.stage;
      if (stage && window.cutStagesSeen[window.cutStagesSeen.length - 1] !== stage) {
        window.cutStagesSeen.push(stage);
      }
    };
    window.cutStageWatcher = new MutationObserver(records => {
      for (const record of records) {
        if (record.type === 'attributes' && record.target.matches(selector)) {
          note(record.target);
        }
        for (const node of record.addedNodes ?? []) {
          if (node instanceof Element && node.matches(selector)) {
            note(node);
          }
        }
      }
    });
    window.cutStageWatcher.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-stage'] });
  }, CUT_LAYER);
}
const stagesSeen = page => page.evaluate(() => window.cutStagesSeen);

// Moves a paused clock to `ms` after the click that started the animation.
function animationClock(page) {
  let now = 0;
  return async ms => {
    assert(ms >= now, `the clock can't go back from ${now}ms to ${ms}ms`);
    await page.clock.runFor(ms - now);
    now = ms;
  };
}

// The same small generator in the page and here, so a test knows exactly what
// a shuffle in the page will give.
const SEEDED_RANDOM = seed => {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
};
// The seed every page's Math.random starts from (see openPage()).
const PAGE_RANDOM_SEED = 1;
async function seedPageRandom(page, seed) {
  await page.evaluate(([source, s]) => { Math.random = (0, eval)(source)(s); }, [SEEDED_RANDOM.toString(), seed]);
}
function seededPlan(seed, text, method, lineWidth = DEFAULT_WIDTH) {
  const realRandom = Math.random;
  Math.random = SEEDED_RANDOM(seed);
  try {
    return planCutUp(text, method, { lineWidth });
  } finally {
    Math.random = realRandom;
  }
}
const seededCutUp = (seed, text, method, lineWidth = DEFAULT_WIDTH) => seededPlan(seed, text, method, lineWidth).after;

// What the page shows of a cut: the text, Undo, and the layer, its pieces and its cut lines if one shows.
function cutState(page) {
  return page.evaluate(([selector, lineSelector]) => {
    const rect = el => { const { top, bottom, left, right } = el.getBoundingClientRect(); return { top, bottom, left, right }; };
    // A color as "r,g,b,a" (0-255), whatever syntax the browser gives it in.
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const rgba = color => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = 'transparent';
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data].join();
    };
    // The text nodes of an element that hold more than whitespace.
    const textNodes = el => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: n => (/\S/.test(n.data) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) });
      const nodes = [];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      return nodes;
    };
    // The box around an element's text, as drawn (transforms included).
    const textBox = el => {
      const range = document.createRange();
      const boxes = textNodes(el).flatMap(node => { range.selectNodeContents(node); return [...range.getClientRects()]; });
      return boxes.reduce((acc, r) => ({
        top: Math.min(acc.top, r.top), bottom: Math.max(acc.bottom, r.bottom), left: Math.min(acc.left, r.left), right: Math.max(acc.right, r.right),
      }), { top: Infinity, bottom: -Infinity, left: Infinity, right: -Infinity });
    };
    const input = document.getElementById('input');
    const layers = [...document.querySelectorAll(selector)];
    const layer = layers.find(el => el.checkVisibility()) ?? null;
    const focused = document.activeElement;
    return {
      value: input.value,
      scrollTop: input.scrollTop,
      undoEnabled: !document.getElementById('undoButton').disabled,
      inputVisible: input.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
      inputBox: rect(input),
      inputFont: [getComputedStyle(input).fontFamily, getComputedStyle(input).fontSize],
      focus: focused.id || focused.dataset.method || focused.tagName,
      layerCount: layers.length,
      layer: layer && {
        stage: layer.dataset.stage,
        ariaHidden: layer.getAttribute('aria-hidden'),
        pointerEvents: getComputedStyle(layer).pointerEvents,
        editable: layer.isContentEditable || layer.querySelector('[contenteditable]') !== null,
        focusable: layer.querySelectorAll('a, button, input, select, textarea, [tabindex]').length,
        box: rect(layer),
        // Pieces of a line wider than the text area reach past its sides (#112),
        // so the layer must clip what is inside it, and nothing may escape that.
        overflow: [getComputedStyle(layer).overflowX, getComputedStyle(layer).overflowY],
        unclipped: [...layer.querySelectorAll('*')].filter(el => getComputedStyle(el).position === 'fixed').length,
        pieces: [...layer.querySelectorAll('[data-from][data-to]')].map(el => {
          const around = textNodes(el)[0]?.parentElement ?? el;
          return {
            from: el.dataset.from.split(',').map(Number),
            to: el.dataset.to.split(',').map(Number),
            group: el.dataset.group ?? null,
            text: el.textContent,
            font: [getComputedStyle(el).fontFamily, getComputedStyle(el).fontSize],
            // The color right behind the piece's text: its highlight.
            tint: rgba(getComputedStyle(around).backgroundColor),
            box: textBox(el),
          };
        }),
        lines: [...layer.querySelectorAll(lineSelector)].map(el => {
          // A step joining two vertical parts runs across, like a horizontal line.
          const horizontal = el.dataset.cutLine !== 'vertical';
          const r = el.getBoundingClientRect();
          return {
            orientation: el.dataset.cutLine,
            // Its length as drawn now, and in full (offsetWidth/Height leave transforms out).
            drawn: horizontal ? r.width : r.height,
            full: horizontal ? el.offsetWidth : el.offsetHeight,
            // Where it starts, as drawn: its left end, or its top end.
            start: horizontal ? r.left : r.top,
            center: horizontal ? (r.top + r.bottom) / 2 : (r.left + r.right) / 2,
            opacity: Number(getComputedStyle(el).opacity),
            box: { top: r.top, bottom: r.bottom, left: r.left, right: r.right },
          };
        }),
      },
    };
  }, [CUT_LAYER, CUT_LINE]);
}
const alphaOf = tint => Number(tint.split(',')[3]);

// Where each piece's first character is drawn, and where the textarea puts that
// character in the text before the cut and in the text after it. The textarea
// can't be measured by character, so a hidden copy of its text box is laid
// over it, with its font, width, wrapping and scroll position.
function piecePositions(page, plan) {
  return page.evaluate(([before, after]) => {
    const input = document.getElementById('input');
    const style = getComputedStyle(input);
    const box = input.getBoundingClientRect();
    const px = property => parseFloat(style[property]) || 0;
    const mirrors = [before, after].map(text => {
      const el = document.createElement('div');
      for (const property of ['font', 'lineHeight', 'letterSpacing', 'wordSpacing', 'tabSize', 'textTransform', 'textIndent', 'textAlign', 'whiteSpace', 'overflowWrap', 'wordBreak', 'direction']) {
        el.style[property] = style[property];
      }
      Object.assign(el.style, {
        position: 'fixed', visibility: 'hidden', margin: '0', padding: '0', border: '0', boxSizing: 'content-box',
        left: `${box.left + input.clientLeft + px('paddingLeft') - input.scrollLeft}px`,
        top: `${box.top + input.clientTop + px('paddingTop') - input.scrollTop}px`,
        width: `${input.clientWidth - px('paddingLeft') - px('paddingRight')}px`,
      });
      el.textContent = text;
      document.body.append(el);
      return el;
    });
    const range = document.createRange();
    const charAt = (node, offset) => {
      range.setStart(node, offset);
      range.setEnd(node, offset + 1);
      const r = range.getClientRects()[0] ?? range.getBoundingClientRect();
      return { x: r.left, y: r.top };
    };
    const firstText = (text, start) => {
      let i = start;
      while (/\s/.test(text[i])) i++;
      return i;
    };
    const positions = [...document.querySelectorAll('.cut-layer [data-from][data-to]')].map(el => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: n => (/\S/.test(n.data) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) });
      const node = walker.nextNode();
      const from = el.dataset.from.split(',').map(Number);
      const to = el.dataset.to.split(',').map(Number);
      return {
        piece: `[${from}] -> [${to}]`,
        at: charAt(node, firstText(node.data, 0)),
        from: charAt(mirrors[0].firstChild, firstText(before, from[0])),
        to: charAt(mirrors[1].firstChild, firstText(after, to[0])),
      };
    });
    mirrors.forEach(el => el.remove());
    return positions;
  }, [plan.before, plan.after]);
}

// Run in the page: a hidden copy of #input's text box holding `text`, laid
// over it with its font, width, wrapping and scroll position, as in piecePositions().
const TEXT_MIRROR = text => {
  const input = document.getElementById('input');
  const style = getComputedStyle(input);
  const box = input.getBoundingClientRect();
  const px = property => parseFloat(style[property]) || 0;
  const el = document.createElement('div');
  for (const property of ['font', 'lineHeight', 'letterSpacing', 'wordSpacing', 'tabSize', 'textTransform', 'textIndent', 'textAlign', 'whiteSpace', 'overflowWrap', 'wordBreak', 'direction']) {
    el.style[property] = style[property];
  }
  const left = box.left + input.clientLeft + px('paddingLeft');
  const width = input.clientWidth - px('paddingLeft') - px('paddingRight');
  Object.assign(el.style, {
    position: 'fixed', visibility: 'hidden', margin: '0', padding: '0', border: '0', boxSizing: 'content-box',
    left: `${left - input.scrollLeft}px`,
    top: `${box.top + input.clientTop + px('paddingTop') - input.scrollTop}px`,
    width: `${width}px`,
  });
  el.textContent = text;
  document.body.append(el);
  // Where each character that is not a space is drawn.
  const range = document.createRange();
  const chars = [];
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i])) continue;
    range.setStart(el.firstChild, i);
    range.setEnd(el.firstChild, i + 1);
    const r = range.getClientRects()[0] ?? range.getBoundingClientRect();
    chars.push({ i, top: r.top, bottom: r.bottom, left: r.left, right: r.right });
  }
  el.remove();
  const clientTop = box.top + input.clientTop;
  return { chars, contentLeft: left, contentRight: left + width, clientTop, clientBottom: clientTop + input.clientHeight };
};

// Where the text area's text starts, the right edge of the widest row of
// `text` as the text area lays it out (its rightmost character that is not a
// space), and the sides of the box the text area's text goes in, in page px.
function textExtent(page, text) {
  return page.evaluate(([source, t]) => {
    const { chars, contentLeft, contentRight } = (0, eval)(source)(t);
    return { left: contentLeft, right: Math.max(...chars.map(c => c.right)), contentLeft, contentRight };
  }, [TEXT_MIRROR.toString(), text]);
}

// The rows of `text`, as the text area lays it out at its scroll position,
// that show some text in its visible area but have nothing of the layer
// drawn on them.
function undrawnRows(page, text) {
  return page.evaluate(([source, t, selector]) => {
    const { chars, clientTop, clientBottom } = (0, eval)(source)(t);
    const rows = new Map();
    for (const c of chars) {
      if (c.bottom > clientTop + 1 && c.top < clientBottom - 1 && !rows.has(Math.round(c.top))) {
        rows.set(Math.round(c.top), t.slice(c.i, c.i + 20));
      }
    }
    const range = document.createRange();
    const drawn = [...document.querySelectorAll(`${selector} [data-from][data-to]`)].flatMap(el => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: n => (/\S/.test(n.data) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) });
      const tops = [];
      while (walker.nextNode()) {
        range.selectNodeContents(walker.currentNode);
        tops.push(...[...range.getClientRects()].map(r => r.top));
      }
      return tops;
    });
    return [...rows].filter(([top]) => !drawn.some(d => Math.abs(d - top) <= 1.5)).map(([top, sample]) => `${top}px: ${JSON.stringify(sample)}`);
  }, [TEXT_MIRROR.toString(), text, CUT_LAYER]);
}

// Every piece is drawn where the text before the cut ('from') or after it ('to') has it.
function checkPositions(positions, where, when) {
  assert(positions.length > 0, `${when}: no pieces`);
  for (const p of positions) {
    const dx = p.at.x - p[where].x;
    const dy = p.at.y - p[where].y;
    assert(Math.hypot(dx, dy) <= POSITION_TOLERANCE_PX,
      `${when}: the piece ${p.piece} is drawn at ${p.at.x.toFixed(1)},${p.at.y.toFixed(1)}, ${Math.hypot(dx, dy).toFixed(1)}px from its '${where}' position ${p[where].x.toFixed(1)},${p[where].y.toFixed(1)}`);
  }
}

// Every piece element reads what #input holds at its `to` range, ignoring whitespace.
function checkPiecesMatch(state, when) {
  assert(state.layer.pieces.length > 0, `${when}: the layer has no piece elements`);
  for (const piece of state.layer.pieces) {
    const target = state.value.slice(piece.to[0], piece.to[1]);
    assert(withoutSpace(piece.text) === withoutSpace(target) && withoutSpace(target) !== '',
      `${when}: the piece [${piece.from}] -> [${piece.to}] reads ${JSON.stringify(piece.text)}, the text there ${JSON.stringify(target)}`);
  }
}

// The layer covers exactly the text area and clips everything in it to that
// box, so nothing it draws shows past the text area's sides.
function checkLayerInsideText(state, when) {
  const { box: layer, overflow, unclipped } = state.layer;
  const text = state.inputBox;
  for (const side of ['top', 'bottom', 'left', 'right']) {
    assert(Math.abs(layer[side] - text[side]) <= 1, `${when}: the layer's ${side} is at ${layer[side]}px, the text area's at ${text[side]}px`);
  }
  assert(overflow.every(value => value === 'hidden' || value === 'clip'), `${when}: the layer does not clip its contents (overflow ${overflow.join(' ')})`);
  assert(unclipped === 0, `${when}: ${unclipped} elements in the layer are fixed, which its clipping does not hold`);
}

// Counts, in the page, every cut layer added from now on, so a test can check
// none was. Calling it again only sets the count back to 0.
async function watchForLayers(page) {
  await page.evaluate(selector => {
    window.cutLayersAdded = 0;
    if (window.cutLayerWatcher) {
      return;
    }
    window.cutLayerWatcher = new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof Element && (node.matches(selector) || node.querySelector(selector))) {
            window.cutLayersAdded++;
          }
        }
      }
    });
    window.cutLayerWatcher.observe(document.body, { childList: true, subtree: true });
  }, CUT_LAYER);
}
const layersAdded = page => page.evaluate(() => window.cutLayersAdded);

// Shows the layer watcher works: a normal cut adds exactly one layer. Esc then ends it.
async function checkWatcherCountsACut(page) {
  await page.fill('#input', DEFAULT_INPUT_TEXT);
  await watchForLayers(page);
  await page.click(control('quadrant'));
  const added = await layersAdded(page);
  assert(added === 1, `the watcher counted ${added} layers for a normal cut, expected 1`);
  await page.keyboard.press('Escape');
  assert((await cutState(page)).layerCount === 0, 'Esc did not end the normal cut');
}

// Resizes the viewport and waits until #input has been resized with it, which
// is after the page's own resize observers have run. Returns how much #input's
// width and height changed.
async function resizeText(page, viewport) {
  await page.evaluate(() => {
    const input = document.getElementById('input');
    const start = input.getBoundingClientRect();
    window.textResized = new Promise(resolve => {
      const observer = new ResizeObserver(() => {
        const now = input.getBoundingClientRect();
        if (now.width !== start.width || now.height !== start.height) {
          observer.disconnect();
          resolve({ width: now.width - start.width, height: now.height - start.height });
        }
      });
      observer.observe(input);
    });
  });
  await page.setViewportSize(viewport);
  let timer;
  try {
    return await Promise.race([
      page.evaluate(() => window.textResized),
      new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error(`#input did not change size at ${viewport.width}x${viewport.height}`)), 3000); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// Text of exactly `count` lines, each about the default width. Quadrant cuts
// the text as it is (owner on PR #110), so the text comes in its lines.
function quadrantTextWithLines(count) {
  const words = [];
  for (let i = 0; words.length < 2000; i++) {
    words.push(['alpha', 'beta', 'gamma', 'delta', 'epsilon'][i % 5]);
    const text = wrapLongLines(words.join(' '), DEFAULT_WIDTH);
    if (text.split('\n').length === count) {
      return text;
    }
  }
  throw new Error(`no text composes to ${count} Quadrant lines`);
}

// One cut, then each action that must skip to its end (#82). Redo is not
// here: a cut clears the redo stack, so Redo is never enabled while one plays.
// setup runs before the cut, and cut replaces the click on Quadrant.
const SKIP_ACTIONS = [
  {
    name: 'a technique click, which then cuts the current text and plays its own animation',
    act: page => page.click(control('fold-in')),
    expected: first => cutUp(first, 'fold-in', { lineWidth: DEFAULT_WIDTH }),
    nextLayer: true,
  },
  { name: 'Wrap Text', act: page => page.click('#wrapButton'), expected: first => smartWrap(first, DEFAULT_WIDTH) },
  // Undo then plays the cut backwards in its own layer (#96).
  { name: 'Undo, which then plays the cut backwards in its own layer', act: page => page.click('#undoButton'), expected: (first, original) => original, reversesCut: true },
  {
    name: 'Random Wikipedia, loading a text',
    act: async page => {
      await mockWikipedia(page);
      await page.click('#sourceButton');
    },
    expected: first => first,
  },
  { name: 'Esc', act: page => page.keyboard.press('Escape'), expected: first => first },
  {
    // The text area has focus all along, so no focus event fires: this is the pointer down alone.
    name: 'a pointer down on the text area, which already had focus',
    setup: page => page.focus('#input'),
    cut: page => page.$eval(control('quadrant'), button => button.click()),
    keepsFocus: true,
    act: async page => {
      const text = await box(page, '#input');
      await page.mouse.move(text.left + 40, text.top + 40);
      await page.mouse.down();
    },
    expected: first => first,
  },
  { name: 'focus to the text area', act: page => page.focus('#input'), expected: first => first },
];
// When in the animation each skip action is tried, in ms after the click.
const SKIP_MOMENTS = [
  { name: 'as it starts', at: () => 0 },
  { name: 'while the pieces move', at: stages => stages.move.mid },
];

// A known text for Fold-In, short enough that nothing is wrapped: its plan's
// before is the text itself.
const FOLD_IN_KNOWN_TEXT = ['first line', 'second line', 'third line', 'fourth line', 'fifth line', 'sixth line', 'seventh line'].join('\n');

// Cuts FOLD_IN_KNOWN_TEXT with Fold-In and waits out its animation, if any.
// Needs a paused clock.
async function foldInAndWait(page) {
  await page.fill('#input', FOLD_IN_KNOWN_TEXT);
  await page.click(control('fold-in'));
  await page.clock.runFor(CONSTANTS.CUT_ANIMATION_MS + ANIMATION_MARGIN_MS);
  const state = await cutState(page);
  const result = cutUp(FOLD_IN_KNOWN_TEXT, 'fold-in', { lineWidth: DEFAULT_WIDTH });
  assert(state.layerCount === 0 && state.value === result, `after the cut's animation: ${state.layerCount} layers, text ${JSON.stringify(state.value)}`);
  return { original: FOLD_IN_KNOWN_TEXT, result };
}

// When Undo and Redo change the text at once (#96): what changes after the
// Fold-In cut, and what Undo then restores.
const UNDO_WITHOUT_LAYER = [
  {
    name: 'when a character was typed after the cut',
    change: async page => {
      await page.focus('#input');
      await page.keyboard.press('Control+End');
      await page.keyboard.type('x');
    },
    expected: ({ original }) => original,
  },
  { name: 'after Wrap Text', change: page => page.click('#wrapButton'), expected: ({ result }) => result },
  { name: "with reducedMotion: 'reduce'", reducedMotion: 'reduce', expected: ({ original }) => original },
];

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

const tests = [
  {
    // Errors are checked after every test, in main().
    name: 'loads with no errors and no requests to other sites',
    run: async ({ externalRequests }) => {
      assert(externalRequests.length === 0, `external requests on load: ${externalRequests.join(', ')}`);
    },
  },
  ...VIEWPORT_WIDTHS.map(width => ({
    name: `layout at ${width}px: no sideways scrolling and a one-line status, before and after Random Wikipedia`,
    width,
    clock: true,
    run: async ({ page }) => {
      await checkLayout(page, 'on load');
      await showWikipediaStatus(page);
      await checkLayout(page, 'with a status message');
      await page.fill('#input', WIDE_TEXT);
      await checkLayout(page, 'with a line wider than the text area');
    },
  })),
  ...[PHONE, DESKTOP].map(viewport => ({
    name: `at ${viewport.width}px a line wider than the text area takes one row and scrolls the text area sideways, and the text is unchanged`,
    ...viewport,
    run: async ({ page }) => {
      await page.fill('#input', WIDE_TEXT);
      await checkNoSoftWrap(page, 'with one wide line and a short one');
      assert(await page.inputValue('#input') === WIDE_TEXT, 'the text changed');
    },
  })),
  ...[PHONE, DESKTOP].map(viewport => ({
    name: `at ${viewport.width}px every line of a Quadrant result wider than the text area takes one row`,
    ...viewport,
    run: async ({ page }) => {
      await page.fill('#input', WIDE_QUADRANT_TEXT);
      await seedPageRandom(page, 3);
      await page.click(control('quadrant'));
      await page.keyboard.press('Escape');
      const result = await page.inputValue('#input');
      assert(result === seededCutUp(3, WIDE_QUADRANT_TEXT, 'quadrant') && result !== WIDE_QUADRANT_TEXT, 'the text is not the seeded Quadrant cut');
      await checkNoSoftWrap(page, 'after Quadrant');
    },
  })),
  {
    name: `every visible button is at least ${MIN_TARGET_PX}px tall at 375px`,
    width: 375,
    run: async ({ page }) => {
      const short = await page.$$eval('button', (buttons, min) => buttons
        .filter(b => b.getClientRects().length > 0 && b.getBoundingClientRect().height < min)
        .map(b => `${b.id || b.dataset.method || b.textContent.trim()} (${b.getBoundingClientRect().height}px)`), MIN_TARGET_PX);
      assert(short.length === 0, `too short: ${short.join(', ')}`);
    },
  },
  {
    name: 'no method is pressed on load; a click presses only the clicked one, and it looks pressed',
    run: async ({ page }) => {
      const pressed = () => page.$$eval('.btn-method[aria-pressed="true"]', els => els.map(el => el.dataset.method));
      const background = method => page.$eval(control(method), el => getComputedStyle(el).backgroundColor);
      const onLoad = await pressed();
      assert(onLoad.length === 0, `pressed on load: ${onLoad}`);
      const unpressed = await background('quadrant');
      for (const method of ['quadrant', 'word-scramble']) {
        await page.click(control(method));
        await page.mouse.move(0, 0); // so :hover doesn't decide the color
        const afterClick = await pressed();
        assert(afterClick.join() === method, `after clicking ${method}: ${afterClick}`);
        assert(await background(method) !== unpressed, `pressed ${method} looks the same as unpressed`);
      }
    },
  },
  {
    // Was "named by title and aria-label", with no text at any width. #74 shows
    // their names beside the icons from 1280px up, and replaces title with a
    // tooltip of the same name (a title would add a second, native one).
    name: `text actions are named by aria-label, with no native title, and show only their icon at ${PHONE.width}px`,
    ...PHONE,
    run: async ({ page }) => {
      const buttons = await page.evaluate(ids => ids.map(id => {
        const el = document.getElementById(id);
        const icon = el.querySelector('svg')?.getBoundingClientRect();
        return { title: el.getAttribute('title'), label: el.getAttribute('aria-label'), text: el.innerText.trim(), icon: !!icon && icon.width > 0 };
      }), TEXT_ACTION_BUTTONS.map(([id]) => id));
      for (const [i, [id, name]] of TEXT_ACTION_BUTTONS.entries()) {
        const button = buttons[i];
        assert(button.label === name, `#${id} is named "${button.label}"`);
        assert(button.title === null, `#${id} has a title, which shows a second tooltip`);
        assert(button.icon && button.text === '', `#${id} should show only an icon, shows "${button.text}"`);
      }
    },
  },
  {
    // History keeps HISTORY_LIMIT steps (1 today), so this only ever goes one step back.
    name: 'Undo and Redo start disabled, then undo and redo a cut and a Clear',
    run: async ({ page }) => {
      const state = () => page.evaluate(() => ({
        text: document.getElementById('input').value,
        undo: document.getElementById('undoButton').disabled,
        redo: document.getElementById('redoButton').disabled,
      }));
      const original = await state();
      assert(original.undo && original.redo, 'Undo/Redo should be disabled on load');
      await page.click(control('word-scramble'));
      const cut = await state();
      await page.click('#undoButton');
      const undone = await state();
      assert(undone.text === original.text && undone.undo && !undone.redo, 'Undo did not restore the original');
      await page.click('#redoButton');
      assert((await state()).text === cut.text, 'Redo did not bring back the cut text');
      await page.click('#clearButton');
      assert((await state()).text === '', 'Clear did not empty the text');
      await page.click('#undoButton');
      assert((await state()).text === cut.text, 'Undo after Clear did not restore the text');
    },
  },
  {
    name: 'Copy puts the text on the clipboard without changing it',
    run: async ({ page }) => {
      const text = await page.inputValue('#input');
      await page.click('#copyButton');
      await page.waitForFunction(() => document.getElementById('copyStatus').textContent === 'Copied');
      const after = await page.evaluate(async () => ({
        role: document.getElementById('copyStatus').getAttribute('role'),
        clipboard: await navigator.clipboard.readText(),
        text: document.getElementById('input').value,
        undoDisabled: document.getElementById('undoButton').disabled,
      }));
      assert(after.role === 'status', '#copyStatus is not a role="status" live region');
      assert(after.clipboard === text, 'clipboard differs from the text');
      assert(after.text === text, 'Copy changed the text');
      assert(after.undoDisabled, 'Copy recorded history');
    },
  },
  {
    name: 'the textarea uses a monospace font',
    run: async ({ page }) => {
      const font = await page.$eval('#input', el => getComputedStyle(el).fontFamily);
      assert(/\bmonospace\b/.test(font), `textarea font is ${font}`);
    },
  },
  {
    name: 'Help opens a modal with a section per method; Esc and Close return focus to Help',
    run: async ({ page }) => {
      const closers = [
        ['Escape', () => page.keyboard.press('Escape')],
        ['Close', () => page.click('#helpDialog .help-close')],
      ];
      for (const [closeWith, close] of closers) {
        await page.click('#helpToggle');
        const open = await page.$eval('#helpDialog', el => ({
          modal: el.matches(':modal'), sections: el.querySelectorAll('.method-help').length,
        }));
        assert(open.modal, 'help is not open as a modal');
        assert(open.sections === METHODS.length, `help has ${open.sections} method sections`);
        await close();
        const after = await page.evaluate(() => ({
          open: document.getElementById('helpDialog').open, focus: document.activeElement.id,
        }));
        assert(!after.open && after.focus === 'helpToggle', `after ${closeWith}: open=${after.open}, focus on #${after.focus}`);
      }
    },
  },
  {
    // The example is hand-written, so check it is what Quadrant does (#99):
    // the input cut as it is, each quarter moved as a whole block to a new
    // place in a 2x2 grid (the owner's review on PR #110). Every order of the
    // quarters is tried, by giving cutUp() the random numbers that make it.
    name: 'the Quadrant help says the cut jags around words, the text is cut as it is and the quarters move as whole blocks, and its example is what Quadrant gives for one order of the quarters that moves every one',
    run: async ({ page }) => {
      const { blocks, text } = await page.$eval('#helpDialog', dialog => {
        const section = [...dialog.querySelectorAll('.method-help')].find(s => /Quadrant/.test(s.textContent));
        return { blocks: [...section.querySelectorAll('pre')].map(pre => pre.textContent), text: section.textContent.replace(/\s+/g, ' ') };
      });
      assert(/jags around any word/i.test(text), `the Quadrant help does not say the cut jags around words: ${text}`);
      assert(!/two columns/i.test(text), `the Quadrant help still describes two columns: ${text}`);
      assert(/whole blocks/i.test(text), `the Quadrant help does not say the quarters move as whole blocks: ${text}`);
      assert(/cut as it is/i.test(text) && !/longer than the line width are wrapped/i.test(text), `the Quadrant help does not say the text is cut as it is: ${text}`);
      const [input, output] = blocks;
      const plan = planCutUp(input, 'quadrant', { lineWidth: DEFAULT_WIDTH });
      assert(plan.before === input, `the example input is not cut as it is: ${JSON.stringify(plan.before)}`);
      // shuffle() swaps item i with item floor(random * (i + 1)), from the last item down.
      const randomFor = order => {
        const items = [0, 1, 2, 3];
        const numbers = [];
        for (let i = 3; i > 0; i--) {
          const j = items.indexOf(order[i]);
          numbers.push((j + 0.5) / (i + 1));
          [items[i], items[j]] = [items[j], items[i]];
        }
        return numbers;
      };
      const realRandom = Math.random;
      const matches = [];
      try {
        for (const order of orderings([0, 1, 2, 3])) {
          const numbers = randomFor(order);
          Math.random = () => numbers.shift();
          if (cutUp(input, 'quadrant', { lineWidth: DEFAULT_WIDTH }) === output) matches.push(order);
        }
      } finally {
        Math.random = realRandom;
      }
      assert(matches.length > 0, `the example output is not the input quarters laid out by Quadrant: ${JSON.stringify(output)}`);
      assert(matches.some(order => order.every((q, i) => q !== i)), 'example should move every quarter');
      const cuts = plan.pieces.filter(p => p.group?.endsWith('-right')).map(p => p.from[0] - input.lastIndexOf('\n', p.from[0] - 1) - 1);
      assert(new Set(cuts).size > 1, `the example's cut does not jag: every right piece starts at column ${cuts[0]}`);
    },
  },
  {
    name: `phone header at ${PHONE.width}x${PHONE.height}: at most ${MAX_PHONE_HEADER_PX}px tall, with title, Help and GitHub on one row`,
    ...PHONE,
    run: async ({ page }) => {
      const header = await box(page, '.app-header');
      assert(header.height <= MAX_PHONE_HEADER_PX, `header is ${header.height}px tall`);
      const [title, help, github] = await Promise.all(['.app-header h1', '#helpToggle', '.github-link'].map(s => box(page, s)));
      assert(overlapVertically(title, help) && overlapVertically(title, github) && overlapVertically(help, github),
        `not one row: title ${title.top}-${title.bottom}, Help ${help.top}-${help.bottom}, GitHub ${github.top}-${github.bottom}`);
    },
  },
  {
    name: `phone header at ${PHONE.width}x${PHONE.height}: the tagline is not displayed`,
    ...PHONE,
    run: async ({ page }) => {
      assert(await box(page, '.tagline') === null, 'the tagline is displayed');
    },
  },
  {
    name: `phone header at ${PHONE.width}x${PHONE.height}: Help and GitHub are ${MIN_TARGET_PX}x${MIN_TARGET_PX} targets; Help is "Open help" and opens the dialog`,
    ...PHONE,
    run: async ({ page }) => {
      for (const selector of ['#helpToggle', '.github-link']) {
        const target = await box(page, selector);
        assert(target && target.width >= MIN_TARGET_PX && target.height >= MIN_TARGET_PX,
          `${selector} is ${target ? `${target.width}x${target.height}` : 'not displayed'}`);
      }
      assert(await page.getByRole('button', { name: 'Open help', exact: true }).count() === 1, 'no button named "Open help"');
      await page.click('#helpToggle');
      assert(await page.$eval('#helpDialog', el => el.matches(':modal')), 'Help did not open the dialog');
    },
  },
  {
    name: 'header at 1280x900: the tagline is visible and Help shows its "Help" text',
    run: async ({ page }) => {
      assert(await box(page, '.tagline') !== null, 'the tagline is not displayed');
      const label = await box(page, '#helpToggle .help-label');
      assert(label && label.width > 0, 'the "Help" text is not displayed');
      assert(await page.$eval('#helpToggle', el => el.innerText.includes('Help')), 'Help does not show "Help"');
    },
  },
  // Replaces main's "the controls form four labeled groups holding the right
  // controls": #74 puts the controls in five sections in one bottom bar at
  // every width, and #84 regroups them into six: History, Source, Format,
  // Technique, Output and Clear. Short screens (#91) add Help at the start.
  ...[...BAR_VIEWPORTS, ...SHORT_VIEWPORTS].map(viewport => ({
    name: `bar at ${viewport.width}x${viewport.height}: every control in ${COUNT_WORDS[barSectionNames(viewport).length]} sections named ${barSectionNames(viewport).join(', ')}, in that order, with ${COUNT_WORDS[barSectionNames(viewport).length - 1]} dividers, nothing above the text, docked to the bottom`,
    ...viewport,
    run: async ({ page }) => {
      const sectionNames = barSectionNames(viewport);
      const layout = await page.$eval(BAR, bar => {
        const shown = el => el.getClientRects().length > 0;
        const rect = el => { const { top, bottom, left, right, width, height } = el.getBoundingClientRect(); return { top, bottom, left, right, width, height }; };
        const visible = color => !/^rgba\(.*,\s*0\)$|^transparent$/.test(color);
        return {
          groups: [...bar.querySelectorAll('[role="group"]')].map(g => ({
            name: (g.getAttribute('aria-label') ?? document.getElementById(g.getAttribute('aria-labelledby'))?.textContent ?? '').trim(),
            ids: [...g.querySelectorAll('button, input')].filter(shown).map(c => c.id || c.dataset.method),
            ...rect(g),
          })),
          // Whatever the bar shows outside the sections is a divider.
          dividers: [...bar.querySelectorAll('*')]
            .filter(el => shown(el) && !el.closest('[role="group"]') && !el.querySelector('[role="group"]'))
            .map(el => {
              const css = getComputedStyle(el);
              const inked = visible(css.backgroundColor) || [css.borderLeftWidth, css.borderRightWidth].some(w => parseFloat(w) > 0) && visible(css.borderLeftColor);
              return { ...rect(el), inked, id: el.id || el.className || el.tagName };
            }),
          // Every control on the page that is outside the bar, other than the header's and the textarea.
          outside: [...document.querySelectorAll('button, input, select, textarea')]
            .filter(el => shown(el) && !bar.contains(el) && !el.closest('.app-header') && el.id !== 'input')
            .map(el => el.id || el.className),
          groupsOutside: [...document.querySelectorAll('[role="group"]')].filter(g => !bar.contains(g)).length,
        };
      });
      const slider = layout.groups.some(g => g.ids.includes('widthSlider'));
      if (viewport.width <= 600) {
        assert(!slider, 'the slider shows in the phone bar');
      }
      if (viewport.width >= 1280) {
        assert(slider, 'the slider does not show');
      }
      const expected = barSections(slider, { help: isShort(viewport) });
      // Sections with nothing displayed in them (Help where the screen is not short) are not on screen.
      const groups = layout.groups.filter(g => g.width > 0);
      assert(groups.map(g => g.ids.join()).join(' | ') === expected.map(ids => ids.join()).join(' | '),
        `the bar's sections hold ${groups.map(g => g.ids.join()).join(' | ')}`);
      const names = groups.map(g => g.name);
      assert(names.join() === sectionNames.join(), `the sections are named ${names.map(n => `"${n}"`).join(', ')}`);
      assert(layout.groupsOutside === 0, `${layout.groupsOutside} groups sit outside the bar`);
      assert(layout.outside.length === 0, `controls outside the bar: ${layout.outside.join(', ')}`);

      const dividers = sectionNames.length - 1;
      assert(layout.dividers.length === dividers, `the bar shows ${layout.dividers.length} dividers: ${layout.dividers.map(d => d.id).join(', ')}`);
      for (let i = 0; i < dividers; i++) {
        const [before, after] = [groups[i], groups[i + 1]];
        const divider = layout.dividers.find(d => d.left >= before.right - 0.5 && d.right <= after.left + 0.5);
        assert(divider, `no divider between sections ${i + 1} and ${i + 2}`);
        assert(divider.inked && divider.width >= 1 && divider.height >= 24 && divider.height > divider.width,
          `the divider between sections ${i + 1} and ${i + 2} is not a visible vertical rule (${divider.width}x${divider.height}, inked: ${divider.inked})`);
      }

      const more = await page.getByRole('button', { name: /more/i }).evaluateAll(els => els.filter(el => el.checkVisibility()).length);
      assert(more === 0 && await page.$('#morePanel') === null, 'there is still a More button or panel');
      const [bar, input] = [await box(page, BAR), await box(page, '#input')];
      assert(bar.top >= input.bottom, `the bar starts at ${bar.top}px, above the text's end at ${input.bottom}px`);
      if (viewport.width <= 600) {
        assert(bar.height <= MAX_PHONE_BAR_PX, `the bar is ${bar.height}px tall`);
        for (const c of await barControls(page)) {
          assert(c.width >= MIN_TARGET_PX && c.height >= MIN_TARGET_PX, `#${c.id} is ${c.width}x${c.height}`);
          assert(c.top >= bar.top - 0.5 && c.bottom <= bar.bottom + 0.5, `#${c.id} is not inside the bar`);
        }
      }
      const bottomGap = async when => {
        const { bottom, innerHeight } = await page.$eval(BAR, el => ({ bottom: el.getBoundingClientRect().bottom, innerHeight: window.innerHeight }));
        assert(Math.abs(bottom - innerHeight) <= 1, `${when}: the bar's bottom is at ${bottom}px in a ${innerHeight}px viewport`);
      };
      await bottomGap('on load');
      await page.fill('#input', LONG_TEXT);
      await page.$eval('#input', el => { el.scrollTop = el.scrollHeight / 2; });
      await nextFrame(page);
      await bottomGap('after the textarea is scrolled');
    },
  })),
  // Clear wipes the text, so it sits apart from Download, which it used to
  // sit beside (#84). The gaps don't depend on how far the bar is scrolled,
  // but each is measured with both of its controls on screen.
  ...[...BAR_VIEWPORTS, ...SHORT_VIEWPORTS].map(viewport => ({
    name: `bar at ${viewport.width}x${viewport.height}: Clear is set apart, at least twice as far from Download as the Random source button is from Redo`,
    ...viewport,
    run: async ({ page }) => {
      const onScreen = async (ids, scrollTo) => {
        await page.$eval(BAR_SCROLLER, (el, end) => { el.scrollLeft = end ? el.scrollWidth : 0; }, scrollTo === 'end');
        await nextFrame(page);
        const bar = await box(page, BAR);
        const boxes = [];
        for (const id of ids) {
          const b = await box(page, `#${id}`);
          assert(b && b.left >= bar.left - 0.5 && b.right <= bar.right + 0.5, `#${id} is at ${b?.left}-${b?.right}px, not on screen in the bar (${bar.left}-${bar.right}px)`);
          boxes.push(b);
        }
        return boxes;
      };
      const [redo, source] = await onScreen(['redoButton', 'sourceButton'], 'start');
      const [download, clear] = await onScreen(['downloadButton', 'clearButton'], 'end');
      const [sectionGap, clearGap] = [source.left - redo.right, clear.left - download.right];
      assert(sectionGap > 0 && clearGap >= 2 * sectionGap,
        `Clear is ${clearGap}px from Download, less than twice the ${sectionGap}px between Redo and the Random source button`);
    },
  })),
  ...[PHONE, DESKTOP, ...SHORT_VIEWPORTS].map(viewport => ({
    name: `bar at ${viewport.width}x${viewport.height}: the page order is the order on screen, and Tab visits the controls in it`,
    ...viewport,
    run: async ({ page }) => {
      await page.click(control('word-scramble')); // so Undo can take focus
      const controls = await barControls(page);
      const slider = controls.some(c => c.id === 'widthSlider');
      const expected = barSections(slider, { help: isShort(viewport) }).flat();
      assert(controls.map(c => c.id).join() === expected.join(), `the page order is ${controls.map(c => c.id).join(', ')}`);
      for (let i = 1; i < controls.length; i++) {
        assert(controls[i].x >= controls[i - 1].x + controls[i - 1].width - 0.5,
          `#${controls[i].id} (at ${controls[i].x}px) is not right of #${controls[i - 1].id} (at ${controls[i - 1].x}px)`);
      }
      // Disabled controls (Redo, here) can't take focus, so Tab skips them.
      const enabled = controls.filter(c => c.enabled).map(c => c.id);
      const reached = (await tabThroughBar(page, '#input')).map(c => c.id);
      assert(reached.join() === enabled.join(), `Tab from the text visits ${reached.join(', ')}`);
    },
  })),
  ...WIDE_VIEWPORTS.map(viewport => ({
    name: `bar at ${viewport.width}x${viewport.height}: every button shows its icon and full name, line width is the slider with "Line width: 80ch", and the bar does not scroll`,
    ...viewport,
    run: async ({ page }) => {
      const buttons = (await barControls(page)).filter(c => c.id !== 'widthSlider');
      assert(buttons.map(b => b.id).join() === Object.keys(FULL_LABELS).join(), `the bar shows the buttons ${buttons.map(b => b.id).join(', ')}`);
      for (const b of buttons) {
        assert(b.icon, `#${b.id} shows no icon`);
        assert(b.text === FULL_LABELS[b.id], `#${b.id} shows "${b.text}", not "${FULL_LABELS[b.id]}"`);
      }
      assert(await box(page, '#widthSlider') !== null, 'the line-width slider is not displayed');
      for (const id of ['widthNarrower', 'widthWider']) {
        assert(await box(page, `#${id}`) === null, `#${id} is displayed`);
      }
      const label = await page.$eval('label[for="widthSlider"]', el => el.innerText.trim());
      assert(label.toLowerCase() === 'line width: 80ch', `the slider's label reads "${label}"`);
      const bar = await page.$eval(BAR_SCROLLER, el => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
      assert(bar.scrollWidth <= bar.clientWidth, `the bar scrolls (${bar.scrollWidth}px in ${bar.clientWidth}px)`);
    },
  })),
  {
    // A slider inside a bar you swipe sideways would fight the swipe (epic #72).
    name: 'bar from 601px to 1600px: wherever line width is the slider, the bar does not scroll, and the labels only grow with the width',
    run: async ({ page }) => {
      let shownBefore = 0;
      for (const width of [601, 768, 947, 948, 1024, 1135, 1136, 1280, 1600]) {
        await page.setViewportSize({ width, height: 900 });
        const state = await page.$eval(BAR_SCROLLER, el => ({
          slider: document.getElementById('widthSlider').checkVisibility(),
          scrolls: el.scrollWidth > el.clientWidth,
          // Characters of visible name the bar shows, outside the icons.
          shown: [...el.querySelectorAll('button span')].filter(s => s.checkVisibility()).map(s => s.textContent).join('').length,
        }));
        assert(!(state.slider && state.scrolls), `at ${width}px the bar shows the slider and scrolls sideways`);
        assert(state.shown >= shownBefore, `at ${width}px the bar shows less of its names than at a narrower width`);
        shownBefore = state.shown;
      }
    },
  },
  {
    name: `bar at ${PHONE.width}x${PHONE.height}: the techniques show icon and short name, every other button only its icon`,
    ...PHONE,
    run: async ({ page }) => {
      const controls = await barControls(page);
      for (const c of controls) {
        if (METHODS.includes(c.id)) {
          assert(c.icon && c.text === SHORT_LABELS[c.id] && c.fits, `${c.id} shows "${c.text}" (icon: ${c.icon}, fits: ${c.fits}), not "${SHORT_LABELS[c.id]}"`);
        } else if (['widthNarrower', 'widthWider'].includes(c.id)) {
          assert(['−', '-', '+'].includes(c.text), `#${c.id} shows "${c.text}"`);
        } else {
          assert(c.icon && c.text === '', `#${c.id} shows "${c.text}" (icon: ${c.icon}), not only its icon`);
        }
      }
    },
  },
  {
    name: `bar at ${PHONE.width}x${PHONE.height}: scrolls sideways inside itself to Download, and the page never scrolls sideways`,
    ...PHONE,
    run: async ({ page }) => {
      await checkLayout(page, 'before');
      const scroller = await page.$eval(BAR_SCROLLER, el => ({
        scrollWidth: el.scrollWidth, clientWidth: el.clientWidth,
        overflow: getComputedStyle(el).overflowX, overscroll: getComputedStyle(el).overscrollBehaviorX,
      }));
      // Setting scrollLeft below works with overflow-x: hidden too, but a finger can't scroll that.
      assert(['auto', 'scroll'].includes(scroller.overflow), `the bar's overflow-x is ${scroller.overflow}, so it can't be scrolled by hand`);
      assert(scroller.scrollWidth > scroller.clientWidth, `the bar does not scroll (${scroller.scrollWidth}px in ${scroller.clientWidth}px)`);
      assert(['contain', 'none'].includes(scroller.overscroll), `overscroll-behavior-x is ${scroller.overscroll}`);
      await page.$eval(BAR_SCROLLER, el => { el.scrollLeft = el.scrollWidth; });
      await nextFrame(page);
      const [download, bar] = [await box(page, '#downloadButton'), await box(page, BAR)];
      const { width: innerWidth } = page.viewportSize();
      assert(download.left >= 0 && download.right <= innerWidth && download.left >= bar.left && download.right <= bar.right,
        `Download is at ${download.left}-${download.right}px in a ${innerWidth}px viewport`);
      await checkLayout(page, 'after');
    },
  },
  {
    // Was "Undo, Redo, Random Wikipedia and at least three techniques": #84
    // puts line width and Wrap Text before the techniques, and #118 splits
    // Random Wikipedia into the Random button and its source menu chevron.
    name: `bar at ${PHONE.width}x${PHONE.height}: on load Undo, Redo, both source controls, line width and Wrap Text are fully on screen, and the next control is cut off at the right edge`,
    ...PHONE,
    run: async ({ page }) => {
      const controls = await barControls(page);
      const innerWidth = await page.evaluate(() => window.innerWidth);
      const fullyOn = c => c.left >= 0 && c.right <= innerWidth;
      const mustShow = barSections(false).slice(0, 3).flat();
      assert(controls.slice(0, mustShow.length).map(c => c.id).join() === mustShow.join(), `the bar starts with ${controls.map(c => c.id).join(', ')}`);
      const cut = controls.findIndex(c => !fullyOn(c));
      assert(cut >= mustShow.length, `#${controls[cut]?.id} is at ${controls[cut]?.left}-${controls[cut]?.right}px, not fully on a ${innerWidth}px screen`);
      const next = controls[cut];
      assert(next.left < innerWidth && next.right > innerWidth, `the next control #${next.id} is at ${next.left}-${next.right}px, not cut off at ${innerWidth}px`);
    },
  },
  ...[...BAR_VIEWPORTS, ...SHORT_VIEWPORTS].map(viewport => ({
    name: `bar at ${viewport.width}x${viewport.height}: where it scrolls, the first control past the edge shows at least ${MIN_CUT_OFF_SHOWN_PX}px${viewport.width >= MIN_UNSCROLLED_BAR_WIDTH ? ', and here it does not scroll' : ''}`,
    ...viewport,
    run: async ({ page }) => {
      const scroller = await page.$eval(BAR_SCROLLER, el => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
      const scrolls = scroller.scrollWidth > scroller.clientWidth;
      if (scrolls) {
        const bar = await box(page, BAR);
        const next = (await barControls(page)).find(c => c.left < bar.left || c.right > bar.right);
        assert(next, 'the bar scrolls, but every control is fully on screen');
        const shown = Math.min(next.right, bar.right) - Math.max(next.left, bar.left);
        assert(shown >= MIN_CUT_OFF_SHOWN_PX, `#${next.id} is at ${next.left}-${next.right}px, so only ${shown}px of it shows in the bar (${bar.left}-${bar.right}px)`);
      }
      assert(!scrolls || viewport.width < MIN_UNSCROLLED_BAR_WIDTH, `the bar scrolls (${scroller.scrollWidth}px in ${scroller.clientWidth}px)`);
    },
  })),
  {
    name: `bar at ${PHONE.width}x${PHONE.height}: an edge fade shows on the side that has more to scroll`,
    ...PHONE,
    run: async ({ page }) => {
      const fades = () => page.$eval(BAR, el => ({
        left: Number(getComputedStyle(el, '::before').opacity), right: Number(getComputedStyle(el, '::after').opacity),
        leftShown: getComputedStyle(el, '::before').content !== 'none', rightShown: getComputedStyle(el, '::after').content !== 'none',
      }));
      const onLoad = await fades();
      assert(onLoad.rightShown && onLoad.right > 0 && onLoad.left === 0, `on load: left fade ${onLoad.left}, right fade ${onLoad.right}`);
      await page.$eval(BAR_SCROLLER, el => { el.scrollLeft = el.scrollWidth / 4; });
      await page.waitForFunction(sel => Number(getComputedStyle(document.querySelector(sel), '::before').opacity) > 0, BAR);
      const middle = await fades();
      assert(middle.leftShown && middle.left > 0 && middle.right > 0, `in the middle: left fade ${middle.left}, right fade ${middle.right}`);
      await page.$eval(BAR_SCROLLER, el => { el.scrollLeft = el.scrollWidth; });
      await page.waitForFunction(sel => Number(getComputedStyle(document.querySelector(sel), '::after').opacity) === 0, BAR);
      const end = await fades();
      assert(end.left > 0 && end.right === 0, `at the end: left fade ${end.left}, right fade ${end.right}`);
    },
  },
  {
    name: `phone line width at ${PHONE.width}x${PHONE.height}: no slider; "Narrower lines", the width and "Wider lines" step by ${WIDTH_BUTTON_STEP} like the slider, disabled at the ends`,
    ...PHONE,
    run: async ({ page }) => {
      assert(WIDTH_BUTTON_STEP === 5 && WIDTH_SLIDER_MIN === 40 && WIDTH_SLIDER_MAX === 120,
        `#74 asks for steps of 5 from 40 to 120, constants.js has ${WIDTH_BUTTON_STEP} from ${WIDTH_SLIDER_MIN} to ${WIDTH_SLIDER_MAX}`);
      assert(await box(page, '#widthSlider') === null, 'the line-width slider is displayed');
      const narrower = page.getByRole('button', { name: 'Narrower lines', exact: true });
      const wider = page.getByRole('button', { name: 'Wider lines', exact: true });
      assert(await narrower.count() === 1 && await wider.count() === 1, 'no single "Narrower lines" and "Wider lines" button');
      assert(await narrower.isVisible() && await wider.isVisible(), 'the -/+ buttons are not displayed');
      // The visible width between - and +, for example "80ch".
      const shownWidth = async () => {
        const [minus, plus] = [await narrower.boundingBox(), await wider.boundingBox()];
        const texts = await page.$eval(BAR, (el, [from, to]) => [...el.querySelectorAll('*')]
          .filter(e => e.checkVisibility() && /^\d+ch$/.test(e.innerText?.trim() ?? ''))
          .filter(e => { const r = e.getBoundingClientRect(); return r.left >= from - 0.5 && r.right <= to + 0.5; })
          .map(e => e.innerText.trim()), [minus.x + minus.width, plus.x]);
        assert(texts.length > 0, 'no width like "80ch" is shown between - and +');
        return texts[0];
      };
      const text = () => page.inputValue('#input');
      const setSlider = value => page.$eval('#widthSlider', (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }, value);
      assert(await shownWidth() === '80ch', `the width shows ${await shownWidth()}`);

      // A press does to the text what moving the slider does, and Wrap Text then wraps at the new width.
      // The text loads already wrapped at 80 (#89), so start from the unwrapped prose,
      // which Wrap Text at 80 changes too.
      await page.fill('#input', DEFAULT_INPUT_TEXT);
      const original = await text();
      await narrower.click();
      assert(await shownWidth() === `${80 - WIDTH_BUTTON_STEP}ch`, `after -: ${await shownWidth()}`);
      const afterPress = await text();
      await page.click('#wrapButton');
      const wrappedByButton = await text();
      await page.click('#undoButton');
      await wider.click();
      assert(await shownWidth() === '80ch', `after + : ${await shownWidth()}`);
      await page.click('#wrapButton');
      const wrappedAt80 = await text();
      await page.click('#undoButton');
      await setSlider(80 - WIDTH_BUTTON_STEP);
      const afterSlider = await text();
      await page.click('#wrapButton');
      const wrappedBySlider = await text();
      assert(afterPress === afterSlider && afterPress === original, 'pressing - changed the text differently from moving the slider');
      assert(wrappedByButton === wrappedBySlider, 'Wrap Text after - differs from Wrap Text after the slider');
      assert(wrappedByButton !== wrappedAt80 && wrappedByButton.split('\n').every(l => l.length <= 80 - WIDTH_BUTTON_STEP),
        `Wrap Text after - did not wrap at ${80 - WIDTH_BUTTON_STEP}`);

      await setSlider(80);
      for (let w = 80; w > WIDTH_SLIDER_MIN; w -= WIDTH_BUTTON_STEP) {
        assert(await narrower.isEnabled(), `- is disabled at ${w}`);
        await narrower.click();
      }
      assert(await shownWidth() === `${WIDTH_SLIDER_MIN}ch` && await narrower.isDisabled() && await wider.isEnabled(),
        `at ${await shownWidth()}: - disabled ${await narrower.isDisabled()}, + enabled ${await wider.isEnabled()}`);
      for (let w = WIDTH_SLIDER_MIN; w < WIDTH_SLIDER_MAX; w += WIDTH_BUTTON_STEP) {
        assert(await wider.isEnabled(), `+ is disabled at ${w}`);
        await wider.click();
      }
      assert(await shownWidth() === `${WIDTH_SLIDER_MAX}ch` && await wider.isDisabled() && await narrower.isEnabled(),
        `at ${await shownWidth()}: + disabled ${await wider.isDisabled()}, - enabled ${await narrower.isEnabled()}`);
    },
  },
  {
    name: `bar at ${PHONE.width}x${PHONE.height}: tabbing to a control off-screen in the bar scrolls it fully into view`,
    ...PHONE,
    run: async ({ page }) => {
      const downloadAtLoad = await box(page, '#downloadButton');
      const innerWidth = await page.evaluate(() => window.innerWidth);
      assert(downloadAtLoad && downloadAtLoad.left >= innerWidth, `Download is not displayed off-screen on load (${downloadAtLoad?.left}px)`);
      const reached = await tabThroughBar(page, '#sourceButton');
      assert(reached.some(c => c.id === 'downloadButton'), `Tab reached only ${reached.map(c => c.id).join(', ')}`);
      for (const focused of reached) {
        assert(focused.left >= 0 && focused.right <= innerWidth, `#${focused.id} has focus at ${focused.left}-${focused.right}px in a ${innerWidth}px viewport`);
      }
    },
  },
  ...[PHONE, DESKTOP].map(viewport => ({
    name: `tooltips at ${viewport.width}x${viewport.height}: hovering a control shows its full name above the bar, inside the viewport, and moving away hides it`,
    ...viewport,
    clock: true,
    run: async ({ page }) => {
      const controls = await barControls(page);
      assert(controls.length >= Object.keys(FULL_LABELS).length, `the bar shows only ${controls.map(c => c.id).join(', ')}`);
      const away = await box(page, '#input');
      for (const { id } of controls) {
        const label = await page.$eval(control(id), el => el.getAttribute('aria-label') ?? el.labels?.[0]?.textContent);
        assert(label?.startsWith(FULL_NAMES[id]), `${id} is named "${label}", not "${FULL_NAMES[id]}…"`);
        await page.hover(control(id));
        await page.clock.runFor(TOOLTIP_HOVER_DELAY_MS);
        await checkTooltipFor(page, id, `hovering ${id}`);
        await page.mouse.move(away.left + away.width / 2, away.top + away.height / 2);
        await checkNoTooltip(page, `after the mouse left ${id}`);
      }
    },
  })),
  ...[PHONE, DESKTOP].map(viewport => ({
    name: `tooltips at ${viewport.width}x${viewport.height}: keyboard focus shows a control's full name; blur and Esc hide it, and Esc still closes Help`,
    ...viewport,
    clock: true,
    run: async ({ page }) => {
      await page.focus('#input');
      await page.keyboard.press('Tab'); // Undo and Redo are disabled on load
      await checkTooltipFor(page, 'sourceButton', 'Tab to Random Wikipedia');
      await tabTo(page, 'quadrant'); // past line width and Wrap Text (#84)
      await page.keyboard.press('Escape');
      await checkNoTooltip(page, 'Esc on Quadrant');
      assert(await page.evaluate(() => document.activeElement.dataset.method) === 'quadrant', 'Esc moved focus off Quadrant');
      await page.keyboard.press('Tab');
      await checkTooltipFor(page, 'fold-in', 'Tab to Fold-In');
      await page.click('#input');
      await checkNoTooltip(page, 'Fold-In lost focus');

      // With a tooltip up from the mouse, Esc still closes Help and returns focus to it.
      await page.hover('#copyButton');
      await page.clock.runFor(TOOLTIP_HOVER_DELAY_MS);
      await checkTooltipFor(page, 'copyButton', 'hovering Copy');
      await page.focus('#helpToggle');
      await page.keyboard.press('Enter');
      assert(await page.$eval('#helpDialog', el => el.matches(':modal')), 'Help did not open');
      await page.keyboard.press('Escape');
      const after = await page.evaluate(() => ({ open: document.getElementById('helpDialog').open, focus: document.activeElement.id }));
      assert(!after.open && after.focus === 'helpToggle', `after Esc: Help open=${after.open}, focus on #${after.focus}`);
    },
  })),
  {
    name: `tooltips at ${PHONE.width}x${PHONE.height} on touch: a long press shows the full name and does not press the control; a tap presses it with no tooltip`,
    ...PHONE,
    hasTouch: true,
    clock: true,
    run: async ({ page }) => {
      assert(TOOLTIP_LONG_PRESS_MS === 500, `#74 asks for a long press of about 500ms, constants.js has ${TOOLTIP_LONG_PRESS_MS}ms`);
      const text = () => page.inputValue('#input');
      const original = await text();
      const cdp = await page.context().newCDPSession(page);
      // A tap that takes a moment, still well short of a long press: no tooltip shows at any point.
      const tap = async id => {
        const point = await centerOf(page, id);
        const noTooltip = async when => assert(await visibleTooltip(page) === null, `${when} on ${id}, a tooltip shows "${(await visibleTooltip(page))?.text}"`);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
        await noTooltip('as a tap starts');
        await page.clock.runFor(BEFORE_LONG_PRESS_MS);
        await noTooltip(`${BEFORE_LONG_PRESS_MS}ms into a tap`);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await noTooltip('as a tap ends');
      };
      await longPress(page, cdp, 'word-scramble');
      assert(await text() === original, 'the long press cut the text');
      assert(await page.$eval(control('word-scramble'), el => el.getAttribute('aria-pressed')) === 'false', 'the long press pressed Words');

      await tap('word-scramble');
      const cut = await text();
      assert(cut !== original, 'a tap did not cut the text');
      assert(await page.$eval(control('word-scramble'), el => el.getAttribute('aria-pressed')) === 'true', 'a tap did not press Words');
      await page.clock.runFor(TOOLTIP_LONG_PRESS_MS + 300);
      assert(await visibleTooltip(page) === null, `a tap showed the tooltip "${(await visibleTooltip(page))?.text}"`);

      await longPress(page, cdp, 'undoButton');
      assert(await text() === cut, 'the long press on Undo undid the cut');
      await page.tap('#undoButton');
      assert(await text() === original, 'a tap on Undo after a long press did not undo');
      await cdp.detach();
    },
  },
  // Was "each technique's tooltip is its name alone" (#79). #85 adds a line
  // break and a description to the techniques' and Clear's tooltips; every
  // other control's stays its name alone, which tabbing through the whole bar
  // checks.
  ...BAR_VIEWPORTS.map(viewport => ({
    name: `tooltips at ${viewport.width}x${viewport.height}: each technique shows its name and a one-line description, Clear "Clear" and "Undo brings it back", every other control its name alone, on keyboard focus, hover and a long press; no line wraps, and every aria-label and accessible name is unchanged (#85)`,
    ...viewport,
    hasTouch: true,
    clock: true,
    run: async ({ page }) => {
      const described = Object.keys(TOOLTIP_TEXT);
      const controls = (await barControls(page)).map(c => c.id);
      for (const id of controls.filter(c => c !== 'widthSlider')) {
        const label = await page.$eval(control(id), el => el.getAttribute('aria-label'));
        assert(label === ARIA_LABELS[id], `${id}'s aria-label is "${label}", not "${ARIA_LABELS[id]}"`);
        const name = await accessibleName(page, control(id));
        assert(name === label, `${id}'s accessible name is "${name}", not its aria-label "${label}"`);
      }

      // Every control Tab reaches; Redo is disabled, so a cut enables Undo only.
      await page.click(control('word-scramble'));
      await page.mouse.move(0, 0);
      await page.focus('#input');
      await tabTo(page, 'clearButton');
      await page.click('#input');
      await checkNoTooltip(page, 'after focus left the bar');

      const away = await box(page, '#input');
      for (const id of described) {
        await page.$eval(control(id), el => el.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
        await page.hover(control(id));
        await page.clock.runFor(TOOLTIP_HOVER_DELAY_MS);
        await checkTooltipFor(page, id, `hovering ${id}`);
        await page.mouse.move(away.left + away.width / 2, away.top + away.height / 2);
        await checkNoTooltip(page, `after the mouse left ${id}`);
      }

      const text = await page.inputValue('#input');
      const cdp = await page.context().newCDPSession(page);
      for (const id of described) {
        await longPress(page, cdp, id);
      }
      await cdp.detach();
      assert(await page.inputValue('#input') === text, 'a long press changed the text');
    },
  })),
  {
    // Touch screens keep :hover on the last control tapped until the next tap
    // elsewhere, so a hover fill would stick to it.
    name: `bar at ${PHONE.width}x${PHONE.height} on touch: a tapped control keeps its own look, not the hover fill`,
    ...PHONE,
    hasTouch: true,
    run: async ({ page }) => {
      const background = id => page.$eval(control(id), el => getComputedStyle(el).backgroundColor);
      for (const id of ['copyButton', 'wrapButton']) {
        const before = await background(id);
        await page.tap(control(id));
        await nextFrame(page);
        assert(await background(id) === before, `after a tap #${id} is ${await background(id)}, not ${before} as before it`);
      }
      // A tapped technique shows as pressed, the accent fill.
      const pressed = await page.evaluate(() => {
        const probe = document.body.appendChild(document.createElement('div'));
        probe.style.background = 'var(--accent)';
        const color = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return color;
      });
      await page.tap(control('quadrant'));
      await nextFrame(page);
      assert(await background('quadrant') === pressed, `after a tap Quadrant is ${await background('quadrant')}, not the pressed ${pressed}`);
    },
  },
  ...[PHONE, DESKTOP].map(viewport => ({
    name: `status lines at ${viewport.width}x${viewport.height}: no space while empty; shown directly above the bar while they have text, then gone`,
    ...viewport,
    clock: true,
    run: async ({ page }) => {
      const checkAboveBar = async id => {
        const [status, bar] = [await box(page, `#${id}`), await box(page, BAR)];
        assert(status && status.height > 0, `#${id} is not displayed while it has text`);
        checkInViewport(status, { innerWidth: viewport.width, innerHeight: viewport.height }, `#${id}`, 'while it has text');
        assert(Math.abs(status.bottom - bar.top) <= 1, `#${id} ends at ${status.bottom}px, the bar starts at ${bar.top}px`);
        // In the page's flow, not over the text (epic #72: nothing opens over the text).
        const text = await box(page, '#input');
        assert(text.bottom <= status.top + 0.5, `the text ends at ${text.bottom}px, under #${id}, which starts at ${status.top}px`);
      };
      for (const id of STATUSES) {
        assert(await box(page, `#${id}`) === null, `#${id} takes up space while empty`);
      }
      await showWikipediaStatus(page);
      await checkAboveBar('sourceStatus');
      // The app clears it when an article loads, or SOURCE_STATUS_CLEAR_MS
      // (4000ms) after an error. No test reaches Wikipedia, so this is the error's clear.
      await page.clock.runFor(SOURCE_STATUS_CLEAR_MS);
      assert(await box(page, '#sourceStatus') === null, '#sourceStatus is still displayed after it cleared');
      await page.click('#copyButton');
      await page.waitForFunction(() => document.getElementById('copyStatus').textContent === 'Copied');
      await checkAboveBar('copyStatus');
      await page.clock.runFor(COPY_STATUS_CLEAR_MS);
      assert(await statusText(page, 'copyStatus') === '', `#copyStatus still reads "${await statusText(page, 'copyStatus')}"`);
      assert(await box(page, '#copyStatus') === null, '#copyStatus is still displayed after it cleared');
    },
  })),
  {
    name: `Random Wikipedia at ${PHONE.width}x${PHONE.height}: the error clears itself after ${SOURCE_STATUS_CLEAR_MS}ms and then takes no space`,
    ...PHONE,
    clock: true,
    run: async ({ page }) => {
      await showWikipediaStatus(page);
      assert(await box(page, '#sourceStatus') !== null, '#sourceStatus is not displayed after a failed fetch');
      await checkErrorClears(page, 'after a failed fetch');
      assert(await box(page, '#sourceStatus') === null, '#sourceStatus still takes up space after it cleared');
    },
  },
  {
    name: `Random Wikipedia: "Loading" stays up for a request slower than ${SOURCE_STATUS_CLEAR_MS}ms, and the error's delay starts when it shows`,
    clock: true,
    run: async ({ page }) => {
      const release = await holdWikipedia(page);
      await page.click('#sourceButton');
      await page.clock.runFor(SOURCE_STATUS_CLEAR_MS * 2);
      assert(await sourceStatusText(page) === WIKIPEDIA_LOADING, `the status reads "${await sourceStatusText(page)}" while the request is pending`);
      assert(await page.isDisabled('#sourceButton'), 'the button is enabled while the request is pending');
      release();
      await page.waitForFunction(() => !document.getElementById('sourceButton').disabled);
      assert(await sourceStatusText(page) === WIKIPEDIA_ERROR, `the status reads "${await sourceStatusText(page)}" after the slow request failed`);
      await checkErrorClears(page, 'after a slow request');
    },
  },
  {
    name: 'Random Wikipedia: a new click cancels the previous error\'s pending clear, so it cannot wipe the new message',
    clock: true,
    run: async ({ page }) => {
      await showWikipediaStatus(page);
      await page.clock.runFor(SOURCE_STATUS_CLEAR_MS - 100);
      const release = await holdWikipedia(page);
      await page.click('#sourceButton');
      await page.clock.runFor(200);
      assert(await sourceStatusText(page) === WIKIPEDIA_LOADING, `the first error's timer left "${await sourceStatusText(page)}" during the second request`);
      release();
      await page.waitForFunction(() => !document.getElementById('sourceButton').disabled);
      await checkErrorClears(page, 'the second error');
    },
  },
  ...[PHONE, DESKTOP].map(viewport => ({
    name: `at ${viewport.width}x${viewport.height} every control works from the bar`,
    ...viewport,
    clock: true,
    run: async ({ page }) => {
      const text = () => page.inputValue('#input');
      const original = await text();
      await page.click(control('word-scramble'));
      const cut = await text();
      assert(cut !== original, 'the technique did not cut the text');
      assert(await page.$eval(control('word-scramble'), el => el.getAttribute('aria-pressed')) === 'true', 'the technique does not show as pressed');
      await page.click('#undoButton');
      assert(await text() === original, 'Undo did not undo the cut');
      await page.click('#redoButton');
      assert(await text() === cut, 'Redo did not bring back the cut');
      await page.click('#copyButton');
      await page.waitForFunction(() => document.getElementById('copyStatus').textContent === 'Copied');
      assert(await page.evaluate(() => navigator.clipboard.readText()) === cut, 'Copy did not copy the text');
      const [download] = await Promise.all([page.waitForEvent('download'), page.click('#downloadButton')]);
      assert(/\.txt$/.test(download.suggestedFilename()), `Download saved ${download.suggestedFilename()}`);
      if (viewport.width <= 600) {
        const narrower = page.getByRole('button', { name: 'Narrower lines', exact: true });
        // Bounded, so a - that never disables fails here instead of hanging.
        const maxPresses = (WIDTH_SLIDER_MAX - WIDTH_SLIDER_MIN) / WIDTH_BUTTON_STEP + 1;
        for (let presses = 0; presses < maxPresses && await narrower.isEnabled(); presses++) {
          await narrower.click();
        }
        assert(await narrower.isDisabled(), `- is still enabled after ${maxPresses} presses, at ${await page.textContent('#widthValue')}`);
      } else {
        await page.focus('#widthSlider');
        await page.keyboard.press('Home');
        assert(await page.textContent('#widthValue') === String(WIDTH_SLIDER_MIN), `the slider's Home key left the width at ${await page.textContent('#widthValue')}`);
      }
      await page.click('#wrapButton');
      const wrapped = await text();
      assert(wrapped !== cut && wrapped.split('\n').every(line => line.length <= WIDTH_SLIDER_MIN), `Wrap Text did not wrap to ${WIDTH_SLIDER_MIN}`);
      await page.click('#clearButton');
      assert(await text() === '', 'Clear did not empty the text');
      await showWikipediaStatus(page);
    },
  })),
  {
    name: 'element ids are unique, and exactly one Undo button is visible at every width',
    run: async ({ page }) => {
      const duplicates = await page.$$eval('[id]', els => els.map(el => el.id).filter((id, i, ids) => ids.indexOf(id) !== i));
      assert(duplicates.length === 0, `duplicate ids: ${duplicates.join(', ')}`);
      for (const width of [320, ...VIEWPORT_WIDTHS, 600, 601, 769]) {
        await page.setViewportSize({ width, height: PHONE.height });
        const undos = await page.getByRole('button', { name: 'Undo', exact: true }).evaluateAll(els => els.filter(el => el.checkVisibility()).length);
        assert(undos === 1, `${undos} Undo buttons are visible at ${width}px`);
      }
    },
  },
  {
    name: `phone at ${PHONE.width}x${PHONE.height}: the page does not scroll, on load, after a cut-up and with long text`,
    ...PHONE,
    run: async ({ page }) => {
      await checkPageDoesNotScroll(page, 'on load');
      await page.click(control('word-scramble'));
      await checkPageDoesNotScroll(page, 'after a cut-up');
      await page.fill('#input', LONG_TEXT);
      await checkPageDoesNotScroll(page, 'with long text');
    },
  },
  {
    name: `phone at ${PHONE.width}x${PHONE.height}: the textarea fills the space between the header and the bar`,
    ...PHONE,
    run: async ({ page }) => {
      await checkTextFillsScreen(page, 'on load');
      await page.fill('#input', LONG_TEXT);
      await checkTextFillsScreen(page, 'with long text');
    },
  },
  {
    name: `phone at ${PHONE.width}x${PHONE.height}: with long text the textarea scrolls on its own, and scrolling it past its end does not scroll the page`,
    ...PHONE,
    run: async ({ page }) => {
      await page.fill('#input', LONG_TEXT);
      const scroll = await page.$eval('#input', el => {
        const { scrollHeight, clientHeight } = el;
        el.scrollTop = 100;
        const moved = el.scrollTop;
        el.scrollTop = 0;
        return { scrollHeight, clientHeight, moved };
      });
      assert(scroll.scrollHeight > scroll.clientHeight, `the textarea does not scroll (${scroll.scrollHeight}px in ${scroll.clientHeight}px)`);
      assert(scroll.moved > 0, 'setting scrollTop did not move the textarea');
      const text = await box(page, '#input');
      await page.mouse.move(text.left + text.width / 2, text.top + text.height / 2);
      await page.mouse.wheel(0, scroll.scrollHeight * 2);
      await page.waitForFunction(() => {
        const el = document.getElementById('input');
        return el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
      });
      for (let i = 0; i < 3; i++) {
        await page.mouse.wheel(0, 500);
      }
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await page.waitForTimeout(200);
      const scrollY = await page.evaluate(() => window.scrollY);
      assert(scrollY === 0, `scrolling the textarea past its end scrolled the page to ${scrollY}px`);
    },
  },
  {
    name: `phone at ${PHONE.width}x${PHONE.height}: the textarea keeps its scrolling to itself, cannot be resized, and its font is at least ${MIN_PHONE_TEXT_FONT_PX}px`,
    ...PHONE,
    run: async ({ page }) => {
      const style = await page.$eval('#input', el => {
        const css = getComputedStyle(el);
        return { overscroll: css.overscrollBehaviorY, resize: css.resize, fontSize: parseFloat(css.fontSize) };
      });
      assert(['contain', 'none'].includes(style.overscroll), `overscroll-behavior-y is ${style.overscroll}`);
      assert(style.resize === 'none', `resize is ${style.resize}`);
      assert(style.fontSize >= MIN_PHONE_TEXT_FONT_PX, `font size is ${style.fontSize}px`);
    },
  },
  {
    name: 'phone at 375x500 and 390x664: the page does not scroll and the textarea fills the space between the header and the bar',
    run: async ({ page }) => {
      for (const [width, height] of [[375, 500], [390, 664]]) {
        await page.setViewportSize({ width, height });
        await page.fill('#input', DEFAULT_INPUT_TEXT);
        await checkPageDoesNotScroll(page, `${width}x${height} on load`);
        await checkTextFillsScreen(page, `${width}x${height} on load`);
        await page.fill('#input', LONG_TEXT);
        await checkPageDoesNotScroll(page, `${width}x${height} with long text`);
        await checkTextFillsScreen(page, `${width}x${height} with long text`);
      }
    },
  },
  {
    name: `phone at ${PHONE.width}x${PHONE.height}: the "Your text:" label is not displayed but still names the textarea`,
    ...PHONE,
    run: async ({ page }) => {
      assert(await box(page, 'label[for="input"]') === null, 'the label is displayed');
      const name = await accessibleName(page, '#input');
      assert(name?.toLowerCase() === 'your text:', `the textarea is named "${name}"`);
    },
  },
  ...FIT_VIEWPORTS.map(viewport => ({
    name: `page at ${viewport.width}x${viewport.height} fits the screen: no page scroll on load, after a cut-up or with long text, and the textarea fills the space between the header and the bar`,
    ...viewport,
    run: async ({ page }) => {
      const check = async when => {
        await checkPageDoesNotScroll(page, when);
        await checkTextFillsScreen(page, when, { minShare: 0 });
      };
      await check('on load');
      await page.click(control('word-scramble'));
      await check('after a cut-up');
      await page.fill('#input', LONG_TEXT);
      await check('with long text');
      assert(await box(page, 'label[for="input"]') !== null, 'the "Your text:" label is not displayed');
    },
  })),
  {
    name: 'at 1280x900 the textarea is at least 450px tall and named "Your text:"',
    run: async ({ page }) => {
      const text = await box(page, '#input');
      assert(text.height >= 450, `the textarea is ${text.height}px tall`);
      const name = await accessibleName(page, '#input');
      assert(name?.toLowerCase() === 'your text:', `the textarea is named "${name}"`);
    },
  },
  {
    name: 'on load at width 80 the text is wrapped to more than 3 lines, none over 80, Undo is disabled, and changing the width does not rewrap it',
    run: async ({ page }) => {
      assert(await page.textContent('#widthValue') === '80', `the width is ${await page.textContent('#widthValue')} on load`);
      const text = await page.inputValue('#input');
      const lines = text.split('\n').length;
      assert(lines > 3, `the text has ${lines} lines on load`);
      assert(longestLine(text) <= 80, `a line is ${longestLine(text)} characters on load`);
      assert(wordsOf(text) === wordsOf(DEFAULT_INPUT_TEXT), 'the loaded text is not the default text');
      assert(await page.isDisabled('#undoButton'), 'Undo is enabled on load');
      await setWidth(page, 40);
      assert(await page.inputValue('#input') === text, 'changing the width rewrapped the text');
    },
  },
  {
    name: 'Fold-In on the loaded text gives more than 3 lines, none over 80; at width 40 a typed long line is not wrapped, and Line Shuffle and Fold-In leave it as it is (#111)',
    run: async ({ page }) => {
      await page.click(control('fold-in'));
      const folded = await page.inputValue('#input');
      assert(folded.split('\n').length > 3, `Fold-In gave ${folded.split('\n').length} lines`);
      assert(longestLine(folded) <= 80, `after Fold-In a line is ${longestLine(folded)} characters`);
      await setWidth(page, 40);
      await page.fill('#input', '');
      await page.focus('#input');
      await page.keyboard.type(LONG_PARAGRAPH);
      assert(await page.inputValue('#input') === LONG_PARAGRAPH, 'typing changed the typed text');
      for (const method of ['line-shuffle', 'fold-in']) {
        await page.click(control(method));
        const result = await page.inputValue('#input');
        assert(result === LONG_PARAGRAPH, `${method} changed the typed long line: ${JSON.stringify(result)}`);
      }
    },
  },
  {
    name: 'at width 40 a paste into the middle of the text is wrapped in place of the selection, leaves the text around it as it was, puts the cursor after it, and records no Undo step',
    run: async ({ page }) => {
      await setWidth(page, 40);
      const original = await page.inputValue('#input');
      // Select the second word of the second paragraph, so the paste replaces it.
      const start = original.indexOf('\n\n') + 2 + original.slice(original.indexOf('\n\n') + 2).indexOf(' ') + 1;
      const end = original.indexOf(' ', start);
      const [before, after] = [original.slice(0, start), original.slice(end)];
      await page.focus('#input');
      await page.$eval('#input', (el, [from, to]) => el.setSelectionRange(from, to), [start, end]);
      await page.evaluate(text => navigator.clipboard.writeText(text), LONG_PARAGRAPH);
      await page.keyboard.press('ControlOrMeta+V');
      const result = await page.evaluate(() => {
        const el = document.getElementById('input');
        return { text: el.value, start: el.selectionStart, end: el.selectionEnd, undo: document.getElementById('undoButton').disabled };
      });
      assert(result.text.startsWith(before), 'the text before the paste changed');
      assert(result.text.endsWith(after), 'the text after the paste changed');
      const pasted = result.text.slice(before.length, result.text.length - after.length);
      assert(wordsOf(pasted) === wordsOf(LONG_PARAGRAPH), `the pasted text is ${JSON.stringify(pasted)}`);
      assert(pasted.includes('\n') && longestLine(pasted) <= 40, `the pasted text is not wrapped to 40: ${JSON.stringify(pasted)}`);
      const cursor = before.length + pasted.length;
      assert(result.start === cursor && result.end === cursor, `the cursor is at ${result.start}-${result.end}, not ${cursor}`);
      assert(result.undo, 'the paste recorded an Undo step');
    },
  },
  {
    name: 'at width 40 Random Wikipedia appends the article wrapped to 40, and one Undo restores the text from before the insert',
    run: async ({ page }) => {
      await mockWikipedia(page);
      await setWidth(page, 40);
      const original = await page.inputValue('#input');
      await page.click('#sourceButton');
      await page.waitForFunction(() => !document.getElementById('sourceButton').disabled);
      const text = await page.inputValue('#input');
      const prefix = `${original.trimEnd()}\n\n`;
      assert(text.startsWith(prefix), `the insert did not append after the text: ${JSON.stringify(text.slice(0, 200))}`);
      const added = text.slice(prefix.length);
      assert(wordsOf(added) === wordsOf(`${MOCK_ARTICLE_TITLE} ${MOCK_ARTICLE_LEAD}`), `the appended text is ${JSON.stringify(added)}`);
      assert(longestLine(added) <= 40, `an appended line is ${longestLine(added)} characters`);
      await page.click('#undoButton');
      assert(await page.inputValue('#input') === original, 'one Undo did not restore the text from before the insert');
      assert(await page.isDisabled('#undoButton'), 'Undo is still enabled after undoing the insert');
    },
  },
  // The Random button and its source menu (#118).
  ...BAR_VIEWPORTS.map(viewport => ({
    name: `source menu at ${viewport.width}x${viewport.height}: with the bar scrolled to the start, the open menu is fully inside the viewport and each item is the topmost element at its center, so the bar's scroller does not clip it`,
    ...viewport,
    run: async ({ page }) => {
      await page.$eval(BAR_SCROLLER, el => { el.scrollLeft = 0; });
      await nextFrame(page);
      const state = await openSourceMenu(page);
      const screen = { innerWidth: viewport.width, innerHeight: viewport.height };
      checkInViewport(state.box, screen, 'the source menu', 'with the menu open');
      assert(state.items.length === SOURCES.length, `the menu has ${state.items.length} items, not ${SOURCES.length}`);
      for (const item of state.items) {
        checkInViewport(item, screen, `the "${item.name}" item`, 'with the menu open');
        assert(item.width > 0 && item.height > 0 && item.topmost, `the "${item.name}" item is not the topmost element at its center, so something covers or clips it`);
      }
    },
  })),
  {
    name: 'source controls on load: #sourceButton reads "Random Wikipedia" as its label, aria-label and tooltip; #sourceMenuButton is a chevron named "Choose source" with aria-haspopup="menu" and aria-expanded="false"',
    clock: true,
    run: async ({ page }) => {
      const read = () => page.evaluate(() => {
        const [button, chevron] = ['sourceButton', 'sourceMenuButton'].map(id => document.getElementById(id));
        return {
          label: button.querySelector('.btn-label')?.innerText.trim(),
          aria: button.getAttribute('aria-label'),
          chevron: { aria: chevron.getAttribute('aria-label'), popup: chevron.getAttribute('aria-haspopup'), expanded: chevron.getAttribute('aria-expanded'), icon: !!chevron.querySelector('svg') },
          group: button.closest('[role="group"]')?.getAttribute('aria-label') === 'Source' && chevron.closest('[role="group"]')?.getAttribute('aria-label') === 'Source',
          oldButton: !!document.getElementById('wikipediaButton'),
          oldStatus: !!document.getElementById('wikipediaStatus'),
          status: document.getElementById('sourceStatus')?.getAttribute('role'),
        };
      });
      const state = await read();
      assert(state.label === 'Random Wikipedia' && state.aria === 'Random Wikipedia', `#sourceButton shows "${state.label}" and is named "${state.aria}"`);
      assert(state.chevron.aria === 'Choose source' && state.chevron.popup === 'menu' && state.chevron.expanded === 'false' && state.chevron.icon,
        `#sourceMenuButton is ${JSON.stringify(state.chevron)}`);
      assert(state.group, 'the two source controls are not both in the Source group');
      assert(!state.oldButton && !state.oldStatus, '#wikipediaButton or #wikipediaStatus is still on the page');
      assert(state.status === 'status', `#sourceStatus has role "${state.status}"`);
      await page.hover('#sourceButton');
      await page.clock.runFor(TOOLTIP_HOVER_DELAY_MS);
      const tip = await visibleTooltip(page);
      assert(tip?.text === 'Random Wikipedia', `the tooltip on #sourceButton reads "${tip?.text}"`);
    },
  },
  {
    name: 'source menu: the chevron opens a menu listing every source as a menuitemradio, with Wikipedia checked and focused; Escape closes it, returns focus to the chevron and inserts nothing',
    run: async ({ page }) => {
      const requests = recordExternalRequests(page);
      const original = await page.inputValue('#input');
      const state = await openSourceMenu(page);
      assert(state.items.map(i => i.name).join() === SOURCES.map(s => s.name).join(), `the menu lists ${state.items.map(i => i.name).join(', ')}`);
      assert(state.items.map(i => i.checked).join() === SOURCES.map(s => String(s.name === 'Wikipedia')).join(), `aria-checked is ${state.items.map(i => i.checked).join(', ')}`);
      assert(state.focus === 'item:Wikipedia', `focus is on ${state.focus}, not the checked item`);
      await page.keyboard.press('Escape');
      const closed = await checkSourceMenuClosed(page, 'after Escape');
      assert(closed.focus === 'sourceMenuButton', `after Escape focus is on "${closed.focus}", not the chevron`);
      assert(await page.inputValue('#input') === original, 'Escape changed the text');
      assert(requests.length === 0, `Escape fetched ${requests.join(', ')}`);
      assert(await sourceStatusText(page) === '', `after Escape the status reads "${await sourceStatusText(page)}"`);
    },
  },
  {
    name: 'source menu: a click outside the menu closes it and inserts nothing',
    run: async ({ page }) => {
      const requests = recordExternalRequests(page);
      const original = await page.inputValue('#input');
      await openSourceMenu(page);
      const text = await box(page, '#input');
      await page.mouse.click(text.left + text.width / 2, text.top + 20);
      await checkSourceMenuClosed(page, 'after a click on the text');
      assert(await page.inputValue('#input') === original, 'the click outside changed the text');
      assert(requests.length === 0, `the click outside fetched ${requests.join(', ')}`);
    },
  },
  {
    name: 'source menu: a second click on the chevron closes it and inserts nothing',
    run: async ({ page }) => {
      const requests = recordExternalRequests(page);
      const original = await page.inputValue('#input');
      await openSourceMenu(page);
      await page.click('#sourceMenuButton');
      await checkSourceMenuClosed(page, 'after a second click on the chevron');
      assert(await page.inputValue('#input') === original, 'the second click changed the text');
      assert(requests.length === 0, `the second click fetched ${requests.join(', ')}`);
      await openSourceMenu(page);
    },
  },
  {
    name: 'source menu: choosing an item selects it (aria-checked), closes the menu, returns focus to #sourceButton, relabels it "Random <name>" (label, aria-label, tooltip) and inserts nothing; the next #sourceButton click inserts from it',
    clock: true,
    run: async ({ page }) => {
      const requests = recordExternalRequests(page);
      // Every request is aborted, so each insert ends in its source's own error.
      for (const source of [...SOURCES.slice(1), SOURCES[0]]) {
        await chooseSource(page, source.name);
        const expected = `Random ${source.name}`;
        await page.hover('#sourceButton');
        await page.clock.runFor(TOOLTIP_HOVER_DELAY_MS);
        const tip = await visibleTooltip(page);
        assert(tip?.text === expected, `after choosing ${source.name} the tooltip on #sourceButton reads "${tip?.text}"`);
        await page.mouse.move(0, 0);

        requests.length = 0;
        await insertFromSource(page);
        assert(requests.length > 0 && requests.every(url => hostOf(url).endsWith(source.host)), `#sourceButton with ${source.name} selected requested ${requests.join(', ') || 'nothing'}`);
        assert(await sourceStatusText(page) === source.error, `#sourceButton with ${source.name} selected left the status "${await sourceStatusText(page)}"`);
        // Clear the error, so the next choice can show it put nothing in the status.
        await page.clock.runFor(SOURCE_STATUS_CLEAR_MS);

        const state = await openSourceMenu(page);
        assert(state.items.map(i => i.checked).join() === SOURCES.map(s => String(s === source)).join(), `with ${source.name} chosen aria-checked is ${state.items.map(i => i.checked).join(', ')}`);
        assert(state.focus === `item:${source.name}`, `with ${source.name} chosen the menu opened with focus on ${state.focus}`);
        await page.keyboard.press('Escape');
        await checkSourceMenuClosed(page, `Escape with ${source.name} chosen`);
      }
    },
  },
  {
    name: 'source menu from the keyboard: ArrowDown on the chevron opens it on the checked item; arrow keys, Home and End move through the items, wrapping; Tab closes it and moves on from the chevron; Enter and Space choose, insert nothing and put focus on #sourceButton, where Enter inserts from the chosen source',
    clock: true,
    run: async ({ page }) => {
      const focus = async () => (await sourceMenuState(page)).focus;
      await page.focus('#sourceMenuButton');
      await page.keyboard.press('ArrowDown');
      assert((await sourceMenuState(page)).count === 1 && await focus() === 'item:Wikipedia', `ArrowDown on the chevron left focus on ${await focus()}`);
      const steps = [['ArrowDown', 'Wikisource'], ['ArrowDown', 'Federal Register'], ['ArrowDown', 'Wikipedia'], ['ArrowUp', 'Federal Register'], ['Home', 'Wikipedia'], ['End', 'Federal Register']];
      for (const [key, name] of steps) {
        await page.keyboard.press(key);
        assert(await focus() === `item:${name}`, `${key} moved focus to ${await focus()}, not ${name}`);
      }
      await page.keyboard.press('Tab');
      await checkSourceMenuClosed(page, 'after Tab');
      const next = barSections(true)[2][0];
      assert(await focus() === next, `Tab from the menu moved focus to "${await focus()}", not #${next} after the chevron`);
      await page.keyboard.press('Shift+Tab');
      assert(await focus() === 'sourceMenuButton', `Shift+Tab went to "${await focus()}"`);
      const requests = recordExternalRequests(page);
      const checkEnter = await watchSourceChoice(page);
      await page.keyboard.press('Enter');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await checkEnter('Wikisource', 'with Enter');
      await page.keyboard.press('Enter');
      await page.waitForFunction(sourceControlsEnabled);
      assert(requests.length > 0 && requests.every(url => hostOf(url).endsWith('wikisource.org')), `Enter on #sourceButton with Wikisource chosen requested ${requests.join(', ') || 'nothing'}`);
      assert(await sourceStatusText(page) === sourceNamed('Wikisource').error, `Enter on #sourceButton with Wikisource chosen left the status "${await sourceStatusText(page)}"`);

      await page.focus('#sourceMenuButton');
      await page.keyboard.press('ArrowDown');
      assert(await focus() === 'item:Wikisource', `ArrowDown on the chevron with Wikisource chosen left focus on ${await focus()}`);
      await page.keyboard.press('ArrowDown');
      // Clear the error, so the next choice can show it put nothing in the status.
      await page.clock.runFor(SOURCE_STATUS_CLEAR_MS);
      const checkSpace = await watchSourceChoice(page);
      await page.keyboard.press('Space');
      await checkSpace('Federal Register', 'with Space');
    },
  },
  {
    name: 'source menu: #sourceButton and #sourceMenuButton are both disabled while a fetch is in flight, for the default source and for one chosen from the menu, which itself fetches nothing',
    clock: true,
    run: async ({ page }) => {
      const disabled = () => page.evaluate(() => ['sourceButton', 'sourceMenuButton'].map(id => document.getElementById(id).disabled).join());
      for (const source of [sourceNamed('Wikipedia'), sourceNamed('Wikisource')]) {
        if (source.name !== 'Wikipedia') {
          await chooseSource(page, source.name);
        }
        const release = await holdHost(page, source.host);
        await page.click('#sourceButton');
        assert(await sourceStatusText(page) === source.loading, `with ${source.name} the status reads "${await sourceStatusText(page)}" while the request is held`);
        assert(await disabled() === 'true,true', `with ${source.name}, while the request is held, disabled is ${await disabled()}`);
        release();
        await page.waitForFunction(sourceControlsEnabled);
        // Clear the error, so the next choice can show it put nothing in the status.
        await page.clock.runFor(SOURCE_STATUS_CLEAR_MS);
      }
    },
  },
  {
    name: 'source menu: choosing Wikipedia from the menu inserts nothing; #sourceButton then appends the article after the text, and one Undo restores the text from before the insert',
    run: async ({ page }) => {
      await mockWikipedia(page);
      const added = await checkInsertFromChosenSource(page, 'Wikipedia');
      assert(wordsOf(added) === wordsOf(`${MOCK_ARTICLE_TITLE} ${MOCK_ARTICLE_LEAD}`), `the appended text is ${JSON.stringify(added)}`);
    },
  },
  // Wikisource (#119) and the Federal Register (#120).
  {
    name: 'Random Wikisource: choosing Wikisource from the menu inserts nothing; #sourceButton then appends the heading line, a blank line and the text after the existing text, and one Undo restores the text from before the insert',
    run: async ({ page }) => {
      await mockWikisource(page);
      const added = await checkInsertFromChosenSource(page, 'Wikisource');
      const [heading, blank] = added.split('\n');
      assert(heading === MOCK_WIKISOURCE_HEADING && blank === '', `the insert starts ${JSON.stringify(added.slice(0, 80))}, not the heading "${MOCK_WIKISOURCE_HEADING}" and a blank line`);
      assert(wordsOf(added) === wordsOf(`${MOCK_WIKISOURCE_HEADING} ${MOCK_WIKISOURCE_PARAGRAPH}`), `the appended text is ${JSON.stringify(added)}`);
    },
  },
  {
    name: 'Random Federal Register: choosing Federal Register from the menu inserts nothing; #sourceButton then appends each document\'s heading line and abstract after the existing text, and one Undo restores the text from before the insert',
    run: async ({ page }) => {
      await mockFederalRegister(page);
      const added = await checkInsertFromChosenSource(page, 'Federal Register');
      const orders = [MOCK_FEDERAL_REGISTER_BLOCKS, [...MOCK_FEDERAL_REGISTER_BLOCKS].reverse()].map(blocks => wordsOf(blocks.join(' ')));
      assert(orders.includes(wordsOf(added)), `the appended text is ${JSON.stringify(added)}`);
      const headings = added.split('\n').filter(line => / \((Mock|Other) Agency, (Rule|Notice), 2026-12-0\d\)$/.test(line));
      assert(headings.length === 2, `the insert has ${headings.length} heading lines: ${JSON.stringify(added.slice(0, 200))}`);
    },
  },
  ...['Wikisource', 'Federal Register'].map(name => ({
    name: `Random ${name} at ${PHONE.width}x${PHONE.height}: choosing ${name} from the menu inserts nothing; with the request aborted, #sourceButton then shows the ${name} error in #sourceStatus, which clears itself after ${SOURCE_STATUS_CLEAR_MS}ms`,
    ...PHONE,
    clock: true,
    run: async ({ page }) => {
      await checkSourceErrorClears(page, name);
    },
  })),
  {
    name: 'Random Wikisource and Random Federal Register: choosing each from the menu inserts nothing; #sourceButton then shows its own "Loading" text while its request is held',
    clock: true,
    run: async ({ page }) => {
      for (const source of SOURCES.slice(1)) {
        const release = await holdHost(page, source.host);
        await chooseSource(page, source.name);
        await page.click('#sourceButton');
        assert(await sourceStatusText(page) === source.loading, `while the ${source.name} request is held the status reads "${await sourceStatusText(page)}", not "${source.loading}"`);
        release();
        await page.waitForFunction(sourceControlsEnabled);
        assert(await sourceStatusText(page) === source.error, `after the held ${source.name} request failed the status reads "${await sourceStatusText(page)}"`);
        // Clear the error, so the next choice can show it put nothing in the status.
        await page.clock.runFor(SOURCE_STATUS_CLEAR_MS);
      }
    },
  },
  {
    // The sweep of "bar from 601px to 1600px" above, with the longest label (#120).
    name: 'with Random Federal Register selected, bar from 601px to 1600px: wherever line width is the slider, the bar does not scroll',
    run: async ({ page }) => {
      await chooseSource(page, 'Federal Register');
      for (const width of [601, 768, 947, 948, 1024, 1135, 1136, 1175, 1200, 1235, 1236, 1280, 1600]) {
        await page.setViewportSize({ width, height: 900 });
        const state = await page.$eval(BAR_SCROLLER, el => ({
          slider: document.getElementById('widthSlider').checkVisibility(),
          scrolls: el.scrollWidth > el.clientWidth,
          widths: `${el.scrollWidth}px in ${el.clientWidth}px`,
        }));
        assert(!(state.slider && state.scrolls), `at ${width}px the bar shows the slider and scrolls sideways (${state.widths})`);
      }
    },
  },
  // The longest label, Random Federal Register, still fits (#119, #120).
  ...['Wikisource', 'Federal Register'].flatMap(name => BAR_VIEWPORTS.filter(v => v.width >= MIN_UNSCROLLED_BAR_WIDTH).map(viewport => ({
    name: `with Random ${name} selected, bar at ${viewport.width}x${viewport.height}: the bar does not scroll${viewport.width >= 1280 ? ', and every button shows its icon and full name' : ''}`,
    ...viewport,
    run: async ({ page }) => {
      await chooseSource(page, name);
      const bar = await page.$eval(BAR_SCROLLER, el => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
      assert(bar.scrollWidth <= bar.clientWidth, `the bar scrolls (${bar.scrollWidth}px in ${bar.clientWidth}px)`);
      if (viewport.width >= 1280) {
        const labels = { ...FULL_LABELS, sourceButton: `Random ${name}` };
        const buttons = (await barControls(page)).filter(c => c.id !== 'widthSlider');
        assert(buttons.map(b => b.id).join() === Object.keys(labels).join(), `the bar shows the buttons ${buttons.map(b => b.id).join(', ')}`);
        for (const b of buttons) {
          assert(b.icon, `#${b.id} shows no icon`);
          assert(b.text === labels[b.id], `#${b.id} shows "${b.text}", not "${labels[b.id]}"`);
        }
      }
    },
  }))),
  {
    name: 'at width 40 Word Scramble on the loaded text leaves more than one line, none over 40',
    run: async ({ page }) => {
      await setWidth(page, 40);
      const loaded = await page.inputValue('#input');
      await page.click(control('word-scramble'));
      const result = await page.inputValue('#input');
      assert(wordsOf(result).split(' ').sort().join(' ') === wordsOf(loaded).split(' ').sort().join(' '), 'word-scramble changed the words');
      assert(result.split('\n').length > 1, `word-scramble gave ${result.split('\n').length} line`);
      assert(longestLine(result) <= 40, `after word-scramble a line is ${longestLine(result)} characters`);
    },
  },
  // Sentence Shuffle keeps the line breaks and doesn't wrap (#98, PR #104): a
  // sentence that starts partway along a line moves to its own line, padded so
  // its characters keep their columns, and the sentences move as blocks. They
  // are highlighted where they are in the text before they move.
  {
    name: 'at width 40 Sentence Shuffle on the loaded text does not reflow it: the result is the planned cut, and every line of it is a line of the text, or the part of one up to or from where a sentence starts, padded to its column',
    run: async ({ page }) => {
      await setWidth(page, 40);
      const loaded = await page.inputValue('#input');
      await seedPageRandom(page, 5);
      await page.click(control('sentence-shuffle'));
      const result = await page.inputValue('#input');
      const plan = seededPlan(5, loaded, 'sentence-shuffle', 40);
      assert(result === plan.after, `the result is not the planned cut: ${JSON.stringify(result)}, expected ${JSON.stringify(plan.after)}`);
      const lines = result.split('\n');
      const loadedLines = loaded.split('\n');
      let padded = 0;
      for (const line of lines) {
        const column = line.length - line.trimStart().length;
        const fromLine = column === 0
          ? loadedLines.some(original => original.startsWith(line))
          : loadedLines.some(original => /\S/.test(original.slice(0, column)) && original.slice(column).startsWith(line.slice(column)));
        assert(fromLine, `${JSON.stringify(line)} is not part of a line of the text at its own column: ${JSON.stringify(loaded)}`);
        if (column > 0) padded++;
      }
      assert(padded > 0, `no sentence started partway along a line: ${JSON.stringify(result)}`);
      assert(longestLine(result) <= longestLine(loaded), `a line is ${longestLine(result)} characters, the text's longest ${longestLine(loaded)}`);
      assert(wordsOf(result).split(' ').sort().join(' ') === wordsOf(loaded).split(' ').sort().join(' '), 'sentence-shuffle changed the words');
    },
  },
  ...[PHONE, DESKTOP].map(viewport => ({
    name: `Sentence Shuffle at ${viewport.width}px: no sideways scrolling and a one-line status after the cut`,
    ...viewport,
    clock: 'paused',
    run: async ({ page }) => {
      await page.click(control('sentence-shuffle'));
      const { stages, total } = cutStages('sentence-shuffle');
      await page.clock.runFor(stages.moved.mid);
      await checkLayout(page, 'while the sentences have moved');
      await page.clock.runFor(total + ANIMATION_MARGIN_MS - stages.moved.mid);
      assert((await cutState(page)).layerCount === 0, 'the layer is still there after the cut');
      await checkLayout(page, 'after the cut');
    },
  })),
  {
    name: 'Sentence Shuffle on the loaded text highlights the sentences where they are in the text: every fragment is drawn where the text area drew its characters before the cut, a sentence that starts partway along a line starts on the row where the one before it ends, and the layer shows the rows the text showed',
    clock: 'paused',
    run: async ({ page }) => {
      const { stages } = cutStages('sentence-shuffle');
      const original = await page.inputValue('#input');
      const plan = seededPlan(5, original, 'sentence-shuffle');
      // Where the text area draws each character of the text before the cut.
      const chars = await page.evaluate(([source, text]) => (0, eval)(source)(text).chars, [TEXT_MIRROR.toString(), original]);
      const drawnAt = new Map(chars.map(c => [c.i, c]));
      await seedPageRandom(page, 5);
      await page.click(control('sentence-shuffle'));
      await animationClock(page)(stages.highlighted.mid);
      const pieces = await page.$$eval(`${CUT_LAYER} .cut-piece`, els => els.map(el => ({
        fragments: [...el.querySelectorAll('.cut-fragment')].map(fragment => {
          const range = document.createRange();
          const first = fragment.textContent.search(/\S/);
          range.setStart(fragment.firstChild, first);
          range.setEnd(fragment.firstChild, first + 1);
          const { left, top } = range.getClientRects()[0];
          return { text: fragment.textContent, left, top };
        }),
      })));
      assert(pieces.length === plan.pieces.length && pieces.length > 1, `${pieces.length} pieces drawn for ${plan.pieces.length} sentences`);
      const rows = new Set();
      let midLine = 0;
      // Where each sentence's characters that are not spaces are in the text, in order.
      let next = 0;
      const sentenceChars = tokenize(original, 'sentence').map(sentence => {
        const offsets = [];
        for (let left = sentence.replace(/\s/g, '').length; left > 0; left--) {
          while (/\s/.test(original[next])) next++;
          offsets.push(next++);
        }
        return offsets;
      });
      assert(sentenceChars.length === pieces.length, `${pieces.length} pieces for ${sentenceChars.length} sentences`);
      pieces.forEach((piece, p) => {
        // Each fragment starts at the next of its sentence's characters.
        const offsets = sentenceChars[p];
        let n = 0;
        for (const fragment of piece.fragments) {
          const char = drawnAt.get(offsets[n]);
          assert(char && Math.abs(fragment.left - char.left) < 0.5 && Math.abs(fragment.top - char.top) < 0.5,
            `piece ${p}: ${JSON.stringify(fragment.text)} is drawn at (${fragment.left.toFixed(1)}, ${fragment.top.toFixed(1)}), but the text area drew its first character at (${char?.left.toFixed(1)}, ${char?.top.toFixed(1)}) before the cut`);
          rows.add(Math.round(fragment.top));
          n += fragment.text.replace(/\s/g, '').length;
        }
        assert(n === offsets.length, `piece ${p}'s fragments hold ${n} characters, its sentence ${offsets.length}`);
        const lineStart = original.lastIndexOf('\n', offsets[0] - 1) + 1;
        if (p > 0 && /\S/.test(original.slice(lineStart, offsets[0]))) {
          midLine++;
          const previous = pieces[p - 1].fragments[pieces[p - 1].fragments.length - 1];
          assert(Math.abs(piece.fragments[0].top - previous.top) < 0.5,
            `sentence ${p} starts partway along a line of the text, but its first fragment is at ${piece.fragments[0].top.toFixed(1)}px, the end of the sentence before it at ${previous.top.toFixed(1)}px`);
        }
      });
      assert(midLine > 0, 'no sentence of the loaded text starts partway along a line');
      const textRows = new Set(chars.map(c => Math.round(c.top)));
      const lines = original.split('\n').filter(line => /\S/.test(line)).length;
      assert(rows.size === textRows.size && textRows.size === lines,
        `the layer shows text on ${rows.size} rows before the sentences move; the text area showed ${textRows.size}, and the text has ${lines} lines with text`);
    },
  },
  {
    name: 'Sentence Shuffle on the loaded text moves every sentence straight up or down: no fragment moves sideways, and the fragments of a piece move by the same amount',
    clock: 'paused',
    run: async ({ page }) => {
      const { stages } = cutStages('sentence-shuffle');
      const original = await page.inputValue('#input');
      const plan = seededPlan(5, original, 'sentence-shuffle');
      assert(plan.after !== plan.before, 'the seeded shuffle left the sentences in order');
      await seedPageRandom(page, 5);
      await page.click(control('sentence-shuffle'));
      const fragments = () => page.$$eval(`${CUT_LAYER} .cut-piece`, pieces => pieces.map(piece => (
        [...piece.querySelectorAll('.cut-fragment')].map(el => {
          const { left, top } = el.getBoundingClientRect();
          return { left, top };
        })
      )));
      const at = animationClock(page);
      await at(stages.highlighted.mid);
      const highlighted = await fragments();
      await at(stages.moved.mid);
      const moved = await fragments();
      assert(highlighted.length > 1 && highlighted.length === moved.length, `${highlighted.length} pieces highlighted, ${moved.length} moved`);
      let movedAny = false;
      highlighted.forEach((runs, p) => {
        assert(runs.length > 0 && runs.length === moved[p].length, `piece ${p} has ${runs.length} fragments highlighted, ${moved[p].length} moved`);
        const dys = runs.map((run, f) => moved[p][f].top - run.top);
        runs.forEach((run, f) => {
          assert(Math.abs(moved[p][f].left - run.left) < 0.5, `piece ${p} fragment ${f} moved sideways from ${run.left} to ${moved[p][f].left}`);
        });
        assert(dys.every(dy => Math.abs(dy - dys[0]) < 0.5), `the fragments of piece ${p} move by different amounts: ${dys.join(', ')}`);
        if (Math.abs(dys[0]) >= 0.5) movedAny = true;
      });
      assert(movedAny, 'no sentence moved');
    },
  },
  {
    name: 'the help for Fold-In and Line Shuffle no longer says long lines are wrapped first (#111), for Word Scramble that the result is wrapped to the line width, and for Sentence Shuffle that the line breaks are kept, a sentence starting partway along a line moves to its own line, indented, and the sentences are shuffled as blocks; its example is a Sentence Shuffle result',
    run: async ({ page }) => {
      const texts = await page.$$eval('#helpDialog .method-help', sections => sections.map(s => s.textContent.replace(/\s+/g, ' ')));
      const sectionFor = heading => {
        const section = texts.find(text => text.trim().startsWith(heading));
        assert(section, `no help section for ${heading}`);
        return section;
      };
      for (const heading of ['Fold-In', 'Line Shuffle']) {
        const section = sectionFor(heading);
        assert(!/lines longer than the line width are wrapped/i.test(section), `the ${heading} help still says long lines are wrapped first: ${section}`);
        assert(/nothing is wrapped first/i.test(section), `the ${heading} help does not say nothing is wrapped first: ${section}`);
      }
      const words = sectionFor('Word Scramble');
      assert(/the result is wrapped to the line width/i.test(words), `the Word Scramble help does not say the result is wrapped to the line width: ${words}`);
      const sentences = sectionFor('Sentence Shuffle');
      assert(/line breaks are kept/i.test(sentences), `the Sentence Shuffle help does not say the line breaks are kept: ${sentences}`);
      assert(/starts partway along a line moves to its own line/i.test(sentences), `the Sentence Shuffle help does not say a sentence starting partway along a line moves to its own line: ${sentences}`);
      assert(/indented so its words stay where they were/i.test(sentences), `the Sentence Shuffle help does not say the sentence is indented so its words stay put: ${sentences}`);
      assert(/shuffled as blocks/i.test(sentences), `the Sentence Shuffle help does not say the sentences are shuffled as blocks: ${sentences}`);
      assert(!/the result is wrapped to the line width/i.test(sentences), `the Sentence Shuffle help still says the result is wrapped to the line width: ${sentences}`);
      const [input, output] = await page.$$eval('#helpDialog .method-help', sections => {
        const section = sections.find(s => s.querySelector('h3')?.textContent.trim() === 'Sentence Shuffle');
        return [...section.querySelectorAll('.example pre')].map(pre => pre.textContent);
      });
      // Trailing spaces don't show in the help, so they aren't compared.
      const trimLines = text => text.split('\n').map(line => line.trimEnd()).join('\n');
      const plan = planCutUp(input, 'sentence-shuffle');
      assert(/\n/.test(input) && plan.pieces.length > 2, `the example input should have line breaks and more than two sentences: ${JSON.stringify(input)}`);
      assert(plan.after.split('\n').some(line => /^ +\S/.test(line)), `no sentence of the example input starts partway along a line: ${JSON.stringify(input)}`);
      // The results that move the sentences out of their order.
      const results = new Set();
      for (let run = 0; run < 200; run++) {
        const shuffled = planCutUp(input, 'sentence-shuffle');
        if (shuffled.pieces.some((piece, i) => i > 0 && piece.to[0] < shuffled.pieces[i - 1].to[0])) results.add(trimLines(shuffled.after));
      }
      assert(results.has(trimLines(output)), `the example output is not a Sentence Shuffle result of its input: ${JSON.stringify(output)}, expected one of ${JSON.stringify([...results])}`);
    },
  },
  // Short screens (#91): a phone on its side, where the header gave the text
  // only about 3 lines.
  ...SHORT_VIEWPORTS.map(viewport => ({
    name: `short screen at ${viewport.width}x${viewport.height}: the phone's text layout applies: the phone padding around the text, no "Your text:" legend, and the textarea still named by it`,
    ...viewport,
    run: async ({ page }) => {
      const padding = () => page.$eval('.input-panel', el => {
        const css = getComputedStyle(el);
        return ['Top', 'Right', 'Bottom', 'Left'].map(side => css[`padding${side}`]).join(' ');
      });
      const short = await padding();
      await page.setViewportSize(PHONE);
      const phone = await padding();
      await page.setViewportSize(viewport);
      assert(short === phone, `the text panel's padding is ${short}, the phone's ${phone}`);
      assert(await box(page, 'label[for="input"]') === null, 'the "Your text:" legend is displayed');
      const name = await accessibleName(page, '#input');
      assert(name?.toLowerCase() === 'your text:', `the textarea is named "${name}"`);
    },
  })),
  ...SHORT_VIEWPORTS.map(viewport => ({
    name: `short screen at ${viewport.width}x${viewport.height}: the header and the GitHub link are not shown and take no space`,
    ...viewport,
    run: async ({ page }) => {
      assert(await box(page, '.app-header') === null, 'the header is displayed');
      assert(await box(page, '.github-link') === null, 'the GitHub link is displayed');
      assert(await page.$$eval('a[href*="github.com"]', els => els.filter(el => el.checkVisibility()).length) === 0, 'a GitHub link is visible');
    },
  })),
  ...SHORT_VIEWPORTS.map(viewport => ({
    name: `short screen at ${viewport.width}x${viewport.height}: Help is "Open help" in a "Help" section of its own at the start of the bar, followed by a divider; it opens the dialog, and Esc and Close close it and return focus to it`,
    ...viewport,
    run: async ({ page }) => {
      const help = page.getByRole('button', { name: 'Open help', exact: true });
      assert(await help.count() === 1, `${await help.count()} buttons are named "Open help"`);
      const place = await help.evaluate((el, barSel) => {
        const scroller = el.closest(barSel)?.querySelector('.controls-panel');
        const shown = [...(scroller?.children ?? [])].filter(c => c.getClientRects().length > 0);
        const group = el.closest('[role="group"]');
        return {
          inBar: !!el.closest(barSel),
          group: group?.getAttribute('aria-label'),
          alone: group ? [...group.querySelectorAll('button, input')].filter(c => c.getClientRects().length > 0).length : 0,
          first: shown[0] === group,
          next: shown[1]?.className ?? '',
          after: shown[2]?.getAttribute('aria-label'),
        };
      }, BAR);
      assert(place.inBar, 'the "Open help" button is not in the bar');
      assert(place.group === 'Help' && place.alone === 1, `Help sits in the section "${place.group}" with ${place.alone} control(s)`);
      assert(place.first, 'the Help section does not start the bar');
      assert(/\bbar-divider\b/.test(place.next) && place.after === 'History', `after the Help section come "${place.next}" and the "${place.after}" section`);

      const closers = [
        ['Escape', () => page.keyboard.press('Escape')],
        ['Close', () => page.click('#helpDialog .help-close')],
      ];
      for (const [closeWith, close] of closers) {
        await help.click();
        assert(await page.$eval('#helpDialog', el => el.matches(':modal')), 'Help did not open the dialog as a modal');
        await close();
        const after = await page.evaluate(() => ({
          open: document.getElementById('helpDialog').open,
          focus: document.activeElement.getAttribute('aria-label'),
          inBar: !!document.activeElement.closest('.control-bar'),
        }));
        assert(!after.open, `after ${closeWith} the dialog is still open`);
        assert(after.focus === 'Open help' && after.inBar, `after ${closeWith} focus is on "${after.focus}" (in the bar: ${after.inBar}), not the bar's Help`);
      }
    },
  })),
  ...SHORT_VIEWPORTS.map(viewport => ({
    name: `short screen at ${viewport.width}x${viewport.height}: the text starts at the top of the screen, ends at the bar and takes at least ${MIN_PHONE_TEXT_SHARE * 100}% of the height`,
    ...viewport,
    run: async ({ page }) => {
      await checkTextFillsScreen(page, 'on load');
      await page.fill('#input', LONG_TEXT);
      await checkTextFillsScreen(page, 'with long text');
    },
  })),
  ...SHORT_VIEWPORTS.map(viewport => ({
    name: `short screen at ${viewport.width}x${viewport.height}: no sideways or vertical page scroll and a one-line status, before and after Random Wikipedia`,
    ...viewport,
    clock: true,
    run: async ({ page }) => {
      for (const when of ['on load', 'with a status message']) {
        if (when !== 'on load') {
          await showWikipediaStatus(page);
        }
        await checkLayout(page, when);
        await checkPageDoesNotScroll(page, when);
      }
      await page.fill('#input', LONG_TEXT);
      await checkPageDoesNotScroll(page, 'with long text');
    },
  })),
  ...SHORT_VIEWPORTS.map(viewport => ({
    name: `short screen at ${viewport.width}x${viewport.height}: Tab reaches every bar control, from Help to Clear, and brings each fully on screen`,
    ...viewport,
    run: async ({ page }) => {
      await page.click(control('word-scramble')); // so Undo can take focus
      const enabled = (await barControls(page)).filter(c => c.enabled).map(c => c.id);
      const expected = barSections(false, { help: true }).flat().filter(id => id !== 'redoButton');
      assert(enabled.join() === expected.join(), `the bar's enabled controls are ${enabled.join(', ')}`);
      const reached = await tabThroughBar(page, '#input');
      assert(reached.map(c => c.id).join() === expected.join(), `Tab reached ${reached.map(c => c.id).join(', ')}`);
      for (const focused of reached) {
        assert(focused.left >= 0 && focused.right <= viewport.width, `#${focused.id} has focus at ${focused.left}-${focused.right}px in a ${viewport.width}px viewport`);
      }
    },
  })),
  {
    name: `unchanged above ${SHORT_SCREEN}: at ${BAR_VIEWPORTS.map(v => `${v.width}x${v.height}`).join(', ')} the header shows with Help and the GitHub link, and the bar has no Help control`,
    run: async ({ page }) => {
      for (const viewport of BAR_VIEWPORTS) {
        assert(!isShort(viewport), `${viewport.width}x${viewport.height} is a short screen`);
        await page.setViewportSize(viewport);
        const at = `${viewport.width}x${viewport.height}`;
        for (const selector of ['.app-header', '.app-header h1', '#helpToggle', '.github-link']) {
          const shown = await box(page, selector);
          assert(shown && shown.width > 0 && shown.height > 0, `at ${at} ${selector} is not displayed`);
        }
        const helps = await page.getByRole('button', { name: 'Open help', exact: true }).evaluateAll(els => els.map(el => el.id));
        assert(helps.join() === 'helpToggle', `at ${at} the buttons named "Open help" are ${helps.map(id => `#${id}`).join(', ') || 'none'}`);
        const inBar = await page.$eval(BAR, bar => [...bar.querySelectorAll('button, [role="group"]')]
          .filter(el => el.getClientRects().length > 0 && /help/i.test(el.getAttribute('aria-label') ?? '')).length);
        assert(inBar === 0, `at ${at} the bar shows a Help control or section`);
      }
    },
  },
  // While typing on a short touch screen (#91), the keyboard takes most of
  // what is left, so the bar and the status lines step aside.
  {
    name: `short touch screen at ${SHORT_PHONE.width}x${SHORT_PHONE.height}: while the text has focus the bar and the status lines are hidden and take no space, and the text runs to the bottom of the screen`,
    ...SHORT_PHONE,
    hasTouch: true,
    clock: true,
    run: async ({ page }) => {
      await showWikipediaStatus(page);
      assert(await box(page, '#sourceStatus') !== null, 'no status line shows before the text has focus');
      await page.tap('#input');
      assert(await page.evaluate(() => document.activeElement.id) === 'input', 'tapping the text did not focus it');
      assert(await box(page, BAR) === null, 'the bar is displayed while the text has focus');
      assert(await box(page, '.status-lines') === null, 'the status lines are displayed while the text has focus');
      const text = await box(page, '#input');
      const innerHeight = await page.evaluate(() => window.innerHeight);
      assert(text.bottom <= innerHeight && innerHeight - text.bottom <= MAX_PHONE_TEXT_GAP_PX, `the text ends at ${text.bottom}px in a ${innerHeight}px viewport`);
      await checkPageDoesNotScroll(page, 'while the text has focus');
    },
  },
  {
    name: `short touch screen at ${SHORT_PHONE.width}x${SHORT_PHONE.height}: when the text loses focus the bar comes back as before, scrolled where it was, and the text and its selection are unchanged`,
    ...SHORT_PHONE,
    hasTouch: true,
    run: async ({ page }) => {
      await page.$eval(BAR_SCROLLER, el => { el.scrollLeft = el.scrollWidth / 3; });
      await nextFrame(page);
      const barState = async () => ({
        box: await box(page, BAR),
        scrollLeft: await page.$eval(BAR_SCROLLER, el => el.scrollLeft),
        fades: await page.$eval(BAR, el => el.className),
      });
      const [barBefore, textBefore] = [await barState(), await box(page, '#input')];
      assert(barBefore.scrollLeft > 0, 'the bar did not scroll');
      await page.tap('#input');
      await page.$eval('#input', el => el.setSelectionRange(10, 25));
      const typed = await page.evaluate(() => {
        const el = document.getElementById('input');
        return { value: el.value, start: el.selectionStart, end: el.selectionEnd };
      });
      assert(await box(page, BAR) === null, 'the bar is displayed while the text has focus');
      await page.$eval('#input', el => el.blur());
      await nextFrame(page);
      const after = await page.evaluate(() => {
        const el = document.getElementById('input');
        return { value: el.value, start: el.selectionStart, end: el.selectionEnd, focused: document.activeElement === el };
      });
      assert(!after.focused, 'the text still has focus');
      assert(after.value === typed.value, 'the text changed when it lost focus');
      assert(after.start === typed.start && after.end === typed.end, `the selection is ${after.start}-${after.end}, was ${typed.start}-${typed.end}`);
      const barAfter = await barState();
      assert(JSON.stringify(barAfter.box) === JSON.stringify(barBefore.box), `the bar is at ${JSON.stringify(barAfter.box)}, was ${JSON.stringify(barBefore.box)}`);
      assert(Math.abs(barAfter.scrollLeft - barBefore.scrollLeft) <= 1, `the bar is scrolled to ${barAfter.scrollLeft}px, was ${barBefore.scrollLeft}px`);
      assert(barAfter.fades === barBefore.fades, `the bar's edge fades are "${barAfter.fades}", were "${barBefore.fades}"`);
      const textAfter = await box(page, '#input');
      assert(JSON.stringify(textAfter) === JSON.stringify(textBefore), `the text is at ${JSON.stringify(textAfter)}, was ${JSON.stringify(textBefore)}`);
    },
  },
  {
    name: `short screen without touch at ${SHORT_PHONE.width}x${SHORT_PHONE.height}: focusing the text leaves the bar where it is`,
    ...SHORT_PHONE,
    run: async ({ page }) => {
      const before = await box(page, BAR);
      assert(before !== null, 'the bar is not displayed');
      await page.click('#input');
      assert(await page.evaluate(() => document.activeElement.id) === 'input', 'clicking the text did not focus it');
      const after = await box(page, BAR);
      assert(JSON.stringify(after) === JSON.stringify(before), `with the text focused the bar is at ${JSON.stringify(after)}, was ${JSON.stringify(before)}`);
    },
  },
  {
    name: `short touch screen at ${SHORT_PHONE.width}x${SHORT_PHONE.height}: after the text gains and loses focus, a cut, Undo and Copy each work from the bar`,
    ...SHORT_PHONE,
    hasTouch: true,
    clock: true,
    run: async ({ page }) => {
      const text = () => page.inputValue('#input');
      await page.tap('#input');
      assert(await box(page, BAR) === null, 'the bar is displayed while the text has focus');
      await page.$eval('#input', el => el.blur());
      const original = await text();
      await page.tap(control('word-scramble'));
      const cut = await text();
      assert(cut !== original, 'the technique did not cut the text');
      await page.tap('#undoButton');
      assert(await text() === original, 'Undo did not undo the cut');
      await page.$eval(BAR_SCROLLER, el => { el.scrollLeft = el.scrollWidth; });
      await page.tap('#copyButton');
      await page.waitForFunction(() => document.getElementById('copyStatus').textContent === 'Copied');
      assert(await page.evaluate(() => navigator.clipboard.readText()) === original, 'Copy did not copy the text');
    },
  },
  // Each cut plays as it happens (#82). The text and Undo change at the
  // click; the animation only draws over them, so it can end at any moment.
  ...METHODS.map(method => ({
    name: `${method}: the text and Undo change at the click, the cut plays in an aria-hidden layer over the text, and when it ends the text shows with focus unchanged`,
    clock: 'paused',
    run: async ({ page }) => {
      const original = await page.inputValue('#input');
      await seedPageRandom(page, 7);
      await page.click(control(method));
      const playing = await cutState(page);
      assert(playing.value === seededCutUp(7, original, method), `right after the click #input does not hold the cut: ${JSON.stringify(playing.value.slice(0, 80))}`);
      assert(playing.undoEnabled, 'Undo is not enabled right after the click');
      assert(playing.layer, 'no layer shows right after the click');
      assert(playing.layerCount === 1, `${playing.layerCount} layers`);
      assert(playing.layer.ariaHidden === 'true', `the layer's aria-hidden is ${playing.layer.ariaHidden}`);
      assert(playing.layer.pointerEvents === 'none', `the layer takes pointer events (${playing.layer.pointerEvents})`);
      assert(!playing.layer.editable && playing.layer.focusable === 0, 'the layer is editable or holds something focusable');
      assert(!playing.inputVisible, '#input shows under the layer while it plays');
      checkLayerInsideText(playing, 'while it plays');
      checkPiecesMatch(playing, 'while it plays');
      for (const piece of playing.layer.pieces) {
        assert(piece.font.join() === playing.inputFont.join(), `a piece is in ${piece.font.join(' ')}, the text in ${playing.inputFont.join(' ')}`);
      }
      await page.clock.runFor(CONSTANTS.CUT_ANIMATION_MS + ANIMATION_MARGIN_MS);
      const ended = await cutState(page);
      assert(ended.layer === null && ended.layerCount === 0, `the layer is still there ${CONSTANTS.CUT_ANIMATION_MS + ANIMATION_MARGIN_MS}ms after the click`);
      assert(ended.inputVisible, '#input is not visible after the animation');
      assert(ended.value === playing.value, 'the text changed when the animation ended');
      assert(ended.focus === playing.focus, `focus moved from ${playing.focus} to ${ended.focus}`);
    },
  })),
  // The stages, as the owner asked on PR #97. A cut with lines draws them
  // first, pauses, highlights the pieces, pauses, clears the lines, pauses,
  // moves the pieces, pauses and clears the highlight.
  ...METHODS.filter(hasCutLines).map(method => ({
    name: `${method}: the cut lines are drawn first with no piece highlighted, then the pieces are highlighted where they were, the lines clear, the pieces move to where they land, and the highlight clears`,
    clock: 'paused',
    run: async ({ page }) => {
      const { stages, names, total } = cutStages(method);
      const original = await page.inputValue('#input');
      const plan = seededPlan(5, original, method);
      await seedPageRandom(page, 5);
      await watchStages(page);
      await page.click(control(method));
      const at = animationClock(page);
      const look = async (ms, stage, where) => {
        await at(ms);
        const when = `${ms}ms in`;
        const state = await cutState(page);
        assert(state.layer, `${when}: no layer`);
        assert(state.layer.stage === stage, `${when}: the stage is '${state.layer.stage}', expected '${stage}'`);
        checkPositions(await piecePositions(page, plan), where, when);
        const alphas = state.layer.pieces.map(p => alphaOf(p.tint));
        const lines = state.layer.lines;
        return { state, alphas, lines, when, tints: [...new Set(alphas)].join(', ') };
      };
      const fullyShown = line => Math.abs(line.drawn - line.full) < 0.5 && line.opacity === 1;
      const gone = line => line.opacity === 0 || line.drawn < 0.5;

      // The lines grow while no piece is highlighted.
      const quarter = await look(stages['draw-lines'].start + CONSTANTS.CUT_LINE_DRAW_MS / 4, 'draw-lines', 'from');
      const threeQuarters = await look(stages['draw-lines'].start + (3 * CONSTANTS.CUT_LINE_DRAW_MS) / 4, 'draw-lines', 'from');
      for (const seen of [quarter, threeQuarters]) {
        assert(seen.lines.length > 0, `${seen.when}: no cut lines`);
        assert(seen.alphas.every(a => a === 0), `${seen.when}: a piece is already highlighted while the lines are drawn (alphas ${seen.tints})`);
      }
      for (const [i, line] of threeQuarters.lines.entries()) {
        assert(quarter.lines[i].drawn > 0 && quarter.lines[i].drawn < line.drawn && line.drawn < line.full - 0.5,
          `the ${line.orientation} cut line is not growing: ${quarter.lines[i].drawn}px, then ${line.drawn}px, of ${line.full}px`);
      }
      let seen = await look(stages['lines-drawn'].mid, 'lines-drawn', 'from');
      assert(seen.lines.every(fullyShown), `${seen.when}: a cut line is not fully drawn after the line stage`);
      assert(seen.alphas.every(a => a === 0), `${seen.when}: a piece is highlighted before the highlight stage (alphas ${seen.tints})`);

      // Then the pieces are highlighted, with the lines still there.
      seen = await look(stages.highlight.mid, 'highlight', 'from');
      assert(seen.alphas.every(a => a > 0 && a < 255), `${seen.when}: the tints are not fading in (alphas ${seen.tints})`);
      assert(seen.lines.every(fullyShown), `${seen.when}: a cut line is not fully shown while the pieces are highlighted`);
      seen = await look(stages.highlighted.end - FRAME_MARGIN_MS, 'highlighted', 'from');
      assert(seen.alphas.every(a => a === 255), `${seen.when}: not every piece is fully tinted (alphas ${seen.tints})`);
      assert(seen.lines.every(fullyShown), `${seen.when}: a cut line is not fully shown after the highlight stage`);

      // Then the lines clear, while the pieces stay highlighted where they were.
      seen = await look(stages['clear-lines'].mid, 'clear-lines', 'from');
      assert(seen.lines.length > 0 && seen.lines.every(line => line.opacity > 0 && line.opacity < 1), `${seen.when}: the cut lines are not fading out (opacities ${seen.lines.map(l => l.opacity).join(', ')})`);
      assert(seen.alphas.every(a => a === 255), `${seen.when}: not every piece is fully tinted (alphas ${seen.tints})`);
      for (const ms of [stages['lines-cleared'].start + FRAME_MARGIN_MS, stages['lines-cleared'].end - FRAME_MARGIN_MS]) {
        seen = await look(ms, 'lines-cleared', 'from');
        assert(seen.lines.every(gone), `${seen.when}: a cut line still shows after the lines cleared`);
        assert(seen.alphas.every(a => a === 255), `${seen.when}: not every piece is fully tinted (alphas ${seen.tints})`);
      }

      // Then the pieces move, stay through the last pause, and the highlight clears.
      for (const ms of [stages.move.end + FRAME_MARGIN_MS, stages.moved.mid, stages.moved.end - FRAME_MARGIN_MS]) {
        seen = await look(ms, 'moved', 'to');
        assert(seen.alphas.every(a => a === 255), `${seen.when}: not every piece is fully tinted (alphas ${seen.tints})`);
        assert(seen.lines.every(gone), `${seen.when}: a cut line shows again`);
      }
      seen = await look(stages.clear.mid, 'clear', 'to');
      assert(seen.alphas.every(a => a < 255), `${seen.when}: the tints are not clearing (alphas ${seen.tints})`);
      await at(total - FRAME_MARGIN_MS);
      assert((await cutState(page)).layer, `the layer is gone before ${total}ms, the length of a cut with lines`);
      await at(total + ANIMATION_MARGIN_MS);
      const ended = await cutState(page);
      assert(ended.layerCount === 0 && ended.inputVisible, `the layer is still there ${total + ANIMATION_MARGIN_MS}ms after the click`);
      const order = await stagesSeen(page);
      assert(order.join() === names.join(), `the stages played were [${order.join(', ')}], expected [${names.join(', ')}]`);
    },
  })),
  // A cut without lines has no line stages: it starts with the highlight, so
  // nothing plays with nothing happening, and it ends sooner.
  ...METHODS.filter(method => !hasCutLines(method)).map(method => ({
    name: `${method}: with no cut lines it plays no line stages: the pieces are highlighted from the start where they were, move to where they land, and the highlight clears, in the shorter time`,
    clock: 'paused',
    run: async ({ page }) => {
      const { stages, names, total } = cutStages(method);
      assert(!names.some(name => /line/.test(name)), `the stages without lines include line stages: ${names.join(', ')}`);
      const original = await page.inputValue('#input');
      const plan = seededPlan(5, original, method);
      await seedPageRandom(page, 5);
      await watchStages(page);
      await page.click(control(method));
      const at = animationClock(page);
      const look = async (ms, stage, where) => {
        await at(ms);
        const when = `${ms}ms in`;
        const state = await cutState(page);
        assert(state.layer, `${when}: no layer`);
        assert(state.layer.stage === stage, `${when}: the stage is '${state.layer.stage}', expected '${stage}'`);
        assert(state.layer.lines.length === 0, `${when}: ${state.layer.lines.length} cut lines`);
        checkPositions(await piecePositions(page, plan), where, when);
        const alphas = state.layer.pieces.map(p => alphaOf(p.tint));
        return { alphas, when, tints: [...new Set(alphas)].join(', ') };
      };
      await look(0, 'highlight', 'from');
      let seen = await look(stages.highlight.mid, 'highlight', 'from');
      assert(seen.alphas.every(a => a > 0 && a < 255), `${seen.when}: the tints are not fading in (alphas ${seen.tints})`);
      for (const ms of [stages.highlight.end + FRAME_MARGIN_MS, stages.highlighted.end - FRAME_MARGIN_MS]) {
        seen = await look(ms, 'highlighted', 'from');
        assert(seen.alphas.every(a => a === 255), `${seen.when}: not every piece is fully tinted (alphas ${seen.tints})`);
      }
      for (const ms of [stages.move.end + FRAME_MARGIN_MS, stages.moved.mid, stages.moved.end - FRAME_MARGIN_MS]) {
        seen = await look(ms, 'moved', 'to');
        assert(seen.alphas.every(a => a === 255), `${seen.when}: not every piece is fully tinted (alphas ${seen.tints})`);
      }
      seen = await look(stages.clear.mid, 'clear', 'to');
      assert(seen.alphas.every(a => a < 255), `${seen.when}: the tints are not clearing (alphas ${seen.tints})`);
      await at(total - FRAME_MARGIN_MS);
      assert((await cutState(page)).layer, `the layer is gone before ${total}ms, the length of a cut without lines`);
      await at(total + ANIMATION_MARGIN_MS);
      const ended = await cutState(page);
      assert(ended.layerCount === 0 && ended.inputVisible, `the layer is still there ${total + ANIMATION_MARGIN_MS}ms after the click`);
      const order = await stagesSeen(page);
      assert(order.join() === names.join(), `the stages played were [${order.join(', ')}], expected [${names.join(', ')}]`);
    },
  })),
  {
    name: `each cut highlights its pieces in at most ${TINT_COUNT} colors: one per group (Quadrant 4, Fold-In 2), and ungrouped neighbors always differ`,
    clock: 'paused',
    run: async ({ page }) => {
      for (const method of METHODS) {
        await page.fill('#input', cutLineTextFor(method));
        await page.click(control(method));
        await page.clock.runFor(cutStages(method).stages.highlighted.mid);
        const { layer } = await cutState(page);
        assert(layer, `${method}: no layer`);
        const tints = layer.pieces.map(p => p.tint);
        assert(tints.every(t => alphaOf(t) > 0), `${method}: a piece has no tint`);
        assert(new Set(tints).size <= TINT_COUNT, `${method}: ${new Set(tints).size} colors`);
        const groups = [...new Set(layer.pieces.map(p => p.group).filter(Boolean))];
        const groupTint = new Map();
        for (const group of groups) {
          const own = new Set(layer.pieces.filter(p => p.group === group).map(p => p.tint));
          assert(own.size === 1, `${method}: the group ${group} has ${own.size} colors`);
          groupTint.set(group, [...own][0]);
        }
        assert(new Set(groupTint.values()).size === groups.length, `${method}: ${groups.length} groups share ${new Set(groupTint.values()).size} colors`);
        const expectedGroups = { quadrant: 4, 'fold-in': 2 }[method] ?? 0;
        assert(groups.length === expectedGroups, `${method}: ${groups.length} groups, expected ${expectedGroups}`);
        const ordered = [...layer.pieces].sort((a, b) => a.from[0] - b.from[0]);
        for (let i = 1; i < ordered.length; i++) {
          if (ordered[i].group === null && ordered[i - 1].group === null) {
            assert(ordered[i].tint !== ordered[i - 1].tint, `${method}: the neighbors [${ordered[i - 1].from}] and [${ordered[i].from}] share a color`);
          }
        }
        if (groups.length === 0 && ordered.length >= TINT_COUNT) {
          assert(new Set(tints).size === TINT_COUNT, `${method}: ${ordered.length} ungrouped pieces in ${new Set(tints).size} colors, expected ${TINT_COUNT}`);
        }
        await page.keyboard.press('Escape');
      }
    },
  },
  {
    name: `body text on each of the ${TINT_COUNT} highlight tints meets WCAG AA contrast (${MIN_TINT_CONTRAST}:1)`,
    run: async ({ page }) => {
      const { tints, ink } = await readTints(page);
      const seen = new Set();
      for (const { name, shown } of tints) {
        assert(shown, `${name} is not defined`);
        const ratio = contrast(shown, ink);
        assert(ratio >= MIN_TINT_CONTRAST, `text on ${name} has a contrast of ${ratio.toFixed(2)}:1`);
        seen.add(shown.map(Math.round).join());
      }
      assert(seen.size === TINT_COUNT, `the ${TINT_COUNT} tints show as ${seen.size} colors`);
    },
  },
  {
    name: `any two of the ${TINT_COUNT} highlight tints and the text area's background are at least ${MIN_TINT_SEPARATION}:1 apart in contrast, so they stay apart in grayscale`,
    run: async ({ page }) => {
      const { tints, paper } = await readTints(page);
      const colors = [{ name: "the text area's background", shown: paper }, ...tints];
      for (const { name, shown } of tints) assert(shown, `${name} is not defined`);
      const close = [];
      for (let i = 0; i < colors.length; i++) {
        for (let j = i + 1; j < colors.length; j++) {
          const ratio = contrast(colors[i].shown, colors[j].shown);
          if (ratio < MIN_TINT_SEPARATION) close.push(`${colors[i].name} and ${colors[j].name} are ${ratio.toFixed(3)}:1 apart`);
        }
      }
      assert(close.length === 0, `below ${MIN_TINT_SEPARATION}:1: ${close.join('; ')}`);
    },
  },
  ...METHODS.filter(hasCutLines).map(method => {
    const expected = EXPECTED_CUT_LINES[method];
    return {
      name: `${method}: ${expected.horizontal} horizontal and ${expected.vertical} vertical cut lines${expected.step ? ` joined by ${expected.step} steps` : ''}, along the cuts between groups, drawn growing from one end first, kept through the highlight, then cleared before the pieces move`,
      clock: 'paused',
      run: async ({ page }) => {
        const { stages } = cutStages(method);
        await page.fill('#input', cutLineTextFor(method));
        await page.click(control(method));
        const at = animationClock(page);
        const linesAt = async ms => {
          await at(ms);
          const state = await cutState(page);
          assert(state.layer, `${ms}ms in: no layer`);
          checkLayerInsideText(state, `${ms}ms in`);
          return state.layer;
        };
        let layer = await linesAt(0);
        assert(layer.lines.every(line => line.drawn < 0.5), 'at the click: a cut line is already drawn');
        const quarter = await linesAt(stages['draw-lines'].start + CONSTANTS.CUT_LINE_DRAW_MS / 4);
        const threeQuarters = await linesAt(stages['draw-lines'].start + (3 * CONSTANTS.CUT_LINE_DRAW_MS) / 4);
        const drawn = await linesAt(stages['draw-lines'].end + FRAME_MARGIN_MS);
        for (const [i, line] of drawn.lines.entries()) {
          const name = `the ${line.orientation} cut line`;
          assert(line.full > 0 && Math.abs(line.drawn - line.full) < 0.5, `${name} is ${line.drawn}px of ${line.full}px after the line stage`);
          assert(quarter.lines[i].drawn > 0 && quarter.lines[i].drawn < threeQuarters.lines[i].drawn && threeQuarters.lines[i].drawn < line.full - 0.5,
            `${name} is not growing over the line stage: ${quarter.lines[i].drawn}px, then ${threeQuarters.lines[i].drawn}px, of ${line.full}px`);
          assert(Math.abs(quarter.lines[i].start - line.start) < 0.5, `${name} does not grow from one end: it starts at ${quarter.lines[i].start}px, then ${line.start}px`);
        }
        const count = orientation => drawn.lines.filter(line => line.orientation === orientation).length;
        assert(count('horizontal') === expected.horizontal && count('vertical') === expected.vertical && count('step') === expected.step,
          `${count('horizontal')} horizontal, ${count('vertical')} vertical and ${count('step')} step cut lines, expected ${expected.horizontal}, ${expected.vertical} and ${expected.step}`);
        assert(drawn.lines.length === cutLineCount(method), `${drawn.lines.length} cut lines`);

        // Each line runs between the groups it cuts apart, where the pieces still are:
        // a horizontal line between all the pieces above and below it, a vertical
        // one between the left and right pieces of every row it spans, so the
        // vertical lines follow Quadrant's jagged cut (#99). The steps between
        // vertical parts have their own test below.
        layer = await linesAt(stages['lines-drawn'].mid);
        for (const line of layer.lines.filter(l => l.orientation !== 'step')) {
          const vertical = line.orientation === 'vertical';
          const spanned = vertical
            ? layer.pieces.filter(p => p.box.top < line.box.bottom - 0.5 && p.box.bottom > line.box.top + 0.5)
            : layer.pieces;
          const boxesOf = groups => spanned.filter(p => groups.includes(p.group)).map(p => p.box);
          const [first, second] = vertical ? [GROUP_SIDES.left, GROUP_SIDES.right] : [GROUP_SIDES.above, GROUP_SIDES.below];
          const [end, start] = vertical ? ['right', 'left'] : ['bottom', 'top'];
          // A vertical part through rows with no right half, such as Quadrant's
          // short last line, has pieces on one side only (the owner's second
          // comment on PR #110 puts that line into the cut).
          const sidesFilled = [boxesOf(first).length > 0, boxesOf(second).length > 0];
          assert(vertical ? sidesFilled.some(Boolean) : sidesFilled.every(Boolean),
            `the ${line.orientation} cut line at ${line.center}px has no piece on ${vertical ? 'either side' : 'one side'} of it`);
          const reach = Math.max(...boxesOf(first).map(b => b[end]));
          const next = Math.min(...boxesOf(second).map(b => b[start]));
          assert(reach <= line.center + 0.5 && line.center <= next + 0.5,
            `the ${line.orientation} cut line is at ${line.center}px, not between the pieces before it (to ${reach}px) and after it (from ${next}px)`);
        }
        for (const ms of [stages.highlight.mid, stages.highlighted.mid]) {
          layer = await linesAt(ms);
          assert(layer.lines.length === drawn.lines.length, `${ms}ms in: ${layer.lines.length} cut lines`);
          assert(layer.lines.every(line => Math.abs(line.drawn - line.full) < 0.5 && line.opacity === 1), `${ms}ms in: a cut line is not fully shown`);
        }
        layer = await linesAt(stages['clear-lines'].mid);
        assert(layer.lines.every(line => line.opacity > 0 && line.opacity < 1), `${stages['clear-lines'].mid}ms in: the cut lines are not fading out`);
        for (const ms of [stages['lines-cleared'].mid, stages.move.mid, stages.moved.mid]) {
          layer = await linesAt(ms);
          assert(layer.lines.every(line => line.opacity === 0 || line.drawn < 0.5), `${ms}ms in: a cut line still shows`);
        }
      },
    };
  }),
  // Quadrant's cut down the middle is one connected line (the owner's comment
  // on PR #110): from the top of the first row it cuts to the bottom of the
  // last, each vertical part meets the next where a step across joins them,
  // and each vertical part sits between the left and right pieces of its rows.
  // The second text has rows with no cut: a short line that runs past the cut
  // above it, a blank line, a short line, and a line whose left half is blank.
  ...[
    { name: 'the default text after Wrap Text', text: LINES_TEXT },
    {
      name: 'text with rows that have no cut',
      text: [
        'one two three four five six seven extraordinarily long words here',
        'so this short line runs past that cut',
        '',
        'a line that is long enough to be cut down the middle by the cut',
        'tiny',
        `${' '.repeat(36)}indentedwordsthatgoright and more`,
        'and one more line that is long enough to be cut in the middle too',
        'the last of the lines, which is cut down the middle like the rest',
      ].join('\n'),
    },
  ].map(({ name, text }) => ({
    name: `Quadrant on ${name}: the vertical cut line is connected, one jagged path from the top row to the bottom row, each vertical part between the left and right pieces of its rows`,
    clock: 'paused',
    run: async ({ page }) => {
      const { stages } = cutStages('quadrant');
      await page.fill('#input', text);
      await page.click(control('quadrant'));
      await animationClock(page)(stages['lines-drawn'].mid);
      const { layer } = await cutState(page);
      assert(layer, 'no layer');
      const verticals = layer.lines.filter(l => l.orientation === 'vertical').sort((a, b) => a.box.top - b.box.top);
      const steps = layer.lines.filter(l => l.orientation === 'step');
      assert(verticals.length > 1, `${verticals.length} vertical cut lines: nothing to connect`);
      // From the first row of the text to its last, the last line included:
      // no line is held out of the cut (the owner's second comment on PR #110).
      const grouped = layer.pieces.filter(p => p.group !== null);
      const top = Math.min(...layer.pieces.map(p => p.box.top));
      const bottom = Math.max(...layer.pieces.map(p => p.box.bottom));
      assert(Math.abs(verticals[0].box.top - top) <= 1.5, `the vertical cut starts at ${verticals[0].box.top}px, the first row at ${top}px`);
      assert(Math.abs(verticals[verticals.length - 1].box.bottom - bottom) <= 1.5,
        `the vertical cut ends at ${verticals[verticals.length - 1].box.bottom}px, the last row at ${bottom}px`);
      const used = new Set();
      for (let i = 1; i < verticals.length; i++) {
        const [above, below] = [verticals[i - 1], verticals[i]];
        assert(Math.abs(above.box.bottom - below.box.top) <= 0.5,
          `vertical part ${i - 1} ends at ${above.box.bottom}px but part ${i} starts at ${below.box.top}px`);
        const [from, to] = [Math.min(above.center, below.center), Math.max(above.center, below.center)];
        const step = steps.find(s => Math.abs(s.center - above.box.bottom) <= 0.5 && s.box.left <= from + 0.5 && s.box.right >= to - 0.5);
        assert(step, `no step joins vertical part ${i - 1} (at ${above.center}px) to part ${i} (at ${below.center}px) at ${above.box.bottom}px`);
        used.add(step);
      }
      assert(used.size === steps.length, `${steps.length - used.size} of ${steps.length} steps join no vertical parts`);
      for (const line of verticals) {
        const spanned = grouped.filter(p => p.box.top < line.box.bottom - 0.5 && p.box.bottom > line.box.top + 0.5);
        const lefts = spanned.filter(p => GROUP_SIDES.left.includes(p.group)).map(p => p.box.right);
        const rights = spanned.filter(p => GROUP_SIDES.right.includes(p.group)).map(p => p.box.left);
        assert(spanned.length > 0, `the vertical cut part at ${line.center}px runs past no piece`);
        assert(Math.max(...lefts) <= line.center + 0.5 && line.center <= Math.min(...rights) + 0.5,
          `the vertical cut part at ${line.center}px is not between the left pieces (to ${Math.max(...lefts)}px) and the right pieces (from ${Math.min(...rights)}px)`);
      }
    },
  })),
  // Quadrant moves each quarter as one block (the owner's review on PR #110):
  // halfway through the move, every piece of a quarter has moved by the same
  // distance across and down, so the quarter keeps its shape. Some lines are
  // indented, so a quarter's pieces don't all start at one column.
  {
    name: 'Quadrant moves each quarter as one block: halfway through the move, every piece of a quarter has moved by the same distance',
    clock: 'paused',
    run: async ({ page }) => {
      const text = [
        'one two three four five six seven eight nine ten eleven twelve thirteen',
        '    fourteen fifteen sixteen seventeen eighteen nineteen twenty twenty-one',
        'twenty-two twenty-three twenty-four twenty-five twenty-six twenty-seven',
        '  twenty-eight twenty-nine thirty thirty-one thirty-two thirty-three',
        'thirty-four thirty-five thirty-six thirty-seven thirty-eight thirty-nine',
        '      forty forty-one forty-two forty-three forty-four forty-five forty-six',
      ].join('\n');
      const { stages } = cutStages('quadrant');
      await page.fill('#input', text);
      await seedPageRandom(page, 3);
      await page.click(control('quadrant'));
      const at = animationClock(page);
      await at(stages.highlighted.mid);
      const still = (await cutState(page)).layer;
      await at(stages.move.mid);
      const moving = (await cutState(page)).layer;
      assert(still && moving, 'no layer');
      const shifts = new Map();
      for (const piece of still.pieces) {
        const now = moving.pieces.find(p => p.from.join() === piece.from.join());
        const shift = { x: now.box.left - piece.box.left, y: now.box.top - piece.box.top };
        shifts.set(piece.group, [...(shifts.get(piece.group) ?? []), { shift, text: piece.text }]);
      }
      assert(shifts.size === 4, `${shifts.size} quarters have pieces`);
      assert([...shifts.values()].some(list => list.some(({ shift }) => Math.abs(shift.x) > 1 || Math.abs(shift.y) > 1)), 'no quarter moved');
      for (const [group, list] of shifts) {
        const [first] = list;
        const off = list.find(({ shift }) => Math.abs(shift.x - first.shift.x) > 0.5 || Math.abs(shift.y - first.shift.y) > 0.5);
        assert(!off, `${group} does not move as one block: ${JSON.stringify(first.text)} moved by (${first.shift.x.toFixed(1)}, ${first.shift.y.toFixed(1)})px, ${JSON.stringify(off?.text)} by (${off?.shift.x.toFixed(1)}, ${off?.shift.y.toFixed(1)})px`);
      }
    },
  },
  // A horizontal cut line only where every row above and every row below have
  // no group in common, not between any two rows that share none: a grid
  // output cut again has rows holding one side only, and a left-only row
  // next to a right-only row in one half drew a second line (owner on the
  // PR #110 preview).
  {
    name: 'Quadrant on text with a right-only row before a left-only row in the top half, and a left-only row before a right-only row in the bottom half, draws exactly one horizontal cut line',
    clock: 'paused',
    run: async ({ page }) => {
      const text = [
        'one two three four five six seven eight nine ten eleven twelve thirteen',
        `${' '.repeat(44)}fourteen fifteen sixteen`,
        'seventeen eighteen',
        'nineteen twenty twenty-one twenty-two twenty-three twenty-four twenty-five',
        'twenty-six twenty-seven',
        `${' '.repeat(44)}twenty-eight twenty-nine`,
      ].join('\n');
      const groups = planCutUp(text, 'quadrant', { lineWidth: DEFAULT_WIDTH }).pieces.map(p => p.group).join();
      assert(groups === 'top-left,top-right,top-right,top-left,bottom-left,bottom-right,bottom-left,bottom-right', `the test text is cut as ${groups}`);
      const { stages } = cutStages('quadrant');
      await page.fill('#input', text);
      await page.click(control('quadrant'));
      await animationClock(page)(stages['lines-drawn'].mid);
      const { layer } = await cutState(page);
      assert(layer, 'no layer');
      const horizontal = layer.lines.filter(line => line.orientation === 'horizontal');
      assert(horizontal.length === 1, `${horizontal.length} horizontal cut lines, at ${horizontal.map(l => l.center.toFixed(1)).join(', ')}px`);
    },
  },
  // While pieces are highlighted, each one's tint covers the spaces between
  // its words, even where the text after the cut wraps differently and the
  // piece moves as several runs (owner on the PR #110 preview).
  ...[{ width: 375, height: 800 }, { width: 768, height: 800 }].flatMap(viewport => METHODS.map(method => ({
    name: `at ${viewport.width}px, ${method}: while highlighted, each piece's tint is continuous across the spaces between its words`,
    ...viewport,
    clock: 'paused',
    run: async ({ page }) => {
      const { stages } = cutStages(method);
      await page.fill('#input', DEFAULT_INPUT_TEXT);
      await page.click(control(method));
      await animationClock(page)(stages.highlighted.mid);
      const gaps = await page.$$eval('.cut-piece', pieces => pieces.flatMap(piece => {
        const runs = [...piece.querySelectorAll('.cut-fragment')].map(run => ({ text: run.textContent, box: run.getBoundingClientRect() }));
        return runs.slice(1).flatMap((run, i) => {
          const previous = runs[i];
          const sameRow = Math.abs(run.box.top - previous.box.top) < 1;
          return sameRow && run.box.left - previous.box.right > 0.5 ? [`${JSON.stringify(previous.text)} ends at ${previous.box.right.toFixed(1)}px, ${JSON.stringify(run.text)} starts at ${run.box.left.toFixed(1)}px`] : [];
        });
      }));
      assert(gaps.length === 0, `${gaps.length} untinted gaps inside pieces, e.g. ${gaps[0]}`);
    },
  }))),
  // A horizontal cut line spans the text, not the whole text area (PR #97).
  // On a phone the text is wider than the text area, which scrolls sideways
  // instead of wrapping it (#112): the line still spans the text, and the
  // layer clips it at the text area's side.
  ...[{ width: 1280, height: 800, narrow: false }, { ...PHONE, narrow: true }].map(viewport => ({
    name: `at ${viewport.width}x${viewport.height}, each horizontal cut line starts at the text's left edge and ends at the right edge of the widest row of the text before the cut, ${viewport.narrow ? 'past the side of the text area, which clips it' : 'inside the text area'}`,
    width: viewport.width,
    height: viewport.height,
    clock: 'paused',
    run: async ({ page }) => {
      for (const method of METHODS.filter(m => EXPECTED_CUT_LINES[m].horizontal > 0)) {
        const { stages } = cutStages(method);
        await page.fill('#input', cutLineTextFor(method));
        // The caret at the end of the text can scroll it sideways as well as down.
        await page.$eval('#input', el => { el.scrollTop = 0; el.scrollLeft = 0; });
        await seedPageRandom(page, 13);
        await page.click(control(method));
        const plan = seededPlan(13, cutLineTextFor(method), method);
        await page.clock.runFor(stages['lines-drawn'].mid);
        const state = await cutState(page);
        assert(state.layer, `${method}: no layer`);
        checkLayerInsideText(state, method);
        const extent = await textExtent(page, plan.before);
        const horizontal = state.layer.lines.filter(line => line.orientation === 'horizontal');
        assert(horizontal.length > 0, `${method}: no horizontal cut line`);
        for (const { box: line } of horizontal) {
          const where = `${method}: the horizontal cut line runs ${line.left.toFixed(1)}-${line.right.toFixed(1)}px`;
          assert(Math.abs(line.left - extent.left) <= 2, `${where}, the text starts at ${extent.left.toFixed(1)}px`);
          assert(Math.abs(line.right - extent.right) <= 2, `${where}, the widest row of the text before the cut ends at ${extent.right.toFixed(1)}px`);
          if (viewport.narrow) {
            assert(extent.right > extent.contentRight + 50, `${method}: the text fits the text area, so this does not tell a line across the text from one stopped at the text area's side`);
          } else {
            assert(line.right <= extent.contentRight + 0.5, `${where}, outside the text area's text box ${extent.contentLeft.toFixed(1)}-${extent.contentRight.toFixed(1)}px`);
            assert(extent.right < extent.contentRight - 50, `${method}: the text fills the text area, so this does not tell a line across the text from one across the text area`);
          }
        }
        await page.keyboard.press('Escape');
      }
    },
  })),
  {
    name: 'Fold-In on a known text: one piece element per line, in two groups',
    clock: 'paused',
    run: async ({ page }) => {
      const lines = ['first line', 'second line', 'third line', 'fourth line', 'fifth line', 'sixth line', 'seventh line'];
      await page.fill('#input', lines.join('\n'));
      await page.click(control('fold-in'));
      const { layer, value } = await cutState(page);
      assert(layer, 'no layer');
      assert(layer.pieces.length === lines.length, `${layer.pieces.length} piece elements for ${lines.length} lines`);
      assert(layer.pieces.every(p => lines.includes(p.text.trim())), `pieces read ${layer.pieces.map(p => JSON.stringify(p.text)).join(', ')}`);
      const groups = layer.pieces.map(p => p.group);
      assert(groups.filter(g => g === 'first').length === 3 && groups.filter(g => g === 'second').length === 4, `groups are ${groups.join(', ')}`);
      assert(value === cutUp(lines.join('\n'), 'fold-in'), 'the text is not the Fold-In of the lines');
    },
  },
  ...[2, 3].map(count => ({
    name: `Fold-In on a ${count}-line text, which it leaves as it was, adds no layer and leaves Undo disabled`,
    clock: 'paused',
    run: async ({ page }) => {
      const text = ['first line', 'second line', 'third line'].slice(0, count).join('\n');
      assert(cutUp(text, 'fold-in') === text, 'the test text is wrong');
      await page.fill('#input', text);
      await watchForLayers(page);
      assert(!(await cutState(page)).undoEnabled, 'Undo is enabled before the cut');
      await page.click(control('fold-in'));
      const state = await cutState(page);
      assert(await layersAdded(page) === 0, `${await layersAdded(page)} layers were added`);
      assert(state.value === text && state.inputVisible, 'the text changed or is hidden');
      assert(!state.undoEnabled, 'Undo is enabled');
      // The watcher would have seen a layer: a normal cut adds one.
      await checkWatcherCountsACut(page);
    },
  })),
  // No line is held out, even with an odd count (the owner's second comment
  // on PR #110, which replaced PR #28's held-out last line).
  ...[5, 4].map(lineCount => ({
    name: `Quadrant on text of ${lineCount} lines: four groups, no ungrouped piece, and the last line's pieces in the bottom groups`,
    clock: 'paused',
    run: async ({ page }) => {
      const text = quadrantTextWithLines(lineCount);
      // Where the last line starts in the text the pieces are cut from.
      const lastLine = text.lastIndexOf('\n') + 1;
      await page.fill('#input', text);
      await page.click(control('quadrant'));
      const { layer } = await cutState(page);
      assert(layer, 'no layer');
      const groups = new Set(layer.pieces.map(p => p.group).filter(Boolean));
      assert([...groups].sort().join() === 'bottom-left,bottom-right,top-left,top-right', `groups are ${[...groups].join(', ')}`);
      const loose = layer.pieces.filter(p => p.group === null).length;
      assert(loose === 0, `${loose} ungrouped pieces`);
      const last = layer.pieces.filter(p => p.from[0] >= lastLine).map(p => p.group);
      assert(last.length > 0 && last.every(g => g?.startsWith('bottom-')), `the last line's pieces have groups ${JSON.stringify(last)}`);
    },
  })),
  {
    name: 'Words on about 3,000 words plays the same staged animation as every cut without lines, on the pieces on screen only, and ends in the same time',
    clock: 'paused',
    run: async ({ page }) => {
      const { stages, total } = cutStages('word-scramble');
      const plan = seededPlan(9, WORDS_3000, 'word-scramble');
      await page.fill('#input', WORDS_3000);
      await page.$eval('#input', el => { el.scrollTop = el.scrollHeight / 2; });
      await seedPageRandom(page, 9);
      await page.click(control('word-scramble'));
      const at = animationClock(page);
      let state = await cutState(page);
      assert(state.value === plan.after, 'the text is not the seeded cut');
      assert(state.layer, 'no layer');
      checkPiecesMatch(state, 'at the click');
      const shown = state.layer.pieces.length;
      assert(shown < plan.pieces.length / 2, `${shown} of ${plan.pieces.length} pieces are drawn, not only those on screen`);
      for (const [ms, stage, where] of [[0, 'highlight', 'from'], [stages.highlighted.mid, 'highlighted', 'from'], [stages.moved.mid, 'moved', 'to'], [stages.clear.mid, 'clear', 'to']]) {
        await at(ms);
        state = await cutState(page);
        assert(state.layer?.stage === stage, `${ms}ms in: the stage is '${state.layer?.stage}', expected '${stage}'`);
        checkPositions(await piecePositions(page, plan), where, `${ms}ms in`);
      }
      await at(total - FRAME_MARGIN_MS);
      assert((await cutState(page)).layer, `the layer is gone before ${total}ms`);
      await at(total + ANIMATION_MARGIN_MS);
      state = await cutState(page);
      assert(state.layerCount === 0 && state.inputVisible, `the layer is still there ${total + ANIMATION_MARGIN_MS}ms after the click`);
    },
  },
  // Lines wider than the text area scroll it sideways (#112), and the layer follows.
  ...METHODS.map(method => ({
    name: `${method} at ${PHONE.width}px with the text area scrolled sideways: every piece is drawn where the text has it before the cut and after it, and the layer clips to the text area`,
    ...PHONE,
    clock: 'paused',
    run: async ({ page }) => {
      const { stages } = cutStages(method);
      const text = cutLineTextFor(method);
      const plan = seededPlan(5, text, method);
      await page.fill('#input', text);
      await page.$eval('#input', el => { el.scrollTop = 0; el.scrollLeft = 120; });
      await seedPageRandom(page, 5);
      await page.click(control(method));
      const at = animationClock(page);
      const scrollLeft = await page.$eval('#input', el => el.scrollLeft);
      assert(scrollLeft > 0, `the text area is not scrolled sideways during the cut (scrollLeft ${scrollLeft})`);
      for (const [ms, where] of [[0, 'from'], [stages.moved.mid, 'to']]) {
        await at(ms);
        const state = await cutState(page);
        assert(state.layer, `${ms}ms in: no layer`);
        checkLayerInsideText(state, `${ms}ms in`);
        checkPositions(await piecePositions(page, plan), where, `${ms}ms in, scrolled ${scrollLeft}px sideways`);
      }
    },
  })),
  ...SKIP_MOMENTS.flatMap(moment => SKIP_ACTIONS.map(action => ({
    name: `while a cut plays, ${moment.name}, ${action.name} ends it at once and leaves the right text`,
    clock: 'paused',
    run: async ({ page }) => {
      const original = await page.inputValue('#input');
      await action.setup?.(page);
      await seedPageRandom(page, 3);
      await (action.cut ?? (p => p.click(control('quadrant'))))(page);
      await page.clock.runFor(moment.at(cutStages('quadrant').stages));
      const first = await cutState(page);
      assert(first.layer, 'no layer after the first cut');
      if (action.keepsFocus) {
        assert(first.focus === 'input', `the text area lost focus to ${first.focus} before the pointer down`);
      }
      await watchForLayers(page);
      await action.act(page);
      const after = await cutState(page);
      if (action.reversesCut) {
        // The cut's layer is gone and Undo's is the one layer: its pieces run
        // from the cut's result back to the text before it.
        assert(await layersAdded(page) === 1 && after.layerCount === 1 && after.layer, `after ${action.name}: ${await layersAdded(page)} layers added, ${after.layerCount} showing, expected Undo's one`);
        checkPiecesMatch(after, `after ${action.name}`);
        for (const piece of after.layer.pieces) {
          const source = first.value.slice(piece.from[0], piece.from[1]);
          assert(withoutSpace(piece.text) === withoutSpace(source),
            `after ${action.name}: the piece [${piece.from}] -> [${piece.to}] reads ${JSON.stringify(piece.text)}, the cut's result there ${JSON.stringify(source)}`);
        }
        await page.clock.runFor(CONSTANTS.CUT_ANIMATION_MS + ANIMATION_MARGIN_MS);
        const ended = await cutState(page);
        assert(ended.layerCount === 0 && ended.inputVisible, `Undo's layer is still there ${CONSTANTS.CUT_ANIMATION_MS + ANIMATION_MARGIN_MS}ms after it`);
        assert(ended.value === original, `after Undo's animation the text is ${JSON.stringify(ended.value.slice(0, 80))}`);
      } else if (action.nextLayer) {
        const firstStage = cutStages('fold-in').names[0];
        assert(after.layerCount === 1 && after.layer?.stage === firstStage, `after ${action.name}: ${after.layerCount} layers, at stage '${after.layer?.stage}', expected '${firstStage}'`);
        checkPiecesMatch(after, `after ${action.name}`);
      } else {
        assert(after.layerCount === 0, `the layer is still there after ${action.name}`);
        assert(after.inputVisible, `#input is not visible after ${action.name}`);
      }
      assert(after.value === action.expected(first.value, original), `after ${action.name} the text is ${JSON.stringify(after.value.slice(0, 80))}`);
      if (action.name.startsWith('Random Wikipedia')) {
        await page.waitForFunction(title => document.getElementById('input').value.includes(title), MOCK_ARTICLE_TITLE);
        const loaded = await page.inputValue('#input');
        // appendSourceText() trims the end of the text before adding the article.
        assert(loaded.startsWith(first.value.trimEnd()), 'the article did not go after the cut text');
        assert((await cutState(page)).layerCount === 0, 'a layer shows after the article loaded');
      }
    },
  }))),
  {
    name: 'Esc ends a cut at once in every stage of its animation, with lines and without',
    clock: 'paused',
    run: async ({ page }) => {
      const moments = ['quadrant', 'line-shuffle'].flatMap(method => Object.entries(cutStages(method).stages).map(([name, { mid }]) => ({ method, name, mid })));
      for (const { method, name, mid } of moments) {
        await page.fill('#input', cutLineTextFor(method));
        const before = await page.inputValue('#input');
        await page.click(control(method));
        const cut = await page.inputValue('#input');
        assert(cut !== before, `${method}, ${name}: the cut did not change the text`);
        await page.clock.runFor(mid);
        const playing = await cutState(page);
        assert(playing.layer?.stage === name, `${mid}ms in: the stage is '${playing.layer?.stage}', expected '${name}'`);
        await page.keyboard.press('Escape');
        const after = await cutState(page);
        assert(after.layerCount === 0 && after.inputVisible, `${method}, ${name}: the layer is still there after Esc`);
        assert(after.value === cut, `${method}, ${name}: the text changed`);
      }
    },
  },
  {
    name: "while a cut plays, a change to the text area's width ends it, and a change to its height alone does not",
    ...DESKTOP,
    clock: 'paused',
    run: async ({ page }) => {
      await page.click(control('quadrant'));
      const cut = await cutState(page);
      assert(cut.layer, 'no layer');
      const taller = await resizeText(page, { width: DESKTOP.width, height: DESKTOP.height - 200 });
      assert(taller.width === 0 && taller.height !== 0, `the text area changed by ${taller.width}px wide, ${taller.height}px high`);
      let state = await cutState(page);
      assert(state.layer && state.layerCount === 1, 'a change to the height alone ended the cut');
      checkLayerInsideText(state, 'after the height changed');
      const narrower = await resizeText(page, { width: DESKTOP.width - 200, height: DESKTOP.height - 200 });
      assert(narrower.width !== 0, 'the text area did not change width');
      state = await cutState(page);
      assert(state.layerCount === 0 && state.inputVisible, 'the layer is still there after the width changed');
      assert(state.value === cut.value, 'the text changed');
    },
  },
  {
    // Found in review: only the rows on screen at the start were drawn, so
    // the strip a taller text area shows stayed sparse.
    name: 'while a cut plays, when the text area grows taller and shows more of the text, every row it shows is drawn',
    width: 1280,
    height: 700,
    clock: 'paused',
    run: async ({ page }) => {
      const text = Array(6).fill(DEFAULT_INPUT_TEXT).join('\n\n');
      const method = 'line-shuffle';
      const { stages } = cutStages(method);
      const plan = seededPlan(17, text, method);
      await page.fill('#input', text);
      await page.$eval('#input', el => { el.scrollTop = el.scrollHeight; });
      await seedPageRandom(page, 17);
      await page.click(control(method));
      const at = animationClock(page);
      await at(stages.highlight.mid);
      const shown = () => page.$eval('#input', el => ({ top: el.scrollTop, bottom: el.scrollTop + el.clientHeight }));
      const playing = await cutState(page);
      assert(playing.layer && playing.value === plan.after, 'no layer, or the text is not the seeded cut');
      const before = await shown();
      const taller = await resizeText(page, { width: 1280, height: 900 });
      assert(taller.width === 0 && taller.height > 0, `the text area changed by ${taller.width}px wide, ${taller.height}px high`);
      const after = await shown();
      const newlyShown = Math.max(before.top - after.top, 0) + Math.max(after.bottom - before.bottom, 0);
      assert(newlyShown >= 100, `the taller text area shows only ${newlyShown}px of text it did not show before (${before.top}-${before.bottom}px, then ${after.top}-${after.bottom}px)`);
      for (const [ms, stage, text] of [[stages.highlighted.mid, 'highlighted', plan.before], [stages.moved.mid, 'moved', plan.after]]) {
        await at(ms);
        const state = await cutState(page);
        assert(state.layer?.stage === stage, `${ms}ms in: the stage is '${state.layer?.stage}', expected '${stage}'`);
        checkLayerInsideText(state, `${ms}ms in`);
        const missing = await undrawnRows(page, text);
        assert(missing.length === 0, `${ms}ms in (${stage}): ${missing.length} rows on screen have nothing drawn: ${missing.slice(0, 5).join('; ')}`);
      }
    },
  },
  {
    // Undo and Redo play the cut since #96: the tests below say when they don't.
    name: 'no layer after a cut with nothing to cut',
    clock: 'paused',
    run: async ({ page }) => {
      // The watcher would see a layer: a normal cut adds one.
      await checkWatcherCountsACut(page);
      await page.fill('#input', 'just one line');
      await watchForLayers(page);
      await page.click(control('line-shuffle'));
      assert(await layersAdded(page) === 0, 'a layer was added for a cut with nothing to cut');
      assert(await page.inputValue('#input') === 'just one line', 'the one line changed');
    },
  },
  // Undo and Redo play the cut they take back or bring back (#96).
  {
    name: 'Fold-In on a known text, after its animation: Undo shows a layer, then removes it, leaving the original text; Redo then shows a layer, then removes it, leaving the result',
    clock: 'paused',
    run: async ({ page }) => {
      const { original, result } = await foldInAndWait(page);
      for (const [id, expected] of [['undoButton', original], ['redoButton', result]]) {
        await page.click(`#${id}`);
        const playing = await cutState(page);
        assert(playing.layer && playing.layerCount === 1, `no layer right after ${id} (${playing.layerCount} layers)`);
        assert(playing.value === expected, `right after ${id} #input holds ${JSON.stringify(playing.value)}`);
        assert(!playing.inputVisible, `#input shows under the layer after ${id}`);
        checkLayerInsideText(playing, `after ${id}`);
        checkPiecesMatch(playing, `after ${id}`);
        await page.clock.runFor(CONSTANTS.CUT_ANIMATION_MS + ANIMATION_MARGIN_MS);
        const ended = await cutState(page);
        assert(ended.layerCount === 0 && ended.inputVisible, `the layer is still there ${CONSTANTS.CUT_ANIMATION_MS + ANIMATION_MARGIN_MS}ms after ${id}`);
        assert(ended.value === expected, `after ${id}'s animation #input holds ${JSON.stringify(ended.value)}`);
      }
    },
  },
  {
    name: 'Fold-In on a known text: Undo plays the cut backwards, each piece first drawn where the text showed it after the cut and last where the original text has it, and Redo plays it forwards',
    clock: 'paused',
    run: async ({ page }) => {
      const plan = planCutUp(FOLD_IN_KNOWN_TEXT, 'fold-in', { lineWidth: DEFAULT_WIDTH });
      assert(plan.before === FOLD_IN_KNOWN_TEXT && plan.after !== plan.before, 'the known text is not cut as it is');
      await foldInAndWait(page);
      // Built here, not with reversePlan(), so the test reads only what the page draws.
      const backwards = { before: plan.after, after: plan.before };
      for (const [id, played] of [['undoButton', backwards], ['redoButton', plan]]) {
        await page.click(`#${id}`);
        const at = animationClock(page);
        const started = await cutState(page);
        assert(started.layer, `no layer after ${id}`);
        const { stages, total } = cutStages(started.layer.lines.length > 0);
        await at(FRAME_MARGIN_MS);
        checkPositions(await piecePositions(page, played), 'from', `${id}, ${FRAME_MARGIN_MS}ms in`);
        await at(stages.moved.mid);
        checkPositions(await piecePositions(page, played), 'to', `${id}, ${stages.moved.mid}ms in`);
        await at(total + ANIMATION_MARGIN_MS);
        assert((await cutState(page)).layerCount === 0, `the layer is still there ${total + ANIMATION_MARGIN_MS}ms after ${id}`);
      }
    },
  },
  ...UNDO_WITHOUT_LAYER.map(({ name, reducedMotion = 'no-preference', change, expected }) => ({
    name: `Undo shows no layer ${name}, and neither does Redo`,
    clock: 'paused',
    reducedMotion,
    run: async ({ page }) => {
      const { original, result } = await foldInAndWait(page);
      await watchForLayers(page);
      await change?.(page);
      const changed = await page.inputValue('#input');
      assert(!change || changed !== result, `the change ${name} left the text as it was`);
      await page.click('#undoButton');
      let state = await cutState(page);
      assert(await layersAdded(page) === 0, `a layer was added for Undo ${name}`);
      assert(state.inputVisible, `#input is not visible after Undo ${name}`);
      assert(state.value === expected({ original, result }), `after Undo ${name} #input holds ${JSON.stringify(state.value)}`);
      await page.click('#redoButton');
      state = await cutState(page);
      assert(await layersAdded(page) === 0, `a layer was added for Redo ${name}`);
      assert(state.value === changed, `after Redo ${name} #input holds ${JSON.stringify(state.value)}`);
    },
  })),
  {
    name: 'with prefers-reduced-motion: reduce, no layer appears for any technique and each cut works as before',
    reducedMotion: 'reduce',
    run: async ({ page }) => {
      // The watcher would see a layer: without reduced motion, a normal cut adds one.
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await checkWatcherCountsACut(page);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.fill('#input', DEFAULT_INPUT_TEXT);
      await watchForLayers(page);
      for (const [i, method] of METHODS.entries()) {
        const before = await page.inputValue('#input');
        await seedPageRandom(page, 11 + i);
        await page.click(control(method));
        const state = await cutState(page);
        assert(state.value === seededCutUp(11 + i, before, method), `${method} did not cut the text`);
        assert(state.undoEnabled && state.inputVisible, `${method}: Undo disabled or #input hidden`);
      }
      assert(await layersAdded(page) === 0, `${await layersAdded(page)} layers were added`);
    },
  },
  {
    name: "after a cut's animation, the text is scrolled as it is after the same cut with reduced motion",
    clock: 'paused',
    run: async ({ page }) => {
      const reduced = await openPage(page.context().browser(), new URL(page.url()).origin, { reducedMotion: 'reduce' });
      try {
        for (const [i, method] of METHODS.entries()) {
          const scrolls = [];
          for (const [p, wait] of [[page, true], [reduced.page, false]]) {
            await p.fill('#input', LONG_TEXT);
            await p.$eval('#input', el => { el.scrollTop = 600; });
            await seedPageRandom(p, 21 + i);
            await p.click(control(method));
            if (wait) {
              assert((await cutState(p)).layer, `${method}: no layer`);
              await p.clock.runFor(CONSTANTS.CUT_ANIMATION_MS + ANIMATION_MARGIN_MS);
            }
            const state = await cutState(p);
            assert(state.layerCount === 0, `${method}: a layer is still there`);
            scrolls.push(state.scrollTop);
          }
          assert(scrolls[0] === scrolls[1], `${method}: scrollTop is ${scrolls[0]} after the animation, ${scrolls[1]} with reduced motion`);
        }
      } finally {
        await reduced.context.close();
      }
    },
  },
  ...BAR_VIEWPORTS.map(viewport => ({
    name: `layout at ${viewport.width}x${viewport.height} in every stage of each cut: no sideways page scroll, and the layer and its cut lines stay inside the text area`,
    ...viewport,
    clock: 'paused',
    run: async ({ page }) => {
      for (const method of METHODS) {
        await page.click(control(method));
        // On a small screen the cut between Fold-In's halves can be off screen, and then it draws no line.
        const { stages } = cutStages((await cutState(page)).layer?.stage === 'draw-lines');
        const at = animationClock(page);
        for (const [name, { mid }] of Object.entries(stages)) {
          await at(mid);
          const when = `${method}, ${name}`;
          await checkLayout(page, when);
          const state = await cutState(page);
          assert(state.layer, `${when}: no layer`);
          checkLayerInsideText(state, when);
        }
        await at(CONSTANTS.CUT_ANIMATION_MS + ANIMATION_MARGIN_MS);
      }
    },
  })),
  {
    name: `short touch screen at ${SHORT_PHONE.width}x${SHORT_PHONE.height}: tapping the text while a cut plays ends it, and the bar steps aside as before`,
    ...SHORT_PHONE,
    hasTouch: true,
    clock: 'paused',
    run: async ({ page }) => {
      await page.tap(control('fold-in'));
      const playing = await cutState(page);
      assert(playing.layer, 'no layer after the cut');
      await page.tap('#input');
      const after = await cutState(page);
      assert(after.layerCount === 0 && after.inputVisible, 'the layer is still there after tapping the text');
      assert(after.focus === 'input', `focus is on ${after.focus}`);
      assert(after.value === playing.value, 'the text changed');
      assert(await box(page, BAR) === null, 'the bar is displayed while the text has focus');
    },
  },
  {
    name: 'the UI integration page passes in a real browser',
    path: '/tests/regression/test-ui-integration.html',
    run: async ({ page }) => {
      await page.waitForFunction(() => /Failed: \d+/.test(document.getElementById('summary').textContent));
      const summary = await page.textContent('#summary');
      assert(/Failed: 0\b/.test(summary), summary.replace(/\s+/g, ' ').trim());
    },
  },
];

async function main() {
  const server = await startServer();
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch(launchOptions());
  let failed = 0;
  console.log('=== BROWSER TESTS ===\n');
  try {
    for (const test of tests) {
      const app = await openPage(browser, baseUrl, test);
      try {
        await test.run(app);
        assert(app.errors.length === 0, `page errors: ${app.errors.join(' | ')}`);
        console.log(`✓ PASS: ${test.name}`);
      } catch (err) {
        console.log(`✗ FAIL: ${test.name}\n  Error: ${err.message}\n`);
        failed++;
      } finally {
        await app.context.close();
      }
    }
  } finally {
    await browser.close();
    server.close();
  }
  console.log(`\n=== SUMMARY ===\nPassed: ${tests.length - failed}\nFailed: ${failed}\nTotal: ${tests.length}`);
  process.exit(failed === 0 ? 0 : 1);
}

main();
