# Release QA for trace viewers and interrupted lookups, 27 December 2026

The two-case run on ea473885 opened the right traces, but each button became idle while the viewer remained open. The launch and polling paths used different process registries. Independent review then caught a second gap. Reloading the run page discarded the set of active viewers. On the production build of 7a696dcd, two case-owned viewers survived reload, closed independently and left both controls idle. A missing trace opened no viewer.

For an interrupted lookup, compare dispatch count and persisted attempt IDs across reload, acknowledgment and a confirmed follow-up. A simulated first text frame followed by EOF left one unknown attempt. The next request completed separately in the original conversation. This establishes local recovery behavior only.

A delegated export check included selection rejection cases inside a nominal path. The runner exceeded its positive-only assignment on a disposable database. The result was excluded from qualification. Inspect the whole selected test body and shared setup before assigning a limited slice. An independent reviewer also distinguished opening the archive search dialog from entering a query. The retained records allowed follow-up searches without repeating the Journey.

Separate package manager workspaces need independent dependencies. An automatic install followed a link into a disposable build, changing its Playwright version. Restoring the pinned dependencies and using private package copies isolated the subsequent checks. Treat a quota, missing runtime or test timeout as a distinct outcome from a product failure.

These observations are advisory. No routing, model, permission or approval setting changed. Requests for independent review are recorded locally. Effective role and sandbox isolation were not independently verified.
