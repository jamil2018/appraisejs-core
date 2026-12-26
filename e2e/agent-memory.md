# Controlled agent memory trial

This extends [the human-facing pilot](project-memory.md) at
`6fe1a7e01e538c13115cf1afa6eca1dc8dff9d48`. It tests a proposed tool contract on disposable
data. It grants no live provider access. Starting the normal app with the pilot enabled still
offers only the human-facing panel.

## Reproduce

Use the lockfile dependencies, generated Prisma client and Playwright Chromium. Run the browser
test on its own so compilation and other SQLite workloads do not compete with Journey approvals.

```sh
npx playwright test -c e2e/agent-memory.playwright.config.ts
npx vitest run src/services/project-memory src/actions/project-memory
```

The [browser scenario](agent-memory.browser.ts) creates two disposable projects on the same
loopback shop, with separate environments and identically named modules. It saves no prebuilt
memory records. The only fixture setup in SQLite is the existing project, environment, module
and step-definition setup. User turns, manual case, browser grants, criteria decisions and
evidence come through the app. Generated IDs change on each run.

## What crosses the boundary

1. The [installer](helpers/agent-memory/install.mjs) runs only in the disposable app after the
   Chat and Journey providers are replaced. It adds two read capabilities to that copy's registry
   and workspace discovery list. Only the lookup has a minimal typed output grant in that copy.
   The shipped registry and its allowlist remain unchanged. The action still checks the flag,
   active project and selected account. There is no project, environment or account argument.
2. The engineer supplies the minimum in a policy Journey. A scripted analyst copies that rule
   into a reviewable criterion. Appraise records the human approval. A separate Journey visits
   the quote page without a price in its brief. The shop computes the visible quotes from its own
   configuration. The [quote adapter](helpers/agent-memory/quotes.ts) accepts complete public
   previews only, with the current browser grant, matching environment, active discovery,
   approved revision, content hash and module. It projects specific public controls from the
   existing analysis browser artifact into the same scoped evidence list used by the panel.
   A quote ID identifies an artifact and control index. Two controls in one capture share a
   source. Neither the Scout nor an assistant authors these facts.
3. A fresh Chat asks about shipping without supplying amounts. The [stand-in](helpers/agent-memory/script.ts)
   classifies a small set of feature and comparison words, discovers the workspace category, then
   calls `read_project_memory` with a typed feature and purpose. It has no database reader or
   expected amounts. Appraise validates the call, reads the shared view and passes back a strict
   projection. The script uses the returned approved minimum for arithmetic and returns
   `check_project_boundary` with the proposed pair and the actual source IDs. The [validator](helpers/agent-memory/tools.ts)
   reads again, rejects drift and ambiguous approval, and checks the arithmetic. The grounded
   text in Chat is Appraise's local tool result. Model prose cannot substitute for a receipt.
4. The engineer transfers the proposed pair from Chat into a fresh Journey brief and reviews it.
   The trial selects the corresponding carts on the owned shop and requires a new Journey visit.
   The quote controls come from that fresh browser inspection. A later explicit Chat lookup
   compares them with the approved minimum. The Journey's ordinary verified design probe checks
   the Explore heading only. Neither that heading nor a quote establishes a shipping pass or
   failure. No execution consent, replay, publication or provider-to-provider transfer occurs.

## What happened in Chromium

The [receipt extract](evidence/agent-memory/receipts.json) joins synthetic project IDs,
Journey approval records and public browser controls. Its last array comes from the scripted
provider's function-output handler, in screen order. Compare each requirement revision and
browser artifact ID with the screenshots. Page and control indices are zero-based. The first
two receipts refer to the same capture, the third adds a fresh one.

| Check | Result | Evidence |
| --- | --- | --- |
| Manual case alone | Pass | Chat returned only test intent. No rule, observation or proposed boundary appeared. |
| Approved Northstar minimum and independent quote | Pass | [Fresh Chat](evidence/agent-memory/first.png) retained the $75 criterion alongside $59 paid and $60 free. The provider computed the pair. Appraise displayed $74 paid and $75 free as the proposed expectations. |
| New wording, cited paraphrase and assertion correction | Pass within grammar | [Second Chat](evidence/agent-memory/paraphrase.png) kept the same quote IDs and case reference. The $80 assertion was provisional, linked to the $50 predecessor in history. The approved $75 still determined the plan. |
| Reviewed plan and new visit | Pass for design | The engineer copied the pair into the next Journey. [Later Chat](evidence/agent-memory/recheck.png) saw both new carts as free and flagged $74 and $60. There was no discrepancy at $75. Shipping execution remains untested. |
| Project switch | Pass | Clicking New chat in Acme returned no matching evidence. A fresh browser with the same active Acme project also saw no matches before approval. |
| Acme lookup after separate visits | Pass on retry | [Fresh Chat](evidence/agent-memory/other.png) and the Journey panel agreed on all three IDs. Acme had $42 approved, $34 paid, $35 free, a $41/$42 plan and zero Northstar quote, rule or case IDs. |
| Continuous two-project run | Failed | The first Acme policy submission stalled. A separate retry reached policy approval and stalled on the quote visit. |

The Northstar sequence and switch used one run against the warm disposable server. The Acme
retries opened fresh browser contexts against that same server, database and shop address,
retaining the active project and completed work. Northstar IDs were used only for exclusion
assertions in the browser worker. A new Acme quote visit captured controls and obtained
approval. During subsequent design, the server reported Prisma P2028 in
`getQualityJourneyClosure` (5,149 ms against 5,000 ms). The scoped lookup was run in another
browser context while design remained pending. The [design checkpoint](evidence/agent-memory/design-paused.png)
still offered Resume design after 240 seconds. This attempt failed the downstream design wait.
The extract records a null heading verification for that Journey. Its capture and approval
predate lookup. The quote adapter reads the browser result independently of the heading probe.

## Failures and scope

- A first cold navigation (`qjy_cf64c2bf-eba0-46c8-b948-6ad9a6dc7d85`) missed Playwright's
  60-second URL wait. The page eventually showed the $75 criterion. The shared browser helper
  now allows 240 seconds for that navigation, with product timeouts unchanged.
- In project `97417444-4dec-46aa-bf9c-a955384215bd` the lookup returned the $75 rule, $59 paid,
  $60 free and a $74/$75 plan. The run failed when the case did not save after two Journeys.
  The suite existed, the case count stayed zero and TEST_SUITE coverage was UNKNOWN.
  The [case writer](../src/services/test-case/test-case-service.ts) touches the existing suite.
  The [shared resource guard](../src/services/coordinator/quality-journey-shared-resource-guard-service.ts)
  blocks that mutation after Journey creation without proof of coverage. The server also logged
  an unexpected continuation failure during this attempt. No guard, transaction or approval
  behavior changed.
- Acme policy Journey `qjy_d74d69ba-f2aa-4cf9-bf9a-22db55a4967d` showed
  [a stalled submission](evidence/agent-memory/criteria-stall.png) with approval unavailable.
  A new Journey reached approval for $42. The following Acme quote Journey
  `qjy_a92c6cac-771f-4b8c-8a40-dd172013f0bb` remained
  [waiting for the agent](evidence/agent-memory/quote-wait.png) with a browser grant and no
  saved result at inspection. Both exceeded the 240-second review wait. The server recorded
  continuation errors. No attempt to bypass review was made.
- The revised test first opens the public shop, copies the visible free quote into a manual
  case title and saves a navigation step to the quote page. It verifies the resulting case alone
  provides no approval or observation. After Journey inspection the typed quote tuple can match
  exactly one observed control. That is a content match, not a retrospective claim that the case
  author saw that artifact. A Chat paraphrase then cites its actual ID. No quote tier depends on
  mention counts. A duplicate mention does not create a second independent observation.
- The $50 to $80 user update exercises the original pilot's narrow `Update:` grammar.
  Unconstrained paraphrases are not a structured correction channel. The paraphrase of the
  observation is excluded from fact extraction. This tests isolation of authority, not general
  language understanding. A new typed correction command or write tool would need review.
- The typed trial covers a single unambiguous Free shipping module, one active anonymous loopback
  environment and whole USD cart totals. Feature and intent synonyms in the stand-in merely
  simulate tool selection. A missing or ambiguous approval cannot supply a boundary. The public
  quote decoder belongs to this shop. No general page-text extraction is enabled.
- Source history lives in existing SQLite messages, approvals and browser artifacts. The view
  recomputes on read and retains the [pilot bounds](project-memory.md#what-is-shared). It has no
  independent ledger, automatic archival, account-spanning index or inferred requirement model.
  The trial assumes the shop's state can change between observations.

## Decisions before expansion

Review which typed fields an engineer may authorize for a single provider request, how that grant
is displayed and revoked, and how to cite or correct evidence without transferring transcripts.
Decide separately whether to retain normalized versions after a source edit or deletion. The
live provider catalogue remains closed to these tools. Live semantic selection, autonomous
Journey use and the accuracy of model-generated test cases remain untested.
