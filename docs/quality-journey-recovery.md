# Quality Journey pause and recovery

Local Journey detail controls pause and resume through project-scoped Server Actions. They use expected lifecycle hash, operational version and an idempotency key. Pause changes operational status and records an immutable audit event; it preserves lifecycle hashes, accepted answers, approvals, consents and sealed evidence. Exact lost-reply replay recovers the existing receipt. Pause persists its browser-session and execution-cycle targets in the same transaction. Replayed or delayed cleanup uses that snapshot and its pause epoch, so it cannot cancel newly resumed work. A fresh resume recovers cleanup after a crash between pause commit and cleanup.

For internal managed turns, the same transaction captures provider-attempt identities (including accepted work) and a digest of the canonical database file identity. Post-commit cleanup closes all matching original supervisor gates before awaiting their owned drains. The private process-local registry retains original handles only; copied databases and fresh processes cannot recreate them. Missing handles, rejected stops and a five-second observation timeout remain `UNKNOWN`. Managed cleanup receipts distinguish the request, local sender fence, terminal turn observation, owned group exit and private-root removal. They never release the provider HUB or certify external effects. Stale pause replay remains limited to its captured attempts and epoch. The UI reports owned-agent cleanup separately from external Codex task status.

Pause prevents new commands, claims, handoffs, browser launches and execution admissions. It fences unaccepted external attempts. Accepted work and human waits remain available for recovery. An already admitted asynchronous spawn can reach the process boundary after pause; its post-spawn fence requests cleanup and resume remains blocked until reconciliation. Appraise does not stop external Codex tasks or prove offline/quota enforcement.

Managed cancellation first records `CANCELLING`. On supported POSIX hosts, a detached supervisor owns the group lifetime. The hub requests stop through private IPC; only the live supervisor signals its own group. Repeated requests share one outcome, including uncertain failure. The hub observes supervisor exit and absence of non-zombie group members; it never signals a persisted numeric group ID. Managed Cucumber hooks announce browser launch intent before launch and acknowledge closure only after awaiting launch and closing the browser. Terminal cancellation requires a hash-bound supervisor-v1 receipt with `CLOSE_ACKNOWLEDGED` and durable output completion. Either durable write reconciles their join, and a fresh client can recover after both writes; a late receipt has no polling deadline. A never-started attempt has a separate receipt. Unsupported hosts, inaccessible process inspection and lost ownership remain unresolved; a cancellation request is not a termination observation.

Discovery browser admission records a durable ownership row before launching. Cleanup fences the session before closing the runtime and stores a sanitized observation. A new hub refuses prior-process live, launching, pending or unknown ownership. Persisted PIDs are never authority to kill or reattach. A hub crash may therefore require explicit resource recovery before resume; absence from a process-local map does not prove cleanup.

Terminal execution bytes may be sealed while paused, but their lifecycle result is deferred until resume. Resume reconciles existing durable outcomes, checks browser cleanup and nonterminal/ambiguous execution, and never turns an uncertain launch into a fresh retry. Publishing deferred sealed results and reopening admissions share one transaction; publication failure rolls back resume. A forced process exit without a browser-close acknowledgement remains unresolved, even when the capsule group has exited. Lease expiry and takeover fence predecessor generations; observed task identity remains recovery metadata, not authority. The MCP contract does not expose these local human pause/resume controls as agent-owned lifecycle decisions.

See [test run runtime](test-run-runtime.md), [lifecycle flow](agent-lifecycle-flow.md), and the bounded [C3.1 evidence](../codex/development%20plan/appraise-0.5/product%20direction/managed-quality-journey-coordinator/evidence/C3.1.md). Deterministic injection, live owned-resource observations and unattested host properties are separate evidence classes.

[M11 verification and crash matrix](../tasks/codex-app-server-journeys/M11-VERIFICATION.md) distinguishes fresh-process recovery, injected reply loss, actual owned-child observations and remaining qualification gates.

M12 also checks captured provider-owned turn cleanup observations inside canonical resume readiness. Invalidating an
unarmed provider intent does not resolve missing original-handle cleanup. Missing cleanup for a captured provider-owned attempt or an
incomplete sender/process/private-root receipt keeps the Journey paused, including when accepted work or provider
reconciliation is already present. Hosting transfer uses that same managed-cleanup validation and additionally binds
the exact current pause receipt and operational snapshot. A later browser cleanup replay that lacks a captured handle
can conservatively block transfer even when an older browser stop receipt exists; this supplies no forced recovery.

Captured external-only desktop attempts without a provider run retain their established external-task UNKNOWN
recovery behavior. Resume reads canonical attempts and requires complete sender/process/private-root receipts for
every captured provider-owned attempt, even when unrelated external-only targets leave the aggregate status UNKNOWN.
Missing captured rows refuse. Hosting transfer still requires confirmed cleanup for the full captured set.

The direct app-managed worker pool is database-backed and has three slots. It reserves one slot per Journey before
claiming work. A setup reservation can expire before dispatch. Arming binds the exact attempt and records its consumed
dispatch marker in the same transaction. Once armed, a slot survives timeout and restart until Appraise verifies
original cleanup. If a transport or its cleanup never returns, Appraise stops waiting after three and a half minutes,
records an unknown outcome, and discards any late result. Late verified cleanup can still free that slot. Failed
canonical handoffs remain attached to the original Journey even when native cleanup frees the slot. Each uncertain
worker occupies only its own slot. Older unresolved attempts are checked against their owning
Journey for app-managed dispatch. The separate provider-intent HUB still enforces its own reconciliation rules, and
both paths fence starts on the same Journey.
