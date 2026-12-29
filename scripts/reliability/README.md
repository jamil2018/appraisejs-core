# Local reliability soak

See [the pinned release results](RESULTS.md) for timings and retained evidence.

This is an opt-in Linux benchmark for an isolated checkout. Run it from the repository root with Node 24, cgroup v2, GNU du and the repository's Playwright system dependencies. Use a dedicated runner with at least 4 CPUs and 16 GiB RAM for a comparable result. Keep the two commands sequential and leave the machine otherwise idle.

```sh
npm ci --legacy-peer-deps --no-audit --no-fund
npm --prefix packages/appraisejs ci --ignore-scripts --no-audit --no-fund
node_modules/.bin/prisma generate
node_modules/.bin/playwright install chromium --only-shell
export NEXT_TELEMETRY_DISABLED=1
mkdir -p .appraisejs
export DATABASE_URL="file:$(pwd)/$(mktemp -d .appraisejs/soak-build-XXXXXX)/build.db"
node e2e/apply-migrations.mjs
npm run build
node --import tsx scripts/reliability/production.mjs
node scripts/reliability/journeys.mjs
```

Install Chromium into Playwright's default Linux cache for the managed runtime. The exported Playwright program also requires Chromium's built-in sandbox to work. Confirm before replaying on a restricted host with `node --input-type=module -e "import { chromium } from 'playwright'; await (await chromium.launch({ chromiumSandbox: true })).close()"`. Use an authorized host that supports that launcher. No account, provider configuration or external test target is needed. Each command prints a new ignored directory under `.appraisejs`. Keep these directories for the SQLite data, JSONL observations, summary and production capsules. The existing scripted Journey fixture removes its disposable app on shutdown. The replay retains the database and evidence receipt identifiers. Never point these scripts at an existing database or run them against an existing server.

## Design

- **Production.** Use `next start` on loopback with a freshly migrated SQLite file. The fixed catalog ranges from a compact two-module starter project to a multi-area regression library. Small has 2 modules × 2 suites × 4 cases. Medium has 10 × 5 × 4. Large has 32 × 10 × 4. Every case has a navigation step and a text assertion. Each module has a heading locator. Keeping four cases in each selected suite controls execution work as total catalog size grows. Only the Browsing suite executes.
- **Browser path.** One Chromium context per project loads five scoped pages, submits “Run the browsing suite” in chat, waits for the visible verdict and opens and reloads the corresponding report. Verify each selected ID, result, target visit, step and report. Compare five loops per size before a restart and five in reverse size order after it. Two concurrent readers also revisit small and large projects and their reports. This is read concurrency with one independent run at a time. Add `--pilot` to the production command for one cycle per size plus recovery.
- **Recovery.** Pause a synthetic Journey, close the context, stop the owned production process, start another against the same database, resume from a new context and assert the state identity, version transitions and event sequence. Reopen an earlier report in each project. This covers orderly restart with saved state.
- **Scripted Journey.** Replay only the existing scoped checkout retry test three times, each with a new database and development app containing its provider double. A local in-memory demo first displays an ordinary mismatching order number. The approved retry sees the corrected text. The test verifies both cycles, report history, reload and exported check. Its elapsed time includes cold dev compilation, fixture startup and teardown. It cannot estimate model latency. Add `--pilot` to the Journeys command for one replay.

## Measurements

Use `node scripts/reliability/check.mjs PRODUCTION/events.jsonl JOURNEYS/events.jsonl` to verify the full sample counts and recompute timings. Replace the two directory names with the paths printed by each command. For the retained sample use the command in the results document.

- Times are milliseconds from a monotonic client clock. Navigation runs from before a full document request to the visible title and, for catalogs, a visible project row. Report reads check for four project-specific rows. Chat runs measure Enter to the visible verdict, including preflight, local execution and UI refresh. The attempt timestamps independently measure creation to start and start to completion. Neither interval isolates a scheduler.
- A first sweep uses a fresh browser context per project. Only the initial startup and recovery use a new production server. The readiness probe requests the favicon. OS caches are uncontrolled. Warm loops reuse the context. The aggregated report uses nearest-rank p50, p95 and maximum. With fewer than 20 samples p95 equals the maximum.
- Request timelines count API requests and POSTs during each chat run. The completed cockpit stays open for 3.6 seconds every fifth run per project. Compare progress request offsets with the time the completed count became visible. An aborted navigation request is excluded from errors. Page exceptions, HTTP errors and other failed requests fail the production check.
- Resource rows report cumulative cgroup CPU milliseconds since experiment start, anonymous cgroup memory, filesystem free space, and production Next process RSS in MiB. The cgroup includes the harness, browser and other activity. Samples are nominally every second during production browser work or two seconds during a scripted replay, plus milestones. Disk checkpoints count apparent bytes under the fresh experiment directory without following symlinks. These include logs and measurements. Production also records the SQLite file separately. Journey disk counts exclude the disposable server directory and intermediate compiler output.
- Stop at the next observation on less than 4 GiB free disk, anonymous memory over 8 GiB or 75% of a smaller applicable cgroup limit, or 20 minutes per command. The experiment directory is capped at 1 GiB at checkpoints. The commands run one worker, using at most two independent reading contexts in the concurrent phase. A failed command keeps previous observations. Check the exit status and summary before interpreting incomplete data.
