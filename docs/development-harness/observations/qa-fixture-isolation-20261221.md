# Release verification with parallel fixtures

Reusing a disposable database filename reverted an earlier synthetic edit. The affected evidence was excluded
and the checks repeated on fresh copies. An exclusive temporary directory per server and per test made it possible
to compare persisted rows without interfering with another worker. Keep an integrity-checked snapshot before
destructive UI tests and compare identities as well as counts.

Simulating a stale project by throwing from the resolver bypassed the actual project selection. Supplying request
headers and a cookie for different projects exposed incorrect error handling in several list actions. The repeat
tests checked both projects and the cache calls after each refusal.

Temporary tests under the source tree also invalidated two graph refreshes. Run those checks on a stable source
snapshot or after the temporary files have been archived elsewhere. These observations are advisory. The host
reported agent messages and test results, without independent model or sandbox attestation.

A browser refusal alone did not establish which dependency protected a locator. A separate SQLite
fixture with all other preconditions satisfied exposed two stored representations that a mocked
query had missed. Pair each refusal with an unrelated positive control and check the persisted
references after reopening. Keep transport refusal evidence separate from successful read evidence
when the same tool name appears on adjacent checklist rows.
