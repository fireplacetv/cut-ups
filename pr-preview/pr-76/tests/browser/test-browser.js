// Browser checks for the real page, run headless in CI on every PR.
// Every request to another site is aborted, so no test depends on the network.
//
// Run with every suite, in Docker: ./tests/docker-tests.sh
// Without Docker, setup once: npm run setup --prefix tests/browser
//                 then run:   node tests/browser/test-browser.js
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { METHODS, DEFAULT_INPUT_TEXT, WIKIPEDIA_STATUS_CLEAR_MS } from '../../src/constants.js';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const MIME_TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
// 375 is a small phone; 1024-1600 covers where the toolbar wraps to a second row.
const VIEWPORT_WIDTHS = [375, 768, 1024, 1280, 1600];
// One status line plus padding is about 54px at 375px. #55's bug made it 144px.
const MAX_STATUS_HEIGHT_PX = 80;
const MIN_TARGET_PX = 44;
// Playwright's iPhone 13 Mini viewport: the phone layout applies at 600px and below.
const PHONE = { width: 375, height: 629 };
const MAX_PHONE_HEADER_PX = 56;
const MAX_PHONE_BAR_PX = 64;
// On phones the bar is the controls panel: one strip docked to the bottom of
// the screen that scrolls sideways (#74).
const BAR = '.controls-panel';
// Every control in the strip, left to right.
const STRIP_ORDER = [...METHODS, 'undoButton', 'redoButton', 'widthNarrower', 'widthWider', 'wrapButton', 'wikipediaButton', 'copyButton', 'clearButton', 'downloadButton'];
const STATUSES = ['wikipediaStatus', 'copyStatus'];
// The line-width range, and how far each - or + press on phones moves it (#74).
const WIDTH_MIN = 40;
const WIDTH_MAX = 120;
const WIDTH_BUTTON_STEP = 5;
const LONG_TEXT = Array(10).fill(DEFAULT_INPUT_TEXT).join('\n\n');
// The textarea's share of the screen on phones (#75), and how close it sits to the header and the bar.
const MIN_PHONE_TEXT_SHARE = 0.7;
const MAX_PHONE_TEXT_GAP_PX = 16;
// Below 16px iOS zooms the page when the textarea is focused.
const MIN_PHONE_TEXT_FONT_PX = 16;
const TEXT_ACTION_BUTTONS = [
  ['undoButton', 'Undo'],
  ['redoButton', 'Redo'],
  ['copyButton', 'Copy'],
  ['clearButton', 'Clear'],
  ['downloadButton', 'Download .txt'],
];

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

// Opens a page with every non-local request aborted, so Random Wikipedia
// always shows its error status and no test depends on the network.
async function openPage(browser, baseUrl, { width = 1280, height = 900, path = '/index.html' } = {}) {
  const context = await browser.newContext({ viewport: { width, height } });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseUrl });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  const externalRequests = [];
  page.on('pageerror', err => errors.push(err.message));
  page.on('console', msg => {
    // The aborted Wikipedia fetch logs errors on purpose; a failed local file does not.
    const expected = /^Wikipedia fetch error/.test(msg.text()) || !msg.location().url.startsWith(baseUrl);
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
  await page.goto(`${baseUrl}${path}`);
  if (path === '/index.html') {
    await page.waitForFunction(() => document.getElementById('input').value.length > 0);
  }
  return { page, context, errors, externalRequests };
}

// The button is disabled while the fetch runs, then shows the error status.
async function showWikipediaStatus(page) {
  await page.click('#wikipediaButton');
  await page.waitForFunction(() => !document.getElementById('wikipediaButton').disabled);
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
const wikipediaStatusText = page => page.textContent('#wikipediaStatus');

async function checkLayout(page, when) {
  const { scrollWidth, innerWidth, offscreen, statusHeight } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
    // Anything past the right edge, which `overflow-x: hidden` would hide
    // from the scrollWidth check (#50's status was off-screen). The one
    // exception is content of a sideways-scrolling container that is itself
    // on screen, such as the phone strip (#74), as far as scrolling it reaches.
    // A fixed element (or one inside a fixed element) below the scroller
    // doesn't move when it scrolls, such as the phone status lines, so it
    // gets no exception.
    offscreen: [...document.body.querySelectorAll('*')]
      .filter(el => el.getClientRects().length > 0 && el.getBoundingClientRect().right > window.innerWidth + 0.5)
      .filter(el => {
        for (let a = el; a.parentElement; a = a.parentElement) {
          if (getComputedStyle(a).position === 'fixed') {
            return true;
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
    statusHeight: document.getElementById('wikipediaStatus').getBoundingClientRect().height,
  }));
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

// The strip's displayed buttons and inputs, left to right, with their boxes.
function stripControls(page) {
  return page.$eval(BAR, el => [...el.querySelectorAll('button, input')]
    .filter(c => c.getClientRects().length > 0)
    .map(c => {
      const { top, bottom, left, right, width, height } = c.getBoundingClientRect();
      return { id: c.id || c.dataset.method, top, bottom, left, right, width, height };
    })
    .sort((a, b) => a.left - b.left));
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

async function checkTextFillsScreen(page, when) {
  const [header, bar, text] = [await box(page, '.app-header'), await box(page, BAR), await box(page, '#input')];
  const innerHeight = await page.evaluate(() => window.innerHeight);
  assert(Math.abs(text.top - header.bottom) <= MAX_PHONE_TEXT_GAP_PX, `${when}: the text starts at ${text.top}px, the header ends at ${header.bottom}px`);
  assert(text.bottom <= bar.top && bar.top - text.bottom <= MAX_PHONE_TEXT_GAP_PX, `${when}: the text ends at ${text.bottom}px, the bar starts at ${bar.top}px`);
  assert(text.height >= MIN_PHONE_TEXT_SHARE * innerHeight, `${when}: the text is ${text.height}px tall in a ${innerHeight}px viewport`);
}

function overlapVertically(a, b) {
  return a.top < b.bottom && b.top < a.bottom;
}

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
    run: async ({ page }) => {
      await checkLayout(page, 'on load');
      await showWikipediaStatus(page);
      await checkLayout(page, 'with a status message');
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
    name: 'the controls form four labeled groups holding the right controls',
    run: async ({ page }) => {
      const groups = await page.$$eval('[role="group"]', els => els.map(group => ({
        label: document.getElementById(group.getAttribute('aria-labelledby'))?.textContent.trim(),
        ids: [...group.querySelectorAll('[id]')].map(el => el.id),
        buttons: [...group.querySelectorAll('button')].map(el => el.id),
        methods: [...group.querySelectorAll('[data-method]')].map(el => el.dataset.method),
      })));
      assert(groups.map(g => g.label).join() === 'Technique,Format,Source,Text',
        `groups are ${groups.map(g => g.label).join(', ')}`);
      const [technique, format, source, text] = groups;
      assert(technique.methods.join() === METHODS.join(),
        `Technique holds ${technique.methods.join(', ')}`);
      assert(['widthSlider', 'wrapButton'].every(id => format.ids.includes(id)), `Format holds ${format.ids.join(', ')}`);
      assert(source.ids.includes('wikipediaButton'), `Source holds ${source.ids.join(', ')}`);
      assert(text.buttons.join() === TEXT_ACTION_BUTTONS.map(([id]) => id).join(), `Text holds ${text.buttons.join(', ')}`);
    },
  },
  {
    name: 'no method is pressed on load; a click presses only the clicked one, and it looks pressed',
    run: async ({ page }) => {
      const pressed = () => page.$$eval('.btn-method[aria-pressed="true"]', els => els.map(el => el.dataset.method));
      const background = method => page.$eval(`[data-method="${method}"]`, el => getComputedStyle(el).backgroundColor);
      const onLoad = await pressed();
      assert(onLoad.length === 0, `pressed on load: ${onLoad}`);
      const unpressed = await background('quadrant');
      for (const method of ['quadrant', 'word-scramble']) {
        await page.click(`[data-method="${method}"]`);
        await page.mouse.move(0, 0); // so :hover doesn't decide the color
        const afterClick = await pressed();
        assert(afterClick.join() === method, `after clicking ${method}: ${afterClick}`);
        assert(await background(method) !== unpressed, `pressed ${method} looks the same as unpressed`);
      }
    },
  },
  {
    name: 'text actions are icon buttons named by title and aria-label',
    run: async ({ page }) => {
      const buttons = await page.evaluate(ids => ids.map(id => {
        const el = document.getElementById(id);
        return { title: el.title, label: el.getAttribute('aria-label'), text: el.textContent.trim(), svg: !!el.querySelector('svg') };
      }), TEXT_ACTION_BUTTONS.map(([id]) => id));
      for (const [i, [id, name]] of TEXT_ACTION_BUTTONS.entries()) {
        const button = buttons[i];
        assert(button.title === name && button.label === name, `#${id} is named "${button.title}"/"${button.label}"`);
        assert(button.svg && button.text === '', `#${id} should hold only an icon`);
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
      await page.click('[data-method="word-scramble"]');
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
    // The example is hand-written, so check it is what quadrantCut2D() does:
    // the input's four quarters, each moved to a new place.
    name: 'the Quadrant help example moves whole quarters of the input',
    run: async ({ page }) => {
      const { blocks, heading } = await page.$eval('#helpDialog', dialog => {
        const section = [...dialog.querySelectorAll('.method-help')].find(s => /Quadrant/.test(s.textContent));
        return { blocks: [...section.querySelectorAll('pre')].map(pre => pre.textContent.split('\n')), heading: section.textContent };
      });
      const midCol = Math.floor(Number(heading.match(/width (\d+)/)[1]) / 2);
      const quarters = lines => {
        const half = lines.length / 2;
        const cut = rows => [rows.map(l => l.slice(0, midCol).trim()), rows.map(l => l.slice(midCol).trim())];
        return [...cut(lines.slice(0, half)), ...cut(lines.slice(half))].map(q => q.join('|'));
      };
      const [before, after] = blocks.map(quarters);
      assert([...before].sort().join('/') === [...after].sort().join('/'), 'output is not the input quarters rearranged');
      assert(before.every((quarter, i) => quarter !== after[i]), 'example should move every quarter');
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
  {
    name: `phone strip at ${PHONE.width}x${PHONE.height}: every control in order, no More button or panel, at most ${MAX_PHONE_BAR_PX}px tall, ${MIN_TARGET_PX}x${MIN_TARGET_PX} controls, docked to the bottom`,
    ...PHONE,
    run: async ({ page }) => {
      const controls = await stripControls(page);
      assert(controls.map(c => c.id).join() === STRIP_ORDER.join(), `the strip shows, in order: ${controls.map(c => c.id).join(', ')}`);
      const more = await page.getByRole('button', { name: /more/i }).evaluateAll(els => els.filter(el => el.checkVisibility()).length);
      assert(more === 0 && await page.$('#morePanel') === null, 'there is still a More button or panel');
      const bar = await box(page, BAR);
      assert(bar.height <= MAX_PHONE_BAR_PX, `the strip is ${bar.height}px tall`);
      for (const c of controls) {
        assert(c.width >= MIN_TARGET_PX && c.height >= MIN_TARGET_PX, `#${c.id} is ${c.width}x${c.height}`);
        assert(c.top >= bar.top - 0.5 && c.bottom <= bar.bottom + 0.5, `#${c.id} is not inside the strip`);
      }
      const names = await page.$$eval('.btn-method', els => els.map(el => {
        const icon = el.querySelector('svg').getBoundingClientRect();
        return { name: el.innerText.trim(), icon: icon.width > 0 && icon.height > 0, fits: el.scrollWidth <= el.clientWidth };
      }));
      for (const { name, icon, fits } of names) {
        assert(icon, `"${name}" shows no icon`);
        assert(name.length > 0 && fits, `technique name "${name}" is empty or does not fit its button`);
      }
      assert(new Set(names.map(n => n.name)).size === METHODS.length, `technique names are not distinct: ${names.map(n => n.name)}`);
      const bottomGap = async when => {
        const { bottom, innerHeight } = await page.$eval(BAR, el => ({ bottom: el.getBoundingClientRect().bottom, innerHeight: window.innerHeight }));
        assert(Math.abs(bottom - innerHeight) <= 1, `${when}: the strip's bottom is at ${bottom}px in a ${innerHeight}px viewport`);
      };
      await bottomGap('on load');
      await page.fill('#input', LONG_TEXT);
      await page.$eval('#input', el => { el.scrollTop = el.scrollHeight / 2; });
      await page.evaluate(() => new Promise(requestAnimationFrame));
      await bottomGap('after the textarea is scrolled');
    },
  },
  {
    name: `phone strip at ${PHONE.width}x${PHONE.height}: scrolls sideways inside itself to Download, and the page never scrolls sideways`,
    ...PHONE,
    run: async ({ page }) => {
      const pageWidth = () => page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }));
      const before = await pageWidth();
      assert(before.scrollWidth <= before.innerWidth, `before: the page is ${before.scrollWidth}px wide in a ${before.innerWidth}px viewport`);
      const strip = await page.$eval(BAR, el => ({
        scrollWidth: el.scrollWidth, clientWidth: el.clientWidth,
        overflow: getComputedStyle(el).overflowX, overscroll: getComputedStyle(el).overscrollBehaviorX,
      }));
      // Setting scrollLeft below works with overflow-x: hidden too, but a finger can't scroll that.
      assert(['auto', 'scroll'].includes(strip.overflow), `the strip's overflow-x is ${strip.overflow}, so it can't be scrolled by hand`);
      assert(strip.scrollWidth > strip.clientWidth, `the strip does not scroll (${strip.scrollWidth}px in ${strip.clientWidth}px)`);
      assert(['contain', 'none'].includes(strip.overscroll), `overscroll-behavior-x is ${strip.overscroll}`);
      await page.$eval(BAR, el => { el.scrollLeft = el.scrollWidth; });
      await page.evaluate(() => new Promise(requestAnimationFrame));
      const [download, bar] = [await box(page, '#downloadButton'), await box(page, BAR)];
      const after = await pageWidth();
      assert(download.left >= 0 && download.right <= after.innerWidth && download.left >= bar.left && download.right <= bar.right,
        `Download is at ${download.left}-${download.right}px in a ${after.innerWidth}px viewport`);
      assert(after.scrollWidth <= after.innerWidth, `after: the page is ${after.scrollWidth}px wide in a ${after.innerWidth}px viewport`);
    },
  },
  {
    name: `phone strip at ${PHONE.width}x${PHONE.height}: on load the techniques and Undo are fully on screen and the next control is cut off at the right edge`,
    ...PHONE,
    run: async ({ page }) => {
      const controls = await stripControls(page);
      const innerWidth = await page.evaluate(() => window.innerWidth);
      const first = controls.slice(0, METHODS.length + 1);
      assert(first.map(c => c.id).join() === [...METHODS, 'undoButton'].join(), `the strip starts with ${first.map(c => c.id).join(', ')}`);
      for (const c of first) {
        assert(c.left >= 0 && c.right <= innerWidth, `#${c.id} is at ${c.left}-${c.right}px in a ${innerWidth}px viewport`);
      }
      const next = controls[METHODS.length + 1];
      assert(next.left < innerWidth && next.right > innerWidth, `the next control #${next.id} is at ${next.left}-${next.right}px, not cut off at ${innerWidth}px`);
    },
  },
  {
    name: `phone strip at ${PHONE.width}x${PHONE.height}: an edge fade shows on the side that has more to scroll`,
    ...PHONE,
    run: async ({ page }) => {
      const fades = () => page.$eval(BAR, el => ({
        left: Number(getComputedStyle(el, '::before').opacity), right: Number(getComputedStyle(el, '::after').opacity),
        leftShown: getComputedStyle(el, '::before').content !== 'none', rightShown: getComputedStyle(el, '::after').content !== 'none',
      }));
      const onLoad = await fades();
      assert(onLoad.rightShown && onLoad.right > 0 && onLoad.left === 0, `on load: left fade ${onLoad.left}, right fade ${onLoad.right}`);
      await page.$eval(BAR, el => { el.scrollLeft = el.scrollWidth / 4; });
      await page.waitForFunction(sel => Number(getComputedStyle(document.querySelector(sel), '::before').opacity) > 0, BAR);
      const middle = await fades();
      assert(middle.leftShown && middle.left > 0 && middle.right > 0, `in the middle: left fade ${middle.left}, right fade ${middle.right}`);
      await page.$eval(BAR, el => { el.scrollLeft = el.scrollWidth; });
      await page.waitForFunction(sel => Number(getComputedStyle(document.querySelector(sel), '::after').opacity) === 0, BAR);
      const end = await fades();
      assert(end.left > 0 && end.right === 0, `at the end: left fade ${end.left}, right fade ${end.right}`);
    },
  },
  {
    name: `phone line width at ${PHONE.width}x${PHONE.height}: no slider; "Narrower lines", the width and "Wider lines" step by ${WIDTH_BUTTON_STEP} like the slider, disabled at the ends`,
    ...PHONE,
    run: async ({ page }) => {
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
      for (let w = 80; w > WIDTH_MIN; w -= WIDTH_BUTTON_STEP) {
        assert(await narrower.isEnabled(), `- is disabled at ${w}`);
        await narrower.click();
      }
      assert(await shownWidth() === `${WIDTH_MIN}ch` && await narrower.isDisabled() && await wider.isEnabled(),
        `at ${await shownWidth()}: - disabled ${await narrower.isDisabled()}, + enabled ${await wider.isEnabled()}`);
      for (let w = WIDTH_MIN; w < WIDTH_MAX; w += WIDTH_BUTTON_STEP) {
        assert(await wider.isEnabled(), `+ is disabled at ${w}`);
        await wider.click();
      }
      assert(await shownWidth() === `${WIDTH_MAX}ch` && await wider.isDisabled() && await narrower.isEnabled(),
        `at ${await shownWidth()}: + disabled ${await wider.isDisabled()}, - enabled ${await narrower.isEnabled()}`);
    },
  },
  {
    name: `phone strip at ${PHONE.width}x${PHONE.height}: tabbing to a control off-screen in the strip scrolls it fully into view`,
    ...PHONE,
    run: async ({ page }) => {
      const downloadAtLoad = await box(page, '#downloadButton');
      const innerWidth = await page.evaluate(() => window.innerWidth);
      assert(downloadAtLoad && downloadAtLoad.left >= innerWidth, `Download is not displayed off-screen on load (${downloadAtLoad?.left}px)`);
      await page.focus(`[data-method="${METHODS[METHODS.length - 1]}"]`);
      const reached = [];
      for (let i = 0; i < STRIP_ORDER.length && !reached.includes('downloadButton'); i++) {
        await page.keyboard.press('Tab');
        await page.evaluate(() => new Promise(requestAnimationFrame));
        const focused = await page.evaluate(sel => {
          const el = document.activeElement;
          const { left, right } = el.getBoundingClientRect();
          return { id: el.id, inStrip: document.querySelector(sel).contains(el), left, right };
        }, BAR);
        assert(focused.inStrip, `Tab left the strip at #${focused.id} before reaching Download`);
        assert(focused.left >= 0 && focused.right <= innerWidth, `#${focused.id} has focus at ${focused.left}-${focused.right}px in a ${innerWidth}px viewport`);
        reached.push(focused.id);
      }
      assert(reached.includes('downloadButton'), `Tab reached only ${reached.join(', ')}`);
    },
  },
  {
    name: `phone status lines at ${PHONE.width}x${PHONE.height}: no space while empty; shown directly above the strip while they have text, then gone`,
    ...PHONE,
    run: async ({ page }) => {
      const checkAboveStrip = async id => {
        const [status, bar] = [await box(page, `#${id}`), await box(page, BAR)];
        const { innerWidth, innerHeight } = await page.evaluate(() => ({ innerWidth: window.innerWidth, innerHeight: window.innerHeight }));
        assert(status && status.height > 0, `#${id} is not displayed while it has text`);
        assert(status.top >= 0 && status.left >= 0 && status.right <= innerWidth && status.bottom <= innerHeight,
          `#${id} (${status.left},${status.top})-(${status.right},${status.bottom}) is not inside the ${innerWidth}x${innerHeight} viewport`);
        assert(Math.abs(status.bottom - bar.top) <= 1, `#${id} ends at ${status.bottom}px, the strip starts at ${bar.top}px`);
      };
      for (const id of STATUSES) {
        assert(await box(page, `#${id}`) === null, `#${id} takes up space while empty`);
      }
      await showWikipediaStatus(page);
      await checkAboveStrip('wikipediaStatus');
      // The app clears it when an article loads; no test reaches Wikipedia.
      await page.$eval('#wikipediaStatus', el => { el.textContent = ''; });
      assert(await box(page, '#wikipediaStatus') === null, '#wikipediaStatus is still displayed after it cleared');
      await page.click('#copyButton');
      await page.waitForFunction(() => document.getElementById('copyStatus').textContent === 'Copied');
      await checkAboveStrip('copyStatus');
      await page.waitForFunction(() => document.getElementById('copyStatus').textContent === '');
      assert(await box(page, '#copyStatus') === null, '#copyStatus is still displayed after it cleared');
    },
  },
  {
    name: `Random Wikipedia at ${PHONE.width}x${PHONE.height}: the error clears itself after ${WIKIPEDIA_STATUS_CLEAR_MS}ms and then takes no space`,
    ...PHONE,
    run: async ({ page }) => {
      await page.clock.install();
      await showWikipediaStatus(page);
      assert(await wikipediaStatusText(page) === WIKIPEDIA_ERROR, `the status reads "${await wikipediaStatusText(page)}" after a failed fetch`);
      assert(await box(page, '#wikipediaStatus') !== null, '#wikipediaStatus is not displayed after a failed fetch');
      await page.clock.runFor(WIKIPEDIA_STATUS_CLEAR_MS - 100);
      assert(await wikipediaStatusText(page) === WIKIPEDIA_ERROR, 'the error cleared before it could be read');
      await page.clock.runFor(100);
      assert(await wikipediaStatusText(page) === '', `the status still reads "${await wikipediaStatusText(page)}" ${WIKIPEDIA_STATUS_CLEAR_MS}ms after the error`);
      assert(await box(page, '#wikipediaStatus') === null, '#wikipediaStatus still takes up space after it cleared');
    },
  },
  {
    name: `Random Wikipedia: "Loading" stays up for a request slower than ${WIKIPEDIA_STATUS_CLEAR_MS}ms, and the error's delay starts when it shows`,
    run: async ({ page }) => {
      await page.clock.install();
      const release = await holdWikipedia(page);
      await page.click('#wikipediaButton');
      await page.clock.runFor(WIKIPEDIA_STATUS_CLEAR_MS * 2);
      assert(await wikipediaStatusText(page) === WIKIPEDIA_LOADING, `the status reads "${await wikipediaStatusText(page)}" while the request is pending`);
      assert(await page.isDisabled('#wikipediaButton'), 'the button is enabled while the request is pending');
      release();
      await page.waitForFunction(() => !document.getElementById('wikipediaButton').disabled);
      assert(await wikipediaStatusText(page) === WIKIPEDIA_ERROR, `the status reads "${await wikipediaStatusText(page)}" after the slow request failed`);
      await page.clock.runFor(WIKIPEDIA_STATUS_CLEAR_MS - 100);
      assert(await wikipediaStatusText(page) === WIKIPEDIA_ERROR, 'the error after a slow request cleared before it could be read');
      await page.clock.runFor(100);
      assert(await wikipediaStatusText(page) === '', `the status still reads "${await wikipediaStatusText(page)}" ${WIKIPEDIA_STATUS_CLEAR_MS}ms after the error`);
    },
  },
  {
    name: 'Random Wikipedia: a new click cancels the previous error\'s pending clear, so it cannot wipe the new message',
    run: async ({ page }) => {
      await page.clock.install();
      await showWikipediaStatus(page);
      await page.clock.runFor(WIKIPEDIA_STATUS_CLEAR_MS - 100);
      const release = await holdWikipedia(page);
      await page.click('#wikipediaButton');
      await page.clock.runFor(200);
      assert(await wikipediaStatusText(page) === WIKIPEDIA_LOADING, `the first error's timer left "${await wikipediaStatusText(page)}" during the second request`);
      release();
      await page.waitForFunction(() => !document.getElementById('wikipediaButton').disabled);
      await page.clock.runFor(WIKIPEDIA_STATUS_CLEAR_MS - 100);
      assert(await wikipediaStatusText(page) === WIKIPEDIA_ERROR, `the second error reads "${await wikipediaStatusText(page)}" before its own delay is up`);
      await page.clock.runFor(100);
      assert(await wikipediaStatusText(page) === '', `the second error still reads "${await wikipediaStatusText(page)}" ${WIKIPEDIA_STATUS_CLEAR_MS}ms after it showed`);
    },
  },
  {
    name: `phone at ${PHONE.width}x${PHONE.height}: every control works from the strip`,
    ...PHONE,
    run: async ({ page }) => {
      const text = () => page.inputValue('#input');
      const original = await text();
      await page.click('[data-method="word-scramble"]');
      const cut = await text();
      assert(cut !== original, 'the technique did not cut the text');
      assert(await page.$eval('[data-method="word-scramble"]', el => el.getAttribute('aria-pressed')) === 'true', 'the technique does not show as pressed');
      await page.click('#undoButton');
      assert(await text() === original, 'Undo did not undo the cut');
      await page.click('#redoButton');
      assert(await text() === cut, 'Redo did not bring back the cut');
      await page.click('#copyButton');
      await page.waitForFunction(() => document.getElementById('copyStatus').textContent === 'Copied');
      assert(await page.evaluate(() => navigator.clipboard.readText()) === cut, 'Copy did not copy the text');
      const [download] = await Promise.all([page.waitForEvent('download'), page.click('#downloadButton')]);
      assert(/\.txt$/.test(download.suggestedFilename()), `Download saved ${download.suggestedFilename()}`);
      const narrower = page.getByRole('button', { name: 'Narrower lines', exact: true });
      // Bounded, so a - that never disables fails here instead of hanging.
      const maxPresses = (WIDTH_MAX - WIDTH_MIN) / WIDTH_BUTTON_STEP + 1;
      for (let presses = 0; presses < maxPresses && await narrower.isEnabled(); presses++) {
        await narrower.click();
      }
      assert(await narrower.isDisabled(), `- is still enabled after ${maxPresses} presses, at ${await page.textContent('#widthValue')}`);
      await page.click('#wrapButton');
      const wrapped = await text();
      assert(wrapped !== cut && wrapped.split('\n').every(line => line.length <= WIDTH_MIN), `Wrap Text did not wrap to ${WIDTH_MIN}`);
      await page.click('#clearButton');
      assert(await text() === '', 'Clear did not empty the text');
      await showWikipediaStatus(page);
      assert(/Could not load/.test(await page.textContent('#wikipediaStatus')), 'Random Wikipedia did not try to load an article');
    },
  },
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
    name: 'from 601px up there is no strip, More button or -/+ width buttons: the four groups sit above the text with the slider',
    run: async ({ page }) => {
      const visibleNamed = name => page.getByRole('button', { name, exact: true }).evaluateAll(els => els.filter(el => el.checkVisibility()).length);
      for (const width of [601, 768, 769, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        const [bar, input] = [await box(page, BAR), await box(page, '#input')];
        assert(bar.bottom <= input.top, `at ${width}px the controls are not above the text`);
        const sideways = await page.$eval(BAR, el => el.scrollWidth > el.clientWidth);
        assert(!sideways, `at ${width}px the controls scroll sideways like the phone strip`);
        for (const name of ['More', 'Narrower lines', 'Wider lines']) {
          assert(await visibleNamed(name) === 0, `"${name}" is visible at ${width}px`);
        }
        const groups = await page.$$eval('[role="group"]', els => els.map(group => [...group.querySelectorAll('button, input')]
          .filter(el => el.checkVisibility()).map(el => el.id || el.dataset.method).join()));
        const expected = [METHODS, ['widthSlider', 'wrapButton'], ['wikipediaButton'], TEXT_ACTION_BUTTONS.map(([id]) => id)].map(ids => ids.join());
        assert(groups.join(' | ') === expected.join(' | '), `at ${width}px the groups show ${groups.join(' | ')}`);
      }
    },
  },
  {
    name: `phone at ${PHONE.width}x${PHONE.height}: the page does not scroll, on load, after a cut-up and with long text`,
    ...PHONE,
    run: async ({ page }) => {
      await checkPageDoesNotScroll(page, 'on load');
      await page.click('[data-method="word-scramble"]');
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
  const browser = await chromium.launch();
  let failed = 0;
  console.log('=== BROWSER TESTS ===\n');
  try {
    for (const test of tests) {
      const app = await openPage(browser, baseUrl, { width: test.width, height: test.height, path: test.path });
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
