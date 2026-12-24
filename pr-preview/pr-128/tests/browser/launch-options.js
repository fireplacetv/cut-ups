// Where Playwright's browser download is blocked (some cloud sandboxes), the browser
// suite can use a Chromium that is already installed: set CHROMIUM_PATH to its binary.
// `npm run setup` skips the download when CHROMIUM_PATH is set.
export function launchOptions(env = process.env) {
  return env.CHROMIUM_PATH ? { executablePath: env.CHROMIUM_PATH } : {};
}
