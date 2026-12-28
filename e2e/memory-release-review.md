# Project Intelligence release review

Pin this candidate by commit before the Windows trial. Its first parent is release
`af0ea9bfdcc61891ecebfbedc93049a4b6c65a54` (#399 and #400 included). Its second parent is
`2cb2a3b37652b50e33d25c7ef11cd602fef5468c`. No open #398 changes were added.
The package manifest and lockfile match release. The memory services, components and Prisma
tree match the feature. Personal memory stays local. Agent use of existing entries requires
the existing scoped, revocable, single-request field selection.

During the checks the release advanced to `ab3d0299ed2a6fdbc783b80d3d13c3fdb2a205ff`.
The [additional eight commits](https://github.com/jamil2018/appraisejs-core/compare/af0ea9bfdcc61891ecebfbedc93049a4b6c65a54...ab3d0299ed2a6fdbc783b80d3d13c3fdb2a205ff)
touched 31 files outside the memory diff, including package versions, CLI, installation
and database compatibility code. This review pins the original two fetched heads.
Reconcile later release changes before landing. Recheck the resulting build, generated
Starter and affected behavior on any new cut.

## Controlled results

Chromium 149 drove the real app against disposable SQLite projects. Both the Chat transport and
Journey sender were scripted. The fixture also replaces the release WebSocket session entry point.
No real provider calls, Windows operations, test execution verdicts or cloud synchronization.
The [prior Windows outcomes](memory-corrections.md) remain separate.

| Case | Result and evidence |
| --- | --- |
| Discovery below four calls | PASS. [Transport assertions](../src/services/conversation/chatgpt-reply-provider.test.ts) verify the offered singleton terminal capture and one-tool requests. Mixed actions fail. The capacity scenario exercised names-only discovery in Chat. |
| Fourth discovery | PASS. The closing request uses `tool_choice: none` without capture instructions or definition. Prose completes without a capture marker. An attempted fifth call cannot capture. |
| Project lookup then invalid lookup | PASS. Original output and invalid status match their own call IDs. Finishing, retrying with a corrected query and attempting late capture retain the genuine result. No memory proposal. Invalid-first still fails. See also [continuation tests](../src/services/conversation/chatgpt-project-continuation.test.ts). |
| Grounded A and B | PASS. Four provisional A rows including one inference. Confirmed archive and filter assertions. B produced three proposals. Explicit replacement retired the blanket rule. |
| Grounded C and D | PASS. [C](evidence/project-memory/review/automatic-c.png) retained 3/3 and flagged possible conflict with B. The engineer kept B. [D](evidence/project-memory/review/automatic-d.png) retained 1/1 before any manual recovery. [Fresh Journey](evidence/project-memory/review/automatic-withheld.png) showed the new reset claim as provisional, withheld the old filter and preserved the unrelated established archive decision. [Source and predecessor IDs](evidence/project-memory/review/ledger.json). These counts measure acceptance of scripted arguments only. |
| Partial C and malformed D | PASS separately. Three grounded C proposals survived one invented sibling. D retained zero proposals, withheld the old rule and offered a [local recheck](evidence/project-memory/review/recovery.png). Only explicit confirmation established the replacement. Omitted and misclassified calls were also challenged. |
| Cross-surface and history | PASS. A stale grant failed after correction. Revoke and Forget blocked use. A provisional citation elicited clarification without checks. A separate project exercised replacement at the active cap, history paging and Forget. Direct and delegated Journey source approval passed separately in SQLite. |

## Reproduction

Use a disposable checkout with Node 24, the release lockfile, generated Prisma client and
Playwright Chromium. The browser config creates a new app and database. The exact synthetic
wording is in [the correction scenarios](memory-corrections.browser.ts). The grounded switch
exists only in the scripted double and browser spec.

```sh
npm ci
npx prisma generate
npx vitest run --maxWorkers=1 --testTimeout=90000 --hookTimeout=90000 src/services/project-memory src/components/project-memory src/services/conversation/chatgpt-{reply-provider,project-continuation}.test.ts -t '^(?!.*(credential-shaped|sensitive prompts)).*'
npx playwright test -c e2e/project-memory.playwright.config.ts 'memory-(corrections|normal|capacity)' -g 'capture recovery|catalog correction|ordinary Chat|at capacity'
APPRAISE_E2E_GROUNDED_CORRECTIONS=1 npx playwright test -c e2e/project-memory.playwright.config.ts memory-corrections -g 'automatic C and D capture'
NODE_OPTIONS=--max-old-space-size=6144 npm run build
```

41 distinct focused checks passed across the split runs. Two unrelated checks were excluded.
Production build, Prisma validation, 133-entry inventory, harness, docs, artifact, CI declaration,
coordinator reference and operation drift/projection checks passed. All 58 changed generated
Starter source files matched root byte for byte. This is a focused preflight, not full CI.

Initial attempts are excluded from passes. An early SQLite run preceded client generation.
The direct approval test exceeded its 30 s limit under load and passed unchanged alone with
the delegated case. Build type checking exhausted the default 2 GB heap and passed at 6 GB.
The cloud host rejected tsx CLI socket creation, so a temporary generator copy used
`node --import tsx` for the script and its children. It applied 133 migrations and seeded 127
built-ins. No generator edits were shipped. Two commit attempts exceeded the Fallow release check's ten-minute timeout. The root
scan finished on the second attempt. The two package scans were run separately to let
Fallow generate its normal Git history caches before retrying the unmodified hook.

Two browser setups timed out seeding step definitions and the system Chromium executable was
missing. The successful setup copied the freshly generated blank Starter database (zero projects),
kept migration and readiness checks, and used scratch Chromium 149.0.7827.0. A first grounded
attempt timed out waiting for A while Next compiled the conversation route. The subsequent
four recovery/consent/capacity cases passed on fresh projects with the fixture switched to
malformed mode in the disposable app. The separate grounded replay passed on a fresh database
after warming the routes. Application timeouts and review gates were unchanged.

## Remaining Windows gate

Use only the approved native trial on the exact review SHA, synthetic data and loopback.
26 of 40 requests were consumed earlier. Count all actual catalog, WebSocket and HTTP requests
and stop before exceeding the remaining 14. Reproduce A, confirm archive and filters, run B
and confirm its replacement. Send exact C and D in fresh Chats. Inspect actual automatic captures
before intervention, resolve C only if B still holds, then verify D is provisional and the stale
filter is ineligible in fresh Journey planning. Check retained history and unrelated confirmed
archive visibility. Record missing or rejected calls separately from fallback review. Stop on
an unresolved mismatch or insufficient budget. No live pass or landing is implied.
