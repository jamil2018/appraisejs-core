# Native artifact identity spike (not application integration)

Pinned core base: `2bdc144c3356db724c30f6df57dd60041e3145df`. See [ADR-0007](../../../../docs/decisions/0007-engine-native-test-artifacts.md).

Each reviewed source directory is a normal engine-specific package: direct Playwright Test and Selenium WebDriver inside Node's built-in test runner. The proof copies identical source, config and lockfile into two disposable directories (representing managed and export), installs each package from its lockfile, checks native runner discovery, and compares every executable file digest before and after. No code compiler or Cucumber is involved in this copy.

Run `npm run verify` in this folder for the discovery/copy check. With an installed compatible Chromium and ChromeDriver, `CHROME_BIN=/absolute/path/to/chromium CHROMEDRIVER_PATH=/absolute/path/to/chromedriver npm run verify -- --run` also runs each exact copy against two owned loopback fixtures: expected Free shipping versus observed $10. The same test must pass and fail respectively. This is intentionally not a substitute for Appraise's managed admission/evidence, or a product export receipt. No browser/driver download is initiated by the proof.

Observed 2027-01-01: discovery and byte equality passed independently for both packages. Playwright listed the test; Selenium loaded its file with browser execution disabled. The actual browser pass/fail checks could not yet run in this environment: the system chromium wrapper points to a missing binary, no ChromeDriver was installed, and the official Playwright Chromium download returned HTTP 403. No substitution of discovery for execution. The native engine tasks independently qualify their respective runners.

- Playwright artifact digest: `b45654c7f3e20e291e2c875ba616e6ea01deaa33ba62e3d2e4fae308fed5747c`.
- Selenium artifact digest: `c55124e02f26799acca2c7eeb4ced9dbf8313c2a7a4283d5b98e3e0c4a8b98d7`.
