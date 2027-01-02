#!/bin/bash

# Test runner for cut-ups project
# Run this script from the project root: ./tests/run-tests.sh [--quiet]
#
# --quiet (or TESTS_QUIET=1) prints only failures, errors and each suite's summary,
# through tests/quiet.sh, and hides the golden-master generator's output unless it fails.
# Agents use it: a full run is ~63KB of output, nearly all of it passing-test lines.

set -e

TESTS_DIR="$(cd "$(dirname "$0")" && pwd)"
QUIET="${TESTS_QUIET:-0}"
if [ "${1:-}" = "--quiet" ]; then
    QUIET=1
fi

run_suite() {
    if [ "$QUIET" = 1 ]; then
        "$TESTS_DIR/quiet.sh" "$@"
    else
        "$@"
    fi
}

echo "================================"
echo "Cut-Up Text Generator Test Suite"
echo "================================"
echo ""

# Check if Node.js is available
if ! command -v node &> /dev/null; then
    echo "❌ Node.js is required but not installed"
    exit 1
fi

# Navigate to regression tests directory
cd "$TESTS_DIR/regression"

# Generate golden masters (captures current behavior)
echo "📊 Generating golden masters..."
if [ "$QUIET" = 1 ]; then
    # Its "⚠ ... word count" lines are expected for the empty input on every run.
    if ! generator_output="$(node generate-golden-masters.js 2>&1)"; then
        echo "$generator_output"
        exit 1
    fi
    echo "(written; output hidden by --quiet)"
else
    node generate-golden-masters.js
fi
echo ""

# Run regression tests
echo "🧪 Running regression tests..."
run_suite node test-regression.js
echo ""

# Run Wikipedia parsing tests
echo "🧪 Running Wikipedia parsing tests..."
run_suite node test-wikipedia.js
echo ""

# Run Random Wikisource tests (#119)
echo "🧪 Running Wikisource tests..."
run_suite node test-wikisource.js
echo ""

# Run Random Federal Register tests (#120)
echo "🧪 Running Federal Register tests..."
run_suite node test-federal-register.js
echo ""

# Check the Docker image matches the Playwright pin
echo "🧪 Running Docker image tests..."
run_suite node test-docker-image.js
echo ""

# Check the tools that run the suites (quiet.sh, the browser launch options)
echo "🧪 Running test tools tests..."
run_suite node test-test-tools.js
echo ""

# Check the shared agent instructions (AGENTS.md) and the CLAUDE.md shim (#122)
echo "🧪 Running agent docs tests..."
run_suite node test-agent-docs.js
echo ""

# Check the GitHub Pages deploys keep agent files out of the site (#123)
echo "🧪 Running site exclusion tests..."
run_suite node test-site-exclusions.js
echo ""

# Run browser tests (the real page in headless Chromium)
echo "🌐 Running browser tests..."
# Resolve it as test-browser.js's ESM import will: tests/docker-tests.sh installs it in a
# parent of the checkout. (require.resolve would also follow NODE_PATH, which import ignores.)
if ! (cd ../browser && node --input-type=module -e "import.meta.resolve('playwright')" &> /dev/null); then
    echo "❌ Playwright is not installed. From the project root, run the suites in Docker:"
    echo "   ./tests/docker-tests.sh"
    echo "   or, without Docker, install it once and rerun this script:"
    echo "   npm run setup --prefix tests/browser"
    echo "   (if the browser download is blocked, set CHROMIUM_PATH to an installed Chromium first)"
    exit 1
fi
run_suite node ../browser/test-browser.js
echo ""

echo "✅ Test suite complete!"
if [ "$QUIET" != 1 ]; then
    echo ""
    echo "To check a refactor against a baseline:"
    echo "  node tests/regression/compare-golden-masters.js tests/regression/golden-masters.json.baseline tests/regression/golden-masters.json"
fi
