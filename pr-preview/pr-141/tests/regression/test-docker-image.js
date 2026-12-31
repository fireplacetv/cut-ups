import { readFileSync } from 'node:fs';

// tests/docker-tests.sh runs the suites in the official Playwright image. That image
// ships the browsers for exactly one Playwright version, so its tag must match the
// `playwright` pin the browser tests install, or Playwright can't find its browser.

const DOCKERFILE_URL = new URL('../Dockerfile', import.meta.url);
const PACKAGE_JSON_URL = new URL('../browser/package.json', import.meta.url);
const OFFICIAL_IMAGE_FROM = /^FROM\s+mcr\.microsoft\.com\/playwright:v(\d+\.\d+\.\d+)-[\w.-]+\s*$/m;
const EXACT_VERSION = /^\d+\.\d+\.\d+$/;

function readDockerfile() {
  try {
    return readFileSync(DOCKERFILE_URL, 'utf8');
  } catch (err) {
    throw new Error(`cannot read tests/Dockerfile: ${err.message}`);
  }
}

function imageVersion() {
  const match = readDockerfile().match(OFFICIAL_IMAGE_FROM);
  if (!match) {
    throw new Error('tests/Dockerfile has no FROM mcr.microsoft.com/playwright:v<version>-<distro> line');
  }
  return match[1];
}

function pinnedPlaywrightVersion() {
  const pin = JSON.parse(readFileSync(PACKAGE_JSON_URL, 'utf8')).devDependencies?.playwright;
  if (!EXACT_VERSION.test(pin ?? '')) {
    throw new Error(`tests/browser/package.json must pin playwright to an exact version, got ${JSON.stringify(pin)}`);
  }
  return pin;
}

const testCases = [
  {
    name: 'tests/Dockerfile is based on the official Playwright image',
    check: () => imageVersion(),
  },
  {
    name: 'the Playwright image version matches the playwright pin in tests/browser/package.json',
    check: () => {
      const image = imageVersion();
      const pin = pinnedPlaywrightVersion();
      if (image !== pin) {
        throw new Error(`tests/Dockerfile uses playwright:v${image} but tests/browser/package.json pins ${pin}`);
      }
    },
  },
];

/**
 * Runs all testCases and logs pass/fail per case plus a summary.
 * @returns {boolean} True if every test case passed.
 */
function runDockerImageTests() {
  console.log('\n=== DOCKER IMAGE TESTS ===\n');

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

export { runDockerImageTests };

if (import.meta.url === `file://${process.argv[1]}`) {
  process.exit(runDockerImageTests() ? 0 : 1);
}
