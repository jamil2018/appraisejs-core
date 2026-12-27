# Search and Studio release QA · 27 December 2026

The QA branch starts at `3ff7da57`. The retry presentation change in `91cdebaa` passed 68 focused checks
on the branch and with release `c1f5ad58`. The disposable Studio workflow ran on combined tree
`b0d2398116aeb9abc7963b3859cd3fe3503dbecc` before the final changes to the report and design messages.

## Observations

- The live shop needed the standard step definitions before a browser run was meaningful. Verify fixture
  readiness first. Record discovery, execution, evidence and closure separately. A passing browser check
  did not establish every part of the approved criterion.
- A reviewer distinguished stopped discovery from a request with unknown delivery. A retained state on a
  disposable database copy allowed us to check the screen again without replaying work. Keep one owner for
  live submissions and parallelize read-only review and isolated engineering tests.
- A generic rejected proposal exercised the attempt count but missed the indexed path seen in the UI.
  Compare exact fixture shapes before crediting a regression. The two forms have different eligibility.
  The UI change leaves the existing attempt and approval rules in place.
- The first retry presentation implementation exceeded the complexity budget. Check touched functions early,
  run TypeScript separately and verify the final report as well as the timeline after archiving a template.
  Keep the failed attempts in the local QA record.

These are advisory observations. No routing, tool, model or approval setting changed. Requested roles and
independent review are documented in the local run record. Effective model and sandbox isolation are unverified.
