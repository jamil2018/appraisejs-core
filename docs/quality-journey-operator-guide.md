# Quality Journey operator guide

Quality Journeys use Appraise-owned managed hosting. Open the selected Journey in Appraise and use its recorded stage,
blockers, review decisions, and operational controls as the source of truth. A separate agent message or independent
Test Run does not advance a Journey. See [lifecycle flow](agent-lifecycle-flow.md) and
[hosting/session contracts](quality-journey-host-sessions.md).

Start from one brief. Describe what should happen, choose a provider and model, and set its effort if you want
to change the default. You can attach one small `.txt`, `.md`, or `.json` file. The composer keeps edits local
while you work and saves the brief when you leave it inside Appraise. **Save draft** saves immediately, including
before a tab close or reload. **Start journey** saves the latest brief before starting. When the selected provider
needs setup, the link opens a guide for that provider and returns to the saved brief. On the Journey page, answer the current question or review the suggested
tests. **History** holds the original brief and prior work.

## Start a local server with managed workers

On a supported Mac, select **Codex**, **Claude Code**, or **Cursor** in the Journey brief. The **Model** field shows
options reported by the selected provider's CLI. The saved Journey retains its provider and model across pause and
reconnect. Reasoning effort can be selected separately for Codex and Claude Code. Cursor includes it in its model
variants. The project chat's lookup provider is selected separately.

The local Appraise server starts checking provider connections and loading model choices in the background at startup.
It checks connections about every two minutes and refreshes connected model lists about every five minutes. Changes
made through provider setup refresh the affected cache. Journey pages use the latest cached choices and can open
while the first check is still running. An open composer checks for cached updates every five seconds while visible
and when you return to its tab. Connection and model updates preserve your brief and selections. Starting a Journey
or dispatching work still checks the provider directly.

Codex is enabled for all managed Journey stages by default. It uses the existing Codex CLI login on the machine hosting
AppraiseJS. Start from the migrated AppraiseJS project directory with the project's configured database.
Compatible ChatGPT desktop updates are recognized through the bundled CLI's OpenAI signature and supported `exec`
options. Appraise checks the staged bundle before passing it the Journey input or local login.

```sh
node scripts/start-local.mjs dev --hostname 127.0.0.1 --port 35968
```

To use Claude Code, [install the native macOS CLI](design/chat-first/provider-proof.md#enable-claude-code-on-macos)
and start Appraise on loopback with `APPRAISE_LOCAL_CLAUDE_JOURNEY_ENABLED=true`. Appraise verifies Anthropic's
signature and the required CLI options. Choose **Claude Code** in the brief.
Appraise opens the provider's setup guide if sign-in is needed. A connected Claude Code profile can serve both
project lookups and managed Journeys. Recovering or reconnecting an interrupted attempt preserves the original
provider and attempt.

For Cursor, [connect your Cursor account](design/chat-first/provider-proof.md#enable-cursor-on-macos) and choose
**Cursor** in the brief. Appraise verifies the vendor release and checks ACP compatibility automatically.

Open an existing Journey to continue eligible work. Appraise checks the selected provider's setup and waits for human
review, browser access, or permission when the stage requires it.

## Run a journey

1. Open **Quality Journeys → New journey**. Write the requirement in your own words and choose **Start journey**. Appraise saves your edits when you leave the brief. A short brief such as “Check guest checkout” is sufficient.
2. Watch the stage bar and the activity underneath. The agent can inspect static document labels at an unambiguous registered environment. Authentication, redirects and client-rendered content can limit what it observes. If Appraise needs a product decision, choose a suggested answer or write your own.
3. Read the acceptance criteria and exclusions. Choose **Request change** beside an item, write the correction and choose **Send change**. Appraise starts revising that item immediately. Read the revised wording before choosing **Approve criteria**. If Appraise asks which page to check, enter its URL with the approval. Appraise reuses or creates the environment, module, and locator group for that page.
4. Appraise inspects an unambiguous anonymous target in a background browser and shows a preview in the Journey. When inspection requires a choice or sign-in, use the controls in the chat. If the scope offers multiple pages, inspect the relevant pages and choose **Continue with inspected pages**. Appraise asks the Scenario Designer to fix missing requirement coverage before presenting scenarios for approval in the chat.
5. Review the prepared tests, target and effects. In the saved Journey chat, open **Review run permission**, then choose or type **Allow and run these tests** for the displayed scope. The chat saves typed consent with the original run reservation. Results summarize requirement outcomes. Open a finding to inspect the corresponding test run.
6. **History** contains earlier answers, reviews and evidence. **Pause** stops new work. Choose **Resume** when the existing work has stopped and Appraise can continue safely.

Agent messages appear in the Journey as they arrive and remain in the conversation when you return.

## Guest checkout verification

A local managed journey against a disposable checkout reached **Results** on November 20, 2026. Appraise recorded the original criteria, pause and resume, reconnect, browser evidence, scenario approval and permission for the prepared test. The checkout test passed and the managed Triager submitted a report against its sealed evidence. The report left a human closure decision open because repeatability and behavior outside the approved scenario were unverified.

An earlier independent journey revised a criterion in response to feedback and passed its checkout test but lost the proposed report during submission. Its original outcome remains unresolved. New submissions retain the validated proposal so Appraise can recover that same report without sending the worker a second request.

When the runner finishes, **Test results** shows the recorded outcomes and links to each run. The separate
assistant report can still fail to publish. If Appraise can verify retained evidence notes from a rejected
repair proposal, those notes remain available for reading. An accepted report is required for report review.
New tests that wait for a page element or compare its text must open the intended page in their own scenario.
Each scenario starts with a fresh browser context, even when the test plan shows shared setup or dependencies.

## Observe and recover

The Journey detail keeps your brief, stage controls, and follow-up conversation in one scrollable thread. Reread the saved objective under **Brief** in **Journey artifacts**. Use the active question card or send `Answer: …` from **Message the assistant**. Exact suggested answer text also works from the composer. The first follow-up creates a saved conversation for the Journey. Later visits resume that thread.

**Journey artifacts** gives you a direct way to find the original **Brief**, generated **Requirements**, **Scenarios**,
**Runs**, and **Reports** in the Journey and its saved chat. The panel opens beside the conversation on wide screens.
On smaller screens, open it above the conversation. Select any artifact to open its record in the right sidebar
or in a sheet on smaller screens. The desktop viewer expands before fading in its contents. On close, the content
fades out before the sidebar narrows. Closing the viewer restores the list and returns focus to the selected
artifact. The conversation and composer draft stay in place. The list refreshes while visible and includes earlier
revisions and runs.

Open **Knowledge** in the workspace to browse the project's saved Journey requirements across Journeys. Each
revision shows its own criteria, scope, and review status. A prepared scenario opens the AppraiseJS test case
recorded for that revision. Scenarios awaiting preparation show their saved steps and expected outcomes. Runs and
reports open their existing records. Review and approval controls stay in the Journey workflow.

In **Journey artifacts → Reports**, open the saved run report and select its failed step. **View approved
assertion** shows the exact scenario revision, expected outcome, and recorded approval for that execution
when its sealed evidence can be verified. **Back to report** returns to the failed check. Closing the artifact
viewer returns you to the report entry and keeps your unsent message.

Use **Attach file** in the Journey composer to save a .txt, .md, or .json file up to 6 KB with a message.
Open the filename in the conversation to read the saved text. Review decisions use the text you type.

Each project in the desktop sidebar shows its five most recent **Chats** and **Journeys** in their respective sections.
Choose **View all chats** or **View all Journeys** below the recent items to open the full list.
Hover over a project name or focus it with the keyboard to reveal **New chat** and **New Journey**.

Drag the inner edge of either desktop sidebar to resize it, or focus its resize handle and use the arrow keys.
Collapse the left navigation pane with the button beside Search. After it collapses, use the floating button
beside the top of the left rail to expand it. The contents fade out before the pane narrows and fade back in after
it expands. The browser remembers both widths and the left sidebar's collapsed state across reloads and Journeys.

Appraise can run up to three managed Journey workers at once, with one active dispatch per Journey. When all workers are busy, the Journey waits for a worker. The server resumes queued work after a slot opens, including when the Journey page is closed. If cleanup cannot be verified after an interruption, Appraise retains that worker's slot and puts the affected Journey into recovery. Other slots remain available.

During scenario review, **Steps** and **Flow** show the reviewed behavior and expected outcomes. Once Appraise prepares the executable tests, **Inspect prepared actions** shows operation IDs, available parameter values, and locator references. Sensitive values are hidden. The execution view uses the prepared capsules bound to the recorded run. The scenario decision and the run permission remain separate.

Appraise distinguishes queued work, observed dispatch, human review, and interrupted activity. The chat streams Appraise’s confirmed progress while an app-managed Journey is open and visible. It uses periodic status reads if the stream is unavailable. Progress comes from the Journey records and approved activity milestones. The chat shows whether a Journey is waiting for capacity or its own dispatch needs reconciliation. A stalled criteria submission explains why approval is unavailable. A lost connection shows that current activity is unknown. If a reviewed revision changes, load the update before making a decision. Opening a legacy Journey offers in-place transfer after reconciliation.

**Agent progress** appears in the message board on the Journey page and in its saved chat. It updates as Appraise hands off the assignment and sees the provider begin or return a response. Codex, Claude Code, and Cursor can send short, user-facing messages during a turn. The task’s structured result appears through the normal review steps. Live messages and observations are temporary and may reset when the server restarts, while recorded assignments and results remain available.

If criteria submission stalls, Appraise checks the original assignment before offering a recovery action. **Finish saving criteria** uses the saved proposal once, under the original assignment. If the assignment has expired, Appraise can still finish publication when it has a matching acceptance record. **Resume criteria revision** requests a fresh revision using the original brief and recorded answers when Appraise has verified that the previous worker finished without an accepted revision. Appraise preserves the failed attempt. Approval is available after Appraise publishes the revised criteria.

In the guest-checkout walkthrough, recovery preserved three answers and both earlier revisions. The managed agent published a third revision requiring an order identifier. The journey showed **Ready to review acceptance criteria** with **Approve criteria** enabled and no open questions.

In the hands-on **Check guest checkout** journey, test preparation stalled after its original worker lost contact. Appraise preserved the original attempt and accepted a reviewed replacement for the same approved scenario. The Chromium run against Guest checkout demo completed with 11 operations passed, one failed, and the final step skipped. The guest could submit one $5 notebook and see “Order confirmed.” The confirmation had no order identifier. The journey closed with that target defect recorded and linked to the run’s sealed evidence. The earlier passing walkthrough used a different journey and approval.

When test preparation stops during output validation, **Manual preparation** can appear while Appraise waits for
the original assignment to expire. **Check availability** reloads the recorded state. Recovery requires verified
worker cleanup, remaining preparation authority, and a recorded failure without a saved proposal or accepted
submission. A separate manual assignment uses the steps available to the approved Journey. When those steps cannot
express an approved check, start a fresh review in a project with the required steps and locators. A manual assignment
still needs reviewed mappings and separate permission before the prepared tests can run.

For a configured public Explore Journey, Appraise can retry preparation automatically after a rejected agent response. It verifies the article list against the publication source and checks the search and article controls in a headless browser. Appraise uses the resulting evidence to prepare the approved scenarios. If the source cannot be verified, the Journey asks for the authoritative publication inventory. Test execution still requires separate permission.

If a verified Explore test script checks results before articles finish loading, Appraise prepares corrected tests
automatically. The original failures remain in Journey history. Review run permission to execute the corrected tests.

## Inspect the target page

After criteria approval, Appraise automatically inspects the public page when the approved scope names one environment
and one route without a configured sign-in policy. It reads the page in a disposable, scoped browser, captures bounded
control-presence facts, and closes that browser before Scout continues. You can return later while this runs.

If a page needs sign-in, contains a visible password field, or the scope has multiple environments or routes, the
activity line asks you to choose a page or complete sign-in. Use **Open target app** in the inspection panel. Enter
credentials only in the target browser, then use the existing exact-return and access-confirmation controls for
protected capture. An anonymous sign-in screen does not satisfy the automatic protected-access path.

Automatic browser attempts are not repeated after failure or uncertain cleanup. The panel shows when recovery is
required; preserve the original browser records and use Journey recovery rather than opening another uncertain effect.

## Pause, cancellation, and manual recovery

During managed requirements analysis, the server owns the child process and enforces a three-minute deadline. **Pause** stops Appraise from starting new work. It cannot interrupt this particular child directly. A lost server process or unverified cleanup leaves the consumed dispatch unresolved. Inspect the original attempt before starting any further work.

Use **Pause** when admissions must stop. Pause fences new work and snapshots owned cleanup targets while preserving accepted decisions and sealed evidence. The UI reports owned browser and execution cleanup separately; external task status remains unknown. Resume only after the Journey's existing reconciliation succeeds. A sealed result may wait for resume before lifecycle publication, and an earlier admitted spawn may still need cleanup. See [pause and recovery](quality-journey-recovery.md).

An execution cycle in `CANCELLING` is still nonterminal. Terminal cancellation requires durable output completion joined with a hash-bound live-supervisor stop receipt and canonical browser-close acknowledgement. A lost reply can be recovered from the same cycle and receipt. If process inspection is denied, private ownership is lost, browser closure is unknown, or a launch remains ambiguous, keep the Journey paused and the effect unresolved. Inspect the recorded cycle, browser ownership, and cleanup observations; use the supported Appraise recovery path after establishing actual resource state. Escalate unresolved host resources for manual investigation. Never signal a persisted PID/PGID, infer cleanup from an empty process-local map, reset the database, fabricate an approval, or retry an uncertain external effect. Three earlier disposable lost-ownership fixtures remain unresolved; complete host cleanup has not been shown.

For manual recovery, keep the Journey paused, retain a database backup and collect the exact Journey, generation,
assignment, cycle/TestRun, owned-browser row and existing stop/output receipt identities. Record observations without
credentials, callback URLs or browser profile contents. If the original owning hub/supervisor is still available with
its private live handle, retry the supported cleanup and reread the same durable outcome before resume. If that
ownership is lost, this version provides no forced reattachment or manual terminalization command: preserve the
unknown records and escalate the bounded identities and sanitized observations for investigation. Merely closing a
window or restarting the machine does not manufacture the canonical receipt. Access rotation and a
matching application upgrade do not resolve uncertain effects or permit duplicate execution.

## Upgrade, disconnect, and restore access

Back up the SQLite database before a known migration, then run the matching application upgrade with `npm run migrate-db`. The supported startup scripts gate installation inventory and storage compatibility before readiness writes. Missing migration SQL/directories, changed SQL or a missing inventory refuse access; restore matching application files rather than authoring an inventory to hide damage. Future or unknown migration history, checksum changes, unfinished/duplicate/gapped records, and populated databases without history refuse startup or upgrade without repair or reset. Use the matching newer application and diagnose the refusal; do not bypass the guard with bare Prisma, direct Next, or ledger edits. An older arbitrary binary is outside the supported refusal guarantee. The integrity reference does not prove a full physical-schema audit or signed supply-chain authenticity.

Legacy MCP credentials and plugin installation are compatibility surfaces rather than Journey admission or ownership
controls. Rotating access or reconnecting an external client does not transfer managed ownership, renew an assignment,
approve a decision, or resolve uncertain effects. Preserve the same reconciliation boundary after an upgrade.

## Migrate a legacy Journey

1. Open the existing Journey in the active project. Check its brief and stage.
2. Select **Pause**. Wait for Appraise to record its cleanup observations.
3. Select **Migrate to AppraiseJS management**. For an unowned Journey, Appraise checks unused work and no
   connected coordinator. For an already-owned Journey, Appraise uses the canonical reconciled transfer, binding
   the reviewed predecessor session and generation, ownership version, state hash, and latest paused cleanup receipt.
   The control shows the actual blocker when ownership, enrollment, active work, provider, browser, or execution
   evidence does not permit migration. On an expired or changed review, reload and review the state again.
4. Verify the same Journey opens with the original brief and history, the desktop ticket has been fenced, and the
   Journey remains paused. Resume and worker dispatch are separate operations. A managed Journey can remain
   pending when the runtime is unavailable.

Previously owned Journeys can migrate in place only when the existing transfer service accepts the local principal
and exact predecessor generation with reconciled effects. A mapped legacy desktop owner can be retired through this
path. A different unmapped owner, E2 enrollment without qualified retirement evidence, or active/unknown effects
remain blocked; the UI does not force ownership, infer cleanup, or replay consumed work.
[Hosting/session contract](quality-journey-host-sessions.md).
