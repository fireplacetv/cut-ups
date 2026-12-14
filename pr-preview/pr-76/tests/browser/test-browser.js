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
import { METHODS, DEFAULT_INPUT_TEXT } from '../../src/constants.js';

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
// On phones the bar is the controls panel docked to the bottom of the screen.
const BAR = '.controls-panel';
// The controls More shows on phones, and the status lines that go with them.
const MORE_CONTROLS = ['widthSlider', 'wrapButton', 'wikipediaButton', 'redoButton', 'copyButton', 'clearButton', 'downloadButton'];
const MORE_STATUSES = ['wikipediaStatus', 'copyStatus'];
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

async function checkLayout(page, when) {
  const { scrollWidth, innerWidth, offscreen, statusHeight } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
    // Anything past the right edge, which `overflow-x: hidden` would hide
    // from the scrollWidth check (#50's status was off-screen).
    offscreen: [...document.body.querySelectorAll('*')]
      .filter(el => el.getClientRects().length > 0 && el.getBoundingClientRect().right > window.innerWidth + 0.5)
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

// Visible controls (buttons, inputs, links) inside a container, by id or data-method.
function visibleControls(page, selector) {
  return page.$eval(selector, el => [...el.querySelectorAll('button, input, a, select, textarea')]
    .filter(c => c.getClientRects().length > 0)
    .map(c => c.id || c.dataset.method));
}

function isExpanded(page) {
  return page.$eval('#moreButton', el => el.getAttribute('aria-expanded'));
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
      // On phones Random Wikipedia is in the More panel (#74).
      if (await page.isVisible('#moreButton')) {
        await page.click('#moreButton');
      }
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
    name: `phone bar at ${PHONE.width}x${PHONE.height}: exactly the five techniques, Undo and More, ${MIN_TARGET_PX}x${MIN_TARGET_PX} or larger, docked to the bottom`,
    ...PHONE,
    run: async ({ page }) => {
      const shown = await visibleControls(page, BAR);
      assert([...shown].sort().join() === [...METHODS, 'undoButton', 'moreButton'].sort().join(), `the bar shows ${shown.join(', ')}`);
      const bar = await box(page, BAR);
      assert(bar.height <= MAX_PHONE_BAR_PX, `the bar is ${bar.height}px tall`);
      for (const selector of [...METHODS.map(m => `[data-method="${m}"]`), '#undoButton', '#moreButton']) {
        const target = await box(page, selector);
        assert(target.width >= MIN_TARGET_PX && target.height >= MIN_TARGET_PX, `${selector} is ${target.width}x${target.height}`);
        assert(target.top >= bar.top - 0.5 && target.bottom <= bar.bottom + 0.5, `${selector} is not inside the bar`);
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
        assert(Math.abs(bottom - innerHeight) <= 1, `${when}: the bar's bottom is at ${bottom}px in a ${innerHeight}px viewport`);
      };
      await bottomGap('on load');
      await page.fill('#input', LONG_TEXT);
      await page.$eval('#input', el => { el.scrollTop = el.scrollHeight / 2; });
      await page.evaluate(() => new Promise(requestAnimationFrame));
      await bottomGap('after the textarea is scrolled');
    },
  },
  {
    name: `phone at ${PHONE.width}x${PHONE.height}: line width, Wrap Text, Random Wikipedia, Redo, Copy, Clear and Download are hidden until More is pressed`,
    ...PHONE,
    run: async ({ page }) => {
      const displayed = () => page.evaluate(ids => ids.filter(id => document.getElementById(id).getClientRects().length > 0), MORE_CONTROLS);
      const before = await displayed();
      assert(before.length === 0, `displayed before More: ${before.join(', ')}`);
      await page.click('#moreButton');
      const after = await displayed();
      assert(after.length === MORE_CONTROLS.length, `displayed after More: ${after.join(', ')}`);
    },
  },
  {
    name: `phone More at ${PHONE.width}x${PHONE.height}: aria-expanded and aria-controls; opens a panel above the bar, inside the viewport, holding those controls and both status lines`,
    ...PHONE,
    run: async ({ page }) => {
      assert(await page.getByRole('button', { name: 'More', exact: true }).count() === 1, 'no button named "More"');
      assert(await isExpanded(page) === 'false', `aria-expanded is ${await isExpanded(page)} before More`);
      const panelId = await page.$eval('#moreButton', el => el.getAttribute('aria-controls'));
      assert(panelId && await page.$(`#${panelId}`), `aria-controls names "${panelId}", which is not an element`);
      await page.click('#moreButton');
      assert(await isExpanded(page) === 'true', `aria-expanded is ${await isExpanded(page)} after More`);
      // With both status lines showing, the panel is at its tallest.
      await showWikipediaStatus(page);
      await page.click('#copyButton');
      await page.waitForFunction(() => document.getElementById('copyStatus').textContent === 'Copied');
      const held = await page.evaluate(([id, ids]) => ids.filter(i => document.getElementById(id).contains(document.getElementById(i))),
        [panelId, [...MORE_CONTROLS, ...MORE_STATUSES]]);
      assert(held.length === MORE_CONTROLS.length + MORE_STATUSES.length, `the panel holds only ${held.join(', ')}`);
      const panel = await box(page, `#${panelId}`);
      const bar = await box(page, BAR);
      const { innerWidth, innerHeight, scrollWidth, overflowY, scrolls } = await page.$eval(`#${panelId}`, el => ({
        innerWidth: window.innerWidth, innerHeight: window.innerHeight,
        scrollWidth: document.documentElement.scrollWidth,
        overflowY: getComputedStyle(el).overflowY, scrolls: el.scrollHeight > el.clientHeight,
      }));
      assert(panel.top >= 0 && panel.left >= 0 && panel.right <= innerWidth && panel.bottom <= innerHeight,
        `the panel (${panel.left},${panel.top})-(${panel.right},${panel.bottom}) is not inside the ${innerWidth}x${innerHeight} viewport`);
      assert(panel.bottom <= bar.top + 1, `the panel's bottom (${panel.bottom}) is below the bar's top (${bar.top})`);
      assert(['auto', 'scroll'].includes(overflowY) || !scrolls, `the panel overflows but does not scroll (overflow-y: ${overflowY})`);
      assert(scrollWidth <= innerWidth, `page is ${scrollWidth}px wide in a ${innerWidth}px viewport`);
      for (const id of MORE_STATUSES) {
        const status = await box(page, `#${id}`);
        assert(status && status.top >= panel.top && status.bottom <= panel.bottom + 0.5, `#${id} is not shown in the panel`);
      }
    },
  },
  {
    name: `phone More panel at ${PHONE.width}x${PHONE.height}: stays open while used; closes on More, on Esc (focus back on More) and on a tap on the text`,
    ...PHONE,
    run: async ({ page }) => {
      const open = async () => {
        await page.click('#moreButton');
        assert(await isExpanded(page) === 'true', 'More did not open the panel');
      };
      const assertClosed = async when => {
        assert(await isExpanded(page) === 'false', `${when}: aria-expanded is still true`);
        assert(await box(page, '#wrapButton') === null, `${when}: the panel's controls are still displayed`);
      };
      await open();
      const widthBefore = await page.textContent('#widthValue');
      await page.click('#widthSlider', { position: { x: 5, y: 10 } });
      assert(await page.textContent('#widthValue') !== widthBefore, 'the slider did not move');
      assert(await isExpanded(page) === 'true', 'the panel closed when the slider moved');
      await page.click('#wrapButton');
      assert(await isExpanded(page) === 'true' && await box(page, '#wrapButton') !== null, 'the panel closed on Wrap Text');
      await page.click('#moreButton');
      await assertClosed('after More again');
      await open();
      // Focus starts inside the panel, so focus on More afterwards proves Esc moved it there.
      await page.focus('#wrapButton');
      assert(await page.evaluate(() => document.activeElement.id) === 'wrapButton', 'focus did not move into the panel');
      await page.keyboard.press('Escape');
      await assertClosed('after Esc');
      assert(await page.evaluate(() => document.activeElement.id) === 'moreButton', 'Esc did not return focus to More');
      await open();
      // A point on the text that the panel does not cover.
      await page.click('#input', { position: { x: 20, y: 10 } });
      await assertClosed('after a tap on the text');
    },
  },
  {
    name: `phone at ${PHONE.width}x${PHONE.height}: Esc in Help opened over the More panel closes only Help; a second Esc closes the panel`,
    ...PHONE,
    run: async ({ page }) => {
      await page.click('#moreButton');
      assert(await isExpanded(page) === 'true', 'More did not open the panel');
      await page.click('#helpToggle');
      assert(await page.$eval('#helpDialog', el => el.open), 'Help did not open');
      await page.keyboard.press('Escape');
      assert(!await page.$eval('#helpDialog', el => el.open), 'Esc did not close Help');
      assert(await isExpanded(page) === 'true', 'Esc in Help also closed the More panel (aria-expanded is false)');
      assert(await box(page, '#wrapButton') !== null, 'Esc in Help hid the panel\'s controls');
      await page.keyboard.press('Escape');
      assert(await isExpanded(page) === 'false', 'a second Esc did not close the More panel');
      assert(await box(page, '#wrapButton') === null, 'a second Esc left the panel\'s controls displayed');
    },
  },
  {
    name: `phone at ${PHONE.width}x${PHONE.height}: every control works from the bar and the More panel`,
    ...PHONE,
    run: async ({ page }) => {
      const text = () => page.inputValue('#input');
      const original = await text();
      await page.click('[data-method="word-scramble"]');
      const cut = await text();
      assert(cut !== original, 'the technique did not cut the text');
      assert(await page.$eval('[data-method="word-scramble"]', el => el.getAttribute('aria-pressed')) === 'true', 'the technique does not show as pressed');
      await page.click('#undoButton');
      assert(await text() === original, 'Undo in the bar did not undo the cut');
      await page.click('#moreButton');
      await page.click('#redoButton');
      assert(await text() === cut, 'Redo did not bring back the cut');
      await page.click('#copyButton');
      await page.waitForFunction(() => document.getElementById('copyStatus').textContent === 'Copied');
      assert(await page.evaluate(() => navigator.clipboard.readText()) === cut, 'Copy did not copy the text');
      const [download] = await Promise.all([page.waitForEvent('download'), page.click('#downloadButton')]);
      assert(/\.txt$/.test(download.suggestedFilename()), `Download saved ${download.suggestedFilename()}`);
      await page.$eval('#widthSlider', el => { el.value = el.min; el.dispatchEvent(new Event('input', { bubbles: true })); });
      await page.click('#wrapButton');
      const wrapped = await text();
      const min = Number(await page.$eval('#widthSlider', el => el.min));
      assert(wrapped !== cut && wrapped.split('\n').every(line => line.length <= min), `Wrap Text did not wrap to ${min}`);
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
    name: 'from 601px up there is no More button or bottom bar: the controls sit above the text',
    run: async ({ page }) => {
      for (const width of [601, 768, 769, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        assert(!await page.isVisible('#moreButton'), `More is visible at ${width}px`);
        const [bar, input] = [await box(page, BAR), await box(page, '#input')];
        assert(bar.bottom <= input.top, `at ${width}px the controls are not above the text`);
        const shown = await visibleControls(page, BAR);
        assert([...METHODS, 'widthSlider', 'wrapButton', 'wikipediaButton', ...TEXT_ACTION_BUTTONS.map(([id]) => id)].every(c => shown.includes(c)),
          `at ${width}px the controls show only ${shown.join(', ')}`);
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
