import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The project instructions live in AGENTS.md, which any coding agent can read. CLAUDE.md is a
// thin shim that Claude Code loads and that imports AGENTS.md (#122). These checks test what
// the files do for an agent: the import resolves, and the paths the instructions name exist.
// They do not pin headings or wording, so the shared text can change freely.

const ROOT = new URL('../../', import.meta.url);
const AGENTS = 'AGENTS.md';
const SHIM = 'CLAUDE.md';

// Repo paths named in backticks, such as `src/cutup.js` or `tests/regression/`.
const REPO_PATH = /`((?:src|tests|docs|\.github)\/[^`\s*<>]+)`/g;

function read(relativePath) {
  return readFileSync(new URL(relativePath, ROOT), 'utf8');
}

// Lines outside fenced code blocks (``` or ~~~), where a directive does nothing.
function proseLines(text) {
  let fence = null;
  return text.split('\n').filter(line => {
    const marker = line.match(/^\s{0,3}(```|~~~)/);
    if (marker) {
      if (fence === null) fence = marker[1];
      else if (fence === marker[1]) fence = null;
      return false;
    }
    return fence === null;
  });
}

// `git check-ignore` exits 0 when the path is ignored, 1 when it is not.
function isGitIgnored(path) {
  try {
    execFileSync('git', ['check-ignore', '-q', path], { cwd: fileURLToPath(ROOT) });
    return true;
  } catch (err) {
    if (err.status === 1) return false;
    throw err;
  }
}

function assertAgentsIsRegularFile() {
  if (!lstatSync(new URL(AGENTS, ROOT)).isFile()) {
    throw new Error('AGENTS.md must be a regular file');
  }
  if (read(AGENTS).trim() === '') throw new Error('AGENTS.md is empty');
}

// Headings name Claude-specific setup would leave other agents reading someone else's notes.
function assertAgentsHeadingsAreAgentNeutral() {
  const headings = read(AGENTS).split('\n').filter(line => /^#{1,6}\s.*\bClaude\b/.test(line));
  if (headings.length > 0) {
    throw new Error(`AGENTS.md has Claude-specific headings: ${headings.join(' | ')}`);
  }
}

// Every repo path the instructions name must exist, or be a generated file git ignores.
function assertAgentsPathsExist() {
  const missing = [];
  for (const match of read(AGENTS).matchAll(REPO_PATH)) {
    const path = match[1].replace(/\/$/, '');
    if (existsSync(new URL(path, ROOT))) continue;
    if (isGitIgnored(path)) continue;
    missing.push(path);
  }
  if (missing.length > 0) {
    throw new Error(`AGENTS.md names paths that do not exist: ${[...new Set(missing)].join(', ')}`);
  }
}

function assertShimIsRegularFile() {
  if (!lstatSync(new URL(SHIM, ROOT)).isFile()) {
    throw new Error('CLAUDE.md must be a regular file (not a symlink), so Claude Code loads it');
  }
}

// Claude Code reads the import only from a prose line, so the line must be exactly @AGENTS.md.
function assertShimImportsAgents() {
  const imports = proseLines(read(SHIM)).filter(line => line.trimEnd() === '@AGENTS.md');
  if (imports.length === 0) {
    throw new Error('CLAUDE.md needs a bare "@AGENTS.md" line outside any code block');
  }
}

const testCases = [
  { name: 'AGENTS.md is a non-empty regular file', check: assertAgentsIsRegularFile },
  { name: 'AGENTS.md headings name no Claude-specific setup', check: assertAgentsHeadingsAreAgentNeutral },
  { name: 'repo paths named in AGENTS.md exist', check: assertAgentsPathsExist },
  { name: 'CLAUDE.md is a regular file, not a symlink', check: assertShimIsRegularFile },
  { name: 'CLAUDE.md imports AGENTS.md on a prose line', check: assertShimImportsAgents },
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
