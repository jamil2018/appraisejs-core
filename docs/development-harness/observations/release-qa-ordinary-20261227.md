# Ordinary release QA follow-up · 27 December 2026

## Scope and evidence

The review branch starts at `3ff7da57`. Product commit `61eadababc996d690676e6438575e2ad3c6dcf2a` fixes
independent report matching after edits, grouped template generation and proposal preview keys. Commit
`ebc36db8ea6d4c53e4d6710fb150ad53b5d9deb6` constrains the mobile navigation grid. The Starter was regenerated
from the root. Creating tests and viewing reports have updated product instructions. Mobile navigation still uses
the same actions, so no new navigation procedure is needed.

- The feature build passed. The independent reviewer accepted the final matcher refactor. The focused suite
  passed 43 tests. The hook reported three advisory React warnings on pre-existing lines of the proposal component.
- Combined tree `c7b832dfd206f97a88d4d525e54d1f10dd839da2` includes release `0f8fa88e`. Editing two cases,
  the selected definition, locator and environment during a held Chromium run retained one failure and one pass.
  The next run used revised inputs and both passed. Each case had two samples. The earlier pre-fix report lost both
  outcomes. Two independent template copies kept their groups. Browser proposal preview stopped producing duplicate
  key warnings. The approved shop exported identical ZIP bytes twice, and the native download matched the preview
  in the earlier combined build.
- Combined tree `c790abf3434c561b0740f4d7cd8aeac186dd888f` includes release
  `4afd614d11bb88ce82f2aaea808cc90ab87e7088`. A project inventory lookup linked to the correct empty list.
  A multipart query stopped at tool validation. The exact rejected arguments are unknown. A Claude follow-up
  succeeded after the QA launcher restored the Mac login context. Grok follow-up succeeded only on the original
  sign-in build. These results cover foreground Chat. Live Journey closure is a separate check.
- The mobile tester reproduced clipped Workspace and Studio links with a long project name in a 320px viewport.
  A separate executor fixed the grid. In the production retest the same drawer had 279px client and scroll widths
  instead of a 747px scroll width. Touching each link reached its destination and dismissed navigation.

## Limits and process learning

The grouped historical review still needs a qualified decision on how multiple prepared operations should map
to one approved step. No approval mapping was changed. Native Windows, active Playwright Firefox cancellation,
safety qualification and real hosted writes remain outside the verified results. The QA branch and combined
trees have distinct identities. This observation confers no release approval.

Track scenario results and aggregate metrics separately. A fixture that closed its database on the first suite
timestamp raced a second asynchronous refresh. Waiting for the terminal listener to finish eliminated the
teardown errors. Check non-secret launcher settings and profile ownership before asking a tester to sign in
again. Use a long project name in the mobile drawer check. Keep scratch browsers and databases separate per
worker, and reuse unchanged evidence only for the specific implementation it exercised.

The routing journal records the requested roles. Host enforcement of model, role and sandbox was not independently
established. The suggestions above are advisory. No changes to harness policy, permissions or approval gates.
