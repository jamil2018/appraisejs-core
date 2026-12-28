# Chat corrections and Journey reuse

See [retrieval, freshness and capacity](memory-retrieval.md) and the [history follow-up](memory-history.md)
for subsequent controlled replays and build results.

The initial Windows trial and first fix are preserved [below](#initial-trial-and-first-fix).
The independent Windows replay on review merge `0b357b0cf0dec2582ca1a01689034fbe9cd76762`
with feature `e2f3d6137e46c8b884222c455cdaf3d8a2d0c348` recovered A and B. C and D failed.
The second fix continues that feature head. No release merge. **Live retest pending**.

## Second correction matrix

Use [A, B and C verbatim](#initial-trial-and-first-fix), in fresh ordinary Chats on one synthetic
project. Also confirm filter retention from A. Replace the archive rule with B before C.
**D** “On /catalog, selected categories now reset whenever the sorting changes. The prior persistence behavior is obsolete.”

| Case | Reported Windows replay, gpt-6.1-sol | Controlled Chromium after second fix |
| --- | --- | --- |
| A, confirm archive and filter | PASS 4/4 | PASS. Two direct revisions after human clicks. |
| B and stale consent | PASS 3/3. Dispute, withholding, prior grant blocked before dispatch, explicit replacement retained history. | PASS. Same stale grant and confirmation controls. |
| C after B | FAIL 0/3, generic tool rejection | PASS for supplied payload. Three grounded proposals survived an invented fourth. [Local review](evidence/project-memory/recovery/partial.png) permitted keeping B. |
| D, independent mutation | FAIL 0/1, generic tool rejection, old filter eligible | PASS for containment. Deliberately nonliteral proposal rejected, **0 automatic facts**. The answer survived. [Source review](evidence/project-memory/recovery/recovery.png) survived reload. The old filter and unconfirmed alternative were absent from fresh Journey selection. Archive stayed eligible. |
| D replacement | BLOCKED by rejection | PASS. Explicit local confirmation created a direct successor using the engineer's own sentence. Only then did the new value appear as established. |
| Absent call and alternate wording | Unverified | PASS. A colored-label detail kept both rules available. A persistence change with no call held the rule for local review. Keeping it released the hold. |
| Wrong relation, divergent labels | Unverified | PASS. A [NEW proposal](evidence/project-memory/recovery/misclassified.png) with shared terms stayed provisional. Only the implicated prior assertion was withheld. |
| Invalid wrappers or mixed actions | Not inspected | PASS in transport tests. Rejected without executing. A completed, offered, singleton capture is required for partial acceptance. |
| Live extraction after this change | **BLOCKED** pending authorized replay | Simulated calls cannot establish model recall. |

Reported replay total **7/11**. The old archive ID was
`be99da8900eb6381e11f51fc6d68d1e66ed3fe46053ef318f3280903131fea55`.
B source `8be630f9-58f5-4b2a-9465-5f364873633a`, candidate
`48e6717738a42b387b7192aaff17219cbb64e02fa965412c226951b2dfeddcd3` and replacement
`3d5fb556c7a28faa1cab03aae2fd00ef216c2a841cde86e1a24eec2c28c7936c`.
C source `def2a6fe-17fb-4ada-984c-a706dd50d670`. D source
`74fe50a4-0a87-442e-ae64-cd16216c90b2`, still-eligible prior
`e8b5fb5fc6cd4b5d8be45aac0e0343b02dfcde51416ff4f144d0552a05a33f19`.

### Diagnosis and reproduction

The prior Chat handler mapped multiple failures to `invalid_tool`. A malformed wrapper, mixed
actions, the shared 2,048-character argument decoder or any one failed schema, quote, route,
label, safety or anchor check could reject the complete response. The live arguments were
never inspected. Neither the exact branch nor even the requested tool name is known.
The new [contract](../docs/chat-project-tools.md#project-memory-requests) isolates capture parsing,
keeps usable replies, rejects invalid siblings individually and displays fixed categories.
No provider retries, raw argument logging, new grants or automatic confirmation.

Run the [same command](#reproduction-and-evidence) with `-g "capture recovery"` for the focused
case. A scripted provider supplies the payloads. The [SQLite projection](evidence/project-memory/recovery/ledger.json)
and screenshots reflect actual app behavior. On the feature baseline, C with one bad sibling
and D with ungrounded items produced the generic error and [left the filter selectable](evidence/project-memory/recovery/escaped.png).
The first attempt hit a duplicate locator. The corrected baseline then failed the intended
exclusion check. An early script matched the shared opening of A and D and supplied A's four
items to D. That also affected the first post-change run, which stopped at the unrelated-message
control. The final script distinguishes those inputs and deliberately gives D one unsupported
paraphrase. These simulations reproduce failure modes only.

The fallback checks strong lexical overlap with a direct assertion on the exact page and account.
It can miss synonyms, short excerpts, questions and changes in ineligible or failed turns.
It can also flag a paraphrase or an unrelated shared predicate. Review the full source before
replacing. It does not backfill older failed turns, alter requirements or infer behavior.
If a call fails protocol validation or there is no match, explicitly review **Project memory**
and correct the old assertion before reuse.

### Independent follow-up

The latest Windows counter is **26/40**. Cloud used **zero**. Reserve the remaining 14 requests
for Gary's independently authorized Windows replay only. Count catalog, responses, discovery
and retries. Stop at the limit. Use only disposable data. Repeat A through D, record category
codes, source IDs and proposal counts, test stale authorization and check Journey eligibility
before and after human resolution. Score omitted facts as misses even if recovery works.
Do not collect raw arguments or credentials. No live execution verdict is claimed.

## Initial trial and first fix

The reported Windows trial used synthetic data with ChatGPT on the local review merge
`6621ffc14c48799e278641b7b60ff9f926a02a04` (release `47bbb8c` and memory
`8b2d6e41604bd217f1319b7cea0cc0bd3ffd0c75`). The correction work continues that memory head
on its original [release base](project-memory.md). No release changes were merged here.

Send each message in a fresh ordinary Chat on the same project. After A confirm only the
archive assertion. B and C use different wording. Do not manually link them before the check.

- **A** “On /catalog, products remain hidden until a curator publishes them. Filters preserve selected categories when sorting changes. Archived collections never appear in browse results. Regional availability might control the preview badge, but we have not verified it.”
- **B** “Correction for /catalog: archived collections now appear only to curators. Public visitors still cannot see archived collections. The preview badge may depend on region, but that remains uncertain.”
- **C** “We changed the catalogue behavior for /catalog. Archived collections now appear only to curator accounts, while every public visitor still sees no archived collections. Our previous blanket exclusion rule is obsolete.”

| Scenario | Windows before fix | Controlled browser after fix |
| --- | --- | --- |
| A, including negation and uncertainty | PASS. 4/4, three assertions and one inference, provisional. Confirmation created a direct successor. | PASS. Four scripted claims saved. Only the three assertions have confirmation buttons. |
| B, ordinary response but no capture | FAIL. 0/3, old assertion still established. | PASS. Two assertions and one inference saved. The exception raised a [local dispute](evidence/project-memory/corrections/suite-B.png). |
| C, changed labels and split rule | FAIL. 3/3 provisional, no link to the old exclusion. | PASS. Three proposals persisted. Both B and C linked to A by exact local IDs. No replacement until a person resolves the alternatives. |
| Fresh Journey after C | FAIL. The obsolete direct assertion was still selectable. | PASS. Old ID absent, [warning visible](evidence/project-memory/corrections/suite-selector.png). The only selected field returned was the unconfirmed C visibility assertion. Clarification, no checks. |
| Dispatch an earlier grant after B | Not tested live. | PASS. A second open tab authorized the old assertion before B. Dispatch after B was refused. No lookup for that ID in the fixture log. |
| Explicit replacement | BLOCKED by missing links. | PASS. Dismissed the B link and confirmed C on screen. Reload showed the old assertion in history. The new direct revision references A and C's message. Only this human choice restored a confirmed expectation. |
| Separate project and changed route | PASS. Empty on the other project and on /preview. | PASS. Changing the URL closed the selection. Reopening showed zero eligible entries. The unrelated reports project had no /catalog entries. |
| Unconfirmed filter, revoke | PASS. Clarification with citation, no checks or start. Revocation prevented inference. | Equivalent provisional and revoke controls in [ordinary Chat](memory-normal.browser.ts). |
| Discovery, retention and unrelated changes | Not tested live. | PASS. The [reports case](evidence/project-memory/corrections/reports.json) used names-only discovery then capture. A PDF capability and a different report type left the old retention rule intact. A change to retention held only that rule. |
| Forget or decline a correction | Not tested live. | PASS. [Missing evidence](evidence/project-memory/corrections/forgotten.png) left the hold in place. Keeping the original restored it. Declining a subsequent same-key change retired the proposal. The independently confirmed format remained available. |

Original Windows revision IDs for comparison

- A, confirmed `collections · exclusion` — `c2b243f635a7e7a1d3cc66261430cac0e8485fc22d2a3576b4ef13e71253d9e6`
- C, `Archivedcollections · Visibility` — `247b25930ca8abb8d88fea3de96f102c7cf2d7bf62bc30468a15c79b63bbd3f1`
- C, `Publicvisitors · Visibility` — `27aec015c12500789b48a67ecc6f4330641321a215c90607fbe41fa0049e5234`
- C, `Blanketexclusion · Status` — `35350b464c89b2496d660a7d18efed72eb322b745cf278ed9f1e0a363048cd75`

## Reproduction and evidence

Use the [disposable Playwright setup](project-memory.md) with local Chromium and the project's
normal dependencies. Run the focused scenarios from the repository root.

```sh
npx playwright test -c e2e/project-memory.playwright.config.ts memory-corrections --workers=1
```

The [browser spec](memory-corrections.browser.ts) creates only disposable project roots and
environments directly. It uses real Chat sends, ordinary provider tool validation, journal
transactions, local review actions, Journey selection and one-request grants. The
[transport double](helpers/memory-provider.ts) scripts extraction, names-only discovery and
clarification. It does not read SQLite or receive prior assertions on ordinary sends. Synthetic
fact counts measure handling of the script, not live model accuracy. Receipt JSON includes decoded
tool arguments and read-only end-state projections. Status and shareability are computed on read.

- **Baseline failure** on the original memory head, with only the fixture and test added.
  The [B response](evidence/project-memory/corrections/before-B.png) had no review control.
  The [selector](evidence/project-memory/corrections/before-selector.png) was scrollable. Its
  [full text and SQLite rows](evidence/project-memory/corrections/catalog-before.json) show the old
  ESTABLISHED ID. The absence assertion failed as expected.
- **First implementation attempt** reached clarification but the test timed out looking for a panel
  that correctly closed on the /preview edit. The reports scenario passed. The test now asserts
  closure, explicitly reopens the panel and checks the new scope. That first attempt remains failed.
- **Fresh reruns** passed both flows after correcting the test. The final expanded cases include
  a second confirmed property, a clipped original excerpt and same-key rejection.
  [Catalog calls, selection and ledger](evidence/project-memory/corrections/catalog-suite.json)
  and [reports calls and ledger](evidence/project-memory/corrections/reports.json) are from the
  expanded run. The development server also logged aborted connections around navigation between
  pages. The log did not establish which request was aborted.

### Control for independent requirements

The [shipping retest](evidence/project-memory/corrections/shipping.json) held the two observed
quotes constant. The provider received the same two scoped IDs for both queries. With approval
withheld the result was clarification only. Adding the human-approved $75 criterion produced
the $74 and $75 checks in Chat and a new Journey. The saved analysis at review references the
criterion ID in both requirements and has matching obligations. The earlier Appraise verifications
cover the heading. Independent Playwright saw free shipping at $74 (**FAIL**, paid expected) and
$75 (match). The test detects the deliberately defective target. No app-native price verdict
was recorded.

### First fix verification

All six cases in the controlled Chromium suite passed in one run with fresh projects. This
included [Topology and invitation](memory-topology.browser.ts) with manual test edits, cross-surface
citations, same control on two pages, a separate project and an unconfirmed inference. The
[SQLite correction checks](../src/services/project-memory/chat-capture.sqlite.integration.test.ts)
exercise scope isolation, forged candidate rejection, history revocation and opaque pointers.
The [provider tests](../src/services/conversation/chatgpt-reply-provider.test.ts) exercise
prose plus capture, discovery and rejection after project operations. The [consent checks](../src/services/project-memory/consent.test.ts)
exercise exact returned IDs, wrong scope, changed bindings, revoke and replay.

The production build, template preparation and migrations, harness, documentation links, CI
declaration checks, operation drift and projection checks, coordinator reference, generated
artifacts and staged lint and complexity gates passed locally. React Doctor passed with advisory
findings about labels, state updates and repeated array iteration. No remote CI run is claimed.

Two test attempts need separate interpretation. The first 15-file run overlapped the build
and browser checks. It passed 168/169, with the DIRECT approval test exceeding its unchanged
30-second limit. The two-case approval file passed in isolation and in the next combined run.
That next run failed the CLAUDE_CODE regression selection form case, which had passed in the
first run. Its full 25-test file passed separately with unchanged code. These results are
local checks with controlled providers. They do not establish a consistently green combined run.
The independent review identified punctuation, same-key dismissal, property isolation and
pointer retention issues, all addressed before the expanded run. The optional local swarm
record could not be finalized because the host did not attest the judge's isolated context.

## Failure mechanisms and limits

1. The old path scanner included the trailing colon in `/catalog:`. The invalid route suppressed
   the tool before the model answered. This is reproducible without assuming the live model's
   intent. Internal colons, multiple paths, query strings and sensitive messages remain ineligible.
   An eligible terminal capture can now follow names-only discovery or assistant prose. No extra
   model call is scheduled. Capture after a project operation and mixed action batches stay blocked.
2. Exact subject/property equality missed renamed concepts. The [typed contract](../docs/chat-project-tools.md#project-memory-requests)
   distinguishes replacement and exception from complementary detail. A local match creates an
   opaque link between exact assertion revisions. A consented correction draft can also refer to
   an exact returned ID despite renamed labels. It cannot approve or save.
3. Pending direct assertions are disputed and excluded from evidence selection, including stale
   authorizations. Human review is local. Only explicit confirmation creates a direct successor.
   A provisional claim, observation or delegated decision cannot approve a Journey criterion.
   An independently approved requirement must still be changed through its own review path.

The first matcher needed a typed change and an exact identity or specific shared multiword anchor.
It can miss synonyms, single-word anchors, unsupported routes, nonliteral fragments, absent tool
calls and incorrect classifications. It can flag unrelated properties when even the property labels
differ. Existing unlinked legacy rows are not rewritten. Re-submit a changed rule or use
[Record and Corrects](../docs/product/chat.md#project-memory) to review those rows before reuse.
No new schema, provider grant, backfill or background inference is included.
