# Saved run readiness review · 27 December 2026

A Chromium check for a single unavailable definition passed after the message identified the affected scenario
and step. Independent review then found a case the single-step fixture missed. Two saved uses of the same
version can refer to different snapshots. In the original validation loop the later use replaced the earlier
one before comparison. A disposable suite reproduced a completed failed run with zero execution attempts.

For this class of regression, keep one definition lookup per version and verify each saved use in display order.
Test an older use followed by a current one. Compare the message, the number of runs after reload and requests
to the local target. Check a valid run separately. A failure at a later stage can otherwise look like a correct
early refusal.

The review reused one product build for independent checks. A second build was warranted when the mixed case
changed the validation logic. An isolated test archive also needs the compiled Cucumber runtime before testing
execution. Missing runtime output is a fixture problem and earns no product verdict.

Judge input was limited to the change and relevant receipts. Effective host model and isolation settings were
not independently verified. These observations are advisory and leave routing and release gates unchanged.
