import { readFileSync } from 'node:fs';

// The GitHub Pages deploys publish `git archive HEAD` as the site, so agent configuration
// and temporary agent worktrees must be kept out of the published files (#123).

const PAGES_URL = new URL('../../.github/workflows/pages.yml', import.meta.url);
const PR_PREVIEW_URL = new URL('../../.github/workflows/pr-preview.yml', import.meta.url);
const GITIGNORE_URL = new URL('../../.gitignore', import.meta.url);

const REMOVED_BY_BOTH_DEPLOYS = ['_site/.github', '_site/.claude', '_site/.gitignore', '_site/.agents'];

function readText(url) {
  try {
    return readFileSync(url, 'utf8');
  } catch (err) {
    throw new Error(`cannot read ${url.pathname}: ${err.message}`);
  }
}

// The one `rm -rf` line of a deploy workflow, split into its paths.
function removedPaths(workflowText, workflowName) {
  const lines = workflowText.split('\n').filter(line => line.trim().startsWith('rm -rf '));
  if (lines.length !== 1) {
    throw new Error(`${workflowName} must have exactly one "rm -rf" line, found ${lines.length}`);
  }
  return lines[0].trim().split(/\s+/).slice(2);
}

function assertRemovesAllExcluded(workflowUrl, workflowName) {
  const paths = removedPaths(readText(workflowUrl), workflowName);
  const missing = REMOVED_BY_BOTH_DEPLOYS.filter(path => !paths.includes(path));
  if (missing.length > 0) {
    throw new Error(`${workflowName} does not remove ${missing.join(', ')} (removes: ${paths.join(' ')})`);
  }
}

function gitignoreLines() {
  return readText(GITIGNORE_URL).split('\n').map(line => line.trim());
}

const testCases = [
  {
    name: 'pages.yml removes _site/.agents with the other agent and dev paths',
    check: () => assertRemovesAllExcluded(PAGES_URL, '.github/workflows/pages.yml'),
  },
  {
    name: 'pr-preview.yml removes _site/.agents with the other agent and dev paths',
    check: () => assertRemovesAllExcluded(PR_PREVIEW_URL, '.github/workflows/pr-preview.yml'),
  },
  {
    name: '.gitignore ignores .agents/worktrees/',
    check: () => {
      if (!gitignoreLines().includes('.agents/worktrees/')) {
        throw new Error('.gitignore has no ".agents/worktrees/" line');
      }
    },
  },
  {
    name: '.gitignore keeps ignoring .claude/worktrees/ and .claude/settings.local.json',
    check: () => {
      const lines = gitignoreLines();
      for (const entry of ['.claude/worktrees/', '.claude/settings.local.json']) {
        if (!lines.includes(entry)) throw new Error(`.gitignore lost the "${entry}" line`);
      }
    },
  },
];

/**
 * Runs all testCases and logs pass/fail per case plus a summary.
 * @returns {boolean} True if every test case passed.
 */
function runSiteExclusionTests() {
  console.log('\n=== SITE EXCLUSION TESTS ===\n');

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

const success = runSiteExclusionTests();
process.exit(success ? 0 : 1);
