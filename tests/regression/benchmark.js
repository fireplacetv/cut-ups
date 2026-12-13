// Times each cut-up method and smartWrap() on a large input, so a performance
// regression or improvement can be shown. Run by hand:
//
//   node tests/regression/benchmark.js [--min-chars N]
//
// Not part of run-tests.sh or CI: timings vary by machine. Record the table
// with the machine and Node version when quoting it. (Issue #46 also listed
// cleanWhitespace(); #61 merged it into smartWrap(), so smartWrap() covers both.)
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { cutUp, smartWrap } from '../../src/cutup.js';
import { DEFAULT_INPUT_TEXT, METHODS } from '../../src/constants.js';

const BENCHMARK_MIN_CHARS = 1000000;
const BENCHMARK_WIDTH = 80;
const BENCHMARK_RUNS = 3;

const BENCHMARK_TARGETS = [
  ...METHODS.map(method => ({
    name: `cutUp ${method}`,
    run: text => cutUp(text, method, { lineWidth: BENCHMARK_WIDTH }),
  })),
  { name: 'smartWrap', run: text => smartWrap(text, BENCHMARK_WIDTH) },
];

/**
 * Repeats DEFAULT_INPUT_TEXT as separate paragraphs until the result is at
 * least minChars long. Built in memory so the benchmark needs no network or
 * fixture file.
 * @param {number} [minChars]
 * @returns {string}
 */
function buildBenchmarkInput(minChars = BENCHMARK_MIN_CHARS) {
  const separator = '\n\n';
  const copies = Math.max(1, Math.ceil((minChars + separator.length) / (DEFAULT_INPUT_TEXT.length + separator.length)));
  return Array(copies).fill(DEFAULT_INPUT_TEXT).join(separator);
}

/**
 * @param {number[]} values - Not modified.
 * @returns {number} The middle value, or the mean of the two middle values.
 */
function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * @returns {number} Median wall-clock milliseconds of `runs` calls to target.run(input).
 */
function timeTarget(target, input, runs = BENCHMARK_RUNS) {
  const timings = [];
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    target.run(input);
    timings.push(performance.now() - start);
  }
  return median(timings);
}

function runBenchmark(minChars = BENCHMARK_MIN_CHARS) {
  const input = buildBenchmarkInput(minChars);
  console.log(
    `Input: ${input.length.toLocaleString('en-US')} characters (DEFAULT_INPUT_TEXT repeated), ` +
      `width ${BENCHMARK_WIDTH}, median of ${BENCHMARK_RUNS} runs, Node ${process.version}\n`
  );

  const rows = BENCHMARK_TARGETS.map(target => [target.name, timeTarget(target, input).toFixed(1)]);
  const nameWidth = Math.max('Function'.length, ...rows.map(([name]) => name.length));
  const msWidth = Math.max('Median ms'.length, ...rows.map(([, ms]) => ms.length));
  console.log(`| ${'Function'.padEnd(nameWidth)} | ${'Median ms'.padStart(msWidth)} |`);
  console.log(`| ${'-'.repeat(nameWidth)} | ${'-'.repeat(msWidth - 1)}: |`);
  rows.forEach(([name, ms]) => console.log(`| ${name.padEnd(nameWidth)} | ${ms.padStart(msWidth)} |`));
}

export { BENCHMARK_MIN_CHARS, BENCHMARK_WIDTH, BENCHMARK_RUNS, BENCHMARK_TARGETS, buildBenchmarkInput, median, timeTarget };

// Only run when executed directly, so the regression suite can import the
// pieces above without paying for a full timed run.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const flagIndex = process.argv.indexOf('--min-chars');
  const minChars = flagIndex === -1 ? BENCHMARK_MIN_CHARS : Number(process.argv[flagIndex + 1]);
  if (!Number.isFinite(minChars) || minChars < 1) {
    console.error('--min-chars needs a positive number');
    process.exit(1);
  }
  runBenchmark(minChars);
}
