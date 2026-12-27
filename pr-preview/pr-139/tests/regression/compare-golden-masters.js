/**
 * Compares two golden-master files for the regression gate.
 *
 * Shuffle methods are random, so exact strings differ between runs even on
 * unchanged code. For those we compare only the stable structure: the input
 * keys, the input text, and the word count of each run. The deterministic
 * method (fold-in) is compared exactly.
 *
 * Usage (from the repo root):
 *   node tests/regression/compare-golden-masters.js <baseline.json> <current.json>
 *
 * Exits 0 when the stable fields match, 1 otherwise.
 */

const fs = require('fs');

const SHUFFLE_METHODS = new Set(['quadrant', 'line-shuffle', 'sentence-shuffle', 'word-scramble']);

function load(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function compare(baseline, current) {
  const problems = [];
  const baseKeys = Object.keys(baseline).sort();
  const curKeys = Object.keys(current).sort();

  if (JSON.stringify(baseKeys) !== JSON.stringify(curKeys)) {
    problems.push(`input keys differ: baseline=${baseKeys.length}, current=${curKeys.length}`);
  }

  for (const key of baseKeys) {
    const b = baseline[key];
    const c = current[key];
    if (!c) continue;

    if (b.input !== c.input) {
      problems.push(`[${key}] input text changed`);
    }

    for (const method of Object.keys(b.outputs)) {
      const bo = b.outputs[method];
      const co = c.outputs[method];
      if (!co) {
        problems.push(`[${key}] method missing: ${method}`);
        continue;
      }
      if (bo.wordCount !== co.wordCount) {
        problems.push(`[${key}] ${method}: input word count ${bo.wordCount} -> ${co.wordCount}`);
      }
      if (SHUFFLE_METHODS.has(method)) {
        // Random output: word counts per run must match, exact text is not compared.
        const bw = JSON.stringify(bo.outputWordCounts);
        const cw = JSON.stringify(co.outputWordCounts);
        if (bw !== cw) {
          problems.push(`[${key}] ${method}: output word counts ${bw} -> ${cw}`);
        }
      } else if (JSON.stringify(bo.runs) !== JSON.stringify(co.runs)) {
        problems.push(`[${key}] ${method}: deterministic output changed`);
      }
    }
  }
  return problems;
}

function main() {
  const [baselinePath, currentPath] = process.argv.slice(2);
  if (!baselinePath || !currentPath) {
    console.error('Usage: node compare-golden-masters.js <baseline.json> <current.json>');
    process.exit(2);
  }
  const problems = compare(load(baselinePath), load(currentPath));
  if (problems.length === 0) {
    console.log('✓ Golden masters match on all stable fields');
    process.exit(0);
  }
  console.log(`✗ ${problems.length} difference(s):`);
  problems.forEach(p => console.log('  - ' + p));
  process.exit(1);
}

if (require.main === module) main();

module.exports = { compare, SHUFFLE_METHODS };
