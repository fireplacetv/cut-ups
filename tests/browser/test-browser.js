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
import { METHODS } from '../../src/constants.js';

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
