# Quality Journey and approvals

## Before you begin

[Connect a provider](chat.md) first. The **Chat** and **Journey** switch keeps your text, autonomy and explicit model choices
in the same project and tab. Untouched choices follow the [defaults](settings.md) for each mode. [See how Journey-only choices work](chat.md#start-locally).
Reloading or changing projects clears the unsent draft and its choices. Use **+** to attach a text file to the
Journey. Switching modes discards that attachment. Choose an active environment on an owned, disposable site where page reads are safe.

Open the model name to [choose an effort level](chat.md#choose-a-model-and-effort) before starting.
The Journey saves this setting with the brief.

## Review the work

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
