# Agent runtime and provider harness for AppraiseJS 1.0

**Planning handoff · 12 December 2026 · Implementation deferred to a separate session**

Start from the merged `appraise-1.0` branch. Open the [ordered checklist](todo.md) and begin with R01–R03. The first deliverable is a breakdown of the wait before Grok's first visible text. Keep the current one-shot path as the control. Do not change the default runtime during measurement.

## Product decision

The standalone release keeps subscription sign-in. Use the same lifecycle principles as T3 Code while keeping Appraise responsible for project scope, test artifacts, evidence, approvals, execution consent and recovery. A provider can propose work. Only existing Appraise services may validate and apply it. No API key requirement, hosted relay, silent model substitution, new project access or automatic replay.

For ordinary Grok Build chat, make the Cursor Agents SDK the default once it passes qualification and promotion is approved. Keep the existing one-shot ACP adapter as a user-selectable fallback for incompatible subscriptions or SDK outages. Verify each adapter's sign-in independently. Show the active adapter and require explicit selection before switching. Close the old session, preserve saved conversations and never replay a pending turn on the other adapter.

Evaluate the SDK immediately after the R01–R03 baseline. Persistent ACP is an optional optimization only if measured fallback costs justify it. Its completion does not gate SDK promotion.

Ordinary native chat currently sends a single message. Retaining an agent session can also retain conversation history. Treat that change as user-visible. First measure process reuse with fresh logical sessions where supported. Enable conversational memory only for a bound conversation with clear reset behavior, a documented context policy and one owner for history. A resumed provider must never silently receive a different project's history. Keep Journey dispatch, structured output, tool policies, preflight, cleanup and evidence gates separate until independently qualified.

## Starting point and evidence

- [Chat request](../../src/actions/conversation/conversation-reply-actions.ts) binds a provider, reserves a reply slot and handles cancellation. [Progress](../../src/services/conversation/chat-reply-progress.ts) already records optional elapsed times with `APPRAISE_CHAT_TIMINGS=1`. Dispatch currently precedes a second identity check. The dispatch-to-text interval includes local work.
- [Native chat](../../src/services/conversation/native-chat-reply-provider.ts) streams plain text. The [send route](../../src/app/api/conversations/send/route.ts) emits NDJSON. Keep the final validated answer authoritative. See [current behavior](../../docs/chat-project-tools.md).
- In [provider connections](../../src/services/provider-connection/), trace Grok through cursor-connection-service.ts, cursor-cli.ts, cursor-profile.ts and cursor-acp.ts. The internal provider ID is CURSOR. A verified bundle and five-minute account-specific model list can survive turns. The CLI process, temporary configuration and ACP session are scoped to a lookup.
- Claude Code uses a signed CLI, a private profile and Keychain. Test successful sends separately from local signed-in status. Keep ChatGPT's HTTP project-tool path distinct from native Codex in [the app-server integration](../../src/lib/quality-journey/codex-app-server/).

| Observed sample                   | Preparation through dispatch | First text from send | Completion from send |
| --------------------------------- | ---------------------------: | -------------------: | -------------------: |
| Grok short, cold test server      |                       44.4 s |               72.7 s |               74.9 s |
| Grok longer reply, warm catalog   |                        2.5 s |               33.2 s |               37.4 s |
| Grok review request, warm catalog |                        2.2 s |               25.7 s |               27.4 s |

These individual observations used Grok 4.6 high effort with fast mode. The longer reply produced 165 chunks. Stop persisted an interruption. These samples establish neither a distribution nor the cause of the delay. Claude's subscription CLI failed to save a refreshed OAuth token to Keychain. ChatGPT access had expired. Verify sign-in again before live tests. Never weaken the sandbox, store plaintext tokens or change accounts to obtain a passing result.

## Reference design

T3 Code was inspected at [e8b0bb2](https://github.com/pingdotgg/t3code/tree/e8b0bb24085b9b8fff17fc5fba9d19ac213c4d86). Its implementation informs the experiments below. It provides no latency guarantee for Appraise.

- [Grok Build setup](https://github.com/pingdotgg/t3code/blob/e8b0bb24085b9b8fff17fc5fba9d19ac213c4d86/docs/user/providers-grok.md) uses the Cursor SDK with subscription sign-in. The [worker lease](https://github.com/pingdotgg/t3code/blob/e8b0bb24085b9b8fff17fc5fba9d19ac213c4d86/packages/provider-cursor/src/server/CursorAgentSdkProcessRunner.ts#L727-L761) and [live agent check](https://github.com/pingdotgg/t3code/blob/e8b0bb24085b9b8fff17fc5fba9d19ac213c4d86/packages/provider-cursor/src/server/adapter.ts#L2871-L2935) distinguish process reuse from thread reuse.
- [Claude live queries](https://github.com/pingdotgg/t3code/blob/e8b0bb24085b9b8fff17fc5fba9d19ac213c4d86/apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts#L15277-L15328) check thread and policy compatibility. [Codex sessions](https://github.com/pingdotgg/t3code/blob/e8b0bb24085b9b8fff17fc5fba9d19ac213c4d86/apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts#L2431-L2455) own an app-server client. The [session manager](https://github.com/pingdotgg/t3code/blob/e8b0bb24085b9b8fff17fc5fba9d19ac213c4d86/apps/server/src/orchestration-v2/ProviderSessionManager.ts#L696-L705) varies idle lifetime with resume support.

## Proposed lifecycle

1. Resolve project and persisted conversation ownership before reuse. For a first send, reserve the conversation using existing idempotency rules before allocating a reusable agent. Never key unbound conversations by a missing ID.
2. Verify the current account through the existing connection service. Match provider instance, opaque account identity and auth revision, verified binary or SDK version, project, conversation, workspace identity, purpose, exact model and settings, permission policy and tool configuration. Exclude secrets from keys and logs.
3. A server-side manager owns bounded leases. Start with one active turn per conversation and reject overlapping sends clearly. Coalesce concurrent opens, recheck identity immediately before dispatch, and fence callbacks by lease generation and turn ID. A worker may host multiple agents only after isolation tests pass. Never share a logical session across conversations.
4. Move from opening to ready, busy and idle. Close on idle expiry, explicit reset, sign-out, identity or policy change, provider failure, workspace deletion or server shutdown. Use a two-minute idle limit as an experiment. Bound resource use, cap worker count and handle capacity explicitly. Keep no live handles in SQLite.
5. Cancel the owned turn, await acknowledgment within a bounded deadline and retire an uncertain process. Ignore late events. Keep a single durable terminal outcome. On transport loss after dispatch, recover by message ID or show an unconfirmed result. Never automatically resend a potentially accepted prompt.
6. Prove the encrypted profile can be released and sign-out remains possible. A long-lived lease must not retain an exclusive profile lock that prevents account verification. If credentials or temporary data cannot be isolated for a persistent process, retain one-shot execution and document the limitation.

## Promotion and rollback

Use an opt-in switch per adapter with one-shot execution as the default during evaluation. Evaluate cold process, warm catalog with fresh process, warm process with fresh session if supported, and same-thread follow-ups separately. Use identical synthetic prompts and model settings. Record version, platform, sample count, failures, median and p95. Report individual observations for small samples. Measure first visible text separately from terminal validation and persistence.

Proposed targets are under 500 ms for warm local preparation, under 100 ms for a cached model lookup, under 500 ms for visible Stop feedback, and under five seconds for first text on a simple warm greeting. Track provider-dependent misses separately. Require reproducible improvement over matched controls, no duplicate dispatch or context leak, no abandoned process or mounted profile, and no regression in Journey evidence or package installation. If upstream latency dominates, record the residual time and avoid a migration justified only by startup savings.

For each SDK, verify first-party subscription support, redistribution terms, supported platforms, dependency footprint, offline startup and enforceable tool and network isolation before adoption. Keep the current adapter when evidence is incomplete. Disable reuse, drain or terminate owned workers, invalidate leases and verify new sends on the old path without modifying saved conversations. Rehearse this before enabling a default. No release or provider migration is authorized by this planning document alone.
