# Project memory pilot

Experimental branch `codex/unified-project-memory-pilot` started at release commit
`52c8e7e1b54fc98e5f37a9f3ce0cffe59300854f`. The
[earlier qualification](https://github.com/jamil2018/appraisejs-core/blob/7d0a1eda7235a424bf8fc875dd3fd1224130c09b/e2e/project-intelligence.md)
identified different retrieval paths across surfaces. This branch borrows the disposable provider
helpers from that test. It has no dependency on its product code or database.

The [controlled agent trial](agent-memory.md) separately tests typed retrieval in a disposable
copy. Running the pilot in the normal app does not grant tools to any provider.

## Try it

Install the repository lockfile dependencies, generate Prisma Client and install Playwright Chromium.
The browser test sets the pilot flag in an isolated application. No subscription is needed.

```sh
npx playwright test -c e2e/project-memory.playwright.config.ts --repeat-each=2
npx vitest run src/services/project-memory src/actions/project-memory
```

The [browser scenario](project-memory.browser.ts) creates fresh project pairs and a loopback shop.
Only projects, a module, public environment, initial project selection and built-in definitions are
prepared. Chat messages, the case and suite, Journey, approval and observation use real UI actions.
Screenshots go to Playwright's output directory. No test execution is authorized.
For interactive use see the [product guide](../docs/product/chat.md#experimental-project-memory).

## What is shared

The [server action](../src/actions/project-memory/read.ts) checks the opt-in flag and active project.
Each view calls the same [read service](../src/services/project-memory/read.ts). Opening or refreshing
projects the current SQLite source rows into typed evidence and [consolidates versions](../src/services/project-memory/facts.ts).
The original record and its revision remain the authority. There is no second writable database, model
call, background job, schema migration or copied private transcript. This is human-facing retrieval.
There is no automatic insertion into provider requests or the next Journey's approvals.

| Source | Identity, visibility and treatment |
| --- | --- |
| Ordinary Chat | Completed ChatGPT turns for the selected account only. The immediately preceding user message must share the conversation and turn. Attached contexts, records, commands outside the grammar, incomplete turns and model answers supply no assertion. A monetary statement must start with one unambiguous active module name after optional qualifiers. The property, currency, module ID and scope form its identity. |
| Manual test | Active scoped case ID and last edit time, with one active suite and module. The title records test intent. “Established” establishes what the author saved. It supplies no execution or requirement evidence. A later edit replaces the current view, and an archive removes the case from the active list. |
| Journey | [Journey evidence](../src/services/project-memory/journeys.ts) checks the active discovery revision, approval decision and charter digests, the original environment binding, provider account and destination module. A reviewed criterion has a requirement link. Browser checks have a separate verification ID, source and review flag. The pilot omits Journey context if the project has zero or multiple active environments. |
| Correction or conflict | A correction names the same property and explicitly says “Correction,” or “Update,”. Its predecessor remains available under history. A contradictory assertion without that cue is disputed. Repetition does not upgrade authority. A failed recheck can dispute an observation, never rewrite a requirement. |

The read covers up to 40 modules, 40 eligible answer turns, 40 active cases and four current
discoveries with at most six requirements and six checks each. At most 40 rows reach the panel.
The panel signals a limited window. It is not a durable ledger of every prior edit. Old Chat turns
can leave the window, source deletions and scope changes remove eligibility, and a case edit does
not create a historical snapshot here. Follow the source for long-term audit. The pilot does not
interpret arbitrary language, imports, files or provider inferences. It supports a selected ChatGPT
account and locally visible cases. Wider extraction, editable memory, cross-provider sharing or a
new persistence policy would require separate review.

## Browser evidence

The cloud investigation reused the disposable development server between attempts with fresh
projects, browser contexts and loopback shops. The command above starts its own server. The
[Chat double](helpers/intelligence-chat.ts) supplies a local account and responds to user turns
actually present in the outgoing request. Its arithmetic is scripted. The
[Journey double](helpers/journey-design-provider.ts) plans an Explore heading check from a brief
that names the heading and URL. Neither double supplies the contents of the Project memory dialog.
The manual case has a real navigation step. Its title conveys intent and makes no executable
shipping assertion. No model interpreted shipping logic or chose to reuse a rule.

The first complete run used “Correction, free shipping threshold is $75.” in another thread.
Journey `qjy_e8a5f6aa-def4-4d6b-a43b-eebfdfabe251` checked the heading. New Chat and new Journey
returned the following same ordered references. Acme returned only its own $30 assertion.

```text
chat:5aff5704-3a07-4a92-9029-5c766aa5eaf8
check:4fe925c6-774f-479e-9244-6027ab125b86
requirement:309f1842-de1f-44c6-88ff-d0cf93f55bb0:heading
case:f5443f4f-1317-4e44-a936-f1479a8f05c0:2026-12-26T10:27:08.353Z
```

An intervening repeat reached the first two panels, then failed in Journey status after the
approval click. Journey `qjy_e14c7431-cecc-41af-a362-419540beaec6` returned HTTP 500. Prisma logged
an expired transaction in `readBrowserGrant` after 5,823 ms against 5,000 ms while other validation
was running. This does not establish the cause. No timeout, approval or retry behavior changed.

The repeat below used the final runtime, fresh projects and “Correction, free shipping starts at
$75.” Journey `qjy_2995b62c-7dea-47eb-b8b1-a5cd3e693e33` produced the browser check. The heading
was the only approved rule. No shipping threshold was approved. The screenshots show the dialog
itself. Source IDs were compared separately in Playwright against the rendered list and the saved
verification ID.

| Engineer action | Observed in Chromium | Result |
| --- | --- | --- |
| Close the Chat tab, open a [new Journey](evidence/project-memory/initial-journey.png) without repeating the amount | $50 appeared as a provisional user assertion with Reverify | Pass |
| Save a case through the [editor and case list](evidence/project-memory/authoring.png) | $62 appeared as test intent alongside $50 | Pass |
| Approve criteria in a real Journey and inspect a [fresh Chat](evidence/project-memory/chat.png) and [fresh Journey](evidence/project-memory/journey.png) after correction | Same four references below. The requirement and observation stayed distinct. The unrequested 90 dollars banner was absent | Pass |
| Open [history](evidence/project-memory/journey-history.png) | The provisional $75 was current, $50 was superseded and stale | Pass |
| Switch through the sidebar, enter a different rule and start a Journey in [Acme](evidence/project-memory/acme.png) on the same origin | Only $30 appeared | Pass |
| Check unmarked conflicts, repetition, account mismatch, module archive and the disabled flag | Focused service and action tests covered these separately | Pass outside browser |
| Generate a correct shipping test from memory alone | No automatic provider handoff or requirement promotion in this trial | Outside pilot |

```text
chat:546c941f-ff7c-48e9-a343-f4c9ff29cf2b
check:99a506ef-89f8-42b4-ba8f-b0b55eb547ec
requirement:0c185516-ad93-49f7-b401-9049f2b8c6dc:heading
case:784aa41f-4778-46ff-88ed-6c8ed7774675:2026-12-26T10:38:55.461Z
```

For a subsequent authorized live trial, ask the engineer to confirm the threshold and currency
before drafting a brief. Randomize amounts per project, switch accounts and restart. Measure
source accuracy, wrong-scope retrieval, correction handling and boundary cases separately.
A $75 rule in whole dollars calls for comparing $74 to $75 only once the rule is confirmed.
Keep a contradictory banner and a differently named saved case as controls. Evaluate any proposed
provider handoff separately for user consent and the minimum data needed.
