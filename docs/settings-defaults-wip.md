# Settings integration notes

The [Settings guide](product/settings.md) describes the controls available on the appraise-1.0 line.
This work builds on release commit `2bdc144c3356db724c30f6df57dd60041e3145df` and WIP `91a69b7bc4df2776030ec0d85c427ead40432e8f`.
It does not integrate native review `0d6e5cba` or the advanced native runner branch.

The migration adds two empty preference tables. Personal values are per installation. Project rows cascade on deletion.
No migration rewrites a project engine, previous Chat, Journey, review, run or credential record. Saving a provider
group replaces the group as a unit. Missing or unsupported environments are excluded on read. Saving the form again
drops stale references. Defaults seed new controls only. The existing submission and review paths freeze their actual
selections. Stored approvals and historical reruns retain their own scope.

## Integration still required

- Reconcile engine choices, new-project registration, worker limits and browser support against the accepted native
  runner capabilities before exposing Selenium. Recheck schema history and regenerate the migration inventory and
  scaffold from the merged root. Preserve existing engine assignments.
- Parallel test workers require support in the runner and command receipt. The current receipt fixes the limit at one.
- Headed or headless operation, viewport, timeouts, retries, capture and retention need support in native request
  validation, review, immutable execution receipts, runner arguments and evidence handling before adding controls.
- Journey Studio is disabled in this release. When available, validate published template versions against their
  owning project, clear stale versions and pin the operator's final selection using the existing template binding.
- Run ordinary Release CI on the final integrated revision. Settings verification alone cannot qualify a native
  runner, change an existing approval or authorize a release.
