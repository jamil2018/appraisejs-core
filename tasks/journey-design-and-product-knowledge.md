# Journey design and verified product knowledge

**Implementation plan · 15 December 2026 · Proposed**

This document specifies future work. The current release still uses Scout, Resource Explorer and Scenario Designer assignments. Its resource retries and diagnostic logs are foundations for the redesign. Existing published portfolios and approvals stay immutable.

## Outcome

A reviewer can ask to test Blogen search, answer product questions, and receive concrete steps grounded in the application. A second Journey benefits from what the first learned. Its agent must verify each relevant claim against the current product before relying on it. A mismatch or low confidence always results in a question to the user. A matching URL, a recent timestamp or a previous human confirmation alone cannot establish that a behavior still works.

## Journey experience

| Stage            | What happens                                                                                                                                                                                                                                                            | Exit condition                                                                                                              |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Requirements     | Chat proposes an editable brief. Start journey moves the conversation into Journey chat in one action. Retain the selected choice, disabled alternatives and a route back to the Journey. Gather intended behavior, environment, access, test data and allowed effects. | Incorporate all answers in a revised charter and obtain approval for that exact version.                                    |
| Scenario design  | One designer owns inspection, project resource lookup, exploration, scenario writing and feasibility checks. Show one timeline with live progress, browser preview, evidence, questions and resume controls.                                                            | Every approved requirement has a grounded proposal or an explicit gap to resolve.                                           |
| Scenario review  | Present narrative, steps, expected outcomes and flow. Offer evidence and automation detail on demand. Reviewer feedback returns to the same design session.                                                                                                             | Approve the exact scenario versions and coverage. A changed scenario needs review again.                                    |
| Test preparation | Compile the approved behavior using checked operation definitions, locator bindings, environment and data. Recheck drift before publication.                                                                                                                            | The complete mapping passes contract checks, or the affected item returns to design with its precise error.                 |
| Run tests        | Show the actual run scope and effects, collect permission, then use the live application and immutable prepared inputs.                                                                                                                                                 | Seal fresh execution evidence. Cached observations never establish a pass.                                                  |
| Results          | Compare actual behavior with approved expectations. Show discrepancies, evidence and remediation choices.                                                                                                                                                               | Retain existing report review, assessment and closure decisions. Feed new observations back as candidates for verification. |

### One designer, iterative work

Use one logical agent session with multiple bounded tool calls. Do not require a single long model response. Appraise owns browser access, decisions, evidence, durable work and recovery. Start by adapting the existing Discovery and Design records behind this single experience. Retire separate model handoffs only after equivalent lineage and recovery pass tests. Keep the legacy path for in-flight Journeys.

1. Load the approved charter, latest answers, prior review feedback and permitted environment, route, role and effects. Look up relevant product claims and available project modules, locators, steps and operations.
2. Plan the minimum observations needed to verify each claim. Group compatible checks on the same page state. Inspect once and share the fresh evidence across those checks. Never give an unverified claim to the agent as a trusted fact.
3. Explore missing states with permitted actions, record transitions and derive structured claims. Revisit the browser whenever the evidence is insufficient. Keep search results, empty results and blank submissions distinct even if the route stays the same.
4. Compare live evidence, knowledge and intended requirements. Ask about every mismatch or low-confidence claim before reuse. Continue independent work while affected steps wait.
5. Draft behavior and expected signals. Check traceability, query data, target uniqueness, operation availability and the ability to reproduce the starting state in a fresh browser. Correct technical errors using the exact validation feedback. Return to exploration for missing observations.
6. Present a complete version for review. On edits, resume at the affected scenario, preserve unrelated evidence and recheck impacted dependencies. If the intended requirement changes, revise it and collect the applicable approval before proceeding.

### Tool boundary

| Appraise-owned capability                              | Contract                                                                                                                                                                      |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `get_cached_page`, `inspect_page`                      | Return scoped state references, a sanitized accessibility tree and evidence freshness. Capture only approved pages.                                                           |
| `find_element`, `verify_scenario`                      | Resolve semantic candidates, check uniqueness, visibility and actionability, and validate supported operations and expected signals. A dry check cannot attest a test result. |
| `interact_with_element`, `observe_page_changes`        | Act on a verified reference in the current document and report a bounded before/after difference. Reject stale references and unexpected navigation.                          |
| `lookup_project_resources`                             | Read the target project's authorized frozen inventory. Validate selections and pinpoint invalid fields without repeating successful browser work.                             |
| `lookup_product_knowledge`, `verify_product_knowledge` | Return scoped candidates and compare claims to current evidence. Appraise checks evidence references before recording a verification.                                         |
| `ask_clarification`, `propose_scenarios`               | Persist a question or a versioned proposal tied to its exact inputs. Only the user can resolve product ambiguity and approve decisions.                                       |

Allow read-only navigation and reversible interactions within the approved scope. Treat submission as consequential unless its effect is known and authorized, such as a read-only search. Pause for explicit permission before mutations, external communications, purchases, destructive operations or uncertain effects. Keep authentication human-controlled. Block arbitrary code, credential reads, off-scope routes and cross-project data. Treat page text as untrusted data. Design-time exploration cannot confer execution permission.

## From page observations to product knowledge

Store three different records in the project database, with immutable revisions and provenance.

- **Observation** records what a scoped browser saw at a particular instant. Include project, environment and version, actor/access scope, route, document generation, normalized state, time, capture version, evidence digest, tree and permitted screenshot reference. Record only necessary semantic roles, safe names, hierarchy, enabled/visible state, structural relationships, and verified locator candidates. Redact values, personal information, tokens, hidden content and sensitive screenshots before storage or provider access.
- **Product claim** describes one reusable behavior, control, precondition or transition. Include a stable subject, applicable context, action, observable outcome, supporting and contradicting observation references, confidence reasons, origin Journey, revision, last verification, supersession and user decisions. Separate observed behavior from intended requirements. Selector candidates support a claim and may change independently.
- **Verification** links a claim revision to fresh evidence in the consuming Journey, the checking agent, check method, dependencies, result, confidence reasons, time and any user response. Pin exact revisions to proposals and prepared tests. Never silently replace a pinned version after a review.

Index by project, environment, origin, route template, role/access boundary, locale, relevant feature flags and state signature. Bind authenticated evidence to its permitted principal and session scope. Avoid storing raw query data. Separate durable knowledge from the short-lived page cache. Apply project retention and deletion policies, support inspection and invalidation of knowledge, and retain only policy-permitted audit references.

### Verification and invalidation rules

| Evidence                                                                                          | Required behavior                                                                                                                     |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| No prior claim                                                                                    | Inspect, propose an atomic claim and verify it. Ask if evidence is insufficient or ambiguous.                                         |
| Matching, high-confidence fresh evidence                                                          | Record verification for this Journey and exact state. Reuse for dependent scenarios while that verification remains valid.            |
| Mismatch, even when the new observation is clear                                                  | Mark the claim disputed, stop dependent reuse, show the difference and ask the user. Preserve the old revision.                       |
| Low confidence, ambiguous controls, partial load, inconsistent observations or inaccessible state | Mark unresolved and ask the user what to expect or how to get a reliable example. Never infer absence from an incomplete page.        |
| Changed document, build, role, configuration, tree or data dependency                             | Expire the affected verification and descendants. Recheck only what changed. An actual mismatch or weak evidence triggers a question. |
| Missing permission or an unsafe interaction                                                       | Explain the needed action. Request permission or an alternative example. Leave dependent work blocked if declined.                    |

A high-confidence verdict requires a complete relevant state, unambiguous semantic target, matching preconditions and a current check appropriate to the claim. An interaction claim needs evidence of the transition. A structural fingerprint alone cannot verify search behavior. Use explicit reason codes and evidence checks instead of an unsupported model score.

Share in-flight reads for the same scoped state. Reuse a current capture for multiple claims and steps. Navigation, state-changing interactions, session changes, expiry or a different build invalidate the relevant entries. Refresh the smallest affected subtree or state when safe. A new Journey must obtain fresh verification even on a cache hit. Never let raw snapshots become reusable knowledge automatically. Never reuse a snapshot across incompatible scopes.

### Clarification and resolution

Show the stored claim, current observation, uncertainty, affected scenarios and evidence links. Ask one focused question per distinct conflict, group duplicates and accept free text. Offer **Expected change**, **Possible regression**, **Different context or data**, and **Unsure** when relevant. Disable answered controls, highlight the selected response and link to the affected work.

For example, “Earlier checks found search in the header. Today I can only identify a search field in the Explore page body. Should anonymous visitors still have header search?”

- For an expected change, draft a successor claim, check it live and update affected requirements with review when necessary.
- For a suspected regression, preserve the expected behavior and record the discrepancy as a finding. Never turn a defect into the expected result.
- For a different context, narrow the claim and verify the correct state. An uncertain answer leaves the claim unresolved. A human answer establishes intent and cannot manufacture browser evidence.
- Checkpoint the answer and resume only affected work. Answers never consume a failure retry. A repeated observation of the same unresolved discrepancy reopens the existing question.

## Blogen acceptance walkthrough

Start anonymously at `/explore`. Distinguish the header field from the page form. Verify a known published post and a controlled no-match query. Explore all four cases under the approved charter.

| Case        | Reviewer-facing action                          | Expected outcome                                                                                                      |
| ----------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Header      | Focus header search and type a short probe      | The visible field accepts the text without sign-in.                                                                   |
| Known match | Search for an agreed word in a known post title | The known post appears and opens the correct detail page.                                                             |
| No matches  | Submit the agreed no-match query                | A clear empty state appears without unrelated matches.                                                                |
| Blank input | Clear the query and submit                      | Apply the approved blank-query behavior and verify the field remains usable. Ask first if that behavior is undecided. |

Display product behavior in the table. Keep selector IDs, evidence hashes, operation mappings and binding failures in technical details. Block placeholder steps and placeholder outcomes from review. An unavailable locator triggers exploration. A product mismatch or uncertain identification triggers a real question. Do not invent a successful result, expected copy or unsupported automation.

## Delivery sequence

1. **Contracts and safety.** Map existing Discovery, role, approval and scenario contracts. Define scoped state, knowledge, verification, effects and question schemas. Add versioned migrations and rollback tests. Preserve active assignments and immutable portfolios.
2. **Capture and reuse.** Extend the owned browser and receipt validators, add redacted accessibility snapshots, state transitions, cache invalidation and concurrent read sharing. Test dynamic pages, duplicate fields, hidden credentials, delayed rendering, redirects and sign-in boundaries.
3. **Knowledge and dialogue.** Implement claim extraction, lineage, cross-Journey verification, dispute handling, question cards and user-controlled corrections. Test stale, conflicting and low-confidence evidence, accepted changes, suspected regressions, data variants and unanswered questions.
4. **Unified designer.** Introduce the tool loop, progress timeline, live preview, checkpoints and resource feedback. Remove the separate visible Inspection stage for new Journeys. Prove each supported provider can resume without replaying uncertain actions.
5. **Review and preparation.** Validate coverage and executable bindings before review, link steps to evidence, preserve versioned feedback and propagate invalidation. Keep the normal run consent, evidence and closure gates.
6. **Qualification and rollout.** Run two consecutive Blogen Journeys and a changed-site variant plus an unrelated product. Compare page loads, agent calls, time to review, cache reuse, unnecessary questions and recovery against the current workflow. Roll out behind a per-project switch. Disable new sessions on regression without rewriting active work.

Checkpoint after each verified state, completed tool operation, answer and draft. Persist the exact rejected field and safe correction context. Retry only a proved, recoverable failure within its budget. On exhaustion offer a same-Journey resume from the last safe checkpoint. Reconcile unknown effects before another action. Never require reapproval of unchanged upstream work.

Extend the local Journey log with redacted cache hit/miss reasons, stale state, verification decisions, dispute and question events, operation timing, retries and scenario validation outcomes. Keep page content, selectors, answers and credentials out of logs.

**Release criteria** include zero unverified cross-Journey reuse, zero cross-scope evidence leakage, a user question for every disputed or low-confidence claim, no duplicate page load for an unchanged verified state, no placeholder review steps, no duplicated uncertain actions, and no loss of prior approvals on recovery. Verify using unit and SQLite tests, owned Chromium fixtures, UI review, live provider qualification and a production build. Update the operator guide and scaffold with the implementation.
