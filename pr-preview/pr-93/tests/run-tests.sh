#!/bin/bash

# Test runner for cut-ups project
# Run this script from the project root: ./tests/run-tests.sh

set -e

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
cd "$(dirname "$0")/regression"

# Generate golden masters (captures current behavior)
echo "📊 Generating golden masters..."
node generate-golden-masters.js
echo ""

# Run regression tests
echo "🧪 Running regression tests..."
node test-regression.js
echo ""

# Run Wikipedia parsing tests
echo "🧪 Running Wikipedia parsing tests..."
node test-wikipedia.js
echo ""

# Check the Docker image matches the Playwright pin
echo "🧪 Running Docker image tests..."
node test-docker-image.js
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
    exit 1
fi
node ../browser/test-browser.js
echo ""

echo "✅ Test suite complete!"
echo ""
echo "To check a refactor against a baseline:"
echo "  node tests/regression/compare-golden-masters.js tests/regression/golden-masters.json.baseline tests/regression/golden-masters.json"
