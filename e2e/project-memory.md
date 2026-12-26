# Project memory qualification

The implementation commit is `fdb51ef3f59eeaa07fdf7e047e0a839503d29b0a`. The release base is `4cb0a02ff103dc278bd284e3a61bd2a58ceb7462`. Neither pilot code nor a test flag is needed to use the [local interface](../docs/product/chat.md#project-memory). [The request contract](../docs/chat-project-tools.md#project-memory-requests) describes the supported provider and limits. Live behavior still needs qualification.

## What changed

- Additive migration `20261227120000_project_memory` creates a scoped revision table with indices and adds approval mode to analysis decisions. The existing installer applies the migration. There is no transcript import, rewriting of historical approvals or new service. Back up the workspace before upgrading. For rollback restore the corresponding backup with its app version.
- Opening or refreshing the panel indexes eligible sources locally. The adapters validate current cases, run snapshots, browser grants, review hashes, page bindings, account and environment versions. The ledger stores structured user decisions and source references. Derived titles, messages, controls and requirement statements remain with their owners. Rechecking a pointer requires the source to still exist and match. The index is lazy, so an edit between two reads may never be indexed. A stale digest proves which revision was referenced but cannot reconstruct a deleted payload.
- Decisions use normalized subject and property within project, route and environment. Account-linked decisions are partitioned by account. Unlinked manual decisions belong to the local project. Distinct values for a common identity within an authority class are disputed. Supersession is explicit. Retiring a correction cannot restore its predecessor. An assertion never supersedes an approved Journey criterion. Observations, tests and inferences retain separate roles. Group IDs identify correlated records. No evidence counts, frequency upgrades or autonomous confirmations are used.
- The shared tool set is reached through **Project memory → Ask** in Chat and Journey. Each request needs explicit field selection, authorization and dispatch. The isolated ChatGPT turn validates the project, account and source set before egress. Definitions are discovered under workspace. A read can request only the selected subject or the entire selected subset. A typed proposal remains editable. A design suggestion must cite selected direct, established evidence. Local code renders tool receipts and drops free-form model prose. These tools cannot perform approval, execution, replay or writes.
- The ordinary composer, autonomous stages, unrelated background requests and native CLIs receive no new context. The engineer transfers suggestions into a normal Journey brief. Extending automatic stage retrieval or native transport requires its own permission and provider review. The account shown on a new page is the one explicitly selected for the isolated request.

## Reproduce on disposable data

Use the repository Node and dependency setup, generate the Prisma client and install Playwright Chromium. Use an empty disposable working directory for test outputs. Leave provider credentials unset. The server harness creates a separate app copy, applies migrations and substitutes the ChatGPT connection, HTTP transport and Journey provider in that copy only. Never point the test database environment variables at an existing workspace.

```sh
npx vitest run --maxWorkers=1 --testTimeout=90000 --hookTimeout=90000 \
  src/services/project-memory src/components/project-memory \
  src/services/target-project/target-project-deletion.e2.test.ts \
  src/services/conversation/chatgpt-reply-provider.test.ts \
  src/services/conversation/native-chat-discovery.test.ts
npx playwright test -c e2e/project-memory.playwright.config.ts --workers=1
```

The worker provisions disposable project, environment and module roots and sets the starting project cookie. The tests author and edit cases, send Chat messages, authorize requests, save decisions, switch projects, open new discussions and approve Journeys through Chromium. Browser captures come from an owned GET-only loopback site. Each fixture uses fresh IDs. Server lines beginning with `Memory receipt` show the actual selected tool result received by the synthetic transport and its next response. The test worker prints the resulting citations. Compare IDs within a run. IDs vary between runs.

## Evidence

| Scenario | Result and scope |
| --- | --- |
| Topology access | PASS. A real Chat turn contains email/password, OAuth and restricted SSO. The user selects that message and confirms the proposed SSO assertion. Two differently worded Chat corrections go through Record with explicitly selected predecessors, returning to the initial value with a new ID. The same-message duplicate is idempotent. [History](evidence/project-memory/topology-history.png) and [rows and calls](evidence/project-memory/topology.json) |
| Pages and project isolation | PASS. Identically labeled SSO buttons differ on the two fixture pages. Playwright visits both independently. The two human rules remain scoped. Unscoped Browse flags multiple pages. Fresh [Chat](evidence/project-memory/topology-chat.png) and [Journey planning](evidence/project-memory/topology-journey.png) return the same organization IDs. Personal scope excludes the organization case and assertion. Another project has zero eligible entries. |
| Manual evidence | PASS within scope. Editing the case retires its earlier pointer and linked provisional inference. A single typed navigation binds the case to its route. The provider receives module, route and generic authored intent. It cannot infer detailed step intent from the private title. |
| Approval, retirement and scope drift | SQLite service checks use real direct and autonomy approval paths with synthetic charter and captures. Both actors are USER. Only DIRECT is established. A new approval changes the read binding before reindexing. Private and partial pages are excluded. Module archive and environment drift retire evidence. |
| Durability and limits | SQLite disconnect/reconnect preserves disputes and retirement, including after the successor is forgotten. A saved assertion survives 40 subsequent pairs and becomes stale when its Chat entitlement changes. Browser reloads cover UI persistence. A full machine restart was not tested. |
| Consent | Component and service checks exercise revoke, edit, close, replay, forged project binding, route and selected-field drift, account checks, redaction and ordinary discovery exclusion. No external provider endpoint was exercised. |
| Implicit statement | PASS. A tentative Chat description of an invitation screen becomes a reviewed provisional inference. Journey planning asks for clarification. [Provider receipt](evidence/project-memory/inference.json) and [UI](evidence/project-memory/inference.png) |

### Shipping comparison

| Selected fields | Result |
| --- | --- |
| [Two quotes alone](evidence/project-memory/no-rule.png) | PASS. The public shop showed paid at $59 and free at $60. The answer asked for clarification. |
| [Same two quotes plus the $75 policy](evidence/project-memory/approved.png) | PASS. A different Journey had obtained direct approval while the site hid the prices. Chat cited the approved requirement and suggested paid at $74 and free at $75. |
| [New Journey planning](evidence/project-memory/plan.png) | PASS. The same field IDs produced the same checks. The worker copied just those lines into a new brief. |
| [Fresh target observations](evidence/project-memory/recheck.png) | **FAIL at $74**, where the site gave free shipping. **MATCH at $75**. The qualification assertion passed because it detected the defect. The policy stayed established. |

[Compare public captures, approval modes, source revisions, provider input fields, tool outputs and the independent price assertions](evidence/project-memory/shipping.json). The two buttons in each capture share one source group.

### Attempts retained

Each retry used new disposable records. The cloud runs reused a warm isolated server with the controlled transport and refreshed source files. After the first unavailable request, the disposable server also logged caught error names for diagnosis. No code path was added to the shipped app to activate a provider double.

- **T1 failed.** After the [case edit](evidence/project-memory/case-navigation.png) the test opened memory before editor navigation finished. Browse detached during the transition and the expectation timed out after 60 seconds. [Case list](evidence/project-memory/case-navigation.png). T2 passed with a list navigation wait. T3 passed with the additional wrong-page case exclusion. T4 passed both Topology and the new invitation workflow. T5 repeated both on the refactored source. Compare the [Chat answer](evidence/project-memory/chat-answer.png) with the [Journey answer](evidence/project-memory/journey-answer.png).
- **S1 failed.** In project `26ea3e48-49ea-4398-ae31-70e9b8b92ccb`, the transport returned the requested draft after approval but the [UI reported an unavailable request](evidence/project-memory/request-unavailable.png). The original exception was masked. We moved expensive evidence checks to every actual outgoing request and final acceptance, retaining token and account checks. The exact cause of S1 is unconfirmed.
- **S2 failed.** In project `be5e3685-b148-4dab-8e4b-7efac19899eb`, the controlled analyzer reused the property ID `minimum` for the policy and the example pair. Both values were [disputed](evidence/project-memory/dispute.png), so the browser could not select an established criterion on recheck. The fixture now uses a separate `examples` ID. The production conflict rule was retained. S3 ran all three Journeys in a fresh project and passed.

### Measurements

The [labels](evidence/project-memory/labels.md) cover one initial proposal, four retrieval prompts and an additional uncertain Chat statement and follow-up. The script emitted both expected typed proposals and zero proposals on the five negative probes. Against all four atomic facts in the two source prompts, the scripted extractor proposed two correctly and missed email/password and OAuth. That is 2/2 precision and 2/4 recall for the fixture. The broader scoring rule and invitation probe were added after the initial Topology run. These numbers measure the scripted responses and wiring only. Zero of five scoped retrievals exposed a wrong-page or wrong-project row. The checked selection contained only the intended IDs.

Applying the first 130 migrations with the repository SQLite test installer produced 3,321,856 bytes. The additive migration brought the same empty database to 3,354,624 bytes (+32 KiB including migration tracking). A small conflict/correction experiment stayed within those allocated pages. In one seven-read sample of the local SQLite snapshot after scope drift, elapsed times were 12, 9, 8, 11, 18, 19 and 13 ms (median 12 ms). The final run while other checks were active took 35, 45, 32, 936, 1021, 443 and 53 ms (median 53 ms). This measures two stale decisions on a disposable database, excluding network and UI. No equivalent shared lookup existed in the release base. There is no production latency or storage-growth claim.

## Local verification

- The 131-migration validator, migration inventory and scaffold preparation passed. The generated app sources matched their root counterparts.
- Seven focused files passed all 64 checks. An earlier concurrent run passed 63 of 64 when the direct approval integration test hit its 30-second limit. The same test passed in 23.7 seconds in the rerun with the browser server stopped. No timeout or assertion was relaxed.
- Production build, staged ESLint, Fallow, React Doctor’s error gate, harness checks, documentation links, release CI configuration, artifact policy, operation drift, projections and coordinator reference passed. React Doctor reported 14 advisory findings across the changed files, including label association, state and sequential reads. The harness verifies CI declarations. Hosted jobs, full unit shards and the Windows matrix remain unverified.
- The release ref moved to `47bbb8cb20b10ecdcf472fc25a8994857a907ff6` during qualification. The only common changed path at that point was `docs/product/chat.md`. This branch preserves the fetched starting base. Recheck the current release and regenerate the scaffold when integrating.

## Interpretation and limits

The synthetic provider implements selected responses, including a deliberately narrow extraction rule. It has no data access. It derives the two cart amounts from the selected direct criterion returned by the actual tool and never receives an expected amount in the lookup question. The Journey double turns the submitted brief into a charter with a single executable heading signal. The actual app captures the public buttons. **The price comparison is an independent Playwright assertion over fresh observations.** This exercise neither executed checkout nor produced a product-native shipping verdict. A human still reviews and transfers the proposed checks. A passing browser spec here requires detecting the deliberately wrong quote.

The bounded reader treats stale revisions as local history. Source-specific validation is conservative. It cannot identify semantic equivalence across unrelated requirement IDs or discover an implicit contradiction across paraphrases. Reuse of an ID for different rules can also trigger a dispute. Confirm named page and environment before reuse. Anonymous or account-ineligible browsing may show only local project entries. Sensitive, authenticated, partial and non-public browser data is omitted. Field validation is a guard against common credential shapes, not a general privacy classifier. Review all previews. Use only authorized data. There is no automatic extraction from ordinary conversation history or migration of the earlier experimental projection.

### Authorized local qualification still required

1. Obtain explicit permission for the account, model, quota and synthetic fields. Use a separate disposable local installation with the normal app, no doubles, an inert loopback shop and two projects. Keep production data and payment flows out. Record only sanitized IDs and counts.
2. Start with no selections. Verify local browsing makes no provider request. Select a field, authorize and revoke. Verify no dispatch. Repeat after changing route, project, account and approval in another tab. Inspect an authorized request and all follow-ups for the selected question, minimal previews and matching IDs. Stop on any additional content.
3. Freeze a held-out set of paraphrases, multi-fact messages, uncertain observations, corrections and negative questions before testing. Score atomic proposal precision and recall, tier and source correctness, abstention and wrong-scope results. Try both new and bound Chat and Journey pages. Ensure inference cannot become a requirement through repetition. Reopen after a server restart.
4. Hold the two quotes constant. Compare a blind question with approval withheld and with the scoped approval selected, then change the approved threshold and repeat. Verify the model uses the selected criterion, cites it, proposes the changed boundary and never reports a verdict. Transfer the design through normal human review. For native result qualification require approved cart-specific acceptance signals, fresh source-linked execution and a failing report at the deliberately defective boundary. Reject a pass supported only by the heading or memory.
5. Check latency, token cost, retention after deletion, partial histories and scope changes at realistic volumes. Reassess eligibility and consent separately before exposing additional providers or background stages. The controlled results do not qualify live extraction, live transport, unattended use or release.
