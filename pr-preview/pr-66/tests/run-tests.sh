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

# Run browser tests (the real page in headless Chromium)
echo "🌐 Running browser tests..."
if [ ! -d ../browser/node_modules/playwright ]; then
    echo "❌ Playwright is not installed. From the project root, run once:"
    echo "   npm ci --prefix tests/browser && tests/browser/node_modules/.bin/playwright install chromium-headless-shell"
    exit 1
fi
node ../browser/test-browser.js
echo ""

echo "✅ Test suite complete!"
echo ""
echo "To check a refactor against a baseline:"
echo "  node tests/regression/compare-golden-masters.js tests/regression/golden-masters.json.baseline tests/regression/golden-masters.json"
