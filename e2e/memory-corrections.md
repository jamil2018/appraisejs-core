# Chat corrections and Journey reuse

The Windows trial found three failures. A colon after a page name could prevent capture entirely.
A correction with new labels could miss the confirmed assertion. Journey could then offer the
obsolete assertion as established. The controlled browser retest covers each failure and both
human decisions. Live revalidation is still required.

## Inputs and live evidence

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

### Verification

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

The matcher needs a typed change and an exact identity or specific shared multiword anchor.
It can miss synonyms, single-word anchors, unsupported routes, nonliteral fragments, absent tool
calls and incorrect classifications. It can flag unrelated properties when even the property labels
differ. Existing unlinked legacy rows are not rewritten. Re-submit a changed rule or use
[Record and Corrects](../docs/product/chat.md#project-memory) to review those rows before reuse.
No new schema, provider grant, backfill or background inference is included.

## Authorized local follow-up

Windows consumed **14 of 20** requests (seven catalog, three WebSocket and four HTTP response
transports). Cloud used **zero** live requests. The separate authorized local operator must count
every transport including discovery, catalog and retries, and stop at six remaining or sooner.
Use disposable local data and the same account, project and route. Prioritize B against a
confirmed A, inspect the typed call and stored dispute locally, then C and the fresh selector if
budget permits. Record any omitted capture as a miss even if the prose is accurate. Verify
replacement history and route isolation locally. Leave further checks blocked if budget runs out.
Do not start a real Journey or spend more without separate authorization. No live end-to-end
execution verdict, concurrent Forget proof, multi-surface import or broader mutation result is claimed.
