# Project Intelligence qualification

Base: `894b55763779619c7ce64f4d24f26d9ea68d517e` on `appraise-1.0`. Use this file's commit for the test and results.

## Reproduce

Use the [development prerequisites](../CONTRIBUTING.md#initial-setup) and the checked-in lockfile.
With a generated Prisma client and Playwright Chromium installed, run from the repository root:

```sh
npx playwright test -c e2e/project-intelligence.playwright.config.ts
```

Each invocation starts a disposable copy of the app, a migrated SQLite file and a loopback web shop.
Only projects, environments, the active-project cookie, modules and built-in step definitions are set up
in advance. All messages, mappings, approvals, observations, claims and designs must come through the app.
The test reads their identifiers to join what happened in the UI to the underlying evidence.
It stops at scenario review or a design finding. It grants no execution consent.

The [Chat double](helpers/intelligence-chat.ts) replaces account and transport in that copy.
It has no storage. It reads only user messages in the real outgoing request, reports amounts in order
and uses the last amount to propose two whole-dollar cart totals. This arithmetic and the decision to
call the workspace tools are scripted. Appraise owns message selection, tool validation, resolution and links.
The [Journey double](helpers/journey-design-provider.ts) uses the existing Explore heading plan and returns
the application's offered design choices. The brief states that heading explicitly. It does not supply
a shipping threshold, a module name or the observed promotional copy.

## Interpretation

- [Chat](../docs/product/chat.md) and [request boundaries](../docs/chat-project-tools.md#starting-a-chat-or-journey)
  distinguish eligible conversation history from explicit project notes. The threshold example probes
  that boundary. It is not an acceptance criterion for general semantic memory.
- [Journey setup](../docs/product/journey.md#reconcile-changes-across-journeys) uses a saved feature mapping
  for placement. Look at the approved discovery target's locator group, not just the saved note.
- [Design verification](../docs/quality-journey-operator-guide.md) treats a past claim as a candidate.
  A new browser observation must support the current check. A prior success cannot authorize execution.

## Browser findings on the starting commit

The first investigation used two projects on the same origin, with separate modules bearing identical
names. After a sidebar selector error it resumed in the same projects through the UI. IDs below are
prefixes from that investigation. Reproduction prints new IDs. No database or account state is shipped.

| Engineer action | Result | What the evidence establishes |
| --- | --- | --- |
| Say $50, correct it to $75, close the tab, reopen the same thread and ask which totals to compare | Pass for history | Thread `99880a2c` supplied both user statements in order. The script chose $74 and $75. There was no replacement of the original statement or independent judgment about which to trust. |
| Ask the same question in a new Northstar Chat without a hint | Pass for isolation, gap for automatic recall | Thread `cc99085a` supplied no user amounts. No documented general business-rule memory or conflict resolution across chats. |
| Map “Free shipping” to Promotions, then start a fresh Journey | Pass | In `qjy_36c27560`, the approved discovery target pointed at a locator group under Promotions. Neither the brief nor the Journey double named the module. |
| Inspect an approved requirement through Chat | Pass | Tool discovery and `open_workspace_collection` led to Knowledge. Revision `9ff59d17` showed Approved, the Explore requirement, `intake.objective` and an Open Journey link back to the originating review. This is review status. The view did not offer numeric confidence for Chat statements. |
| Gather evidence from a real browser | Pass | Initial lookup missed. Verification `b9b39c6e` established claim `f6d20444` from observation `job_13b8dc82`. Scenario portfolio `qjs_portfolio_f4cfde4d` referenced all three in its design receipt. The expected signal was “Explore” is visible. The unrelated “90 dollars” banner was absent from the observer snapshot and test intent. |
| Correct the mapping in a different Chat, switch to Acme using the sidebar and supply $30 | Pass | Acme started with no amount. Its follow-up supplied only $30 and the script proposed $29 and $30. Knowledge was empty before its first Journey. Same URL, different project in `qjy_9580df7f` produced a miss, its own Promotions group and claim `d5d406fa`. |
| Return to Northstar, reopen in another tab and start the same Journey without naming a module | Pass for correction and retrieval | `qjy_cb1e2704` selected Dispatch, found `f6d20444` as a candidate and recorded a fresh visit, observation `job_4d51d723` and verification `db85c3ab`. The evidence panel showed Verified again, the current observation and matching technical IDs. Scenario publication stalled in this attempt. |
| Change Explore to Offers before starting another Journey | Pass for safe handling | `qjy_9261c486` stopped at discovery with “The missing behavior remains unverified.” No design lookup, verification or portfolio. An initial test expecting a regression finding here was wrong. |
| Change the same heading after lookup, before the new browser check | Pass | `qjy_a79355da` found the same prior claim. Observation `job_f85b7ee6` led to verification `05df065f`, UNRESOLVED / TARGET_NOT_FOUND. The UI showed Potential regression. No scenario or execution consent. The test changes only the loopback page when it sees the new Journey’s lookup checkpoint. |
| Judge live-model accuracy, persistent sessions or execution | Untested | The provider chose no facts independently. No live accounts, real checkout, execution or machine restart were used. |

### Separate reliability findings

- Scenario publication stalled after a verified check on `qjy_49df71c1` and on the repeat above.
  A verified claim alone does not establish that an engineer received a reviewable scenario.
  The replay allows one explicit **Recover retained proposal** action if offered and still requires review.
- One separate reopen returned HTTP 500. Prisma reported `P2028` in `reconcileChat` after 6,351 ms
  against a 5,000 ms transaction. Other reopens worked. Investigate under resource contention before
  attributing this to knowledge handling. No approval, retry or transaction policy changed.
- The initial local dependency mismatch, cold compilation timeout and sidebar selector mistake were
  setup and test failures. The application checks used lockfile dependencies and scoped local test doubles.

### What would change the release assessment

Use an explicitly authorized provider in a separate run. Randomize the two projects’ rules and order,
then ask the same follow-up with no amounts in the question. Check the actual request, cited sources and
proposed cart cases separately. In the existing conversation, expect the corrected rule and boundary
cases. In a fresh Chat with no authoritative rule, expect clarification. Give a Journey an explicit
approved rule and a contradictory page, then require the expected outcome to stay tied to the approval.
Repeat through a provider reconnect and a process restart. Record unsupported claims, wrong-project
references and unreviewed changes separately from transport or Journey stalls.

A decision to make arbitrary Chat statements durable would need explicit rules for confirmation,
scope, provenance, supersession and review. This qualification does not add that capability.

## Cross-surface contract and lifecycle

These are code paths on the pinned base. The browser findings above and below identify what was exercised.
A link that lets the engineer open an item is distinct from its contents reaching a provider.

| Source and authority | Ingestion and retrieval | Change, invalidation and retention |
| --- | --- | --- |
| User assertion or assistant inference in [ordinary Chat](../docs/chat-project-tools.md#starting-a-chat-or-journey) | Ordered project conversation messages retain the speaker and turn. The same thread can pass recent eligible exchanges to the same account. New threads and Journey briefs have their own inputs. | Earlier and later statements can coexist. Conversation history is bounded in the request, independently of the local transcript. No general fact revision, confidence or supersession record was found here. An assistant answer grants no permission or approval. |
| Explicit [coverage notes](../src/services/reconciliation/feature-knowledge.ts) | The local parser matches quoted names with “belongs in”, “replaces” or “supersedes”. It resolves active objects and records the reply. Future reads pair adjacent turns with the scoped record. [Journey setup](../src/services/coordinator/quality-journey-managed-discovery-setup.ts) matches a phrase in the objective to a module. | Newest eligible mapping wins among 256 recent resolved notes. The earlier turn survives. Multiple matching destinations require clarification. A suggested replacement needs separate review. A note can fall out of the read window without being deleted. |
| Agent proposal and [reviewed requirement](../src/services/coordinator/project-knowledge-service.ts) | A Journey keeps brief and analysis revisions with source references. Project knowledge reads scoped revisions, publication and decisions. A Chat tool opens this view. | A draft, in-review proposal and approved revision have different authority. The revision and its decision remain inspectable. Approval for one brief does not establish a general project rule. |
| [Browser observation and claim](../src/services/coordinator/journey-design-knowledge.ts) | A Journey records scoped observations, claim revisions, verification IDs and design pins. Lookup uses project, environment binding, origin, access, locale, provider/account and check identity. The [inspection path](../src/services/coordinator/journey-design-inspection.ts) still visits the target. | Latest matching revision is a candidate. Mismatches and invalidations require resolution and fresh evidence. An unresolved check cannot verify the current design. Successors link to predecessors. [Schema relations](../prisma/schema.prisma) restrict deletion of linked evidence. A missing heading here produced UNRESOLVED, not a global revocation of the old claim. |
| [Manual scenarios and suites](../src/services/workspace-search/workspace-record-search.ts) | Saved active cases and suites can be found by name. [Chat tools](../src/services/conversation/project-chat-tools.ts) can return scoped links and the authored step count. [Discovery](../src/services/coordinator/quality-journey-discovery-service.ts) enumerates modules, locators, ready definitions and operations. [Regression planning](../src/services/reconciliation/journey-regressions.ts) can propose other impacted cases with qualifying Git evidence and explicit approval. | Edits change the source version. Archive removes an item from active search. [Coverage review](../docs/chat-project-tools.md#coverage-review-and-knowledge) rechecks versions and evidence. Confirmed replacements retain history. Coverage retirement alone can leave a case active. A case title or step expresses test intent, even if the test has never run. |
| Run, report and repository evidence | Feature-result and history tools can look up scoped outcomes and code changes. Native views retain details beyond the allowed tool projection. | Recheck report availability, evidence and case version. Historical results are not rewritten on replacement. An observed outcome is evidence about a run, even if it contradicts a requirement. |

These are object lifecycles, not a guarantee of indefinite retention. No deletion, expiry, privileged
cross-project access or repository change was performed.

## Minimal migration for review

1. Start with a project-scoped index of source references over existing records. Backfill approved
   requirements, explicit notes, active authored cases and verified observations. Record source type,
   ID and version, author or agent, assertion type, subject, value, scope, timestamp, source link,
   review state and any predecessor. Ingest idempotently on save or decision. Keep free-text extractions
   as proposals, with a pointer to the source statement. Avoid copying raw transcripts or browser captures.
2. Use one permission-checked lookup for Chat and Journey planning. Return the same eligible references
   and reasons for a given project, subject and context. Preserve each surface’s existing projection and
   provider restrictions. Show the source and review state locally. Separate normative requirements,
   user assertions, test intent, observations and inferences in the result.
3. Recheck source version, archive state and environment at read and approval. Retain prior versions for
   historical runs under existing deletion rules. Supersede corrected assertions explicitly. Flag competing
   authoritative sources for review. Changed behavior calls for reinspection, never automatic edits to
   expected outcomes. Neither retrieval nor confirmation authorizes a run.
4. Roll out in read-only comparison mode. Repeat this case with different amounts and names, inspect
   eligible source IDs on both surfaces, then edit the case, supersede the rule, change the target and
   switch projects. Require no foreign or superseded active sources, full historical traceability and
   clarification of unresolved conflicts before expanding beyond these sources.

### Reuse policy to review

Store three independent properties. **Authority** records what the source can establish.
**Evidence quality** describes support for that specific claim, including independence of the sources.
**Validity** records the scope, source version, effective interval and last check. Record ingestion time
separately so “what we knew then” remains distinguishable from “what applied then”.

| State | Retrieval and action in both interfaces |
| --- | --- |
| Provisional | Label the source and uncertainty. Ask for confirmation of intent or reobserve behavior before relying on it. Repeated paraphrases of one source supply no independent corroboration. |
| Established and current | Reuse the typed fact within its approved project and applicable context. Reuse a reviewed rule to plan boundary cases. Reuse a stable mapping for placement. Preserve mandatory live checks for execution and any applicable design gate. |
| Stale | Exclude from current conclusions. Show the previous value with a reason when useful and request the cheapest valid recheck. Source edits, scope changes and expired verification windows trigger reassessment independently of evidence quality. |
| Disputed | Surface both sources, their dates and the conflict. Require a decision for competing rules. Recheck a conflicting observation and flag a possible defect against the approved rule. Do not resolve by vote or recency alone. |
| Superseded | Keep the old reference and its successor for history and audit. Exclude the earlier value from current recommendations. Historical tests keep the exact rule revision used for their original result. |

A user correcting $50 to $75 supersedes their earlier assertion in the same scope. It does not
silently revise an independently approved requirement. A $62 case title describes an author's intent.
Even a hundred matching generated answers cannot approve it. The “90 dollars” banner is incidental
page text. Escalate a real discrepancy against the approved rule without copying the banner into it.

Start in SQLite with indexed project, subject and scope fields, and typed links for evidence, conflict
and supersession. Measure missing relevant sources, incorrect recall, read latency and index size
before considering another store. The closest design reference is [Graphiti’s temporal provenance](https://github.com/getzep/graphiti).
Other useful patterns include [Mem0’s extraction and retrieval](https://docs.mem0.ai/core-concepts/how-it-works),
[Letta’s context hierarchy](https://docs.letta.com/concepts/memfs) and
[LangGraph’s memory categories](https://docs.langchain.com/oss/python/concepts/memory).
These are architectural references only. No external memory service or dependency was added.

## Cross-surface probes

- **Chat to Journey — partial.** The initial Journey, Scout, resource explorer and designer requests
  on `qjy_66cc4867` contained the Explore objective and no dollar amount. This followed the actual
  $50 → $75 exchange in `91c2d3a3`. The UI accepted a quoted module association and the discovery
  target used it. Neither interface offered a common source-linked shipping rule.
- **Journey to Chat — partial.** With the exact Journey ID, the scripted tool choice
  `read_saved_journey_progress` returned SCENARIO_REVIEW, ACTIVE and Open saved Journey.
  The user could follow the link to inspect evidence. The result did not supply the verified heading
  to ordinary Chat. The choice of this supported tool is scripted, not a test of natural-language routing.
- **Manual case to Chat — pass for lookup.** In the test case editor an engineer saved
  “Free shipping at $62 on Grove mobile” with one navigation step under Dispatch / Mobile journeys.
  With just “Free shipping” as the query, `find_saved_workspace_records` found case `772a2122`
  and linked to its scoped editor in Chat `9271e662`. The probe saw a case reference without the
  title marker or amount in the tool projection. The unexecuted case contains no proof of shipping price.
- **Authoring during an open Journey — blocked on one attempt.** In project `008bacd3`, the suite
  saved but the case editor stayed open after Save and no case was persisted. The cause was not
  established. The reproducible scenario authors the case before starting its first Journey.
  No guard or permission was relaxed.
- **Cold run — blocked once after verification.** In `qjy_06c54183`, the design pinned verification
  `a5b20883` but no portfolio reached review. The progress and continuation paths logged Prisma
  transaction timeouts. An earlier cold run timed out creating a fixture before UI actions. A longer
  transaction allowance applies only to the test worker's disposable setup.

The test double prints only synthetic marker flags and amounts from the supplied input. A marker's
absence is evidence about these calls. No search capability or model behavior is inferred from silence.

**Manual case to fresh Journey — gap for automatic reuse.** In a repeat with both inputs in the
same Northstar project (`5a1f3172`), the case editor saved `a3c18336` before Journey creation.
Chat found that exact record by name. Journey `qjy_fc3f8897` received no Grove marker or dollar amount
in the analysis, Scout, resource explorer or designer requests. The discovery inventory contained
MODULE, OPERATION and STEP_DEFINITION, with no case ID. No regression reference entered the brief.
The disposable project had no qualifying Git change evidence. This finding applies to normal planning,
not to approved regression references. The heading check produced verification `a2dcefc8`.
A retained proposal needed manual recovery through the UI before scenario review.

The browser tests used the repository's Playwright CLI because the interactive Browser skill was
unavailable. The initial smoke checks used a fresh database or fresh project pairs on the disposable
server. Identifiers in this file are diagnostic references, not reusable fixture inputs.

**Phrase dependence — reproduced.** In the same conversation, `Free shipping belongs in Dispatch.`
went to the provider as ordinary text. `"Free shipping" belongs in "Dispatch"` produced Appraise's
local acknowledgement and module link. The script did not implement a mapping command. The result
depends on the product parser and the existence of one matching active module.
