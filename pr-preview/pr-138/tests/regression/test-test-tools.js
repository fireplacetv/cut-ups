import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launchOptions } from '../browser/launch-options.js';

// The tools that run the suites, not the app: tests/quiet.sh, which agents use to keep
// passing-test lines out of their context, and the browser launch options, which let the
// browser suite use an already-installed Chromium where Playwright's download is blocked.

const QUIET_SH = fileURLToPath(new URL('../quiet.sh', import.meta.url));

// A stand-in suite: prints what the real suites print, then exits with `code`.
function fakeSuite(code) {
  return [
    "console.log('=== FAKE TESTS ===\\n');",
    "console.log('✓ PASS: first');",
    "console.log('✗ FAIL: second');",
    "console.log('  Error: expected 1, got 2\\n');",
    "console.log('✓ PASS: third');",
    "console.log('\\n=== SUMMARY ===\\nPassed: 2\\nFailed: 1\\nTotal: 3');",
    "console.error('a warning on stderr');",
    `process.exit(${code});`,
  ].join('\n');
}

function runQuiet(code) {
  return spawnSync('bash', [QUIET_SH, process.execPath, '-e', fakeSuite(code)], { encoding: 'utf8' });
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const testCases = [
  {
    name: 'quiet.sh drops passing-test lines and keeps failures, the summary and stderr',
    check: () => {
      const { stdout } = runQuiet(1);
      assert(!stdout.includes('✓ PASS'), `a passing line was printed:\n${stdout}`);
      for (const kept of ['✗ FAIL: second', 'Error: expected 1, got 2', '=== SUMMARY ===', 'Failed: 1', 'a warning on stderr']) {
        assert(stdout.includes(kept), `"${kept}" is missing:\n${stdout}`);
      }
    },
  },
  {
    name: 'quiet.sh exits with the exit code of the command it runs',
    check: () => {
      assert(runQuiet(1).status === 1, `failing command: got exit ${runQuiet(1).status}`);
      assert(runQuiet(0).status === 0, `passing command: got exit ${runQuiet(0).status}`);
    },
  },
  {
    name: 'quiet.sh squeezes runs of blank lines to one',
    check: () => {
      const { stdout } = runQuiet(0);
      assert(!stdout.includes('\n\n\n'), `two blank lines in a row:\n${JSON.stringify(stdout)}`);
    },
  },
  {
    name: 'the browser suite launches Playwright\'s own Chromium when CHROMIUM_PATH is unset or empty',
    check: () => {
      assert(JSON.stringify(launchOptions({})) === '{}', `unset: ${JSON.stringify(launchOptions({}))}`);
      assert(JSON.stringify(launchOptions({ CHROMIUM_PATH: '' })) === '{}', 'empty: expected {}');
    },
  },
  {
    name: 'the browser suite launches the Chromium at CHROMIUM_PATH when it is set',
    check: () => {
      const path = '/opt/pw-browsers/chromium_headless_shell';
      const options = launchOptions({ CHROMIUM_PATH: path });
      assert(options.executablePath === path, `got ${JSON.stringify(options)}`);
    },
  },
];

/**
 * Runs all testCases and logs pass/fail per case plus a summary.
 * @returns {boolean} True if every test case passed.
 */
function runTestToolsTests() {
  console.log('\n=== TEST TOOLS TESTS ===\n');

  let passed = 0;
  let failed = 0;

  testCases.forEach(test => {
    try {
      test.check();
      console.log(`✓ PASS: ${test.name}`);
      passed++;
    } catch (err) {
      console.log(`✗ FAIL: ${test.name}`);
      console.log(`  Error: ${err.message}\n`);
      failed++;
    }
  });

  console.log(`\n=== SUMMARY ===`);
  console.log(`Passed: ${passed}`);
  console.log(`Failed: ${failed}`);
  console.log(`Total: ${passed + failed}`);

  return failed === 0;
}

export { runTestToolsTests };

if (import.meta.url === `file://${process.argv[1]}`) {
  process.exit(runTestToolsTests() ? 0 : 1);
}
