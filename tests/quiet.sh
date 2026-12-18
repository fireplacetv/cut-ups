#!/bin/bash
# Runs a test command and prints its output without the "✓ PASS:" lines, which are
# nearly all of a passing run. Failures, errors, stderr and each summary still print.
# Exits with the command's exit code.
#
# Agents use it so a test run costs a few hundred tokens of context, not ~16k:
#   ./tests/quiet.sh node tests/regression/test-regression.js
# ./tests/run-tests.sh --quiet runs every suite this way.
set -o pipefail
# sed and cat -s (squeeze blank lines) always exit 0, so pipefail returns the command's code.
"$@" 2>&1 | sed '/^✓ PASS: /d' | cat -s
