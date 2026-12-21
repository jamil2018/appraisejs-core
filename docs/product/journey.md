# Quality Journey and approvals

## Before you begin

Treat this workflow as a preview. [Connect a provider](chat.md) first. Leaving the composer can discard
unsubmitted edits. Choose an active environment on an owned, disposable site where page reads are safe.

## Review the work

1. Open a new Journey or review a proposed brief in Chat. Try “As a signed-out visitor I can open the
   catalog and see the Products heading. Do not change data.” Check the project, environment, provider,
   model and brief. **Start journey** confirms that brief and enables browser exploration.
2. In **Requirements**, inspect **Browser exploration**, answer open questions and approve the revised
   criteria only if they describe success. Sign-in for exploration does not sign tests in.
   Ask questions in **Message the assistant**. Discussion leaves approval pending. Expand **Review criteria**
   below the reply and use **Request change** for edits or **Approve criteria** to accept that revision.
   If Appraise says the review was not saved, refresh the Journey and check the current criteria before
   trying again. A stale review cannot advance the Journey.
3. In **Scenario design**, compare each proposed action and assertion with the criteria. Resolve unclear
   questions and check exclusions. Approve only the scenarios you intend. **Allow once** covers the exact
   request during that check. Run permission remains separate.
   For a read-only home page check, name the exact heading you expect at the root path. Appraise can
   inspect a matching visible heading without clicking a link or submitting a form. Opening the home page to
   inspect the main area can count as setup for a check such as **The heading “Welcome” appears in the main
   area.** If the approved Local QA home page criteria list both **The root page loads** and a named
   heading in the main area, check that the scenario verifies the root path first and the visible heading
   second. Reaching the root path alone cannot verify the heading. That check gives no coverage for following a link or pressing a button. If no browser check
   matches the approved outcome, the outcome remains unverified. An inspection does not count as a test run.
   For a link visibility check, review the exact link name, page and region. A rule against clicking the link
   can still allow Appraise to inspect a unique, visible link in the main area of the root page. For example,
   **Find the “About” link in the main area** checks visibility without following the link. It gives no
   evidence about the destination. This automatic check supports plain text links in a main element. Links
   with nested markup or an ARIA name need separate review. The generated test checks visibility and
   exact text at the reviewed locator. If Appraise cannot distinguish inspection from an excluded action, the check
   stays unverified.
   For a changing catalog, specify how to pick a record and what should match it. For example, search for
   the first visible product name and verify the same product appears. Supported searches and text filters
   with this rule read the current page on each run. Missing records block the check. Older preparations
   with literal examples keep those values.
4. After preparation, open **Review run permission**. Verify the environment, effects and prepared tests.
   If a binding changed, request a fresh review. Consent only to the reviewed selection.
5. In **Results**, expand each test and compare its [recorded evidence](viewing-reports.md) with the
   requirement. Review uncovered behavior and the assessment before deciding whether to close.
   **Release sign-off preview** shows a passing result only when the sealed run and its prepared operations
   match the approved scenario, including each operation in a reviewed design step. Risk acceptance appears
   only after a report is reviewed and the Journey is closed for that exact run.

### When a passing run leaves a requirement unverified

For a verified root-page heading check, Chromium can record that a visible heading inside the main
landmark matched the approved text. Appraise links this observation to the final assertion in the
Cucumber report. It adds no page text or selector to the observation. The assessment may still flag
missing coverage if the heading is outside the landmark or the observation cannot be matched to this run.

For a supported plain text link, the final assertion can also record a matching visible link in the
main area of the root page. The observation applies only to that link and the reviewed revision.
It gives no evidence about clicking the link or where it leads. A passed text assertion on its own
does not establish that the target was a link.

Earlier reports keep their original evidence. Requesting report changes reuses that evidence.
A fresh run requires fresh permission.

## If progress stops

Reopen the same Journey and read its blocker. If the local runtime changed before discovery started,
use **Refresh and continue** when offered to recheck the public search plan under the existing permissions.
If a discussion message has no reply, **Use last message** restores it for editing. Check the saved
conversation before resending.

If Claude Code’s assessment fails validation and **Review sealed run evidence** appears, open the recorded
steps. Confirm your review only if the results support your assessment. **Save reviewed report** records
your own report and keeps the earlier failure. Closing the Journey requires a separate decision.

Reconnect the original account if required. Keep uncertain
effects paused. A chat reply or independent run cannot advance the Journey. Follow the operator guide for
[design limits](../quality-journey-operator-guide.md#verified-design) and
[safe recovery](../quality-journey-operator-guide.md#pause-cancellation-and-manual-recovery).

## Review affected features

Enter your objective in New Journey. For a local Git project, Appraise checks for shared code changes
while you type. For example, when Search and Checkout use the same changed component, you may see
a Checkout test under **Additional regression coverage**. Expand the shared change to inspect the
commit and both dependency paths. Use **Review test** to inspect the saved case.

Select the checks you want and choose **Include selected**, or choose **Keep original scope**.
You can review the decision again before **Start journey**. Editing the objective resets the decision.
If the evidence changes before confirmation, refresh the suggestions and review them again.
Including a check adds it to planning. You still review the criteria and scenarios before execution.

Each candidate uses its own last verified test revision. A newer Search run does not clear an
outstanding Checkout risk. Suggestions depend on saved tests and traceable source dependencies.
Missing history, unsupported imports or runtime-only connections can leave affected features out.

## Reconcile changes across Journeys

During app-managed Analysis approval, Appraise checks the brief, page route and any explicit Chat mapping against the active project modules. A page can serve multiple features. Journey reuses a locator group for the selected module or creates a separate group without moving the older one. A clear brief such as “Test the Billing feature” can create a missing module. An ambiguous match needs clarification. When no feature can be identified, the existing page, sole module or Journey checks fallback can still be used.

Once an approved scenario becomes a saved test, **Coverage review** compares it with existing cases in the same module. Appraise can reuse an exact active binding. When a new test appears to replace one or more older cases, review each pair separately. The panel refreshes with the Journey. An omitted scenario or a failed run alone does not establish that a test is obsolete.

- **Keep both** dismisses the current comparison until the evidence changes.
- **Archive older test** requires a second confirmation. It keeps runs, reports and bindings intact. A later Journey that needs an archived exact binding stops for review.
- **Mark superseded in coverage** is available when ownership checks prevent archival. Chat can recommend the replacement alongside older results. This option leaves the saved test active and runnable.
- Active runs and collaboration ownership can prevent both changes. Confirmed replacement decisions protect the project and associated cases from permanent deletion. A dismissal alone does not.

During automation and later stages, the panel also shows changes in the affected modules since each case last ran, even when there are no replacement candidates. Suggested retests include matching code edits and direct or transitive imports of shared modules, including imports removed after the test. These suggestions do not start tests or approve replacements. A new test without a run has no independent baseline. The registered checkout at launch may differ from the deployed application.

See [Chat coverage review](chat.md#review-obsolete-tests) for repository evidence and project notes.
