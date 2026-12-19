# The test suites' runtime: Node and Playwright's Chromium, so the host needs only Docker.
# Build and run with ./tests/docker-tests.sh (the build context is tests/browser).
#
# The official image ships the browsers for exactly one Playwright version, so this tag
# must match the playwright pin in tests/browser/package.json.
# tests/regression/test-docker-image.js fails when they differ.
FROM mcr.microsoft.com/playwright:v1.66.0-noble

# node_modules lives in /cutups, and docker-tests.sh mounts the checkout at /cutups/repo.
# Node looks for packages in every parent directory, so `import 'playwright'` in
# /cutups/repo/tests/browser resolves here, and nothing is installed into the checkout.
# The manifests are removed after install: package.json says "type": "module", and as the
# nearest package.json above the checkout it would turn CommonJS files in the repo
# (compare-golden-masters.js) into ES modules.
WORKDIR /cutups
COPY package.json package-lock.json ./
RUN PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci --no-audit --no-fund \
    && rm package.json package-lock.json

WORKDIR /cutups/repo
CMD ["./tests/run-tests.sh"]
