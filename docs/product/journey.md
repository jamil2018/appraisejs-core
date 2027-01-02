# Quality Journey and approvals

## Before you begin

[Connect a provider](chat.md) first. The **Chat** and **Journey** switch keeps your text, autonomy and explicit model choices
in the same project and tab. Untouched choices follow the [defaults](settings.md) for each mode. [See how Journey-only choices work](chat.md#start-locally).
Switching projects keeps separate drafts in this tab. Reloading clears them. Use **+** to attach a text file to the
Journey. Switching modes discards that attachment. Choose an active environment on an owned, disposable site where page reads are safe.

Open the model name to [choose an effort level](chat.md#choose-a-model-and-effort) before starting.
The Journey saves this setting with the brief.

## Interrupted criteria review

If ChatGPT disconnects while drafting criteria, reopen the same Journey. Once the previous worker’s lease
expires, **Start new analysis request** can appear if there is no saved reply to recover. This sends your
existing brief and review input again. The previous request stays marked unknown and both requests may
count toward usage. Review the new criteria before continuing.

## Understandings

AppraiseJS saves each project’s understandings in SQLite. Approving an analysis records expected behaviors.
Completing Discovery adds observations and feature relationships. A behavior can share evidence across Journeys when both
sources identify the same feature and interaction. For example, **Explore → Article filtering** and
**Global search → Header results** keep separate outcomes even if both tests look for the same article.
Autocomplete and submitted results are also separate interactions. Open the list or a graph node to see the full path.

Identical statements can group within that scope. Reworded behaviors also require an explicit match from
the Scout. A generic label, multiple possible paths or missing context keeps behaviors separate across Journeys.
A blocked or failed check stays with the interaction it exercised. Each grouped entry retains its original source links.
The view checks current approvals, revisions and test evidence
when it opens. It does not call an AI provider to refresh the page or turn ordinary chat messages into facts.

Open **Workspace → Understandings** to search the active project’s approved requirements and browser observations.
In **Graph**, hover over an item to trace its connections. Click or tap to inspect the full text and open its sources.
Each feature branches into individual behaviors and facts. For example, entering a search query and opening a result
can appear as siblings under Search. Subfeatures start collapsed. Open a node marked **+** and choose **Expand branch**
to reveal its children. Click the canvas to clear the emphasis. Search expands matching paths.
Appraise-managed agents use **Understandings** as shared project memory. Analysis can highlight gaps in your brief.
During Discovery the resource explorer can match familiar terms to available resources. Scenario design can suggest
relevant cases within the approved scope. Automation uses the same terminology while preserving approved steps.
When Appraise has prepared every coverage check for a dynamic search, the agent selects the issued scenarios
and explains coverage. Appraise keeps their actions and assertions intact for review.
Initial triage uses sealed execution evidence. Follow-up investigations record a separate assessment.
For live search on a public page, the sealed report can include the exact search text, including trailing spaces,
and the matching suggestion or empty message. The Triager can use these values to confirm coverage.
A successful field comparison alone does not establish what appeared in the results.
**Test passed · Coverage unconfirmed** links to a passing test when triage could not establish
that the result proves the requirement. The behavior stays unverified.

Before the first execution and before deciding on any scenario in a managed review, choose **From Understandings → Suggest regressions**.
The Scenario Designer compares the draft against up to ten relevant observations and tested behaviors.
Expand a feature name to see the source. Select the comparisons you want and choose **Revise criteria**.
This preserves the old draft and sends the selected actions, expectations and sources back for criteria review.
Open **Selected regressions** in the Journey to revisit the requested changes and sources. Unselected suggestions are temporary. Check the revised criteria before approving them. A prior failure can
motivate a check without determining what should pass.

For public titles, supported comparisons include the longest word (first on a tie), that word with its next
neighbor (previous if last), one trailing space, and replacing hyphens with spaces. If the required data is
unavailable, a distinct comparison cannot be verified. Check the starting page and any reported gaps.
The runner uses approved rules and fresh public data without consulting a model.

The Scout receives up to 24 relevant summaries. Other standard managed assignments receive up to eight. Summaries are selected
by matching the task to statements, labels, feature paths and relationships in this project. Matches in feature paths
carry more weight so the relevant interaction surfaces first. Entries marked
**Needs review** are excluded. Opening the graph or retrieving memory makes no additional provider request.
Execution reads the approved test capsule. Changing an understanding cannot change an approved assertion,
supply test data, grant consent or affect a running test.

During Discovery, the Scout can reuse existing
features, extend the hierarchy and flag outdated or contradictory statements. **Needs review** also appears when
the wording of a requirement changes at the same Journey anchor. Inspect the source links to check the evidence.
Flags do not change test outcomes.
Hover to preview details. Click to pin them, then press Escape or click outside to dismiss.
Dashed lines show which feature opens, uses or requires another, or which behaviors passed together.
Older Journeys remain readable from their current evidence. Ungrouped entries stay under the project. Sources appear in each item’s details.
The graph shows the current page of search results. Use **List** to read them in sequence.

Understandings shows the latest evidence for each behavior as soon as a sealed report is available.
**Verified** means the covered example passed. **Verification blocked** means the check could not evaluate the app.
**Inconclusive** means the run failed and the cause is uncertain. **Potential regression** flags either a failure
attributed to the app or an inconclusive run whose approved Discovery check also missed the expected result.
In the latter case the dated run still says **Inconclusive**.
A requirement can remain verified when a scenario for another requirement fails in the same run.
When scenarios share a requirement, a passing check keeps its own **Test passed · Coverage unconfirmed**
link. A failed or blocked sibling still determines the overall status. Open the dated scenario links to
compare results with earlier runs. Agent summaries include the evidence state and omit raw reports and run IDs.

**Expected behavior** lists approved requirements without that evidence. **Observed facts** lists visible controls captured during
completed Discovery. Follow a source link to inspect the original requirement or observation. Repeated statements
share a single entry. Drafts and superseded revisions stay in the Journey.

## Review the work

For repository tests, review the agent’s choice of fixed expectations or a
[live reference page](collaboration.md#check-current-public-data) with the scenario.
Request a change before approval if you want a different source.

Each stage reads the same way with every provider. It opens with what is starting, lists the steps taken and
what the agent noticed, and closes with the outcome Appraise saved. The number of findings varies with the
model. They are the agent's notes, so check the saved criteria, scenarios and results before you approve.

1. Open a new Journey or review a proposed brief in Chat. Try “As a signed-out visitor I can open the
   catalog and see the Products heading. Do not change data.” Check the project, environment, provider,
   model and brief. **Start journey** confirms that brief and enables browser exploration. Your AI provider
   then receives the visible text of the signed-out pages that Appraise explores, without anything that looks like a password or token. In Chat you can also type **Start journey**.
   The Journey view opens straight away and shows that it is preparing. If the start fails, the view gives the reason, with
   **Try again** and **Edit brief**.
2. While Appraise explores, the Journey shows its browser live and outlines what the agent is looking at.
   The picture stays in memory on your computer. It isn't saved or sent to the provider. Signed-in and account pages
   stay covered until you choose **Show page**.
   In **Requirements**, answer open questions and approve the revised
   criteria only if they describe success. Design checks and tests start signed out, even after you sign in for exploration.
   Ask questions in **Message the assistant**. Discussion leaves approval pending. Open
   **Pages explored** to see which pages Appraise read. Expand **Review criteria**
   below the reply and use the pencil beside an item for edits or **Approve criteria** to accept that revision.
   A Journey can cover up to eight pages of one site. Give the full URL of the first page. A path alone
   starts exploration at the environment URL. Add other paths from that site, such as “Check the cart at
   https://shop.example/cart, /cart/empty and /cart/full”. Each criterion names its page, and **Pages to
   check** lists them all before you approve. Each test starts on one page and takes one action, which can
   follow a link to another page. If the review lists criteria Appraise can’t check, choose **Ask for
   criteria Appraise can check** and approve the next version.
3. In **Scenario design**, compare each proposed action and assertion with the criteria. Resolve unclear
   questions and check exclusions. Approve only the scenarios you intend. A scenario that
   changes data, such as adding an item to a cart, says so. Design checks never send that change.
   **Details** shows how each scenario proves its criteria.
   Check **Proposed test placement** before approving. Managed preparation groups approved checks
   on the same page or for the same requirements within their reviewed module. A separate module
   must be compatible in Discovery and bound to the scenario. When equivalent revisions propose
   sharing one saved test, preparation verifies that all bound Actions and inputs match.
   Groups that check live search suggestions use **Live search** for the suite and **Live results**
   for the test titles so you can distinguish them from searches that require submission.
   Ask for changes to correct the placement.
   A retry of the same preparation keeps the original tests. A separate Journey cannot adopt another Journey’s group. Preparation stops if it would have to change group membership
   or create a conflicting name.
   If a newer version is available, choose **Load latest Journey**. Review actions stay disabled
   until you can see the current scenarios. Recheck the pending count before deciding.
   Open **Ask for changes** to send feedback or reject scenarios. Open **Comments** to leave a note with
   **Comment on this scenario** or **Comment on all scenarios**. Mark it as a **Blocking comment** if it
   must be addressed before approval.
   For a changing catalog, specify how to pick a record and what should match it. For example, search for
   the first visible product name and verify the same product appears. Supported searches and text filters
   with this rule read the current page when the tests run. Before a [selective retry](viewing-reports.md#retrying-a-selected-check),
   discovery can stop if the original example is gone. Missing records block the check. Older preparations
   with literal examples keep those values. For live filtering, say that results change while typing
   without pressing Enter. For an empty result, ask for a term absent from current records. If you name
   a specific search term, Appraise may ask you to confirm public examples before it checks the page.
4. After preparation, use **Open scenario** or **View flow** to inspect the saved case.
   When several approvals share one test, choose the revision you want. Both views keep its approved steps and source history.
   Journey locks allow inspection. **Inspect prepared actions** shows the ordered Action functions
   for each planned step. A step may expand into multiple operations.
   To run the checks, choose **Review run permission**, or type it in the Journey's chat. Verify the environment, the tests
   and which of them change data. **Details** lists the browser and the exact operations.
   If a binding changed, request a fresh review. Consent only to the reviewed selection.
   Ordinary steps run on their own. When a test is about to change data, the run pauses and shows the exact
   request in the **Run cockpit**. Choose **Allow once** to send it or **Don’t allow** to stop that test.
   Without an answer in ten minutes, the change is not sent. Orders, payments and deletions
   work the same way and are marked as hard to undo.
5. In **Results**, expand each test and compare its [recorded evidence](viewing-reports.md) with the
   requirement. Review uncovered behavior and the assessment before deciding whether to close.
6. After closure, check the [Journey Report](viewing-reports.md#journey-reports) for the decision,
   generated tests, run history, timing and unresolved items by requirement. Choose **View Journey timeline** for the original reviews.

## Choose how much Appraise does on its own

Native Journeys always **Ask at each step**. Approve the scenarios, review the source and grant permission
for the selected environment separately. Automatic approvals from earlier workspaces do not grant native permission.

In compatibility workspaces, set **Autonomy** in the Chat or Journey composer. The initial setting is **Ask at each step**. Switching modes keeps your choice.
A checkmark shows the current setting. Select **Learn more** for details about when Appraise always pauses.

| Setting                | Criteria, scenarios and first test run | Changes to data      |
| ---------------------- | -------------------------------------- | -------------------- |
| **Ask at each step**   | You approve each one                   | Each test asks first |
| **Ask before changes** | Appraise approves and starts them      | Each test asks first |
| **Full autonomy**      | Appraise approves and starts them      | Sent without asking  |

**Full autonomy** lets tests place orders, make payments and delete things without asking. Some of that may be
impossible to undo, so use it only where that is acceptable. The control stays highlighted while it is on.

The setting in Chat applies to Journeys you start from that chat. In an open Journey you can change it at any time.
Raising it takes a review that is waiting, and full autonomy also sends a change that is waiting. Lowering it applies
from the next review or change. The Journey conversation notes each step Appraise took and each change it sent.

At every setting, Appraise stops for questions, sign-in, personal details, criteria it can’t check, reruns and the
final report. Exported tests don’t use this setting. They [skip changes](running-tests.md) unless you allow them.

## If progress stops

Reopen the same Journey and read its blocker. If the local runtime changed before discovery started,
use **Refresh and continue** when offered to recheck the public search plan under the existing permissions.
If a discussion message has no reply, **Use last message** restores it for editing. Check the saved
conversation before resending.

Reconnect the original account if required. Keep uncertain
effects paused. A chat reply or independent run cannot advance the Journey. Follow the operator guide for
[design limits](../quality-journey-operator-guide.md#verified-design) and
[safe recovery](../quality-journey-operator-guide.md#pause-cancellation-and-manual-recovery).

## Review affected features

Enter your objective in New Journey. For a local Git project, Appraise checks for shared code changes
while you type. For example, when Search and Checkout use the same changed component, you may see
a Checkout test under **Additional regression coverage**. Expand the shared change to inspect the
commit and both dependency paths. Use **Review test** to inspect the saved test scenario.

Select the checks you want and choose **Include selected**, or choose **Keep original scope**.
You can review the decision again before **Start journey**. Editing the objective resets the decision.
If the evidence changes before confirmation, refresh the suggestions and review them again.
Including a check adds it to planning. You still review the criteria and scenarios before execution.

Each candidate uses its own last verified test revision. A newer Search run does not clear an
outstanding Checkout risk. Suggestions depend on saved tests and traceable source dependencies.
Missing history, unsupported imports or runtime-only connections can leave affected features out.

## Reconcile changes across Journeys

During app-managed Analysis approval, Appraise checks the brief, page route and any explicit Chat mapping against the active project modules. A page can serve multiple features. Journey reuses a locator group for the selected module or creates a separate group without moving the older one. A clear brief such as “Test the Billing feature” can create a missing module. An ambiguous match needs clarification. When no feature can be identified, the existing page, sole module or Journey checks fallback can still be used.

Once an approved scenario becomes a saved test, **Coverage review** compares it with existing test scenarios in the same module. Appraise can reuse an exact active binding. When a new test appears to replace one or more older test scenarios, review each pair separately. The panel refreshes with the Journey. An omitted scenario or a failed run alone does not establish that a test is obsolete.

- **Keep both** dismisses the current comparison until the evidence changes.
- **Archive older test** requires a second confirmation. It keeps runs, reports and bindings intact. A later Journey that needs an archived exact binding stops for review.
- **Mark superseded in coverage** is available when ownership checks prevent archival. Chat can recommend the replacement alongside older results. This option leaves the saved test active and runnable.
- Active runs and collaboration ownership can prevent both changes. Confirmed replacement decisions protect the project and associated test scenarios from permanent deletion. A dismissal alone does not.

During automation and later stages, the panel also shows changes in the affected modules since each test scenario last ran, even when there are no replacement candidates. Suggested retests include matching code edits and direct or transitive imports of shared modules, including imports removed after the test. These suggestions do not start tests or approve replacements. A new test without a run has no independent baseline. The registered checkout at launch may differ from the deployed application.

See [Chat coverage review](chat.md#review-obsolete-tests) for repository evidence and project notes.

## Investigating an inconclusive result

In **Results**, choose the inconclusive scenario and select **Investigate failure**. With **Ask before
changes** or **Full autonomy**, eligible checks start after managed triage. An older investigation can be
revisited with **Investigate again**. Each failed scenario has its own history.

The Investigator receives the approved scenario, relevant requirements, a summary of the sealed run
and related Understandings. It chooses experiments and adapts to what it observes. After reproducing the failure it looks for
comparable successes and the conditions that change the outcome. The initial allowance of six checks
grows with new evidence, up to 18 checks across nine planning rounds. Repetition, permission limits,
elapsed time or a lack of useful comparisons can end the investigation sooner.
With browser rechecks enabled, each experiment starts signed out on an approved public page.
If a scenario names a starting page, the Investigator checks that page against the current permission
and approved Discovery scope. It skips browser checks when the page is unavailable. An explicit empty
suggestion list is separate evidence from a missing signal or a submitted search.
The agent
can inspect visible content and controls, enter public values, submit supported read-only forms or
activate a safe control. It cannot use saved credentials, modify data or run arbitrary scripts.
Without browser access it can review the supplied evidence.

A separate Triager compares the observations with the approved expectation. The investigation shows
why it stopped. Select a numbered check under an observation to see the supporting experiment.
Each distinct behavior can appear in Understandings with its own citations and confidence.
Those observations can remain useful even when the original failure is inconclusive. **Understandings** shows the
assessment alongside the original run. A reproduced defect identifies behavior that failed the approved
expectation. The technical cause may still be unknown. Investigations that lack reliable evidence stay
inconclusive.

Use **Retry investigation** to retry an interrupted or inconclusive investigation up to twice. The original test, run, report and
review decision remain unchanged.

If cleanup is uncertain, Appraise holds the worker and blocks retries, resume and coordinator transfer.
Keep the original host open so it can check the interrupted request for late cleanup confirmation.
Reload Results after confirmation. If the host lost contact with the provider, keep the Journey paused
and follow [manual recovery](../quality-journey-operator-guide.md#pause-cancellation-and-manual-recovery).
Waiting or restarting alone cannot establish cleanup.
