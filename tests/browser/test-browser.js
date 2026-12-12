// Browser checks for the real page, run headless in CI on every PR.
// Anything a script can answer yes or no about the UI belongs here, not in
// regex checks of index.html or style.css (those broke on harmless edits) and
// not in an AI tester run (the same status-line overflow was found by hand five
// times before this file existed: B-004, B-012, #50, #54, #55).
//
// Setup, once: (cd tests/browser && npm ci && npx playwright install chromium-headless-shell)
// Run:         node tests/browser/test-browser.js
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const MIME_TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json',
};
// 375 is a small phone; 1024-1600 covers where the toolbar wraps to a second row.
const VIEWPORT_WIDTHS = [375, 768, 1024, 1280, 1600];
// One status line plus padding is about 54px at 375px. #55's bug made it 144px.
const MAX_STATUS_HEIGHT_PX = 80;
const MIN_TARGET_PX = 44;
const TEXT_ACTION_BUTTONS = [
  ['undoButton', 'Undo'],
  ['redoButton', 'Redo'],
  ['copyButton', 'Copy'],
  ['clearButton', 'Clear'],
  ['downloadButton', 'Download .txt'],
];

function startServer() {
  const server = createServer(async (req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
    try {
      const body = await readFile(join(REPO_ROOT, path.endsWith('/') ? `${path}index.html` : path));
      res.writeHead(200, { 'Content-Type': MIME_TYPES[extname(path)] ?? 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// Opens the app with every non-local request aborted, so Random Wikipedia
// always shows its error status and no test depends on the network.
async function openApp(browser, baseUrl, { width = 1280, height = 900 } = {}) {
  const context = await browser.newContext({ viewport: { width, height } });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseUrl });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  const externalRequests = [];
  page.on('pageerror', err => errors.push(err.message));
  page.on('console', msg => {
    // The aborted Wikipedia fetch logs an error on purpose.
    if (msg.type() === 'error' && !/Wikipedia fetch error|Failed to load resource/.test(msg.text())) {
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
  await page.goto(`${baseUrl}/index.html`);
  await page.waitForFunction(() => document.getElementById('input').value.length > 0);
  return { page, context, errors, externalRequests };
}

async function showWikipediaStatus(page) {
  await page.click('#wikipediaButton');
  await page.waitForFunction(() => document.getElementById('wikipediaStatus').textContent.startsWith('Could not'));
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

const tests = [
  {
    name: 'loads with no errors and no requests to other sites',
    run: async ({ errors, externalRequests }) => {
      assert(errors.length === 0, `errors on load: ${errors.join(' | ')}`);
      assert(externalRequests.length === 0, `external requests on load: ${externalRequests.join(', ')}`);
    },
  },
  ...VIEWPORT_WIDTHS.map(width => ({
    name: `layout at ${width}px: no sideways scrolling and a one-line status, before and after Random Wikipedia`,
    width,
    run: async ({ page }) => {
      for (const when of ['on load', 'with a status message']) {
        if (when !== 'on load') {
          await showWikipediaStatus(page);
        }
        const { scrollWidth, innerWidth, offscreen, statusHeight } = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          // Controls past the right edge, which `overflow-x: hidden` would
          // hide from the scrollWidth check (#50's status was off-screen).
          offscreen: [...document.querySelectorAll('.control-group *')]
            .filter(el => el.getClientRects().length > 0 && el.getBoundingClientRect().right > window.innerWidth + 0.5)
            .map(el => el.id || el.className || el.tagName),
          statusHeight: document.getElementById('wikipediaStatus').getBoundingClientRect().height,
        }));
        assert(scrollWidth <= innerWidth, `${when}: page is ${scrollWidth}px wide in a ${innerWidth}px viewport`);
        assert(offscreen.length === 0, `${when}: past the right edge: ${offscreen.join(', ')}`);
        assert(statusHeight <= MAX_STATUS_HEIGHT_PX, `${when}: status is ${statusHeight}px tall`);
      }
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
        methods: [...group.querySelectorAll('[data-method]')].map(el => el.dataset.method),
      })));
      assert(groups.map(g => g.label).join() === 'Technique,Format,Source,Text',
        `groups are ${groups.map(g => g.label).join(', ')}`);
      const [technique, format, source, text] = groups;
      assert(technique.methods.join() === 'quadrant,fold-in,line-shuffle,sentence-shuffle,word-scramble',
        `Technique holds ${technique.methods.join(', ')}`);
      assert(['widthSlider', 'wrapButton'].every(id => format.ids.includes(id)), `Format holds ${format.ids.join(', ')}`);
      assert(source.ids.includes('wikipediaButton'), `Source holds ${source.ids.join(', ')}`);
      const textButtons = text.ids.filter(id => id.endsWith('Button'));
      assert(textButtons.join() === TEXT_ACTION_BUTTONS.map(([id]) => id).join(), `Text holds ${textButtons.join(', ')}`);
    },
  },
  {
    name: 'no method is pressed on load; a click presses only the clicked one, and it looks pressed',
    run: async ({ page }) => {
      const pressed = () => page.$$eval('.btn-method[aria-pressed="true"]', els => els.map(el => el.dataset.method));
      const background = method => page.$eval(`[data-method="${method}"]`, el => getComputedStyle(el).backgroundColor);
      assert((await pressed()).length === 0, `pressed on load: ${await pressed()}`);
      const unpressed = await background('quadrant');
      for (const method of ['quadrant', 'word-scramble']) {
        await page.click(`[data-method="${method}"]`);
        await page.mouse.move(0, 0); // so :hover doesn't decide the color
        assert((await pressed()).join() === method, `after clicking ${method}: ${await pressed()}`);
        assert(await background(method) !== unpressed, `pressed ${method} looks the same as unpressed`);
      }
    },
  },
  {
    name: 'text actions are icon buttons named by title and aria-label',
    run: async ({ page }) => {
      for (const [id, name] of TEXT_ACTION_BUTTONS) {
        const button = await page.$eval(`#${id}`, el => ({
          title: el.title, label: el.getAttribute('aria-label'), text: el.textContent.trim(), svg: !!el.querySelector('svg'),
        }));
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
      assert(await page.getAttribute('#copyStatus', 'role') === 'status', '#copyStatus is not a role="status" live region');
      assert(await page.evaluate(() => navigator.clipboard.readText()) === text, 'clipboard differs from the text');
      assert(await page.inputValue('#input') === text, 'Copy changed the text');
      assert(await page.isDisabled('#undoButton'), 'Copy recorded history');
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
    name: 'Help opens a modal with five method sections; Esc and Close return focus to Help',
    run: async ({ page }) => {
      for (const closeWith of ['Escape', 'Close']) {
        await page.click('#helpToggle');
        const open = await page.$eval('#helpDialog', el => ({
          modal: el.matches(':modal'), sections: el.querySelectorAll('.method-help').length,
        }));
        assert(open.modal, 'help is not open as a modal');
        assert(open.sections === 5, `help has ${open.sections} method sections`);
        if (closeWith === 'Escape') {
          await page.keyboard.press('Escape');
        } else {
          await page.click('#helpDialog .help-close');
        }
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
    name: 'the UI integration page passes in a real browser',
    run: async ({ page, baseUrl }) => {
      await page.goto(`${baseUrl}/tests/regression/test-ui-integration.html`);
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
      const app = await openApp(browser, baseUrl, { width: test.width });
      try {
        await test.run({ ...app, baseUrl });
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
