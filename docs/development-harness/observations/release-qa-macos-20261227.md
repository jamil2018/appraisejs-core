# Appraise 1.0 macOS QA follow-up

Release remains on hold. The review started from `88da6a92dbbd8ebd729402927e484e1eddfa4d0f`.
The release reference was `3ff7da57a95ce3c57b308f0f8722101fd4d5ce22`. The two functional repairs
are in `079b4906ea2d400d4d8e152b2db39742e92fd515`, tree `45375296bce66e6ea2b605e6cc0f27f7780ef826`.
This follow-up covers local disposable projects. The separate sign-in check gives no live inference clearance.

## What changed

- **Project export on macOS** — An aliased test path prevented preview. A canonical path exposed a separate
  failure at confirmation. Darwin could not traverse the open directory through the previous descriptor path.
  The helper uses the open folder and checks its identity against its private working directory. The direct
  export on the earlier review returned Unverified. The corrected four-page shop setup wrote 9,640 preview
  bytes and recorded Added. The native checkout pilot also passed replacement, stale preview, Unchanged,
  and report reload on the isolated development server. These runs used tree `7871f65a`.
- **Test Runs and Reports** — When a poll refreshed a queued row, the table repeatedly reset its page.
  An isolated renderer reached roughly one CPU core while the server still served requests. An already-cancelled
  row remained responsive. Tables with server search now use the table library's manual filtering mode.
  The focused page-two test failed before and passed afterward. On the production build of `c59d09ed`,
  Actions opened after several polls. Cancel succeeded, reload preserved Cancelled, and SQLite showed zero
  attempts. The final tree retains this table and includes the matching Starter source.

## Verification and limits

- Node 22 production build of the final product tree passed. The controlled Journey fixture stopped at
  permission review. After switching to a separate production server, the browser wrote a second file slot.
  All 10,016 bytes matched preview. After reload, recording no changes returned a new receipt with the same
  file hash. No test run was created. Seven focused tests passed. Two export tests passed in the locally
  packed Starter base. The Starter build and its 110 tests passed during integration.
- Native Chromium capture returned one match and retained a saved button after reload. The picker refused
  both two and zero live matches. A unique heading then saved once and survived reload.
- The supported Playwright Firefox 1532 launch failed before navigation on this Mac, including with a new
  official browser cache. Active and repeated cancellation remain unverified. No personal profile changes.
- The selective rerun remains in triage. Its saved candidate belongs to the earlier execution cycle.
  Separate recovery and closure fixtures passed. Two local Git clones converged on acceptance and rejection
  cleanup recovered, with the complete browser decision route still pending.
- Windows and separate safety qualification are pending. No release merge or deployment is implied.

## Harness observations

Read the effective Playwright webServer command after config inheritance. A successful production build
followed by a development-server test only establishes those two separate results. Keep the supported
checkout receipt pilot settings and the disposable project ID together. For folder operations, first
canonicalize the test project's actual path. Compare the written file, visible status and recorded receipt.
Record these in the fixture setup notes to reduce repeated builds. No change to routing or validation policy.
