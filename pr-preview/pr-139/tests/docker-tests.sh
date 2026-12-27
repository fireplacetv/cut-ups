#!/bin/bash

# Runs ./tests/run-tests.sh inside a container, so the host needs only Docker:
# no Node, no node_modules and no Playwright browser download on this machine.
# Run from anywhere: ./tests/docker-tests.sh [--quiet]  (--quiet is passed to run-tests.sh)
# Exits with the suites' exit code. The only files left in the checkout are the
# golden masters that run-tests.sh writes to tests/regression/ (gitignored).
#
# Without Docker (for example in a cloud sandbox), run instead:
#   npm run setup --prefix tests/browser && ./tests/run-tests.sh
# (set CHROMIUM_PATH first if the browser download is blocked; see tests/browser/launch-options.js)

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TESTS_DIR="$REPO_ROOT/tests"

if ! command -v docker &> /dev/null || ! docker info &> /dev/null; then
    echo "❌ Docker is not installed or its daemon is not running."
    echo "   Start Docker, or without it run from the project root:"
    echo "   npm run setup --prefix tests/browser && ./tests/run-tests.sh"
    exit 1
fi

sha256() {
    if command -v sha256sum &> /dev/null; then sha256sum; else shasum -a 256; fi
}

# The tag changes only when the Dockerfile or the pinned packages do, so later runs
# reuse the image and skip the build.
IMAGE_HASH="$(cat "$TESTS_DIR/Dockerfile" "$TESTS_DIR/browser/package.json" \
    "$TESTS_DIR/browser/package-lock.json" | sha256 | cut -c1-12)"
IMAGE="cutups-tests:$IMAGE_HASH"

if ! docker image inspect "$IMAGE" &> /dev/null; then
    echo "🐳 Building test image $IMAGE..."
    docker build --file "$TESTS_DIR/Dockerfile" --tag "$IMAGE" "$TESTS_DIR/browser"
    echo ""
fi

# --user: files written into the checkout (the golden masters) belong to you, not root.
# HOME=/tmp: that user has no home directory in the image.
# --shm-size: Docker's default 64MB /dev/shm is too small for Chromium.
exec docker run --rm --init \
    --user "$(id -u):$(id -g)" \
    --env HOME=/tmp \
    --shm-size=1g \
    --volume "$REPO_ROOT:/cutups/repo" \
    "$IMAGE" ./tests/run-tests.sh "$@"
