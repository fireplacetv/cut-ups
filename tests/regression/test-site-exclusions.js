import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The GitHub Pages deploys publish `git archive HEAD` as the site, so agent configuration
// and temporary agent worktrees must not reach the published files (#123). These checks run the
// deploy workflows' own cleanup command on a fake site and ask git about the ignore rules, so
// they test what is published and ignored, not how the YAML is worded.

const REPO = new URL('../../', import.meta.url);
const WORKFLOWS = ['.github/workflows/pages.yml', '.github/workflows/pr-preview.yml'];

// Agent and dev paths that must never reach the published site, and a file that must.
const EXCLUDED = ['.github', '.claude', '.gitignore', '.agents'];
const PUBLISHED = 'index.html';

// The deploy workflow's cleanup command: the one `rm -rf` line, run from the directory that
// holds _site/.
function cleanupCommand(workflowPath) {
  const text = readFileSync(new URL(workflowPath, REPO), 'utf8');
  const commands = text.split('\n').map(line => line.trim()).filter(line => line.startsWith('rm -rf '));
  if (commands.length !== 1) {
    throw new Error(`${workflowPath} must have exactly one "rm -rf" command, found ${commands.length}`);
  }
  return commands[0];
}

// Build a _site holding every excluded path and the published file, run the workflow's cleanup
// command in its parent, and report what is left in _site.
function siteAfterCleanup(workflowPath) {
  const work = mkdtempSync(join(tmpdir(), 'site-exclusions-'));
  try {
    const site = join(work, '_site');
    for (const path of [...EXCLUDED, PUBLISHED]) {
      mkdirSync(join(site, path), { recursive: true });
      writeFileSync(join(site, path, 'file'), 'x');
    }
    execFileSync('sh', ['-c', cleanupCommand(workflowPath)], { cwd: work });
    return {
      leftover: EXCLUDED.filter(path => existsSync(join(site, path))),
      publishedKept: existsSync(join(site, PUBLISHED)),
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// `git check-ignore` exits 0 when the path is ignored and 1 when it is not.
function isIgnored(path) {
  try {
    execFileSync('git', ['check-ignore', '-q', path], { cwd: fileURLToPath(REPO) });
    return true;
  } catch (err) {
    if (err.status === 1) return false;
    throw err;
  }
}

function expectIgnored(path) {
  if (!isIgnored(path)) throw new Error(`git does not ignore ${path}`);
}

function expectNotIgnored(path) {
  if (isIgnored(path)) throw new Error(`git ignores ${path}, but it is shared project config`);
}

const testCases = [
  ...WORKFLOWS.map(workflow => ({
    name: `${workflow} leaves agent and dev paths out of the published site`,
    check: () => {
      const { leftover, publishedKept } = siteAfterCleanup(workflow);
      if (!publishedKept) throw new Error(`${workflow} removes the published file ${PUBLISHED}`);
      if (leftover.length > 0) throw new Error(`${workflow} leaves ${leftover.join(', ')} in the site`);
    },
  })),
  {
    name: 'git ignores agent worktrees',
    check: () => {
      expectIgnored('.agents/worktrees/agent-1/index.html');
      expectIgnored('.claude/worktrees/agent-1/index.html');
    },
  },
  {
    name: 'git ignores local Claude settings',
    check: () => expectIgnored('.claude/settings.local.json'),
  },
  {
    name: 'git does not ignore shared agent config',
    check: () => {
      expectNotIgnored('.agents/skills/example/SKILL.md');
      expectNotIgnored('.claude/agents/reviewer.md');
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
