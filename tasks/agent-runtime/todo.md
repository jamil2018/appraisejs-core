# Agent runtime implementation checklist

Use the [design and baseline](plan.md). See the [cloud implementation and measurements](cloud-evidence.md). R04–R06 run independently of R10. R03 is fixture-only. The tested runtime at `99d104d9214ded5e4f29a63e96b4893175d531b1` passed the focused suites and production build. Browser recovery used a fake provider. The next live task is R03 on a supported isolated host. Do not enable a provider default. Each row names a small deliverable and the evidence needed to close it.

## 1. Locate the delay

- [x] R01 · Extend server timing around native chat bind, dispatch, first delta, terminal validation and database write. Test concurrent synthetic turns with opaque correlation IDs and verify that no text, identity, paths or credentials appear.
- [x] R02 · After R01, time profile acquisition, CLI launch, ACP initialize, session creation, mode and model selection, prompt write and first assistant update. Test split frames, failures and cancellation with a fake ACP child. Report unobservable upstream time as a combined interval.
- [ ] R03 · After R02, run a production loopback build against disposable SQLite. Compare repeated cold and warm runs on the same Grok model and prompts. Include browser send-to-paint and Stop feedback. Start with three pairs, then gather at least 20 warm samples per candidate within an agreed subscription budget before claiming p95. Record skipped cases and choose the next experiment from measured costs.

**Checkpoint A** · Publish a sanitized timing table and the dominant measured phases. Stop here for the first handoff if provider access prevents measurement.

## Evaluate the preferred Grok runtime

- [ ] R10 · After the contract, qualify the Cursor Agents SDK independently. Compare matched timings with R03. Verify browser subscription sign-in without API keys, record whether existing accounts require migration, disable ambient plugins and MCP, and check isolation and signed distribution feasibility. Record adopt, defer or reject with evidence.

## 2. Manage session ownership

- [x] R04 · Independently of R10, define the scoped acquire, send, cancel and close contract under src/services/provider-connection. Exercise it with a fake adapter. Test two simultaneous first sends, stale callbacks and duplicate idempotency keys.
- [x] R05 · After R04, implement bounded in-memory leases and idle expiry. Use a fake clock to prove a busy turn survives expiry, idle workers close, concurrent opens coalesce and capacity is enforced.
- [ ] R06 · After R05, integrate invalidation with account changes, model changes and project boundaries. Test sign-out during work, account replacement, permission changes, server restart and private profile cleanup. Verify denial of stale leases before prompt dispatch.

**Checkpoint B** · One-shot production behavior remains available. Require independent review of identity, isolation and cleanup before live reuse.

## 3. Integrate the preferred Grok runtime

- [ ] R11 · After B and a passing R10, integrate the SDK behind an opt-in switch. Test cancellation, account switching, thread continuity and explicit selection of one-shot ACP when SDK sign-in fails. Verify the active adapter is visible, switching closes the previous session and no prompt is replayed.

**Checkpoint C** · Record the SDK qualification result. If blocked, keep one-shot ACP as the default and document the gap. R07–R09 are optional and do not block promotion.

## 4–6. Compare other provider implementations

- [ ] R12 · After C, qualify Claude subscription renewal in Keychain. Compare isolated CLI and live Claude Agent SDK query behavior on a synthetic conversation. Check filtered deltas, model changes, permissions, renewal failure and teardown.
- [ ] R13 · Only if R12 passes, add the Claude SDK adapter behind a switch. Run the shared contract and live cancellation tests. Prove Journey structured output is unchanged.
- [ ] R14 · After C, inventory native Codex app-server ownership and map compatible lifecycle operations. Test resume and stop on disposable threads. Preserve the ChatGPT HTTP path and project-tool authority. Document incompatible capabilities before any further change.

**Checkpoint D** · Each provider has a decision and tested fallback. R12 and R14 can proceed independently after C.

## 7–8. Recover and qualify

- [ ] R15 · After D, normalize lifecycle progress, stop and recovery across adopted providers. In the browser, interrupt before dispatch, during output and after provider acceptance. Verify the saved turn, draft recovery and absence of duplicate sends after refresh.
- [ ] R16 · After R15, rehearse CLI crashes, network loss, expired access, repeated opens, concurrent projects, process shutdown and feature rollback. Verify cleanup and resource bounds over repeated cycles using synthetic data.
- [ ] R17 · After R16, run the matched live matrix for each enabled provider, including short and long replies, interruption, reconnect and account changes. Record exact build, provider version, coverage gaps and promotion decision. Keep unverified paths opt-in.
- [ ] R18 · After R17, update operator guidance and scaffold from root source, refresh affected graphs, verify a clean standalone install and rehearse rollback. Run the repository CI suite and independent final review on the same revision before proposing promotion. For qualified Grok chat, propose the SDK as default with one-shot ACP available by explicit selection.

## Optional · Optimize the ACP fallback if justified by measurements

- [ ] R07 · After B, separate cursor-acp.ts connection initialization from individual prompt handling behind an opt-in switch. Use synthetic sessions to prove initialization counts, request routing, Ask mode, denied tools and ordered streaming.
- [ ] R08 · After R07, adapt cursor-cli.ts and profile ownership. Prove a second turn can verify the account without lock contention. Test forced termination, idle cleanup, sign-out, no stale mount and no access to workspace files.
- [ ] R09 · After R08, wire ordinary Grok chat to the manager. Compare one-shot, fresh logical sessions and same-thread reuse. Verify isolation with distinct synthetic markers, explicit reset and no duplicate history. Keep cross-turn memory disabled until its product behavior is accepted.

**Fallback review** · Compare R09 with R03, including time to first text, memory and process counts. Document whether ACP reuse is safe and worth retaining.

## Working agreement for each slice

Follow AGENTS.md and the [validation matrix](../../docs/agent-validation-matrix.md). Run focused Vitest, ESLint and Prettier first. For runtime changes run npm run build, then verify the production loopback path. Use npm --prefix packages/create-appraisejs run prepare-template and npm run graphify:auto for applicable source changes. Keep the real review database separate. Record what passed, what was blocked, exact revision and next task in this checklist. A mocked adapter proves protocol behavior only.
