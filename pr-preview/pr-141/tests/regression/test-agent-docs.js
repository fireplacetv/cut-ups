import { lstatSync, readFileSync } from 'node:fs';

// The project instructions live in AGENTS.md, which any coding agent can read. CLAUDE.md is a
// thin shim that Claude Code loads and that imports AGENTS.md (#122). These checks keep the
// shared file agent-neutral and the shim wired to it.

const ROOT = new URL('../../', import.meta.url);
const AGENTS_URL = new URL('AGENTS.md', ROOT);
const CLAUDE_URL = new URL('CLAUDE.md', ROOT);

// Files that must point readers to AGENTS.md rather than CLAUDE.md.
const FILES_NAMING_CLAUDE = [
  'README.md',
  'tests/TESTING.md',
  'src/cutup.js',
  'tests/regression/test-regression.js',
  'tests/regression/generate-golden-masters.js',
];

// Claude-specific headings and stale entries that must not appear in the shared file.
const FORBIDDEN_IN_AGENTS = [
  '# Claude Code Configuration',
  '## Claude Guidelines',
  '`docs/` directory',
  'to be standardized via constants file',
];

// Sections of the shared file that other agents rely on.
const REQUIRED_IN_AGENTS = [
  '## Testing',
  '## Key Invariants',
  '## Quadrant method',
  '## Agent Workflow',
  '## Files NOT to Touch Without Discussion',
  'export CHROMIUM_PATH=/opt/pw-browsers/chromium_headless_shell',
];

function readText(url) {
  try {
    return readFileSync(url, 'utf8');
  } catch (err) {
    throw new Error(`cannot read ${url.pathname}: ${err.message}`);
  }
}

// Lines outside fenced code blocks, so a directive inside one does not count.
function linesOutsideFences(text) {
  let inFence = false;
  return text.split('\n').filter(line => {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      return false;
    }
    return !inFence;
  });
}

function assertAgentsHasNoClaudeSpecifics() {
  const text = readText(AGENTS_URL);
  const found = FORBIDDEN_IN_AGENTS.filter(entry => text.includes(entry));
  if (found.length > 0) {
    throw new Error(`AGENTS.md still has: ${found.join(', ')}`);
  }
}

function assertAgentsKeepsSharedSections() {
  const text = readText(AGENTS_URL);
  const missing = REQUIRED_IN_AGENTS.filter(entry => !text.includes(entry));
  if (missing.length > 0) {
    throw new Error(`AGENTS.md is missing: ${missing.join(', ')}`);
  }
}

function assertClaudeIsRegularFile() {
  const stats = lstatSync(CLAUDE_URL);
  if (!stats.isFile()) {
    throw new Error('CLAUDE.md must be a regular file (not a symlink), so Claude Code loads it');
  }
}

function assertClaudeImportsAgents() {
  const lines = linesOutsideFences(readText(CLAUDE_URL));
  if (!lines.some(line => line.trim() === '@AGENTS.md')) {
    throw new Error('CLAUDE.md needs a bare "@AGENTS.md" line outside any code span or fenced block');
  }
}

function assertClaudeSaysEditAgents() {
  const text = readText(CLAUDE_URL);
  if (!/edit[^\n]*AGENTS\.md/i.test(text)) {
    throw new Error('CLAUDE.md must say that project instructions are edited in AGENTS.md');
  }
}

function assertNoFileNamesClaude() {
  const offenders = FILES_NAMING_CLAUDE.filter(path =>
    /CLAUDE\.md/.test(readText(new URL(path, ROOT)))
  );
  if (offenders.length > 0) {
    throw new Error(`these files still name CLAUDE.md (point them to AGENTS.md): ${offenders.join(', ')}`);
  }
}

const testCases = [
  {
    name: 'AGENTS.md has no Claude-specific headings or stale docs/ and constants entries',
    check: assertAgentsHasNoClaudeSpecifics,
  },
  {
    name: 'AGENTS.md keeps the shared sections and the CHROMIUM_PATH instructions',
    check: assertAgentsKeepsSharedSections,
  },
  {
    name: 'CLAUDE.md is a regular file, not a symlink',
    check: assertClaudeIsRegularFile,
  },
  {
    name: 'CLAUDE.md imports AGENTS.md with a bare @AGENTS.md line outside code',
    check: assertClaudeImportsAgents,
  },
  {
    name: 'CLAUDE.md says project instructions are edited in AGENTS.md',
    check: assertClaudeSaysEditAgents,
  },
  {
    name: 'README, TESTING.md, cutup.js and the regression files no longer name CLAUDE.md',
    check: assertNoFileNamesClaude,
  },
];

/**
 * Runs all testCases and logs pass/fail per case plus a summary.
 * @returns {boolean} True if every test case passed.
 */
function runAgentDocsTests() {
  console.log('\n=== AGENT DOCS TESTS ===\n');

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

const success = runAgentDocsTests();
process.exit(success ? 0 : 1);
