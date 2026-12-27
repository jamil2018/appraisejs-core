# Journey review and release QA, 27 December 2026

A foreground Journey on an owned local shop reproduced a review comment failure. Text with spaces was included in the request identifier. After the correction in 2daf457b, both portfolio and scenario comments survived reload and separate resolution. The operator accepted the limited evidence on the disposable run only.

The Journey page and its embedded Chat panel also both rendered preparation progress. A standalone Chat fixture showed only one of those renderers. Use the full browser journey to verify the visible count, and keep a focused render test for each context. A synthetic snapshot missing resource resolution cannot establish how a real Journey behaves.

For independent checks, inspect which requests reached the controlled provider. A request count alone can miss a wrong prompt. Compare run membership by case identity across groups and observe cleanup before and after the receipt. A controlled six-second delay is useful for reproducing a second cancellation, but cannot measure cleanup latency.

These are verification notes. No routing rules, permissions or review gates changed. The local routing record documents requested roles. It does not attest to the host model or sandbox.
