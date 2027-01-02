# Quality Journey operator guide

Quality Journeys use Appraise-owned managed hosting. Open the selected Journey in Appraise and use its recorded stage,
blockers, review decisions, and operational controls as the source of truth. A separate agent message or independent
Test Run does not advance a Journey. See [lifecycle flow](agent-lifecycle-flow.md) and
[hosting/session contracts](quality-journey-host-sessions.md).

The sidebar shows the recorded provider beside each named thread when available. Appraise gives a new
thread an immediate local title. After the first substantive chat reply, the same provider can make a short
background request to name the chat. A Journey gets its suggested title during initial analysis. The original
request stays in the thread. Viewing older threads does not send a naming request.

Compatible scenarios share a run. Open the run to see each test scenario result and select the scenario you want to
review for a rerun. Selecting a scenario opens its review without starting another execution.

Start from one brief. Describe what should happen, choose a provider and model, and set its effort if you want
to change the default. You can attach one small `.txt`, `.md`, or `.json` file. The composer keeps edits local
until you choose **Start journey**. Leaving the composer, including to set up a provider, discards unsubmitted
changes. Set up the provider before entering the brief. Every new Journey requires an active
environment. Appraise selects the only eligible environment automatically. If several are
available, choose one in the brief. Check the base URL in **Environments** before starting. Use an owned site where GET
requests are safe. If none is available, choose **Add environment**.

**Start journey** enables read-only browser exploration. New Journeys can visit up to eight pages
with up to 96 controls per page. Appraise opens each document in a fresh Chromium context before sending the brief to the analyst. It starts with
the pages you name and project hints, then follows visible links, first the ones that share words with your brief.
A starting URL must match the selected site and omit query parameters and fragments. If the site sends visitors
from that address to another page of the same site, Appraise explores that page.

On signed-out pages the analyst, and so your AI provider, receives the visible text, headings, and the types, names
and locations of controls. Text that looks like a password, token or key is removed first. From a page read with your
sign-in, it receives controls and only the names that your brief mentions. Raw responses, form values, selectors and
elements marked `data-private` or `data-sensitive` stay out of the prompt.

A page can load styles, scripts, images, fonts and data from its own site and from other sites. Appraise sends reads
without cookies. A write that a page starts by itself, such as a visit counter, is never sent, and the rest of the
page is still explored. GraphQL queries are reads. Embedded frames stay empty, and web sockets never reach the site.
Links that sign out, delete, buy or change something are not opened. Design checks and test runs follow the same
rules. Open **Pages explored** to check which pages were observed.

Journey asks for access inside **Requirements** when your brief requires an authenticated user or a
required page presents a sign-in challenge. Choose **Sign in to app**, sign in yourself in the separate
window and return to the selected site. Choose **Allow access and continue**. The local session is available
for protected documents in this project and environment until disconnected, expired or Appraise restarts.
Choose **Disconnect** beside the environment and origin in the Journey header to end exploration access,
even after analysis resumes. This closes the shared browser session for that project and environment.
A separately saved test account remains in the operating system credential store.
A changed environment needs fresh approval. Sensitive pages still require explicit sharing permission.
Only the requested document can use the session cookie. Scripts, API requests, design checks and tests
do not inherit your session. Apps that require authenticated API calls may show a partial view.

To reuse a dedicated test account, enter its username and password in that step. Leave both fields empty
for exploration alone. When you select a test with a **Fill configured credential** step, the test run
form also offers to save an account if one is missing. Appraise stores the pair in macOS Keychain or
Windows Credential Manager for the selected project, environment and base URL on this device. Existing
environment credentials take precedence. Keep credentials out of the brief, instructions and chat.
Use one **Fill configured credential** step for the username or email field and another for the password
field. Saving a test account does not sign in automatically or give tests access to your personal session.

Analysis considers the main behavior, alternate inputs, invalid and empty input, limits, state changes
and recovery. Review the separate examples and expected outcomes. Risks include deferred cases and
missing evidence. Focused requests keep their narrower scope.

A **Partial view** lists stable controls visible on the page when some resources or sections
did not load. Appraise still follows its links, but does not use it to verify how a feature behaves.

If the starting page cannot load or settle, Appraise tries it twice more in fresh browsers before showing
**Retry browser exploration**. Sign-in prompts and blocked navigation stop inspection immediately.
Check that the starting page loads directly with the selected access. Optional pages that fail are skipped. A manual retry
keeps the same Journey and brief. Appraise only offers it when the failed inspection is verified
and the brief has not been sent to the agent.
Follow-up questions reuse these results. Check the suggested page at approval.

The activity line changes as Appraise inspects pages, prepares queries, builds a review or checks results.
An animated icon marks the current task. When it finishes, the stage keeps a plain message for that task.
Expand **Test preparation** to see the page recheck and the actions prepared for each approved step.
**Run tests** shows live step updates and, after the run, the recorded outcomes from the verified report.
A prepared action alone never counts as a test result. **Browsed application** counts pages the browser actually
observed. Journey history uses saved evidence. Chat remembers
completed tool activities in this browser using only activity names linked to the saved reply. Reduced motion
keeps the same icons and labels without animation.

The agent chooses the answer format for each requirements or scenario question. For a single choice,
select an answer to save it immediately. For **Select all that apply**, check one or more options and
choose **Record answer**. You can include **Other** alongside the listed choices. Open-ended questions show the text field directly. The criteria appear after the analyst
finishes the revision and Appraise publishes it for review. Check the numbered actions and expected results,
then approve or request a change.

## Verified design

Every new Journey uses **Scenario design** in every project, including Journeys started from chat, a saved
draft or a copied brief. Existing Journeys retain their recorded permissions and decisions.

When upgrading, back up the database, run `npm run migrate-db` and install Chromium with
`npx playwright install chromium`. Configure a provider before starting. Use an owned, disposable environment
for evaluation.

1. In project chat, describe the behavior, anonymous visitor, allowed effects and any fixed data requirements.
   Include a public starting URL if you already know it. Then select
   **Start journey**. Answer product questions and read the revised criteria before approving. Leave a disputed
   requirement unapproved.

   For changing records, describe how to select a current example and what must match it. For example,
   use the first visible product name and expect that same product in the results. The analyzer receives
   the roles of sampled records. The underlying browser evidence stays available to the designer.
   Keep stable labels, boundary values and explicitly required fixtures in the criteria. Report missing
   records as unmet prerequisites. If an automation step cannot capture and reuse a value, flag the gap
   during design. For verified public searches and local text filters with a selection rule, each run
   reads the current page before typing. The selected record supplies the search expectation as well.
   A missing record stops the check. Before a selective retry, discovery checks the original example
   again. If the example has disappeared, discovery can stop before the runner selects new data.
   Check the last action, cancel the queued retry and review current examples before a new run.
   Earlier preparations with literal examples retain those values.

   One Journey can cover several pages of the same site. When a brief names more than one address, Appraise
   explores those pages first, then linked pages, up to eight in total. Local paths such as `/cart/full` belong
   to the first address. A criterion names its page: “On /products, click “Latest” in the main area.” or “Open
   /cart/empty.” Criteria without a page share one, and all searches in a Journey use one search field.
   Every test opens its own page signed out and takes one action. The action can follow a link to another
   page. Several actions in a row, such as adding an item and then opening the cart, are not supported.

   Before approval, **Pages to check** names the site once and lists every page. Appraise compares the criteria with the controls it
   observed and lists any it can’t check, such as criteria for a page it could not open. For “Open
   /cart/empty.”, it looks for the approved text on the page after approval. On protected pages,
   including a cart, checkout or account, it checks only what is visible. A plain link can open a cart, but
   never a checkout, an account or a cart command. Expected text can include symbols, such as “Total: $25”.
   It can't include quotation marks, @, \\, >>, a number of six or more digits, or words such as “password”.
   When that is the problem, the list names the text and the reason. Choose **Ask for criteria Appraise can check**, or use
   the pencil (**Request change**) on a criterion. If approved criteria still have no usable check, **Change the criteria** in
   Scenario design sends them back for review. The earlier approval stays in the history.

   **Excluded** lists what this Journey leaves out. Read it before approving: Appraise doesn't compare criteria that
   name their button, field or expected text with it. When criteria only say to use the search, Appraise picks the
   search box and skips one that an excluded line names.

   With **Autonomy** above **Ask at each step**, Appraise approves supported criteria and scenarios and starts the
   first run in the environment the brief explored. It records these as your decisions, because you chose the
   setting, and notes each one in the conversation. Unanswered questions, unsupported criteria and blocking comments
   still wait for you. Agents can’t change the setting. See
   [the settings](product/journey.md#choose-how-much-appraise-does-on-its-own).

   After a discussion, the active Journey card follows the latest chat. Approving a step updates the
   card there, with previous stages available above the discussion.

2. After criteria approval, **Scenario design** matches the requirements to named controls observed in the
   selected environment and rechecks the page signed out automatically. A visible field establishes its presence
   only. Journey looks for public examples in the rendered page, including cards, lists, row headings and
   available options. It can use these examples across features. When searching, it selects a matching
   item and generates a no-match term. If the approved search names a public title from the page preview,
   Journey checks that the same title is still visible before using it. It preserves an approved no-results
   message and can derive a no-match query by doubling the title when the criteria specify that rule.
   Quoting a search field label alone does not require manual input. If you specified the first post or a word from its visible text,
   it follows that rule. If the no-results wording is unknown, Journey first runs a signed-out search
   with a generated absent term on the approved page. It uses a newly displayed, unambiguous public
   empty-state message only when there is evidence of zero matches. The subsequent check verifies
   that wording independently. Live suggestions and results after pressing Enter can show different
   messages. Journey checks each approved interaction separately. For replacement and typo correction,
   it enters both values in the same field and checks the final result. The run selects current records
   again, including a distinct second record when needed. A blocked, ambiguous or unsupported result
   may need clarification.
   Before the first execution, an undecided managed scenario review offers **Suggest regressions**.
   Inspect the source and expected result for each suggestion. **Revise criteria** sends the selected
   comparisons back to the Analyzer. The original portfolio remains in history. Review the revised scope,
   source of public examples and expected outcomes before allowing fresh discovery. The new design must
   cite the new observations. A shared control on a different page cannot satisfy a named starting page.
   When the local runtime changes before either discovery worker starts, **Refresh and continue**
   can recheck a verified public search plan under the same approval and page permissions.
   After three unsuccessful reads, check the selected environment and use **Retry discovery**.
   Journey can click a button or tab, follow a public link, type into a filter or use Enter in a search box.
   Design and preparation check the visible outcome. Seeing the original control alone cannot prove success.
   Browsing, public search, sort order, filters and pagination continue without a permission prompt.
   The site can trim the last space of a keyboard search while Appraise keeps the exact text entered.
   Typing personal details, such as an email address, needs approval first. That approval covers the
   entry through preparation and execution. If a control sends a request that would change data, design
   holds it and records its method and path. The scenario review then says that the run asks first.
   During the run, the test pauses at that request. The **Run cockpit** shows the site, address and full
   data. **Allow once** sends that one request as a signed-out visitor, and the test checks the result as
   the same visitor. **Don’t allow**, or no answer within ten minutes, sends nothing, and the test fails
   with that reason. A test can ask at most three times, and a repeated request is blocked.
   Orders, payments and deletions ask in the same way, with a warning that they may be impossible to undo.
   Form posts that load a new page, server actions, uploads, requests over 2 KB and requests that carry
   credentials, tokens or card numbers cannot be sent, even with permission.

   Appraise recognizes public searches from the current page on each visit. It can send the exact approved
   query to a same-site search endpoint as JSON or form data, or to a named Next.js search action declared
   by the page. Changing a deployment ID requires no configuration. Appraise sends these requests signed out.
   A suggestion alone cannot verify a result. If a background operation cannot be identified, Appraise
   skips it and looks for independent evidence on the submitted results page. An inconclusive check
   stays unverified.

3. A potentially sensitive starting page such as an account, billing or messages page pauses before access.
   Review the exact page and what will be shared with the agent. **Not now** leaves access paused. Permission
   applies to that page, Journey and provider only. Optional sensitive links are skipped. Unavailable resources
   can prevent verification. **Retry design** repeats a settled, read-only page check without changing criteria.
   If an Appraise update pauses design before either worker starts, choose **Refresh and continue**.
   Appraise replaces the unused assignments, rechecks the same pages and keeps your approved criteria.
4. Journey retries transient page failures up to twice. **Browser check interrupted** explains what failed.
   **Verification blocked** identifies a permission or access limit. **Potential regression** compares the
   approved result with fresh evidence. Expecting different text from a control that an earlier Journey checked is
   not a regression. Open **Check details** to inspect the observations. **Action observed**
   means Journey recorded the intended interaction and can design a test for the missing or uncertain outcome.
   The original expectation stays in the test. Only the test run can establish a pass. If the browser could
   not perform the action, address the problem and use **Retry design** or **Retry preparation checks**.
   If the initial page load is interrupted before the first interaction, Journey
   retries automatically and continues after the page opens. A manual retry appears after three failed attempts.
   Other findings stay open. An action with an unknown outcome requires reconciliation before retry.
   If two controls fit an instruction, choose the intended location. Changes to intent need revised criteria.
5. Review the proposed steps and outcomes, inspect the evidence and operation details when needed, and approve only
   the exact scenarios you intend. A **Still unclear** question applies to the whole portfolio. Answer it and
   review the revised draft before approving any scenario. **Not covered** lists exclusions for information.
   Preparation checks the live target again. If a binding changes, restore the
   reviewed state or choose **Request a fresh scenario review** to verify the new binding and request a successor review.
   The original approval remains attached to its exact mapping. Changes to intent require a revised brief.
6. Inspect the prepared actions and **Review run permission**. Verify environment, effects and exact prepared IDs
   before consenting. Verified designs use anonymous Chromium and the managed Cucumber runner. Only new execution
   evidence can establish a result. Retain normal report review, assessment and closure.

### Recovery and data handling

Reload the same Journey first. Completed checks and answers are checkpointed. Resume only when offered.
An unresolved browser operation or unconfirmed close prevents another inspection. Preserve the checkpoint and
investigate the original browser or worker before taking further action. Never clear a pending operation manually.
A known resource-selection rejection can be corrected within its original budget without another inspection.
Existing provider recovery rules still govern an interrupted native send.

Grok Build, ChatGPT and Claude Code can continue an agent session across questions and revisions within a Journey cycle.
Each role has separate context. Reuse requires the same provider identity, model and coordinator generation
and a confirmed previous assignment. If the worker exits or the session expires, Appraise supplies the current
assignment from saved Journey records, including the applicable answers, evidence and revision feedback.
ChatGPT chains responses on a live connection with server storage disabled. Claude Code resumes a
transcript in the private Appraise CLI profile. A new session receives the full current assignment.
See [provider session recovery](chat-project-tools.md) for retention and disconnect behavior.
Only Appraise records determine permissions, approvals and which work can resume. An ambiguous disconnect
does not authorize replay of an assignment.

The project database holds the approved public examples, sanitized observations, claim revisions, checks and
answers. Protect backups under the project's Journey retention policy. Use **Invalidate this claim** during
design to stop dependent reuse. Invalidating preserves history. Debug rows in `.appraisejs/journey.jsonl`
use fixed categories for cache reuse, verification, questions, answers, operation timing and failures.
Keep the database, evidence and local diagnostics private.

### Reproduce the controlled browser checks

From a development checkout with the SQLite CLI, a generated Prisma client, a built Cucumber runtime and
Playwright Chromium installed, run `npx playwright test --config e2e/journey-design.playwright.config.ts`.
The suite starts a disposable Appraise server, a scripted provider and loopback products. It opens project
chat, checks a visible heading in a fresh project, runs two Blogen Journeys, removes and restores the header, then checks
a separate inventory project. The dynamic search case requires a visible link, script and API result before the
first question and checks that the answer causes no repeat visit. Set `E2E_RUN_LOCAL_INVENTORY=1` only to authorize one read-only execution against
the suite's own inventory listener. The Blogen flow stops at the permission screen.
One more Journey downloads its approved search tests from **Export & CI**, runs them in a separate Playwright
process and expects only the header test to fail once the header is removed. It also expects the Cucumber report to
name the failed step, hold its screenshot and carry the tags of the approved test. This check needs `unzip`.

Compare page loads, controlled provider calls, questions, cache hits and time to review for equivalent examples.
Verify each supported provider against authorized test data, including an interrupted send, recovery without
replay, preparation and fresh execution. The controlled checks alone cannot establish live provider behavior.

## Diagnose a stalled managed Journey

From the local server's working directory, run `tail -n 50 .appraisejs/journey.jsonl`. The file appears after
a failure, rejected proposal, retained worker or dispatch still pending after 30 seconds. A pending dispatch can
still finish normally. A timeout at 210 seconds leaves the outcome uncertain. Inspect the original Journey in
Appraise and use its recovery controls before doing further work. A log entry never authorizes a new send.

For a fuller trace, start the server with `APPRAISE_JOURNEY_DEBUG=true` in its environment. Follow the file
with `tail -f .appraisejs/journey.jsonl` or filter the server console for `appraise.journey`. Disable the flag after
diagnosis. Match the Journey ID from its URL with `printf '%s' 'JOURNEY_ID' | shasum -a 256 | cut -c1-16`.
Group rows by `journey` and `attempt` to separate overlapping work. A queue wait indicates occupied slots.
Check `continuation.paused` for gates, `dispatch.progress` for the last provider milestone and `validation.failed`
or `validation.rejected` for the processing stage and any available issue category.

The local file contains UTC timestamps, hashed identifiers, fixed categories, counts and timing. It excludes
prompts, response text, URLs, credentials and error messages. File output is best effort on systems supporting
private POSIX files and no-follow opens. Appraise skips unsafe paths, drops excess pending writes and resets
the file at 2 MiB. Keep the trace local. If sharing diagnostics, select only the relevant rows from this file.

## Reopen a chat or Journey

In **Chats**, choose a recent item under its project. Use **Search chats and Journeys** to find older titles.
Select **Chats** or **Journeys** to narrow the results. Escape closes search without clearing the open composer.

In an active app-managed Journey, type a question in **Message the assistant** to discuss the brief and
current requirements with the Journey’s provider. The conversation shows connection progress and streams
the reply below the timeline. **Stop** interrupts the reply. Press Enter to recover the saved turn.
Discussion is read-only. During requirements review, expand **Review criteria** below the reply to inspect
the current revision before choosing **Approve criteria**. Asking to continue leaves approval pending.
Use **Request change** to revise requirements and the review controls to approve them. If an earlier message
was saved without a reply, **Use last message** puts it back in the composer for editing. Press Send to ask it.

### Archive a chat or Journey

Hover over a recent item or focus it with the keyboard and choose **Archive**. On touch screens the button
is always visible. Open **Archive** below **Projects** to revisit or restore items. This browser remembers
the project, item ID, type and title in its sidebar preferences. Clearing site data resets the list. Archived
items remain searchable and archiving leaves any running Journey active.

## Journey templates and stages

Journey Studio, where templates and stages are authored, is not part of 1.0. The app has no links to it, and
new Journeys use the standard flow. A Journey that already uses a template or stage keeps running with it, and
the Journey and its saved reports still show the original template and stage versions. Saved templates and
stages stay in the database. Developers can turn Studio on in `src/lib/journey-studio.ts`.

## Start a local server with managed workers

Select **ChatGPT**, **Claude Code**, or **Grok Build** in the Journey brief. ChatGPT uses the same connection as
ordinary Chat. Connect it through **Settings → AI providers**. Appraise binds a new ChatGPT Journey to the
account used at Start. If that connection expires or changes, reconnect the original account to continue. ChatGPT
and Claude Code offer **Default**, **Low**, **Medium** and **High** under **Effort**. Grok Build includes
effort in its model variants. The project chat’s workspace lookup provider is selected separately.

The local Appraise server starts checking provider connections and loading model choices in the background at startup.
It checks connections about every two minutes and refreshes connected model lists about every five minutes. Changes
made through provider setup refresh the affected cache. Journey pages use the latest cached choices and can open
while the first check is still running. An open composer checks for cached updates every five seconds while visible
and when you return to its tab. Connection and model updates preserve your brief and selections. Starting a Journey
or dispatching work still checks the provider directly.

Previously saved Codex Journeys retain their original local runtime and readiness checks. Start from the migrated
AppraiseJS project directory with the project's configured database.

```sh
node scripts/start-local.mjs dev --hostname 127.0.0.1 --port 35968
```

On Windows, choose **ChatGPT**, **Claude Code** or **Grok Build** for the Journey. Saved Codex Journeys need a Mac.

To use Claude Code, install its native CLI for [macOS](../tasks/internal/design/chat-first/provider-proof.md#enable-claude-code-on-macos)
or [Windows](product/chat.md#connect-a-provider) and start Appraise on loopback with `APPRAISE_LOCAL_CLAUDE_JOURNEY_ENABLED=true`. Appraise verifies Anthropic's
signature and the required CLI options. Choose **Claude Code** in the brief.
Appraise opens the provider's setup guide if sign-in is needed. A connected Claude Code profile can serve both
project lookups and managed Journeys. Recovering or reconnecting an interrupted attempt preserves the original
provider and attempt.

For Grok Build, connect your Grok Build account on [macOS](../tasks/internal/design/chat-first/provider-proof.md#enable-grok-build-on-macos)
or [Windows](product/chat.md#connect-a-provider) and choose
**Grok Build** in the brief. Appraise verifies the vendor release and checks ACP compatibility automatically.

ChatGPT, Claude Code and Grok Build can reuse verified resources for up to three idle minutes in the same
Journey, project, account and model configuration. ChatGPT reuses model availability, Claude Code reuses
the verified executable and Grok Build can keep its agent process running. Each assignment carries a complete current
prompt. ChatGPT sends each assignment over a fresh HTTP stream. A change of account, configuration or runtime requires fresh setup. Activity shows
the current step, including request delivery, waiting for a reply and checking the result.

If ChatGPT disconnects during analysis, wait for the worker lease to expire and refresh the Journey.
Use **Start new analysis request** if offered. The previous outcome remains unknown and both
requests may count toward usage. Recover a saved reply first whenever available.

When a rejected design missed a required search result, **Create corrected design assignment** lets you
request one more attempt after the normal retries. Appraise keeps the approved criteria and search examples.
If the verification runtime changed, Appraise inspects the page again before handing off the corrected design.

Open an existing Journey to continue eligible work. Appraise checks the selected provider's setup and waits for human
review, browser access, or permission when the stage requires it.

## Run a journey

1. Choose **New journey** in the Chats sidebar. Write the requirement in your own words and choose **Start journey**. A short brief such as “Check guest checkout” is sufficient.
2. Follow the messages in the current stage. The agent can inspect static document labels at an unambiguous registered environment. Authentication, redirects and client-rendered content can limit what it observes. If Appraise needs a product decision, choose a suggested answer or write your own.
3. Read the acceptance criteria and exclusions. Choose the pencil (**Request change**) beside an item, write the correction and choose **Send change**. Appraise starts revising that item immediately. Read the revised wording before choosing **Approve criteria**. Complete any project setup shown for the intended environment and destination.
4. When discovery needs browser evidence, open the offered target, sign in there if required, and choose **Save page inspection**. If the scope offers multiple pages, inspect the pages relevant to the brief and choose **Continue with inspected pages**. Appraise uses the captured pages you reviewed. Approve the scenarios you want to run.
5. Review the prepared tests, target and effects. In the saved Journey chat, open **Review run permission**, then choose or type **Allow and run these tests** for the displayed scope. The chat saves typed consent with the original run reservation. Results summarize requirement outcomes. Open a finding to inspect the corresponding test run.
6. **History** contains earlier answers, reviews and evidence. **Pause** stops new work. Choose **Resume** when the existing work has stopped and Appraise can continue safely.

## Guest checkout verification

A local managed journey against a disposable checkout reached **Results** on November 20, 2026. Appraise recorded the original criteria, pause and resume, reconnect, browser evidence, scenario approval and permission for the prepared test. The checkout test passed and the managed Triager submitted a report against its sealed evidence. The report left a human closure decision open because repeatability and behavior outside the approved scenario were unverified.

An earlier independent journey revised a criterion in response to feedback and passed its checkout test but lost the proposed report during submission. Its original outcome remains unresolved. New submissions retain the validated proposal so Appraise can recover that same report without sending the worker a second request.

The run cockpit stays in **Run tests** after execution. In **Results**, the report leads with how many
requirements passed, then what failed, why and what to do next. Until the review finishes, it counts tests instead and
says that they have not been checked against the requirements. Expand a test under **What was tested** for individual
checks, recorded timings and evidence links.
In **Scenario review**, open **Details** and read **How the scenarios verify the requirements** to see each approved outcome,
the proposed action and assertion, and what would make the check fail. Uncovered outcomes prevent approval.
Filter six or more tests by outcome. A passing run can still leave a requirement unverified. **Not confirmed** lists
those requirements and the reason. Unverified results stay separate from passing tests. Check **Not covered** for
limitations before deciding whether the run answered the original question. The separate
assistant report can still fail to publish. If Appraise can verify retained evidence notes from a rejected
repair proposal, those notes remain available for reading. An accepted report is required for report review.
New tests that wait for a page element or compare its text must open the intended page in their own scenario.
Each scenario starts with a fresh browser context, even when the test plan shows shared setup or dependencies.

## Observe and recover

The Journey detail keeps your brief, stage controls, and follow-up conversation in one scrollable thread. Open **Original brief** from the header to reread the saved objective. Use the active question card or send `Answer: …` from **Message the assistant**. Exact suggested answer text also works from the composer. The first follow-up creates a saved conversation for the Journey. Later visits resume that thread.

During scenario review, each scenario lists its steps and expected outcomes. **Step diagram** in **Scenario details** draws the same steps. Once Appraise prepares the executable tests, **Inspect prepared actions** shows operation IDs, available parameter values, and locator references. Sensitive values are hidden. The execution view uses the prepared capsules bound to the recorded run. The scenario decision and the run permission remain separate.

For a standalone route, URL, or page title assertion, review the operator and its exact expected value together.
Use **Assert URL route equals**, **Assert URL contains**, **Assert full URL**, or **Assert page title** as the action,
with the literal operand as its expected outcome. For setup actions, use **Navigate to environment base URL**
with **Environment is open**, or **Reload the page** with **Page reloaded**. For reviewed locator IDs, use
**Assert element equals text for locator ID** with the literal text, **Assert visible locator ID** with
**Element is visible**, or **Click locator ID** with **Click performed**. Appraise asks for clarification
when an approved step cannot be matched to a supported operation and its inputs. Return to the approved scenarios
to check the wording. Start a new Journey to review different intent or prepare again if an older capsule cannot
be verified. Existing approval and preparation records remain available for inspection.

Appraise distinguishes queued work, observed dispatch, human review, and interrupted activity. The stage bar shows the last recorded activity when the page opens and refreshes it while visible. A stalled criteria submission explains why approval is unavailable. A lost connection shows that current activity is unknown. If a reviewed revision changes, load the update before making a decision. Opening a legacy Journey offers in-place transfer after reconciliation.

When Appraise rejects a resource selection before submission, the agent receives the validation rule and
affected indices and can correct the selection automatically within the three-attempt authorization.
Each correction uses a separate worker and attempt on the same Inspection revision. **Retry resource review**
resumes a rejected selection with saved page evidence and approved criteria. Only an explicit retry can
renew an exhausted resource authorization. Older failures may lack the original field-level diagnostic.

If Grok Build stops during scenario design before returning a draft, choose **Retry design**. Appraise checks
that the local worker stopped and no scenarios were submitted. This starts a separate request with the approved
requirements and saved inspection, within the remaining attempt budget. The original provider outcome stays
unknown. Scenario design allows Grok Build up to five minutes. A saved proposal has its own recovery control.

If Inspection stalls, select **Retry inspection** in that stage. Appraise verifies that the previous worker
stopped without submitting a result and starts a fresh inspection with the same approved criteria. Your
answers, earlier approvals, and chat stay in the Journey. If the prior result is uncertain, Appraise stops
before sending another request.

Appraise links the selected environment to the objective when a managed proposal omits that reference.
If a previous submission was rejected only for that missing link, **Finish saving criteria** verifies the
original proposal and brief, adds the link and validates the criteria again. This preserves the questions
and answers without another provider request. Review and approval still happen separately.

If criteria submission stalls, Appraise checks the original assignment before offering a recovery action.
**Finish saving criteria** uses the saved proposal. After expiry, a matching acceptance record permits
publication. If an earlier version failed because a revision ID was taken, Appraise can also verify the
collision and issue one new assignment for the same inputs. It reuses the saved criteria and answers with
a new revision ID, without another browser visit or provider request. The original attempt stays on record.

**Resume criteria revision** asks the agent for a fresh revision using the original brief and recorded answers
when Appraise has verified that the previous worker finished without an accepted revision. Approval is
available after Appraise publishes the revised criteria.

In the guest-checkout walkthrough, recovery preserved three answers and both earlier revisions. The managed agent published a third revision requiring an order identifier. The journey showed **Ready to review acceptance criteria** with **Approve criteria** enabled and no open questions.

In the hands-on **Check guest checkout** journey, test preparation stalled after its original worker lost contact. Appraise preserved the original attempt and accepted a reviewed replacement for the same approved scenario. The Chromium run against Guest checkout demo completed with 11 operations passed, one failed, and the final step skipped. The guest could submit one $5 notebook and see “Order confirmed.” The confirmation had no order identifier. The journey closed with that target defect recorded and linked to the run’s sealed evidence. The earlier passing walkthrough used a different journey and approval.

When test preparation stops during output validation, **Manual preparation** can appear while Appraise waits for
the original assignment to expire. **Check availability** reloads the recorded state. Recovery requires verified
worker cleanup, remaining preparation authority, and a recorded failure without a saved proposal or accepted
submission. A separate manual assignment uses the steps available to the approved Journey. When those steps cannot
express an approved check, start a fresh review in a project with the required steps and locators. A manual assignment
still needs reviewed mappings and separate permission before the prepared tests can run.

## Inspection in older Journeys

These instructions apply only to saved Journeys that have a separate **Inspection** stage.
After criteria approval, Appraise automatically inspects the public page when the approved scope names one environment
and one route without a configured sign-in policy. It reads the page in a disposable, scoped browser, captures bounded
control-presence facts, and closes that browser before Scout continues. You can return later while this runs. The browser can load same-origin
assets and read-only API data. Scenario drafting and retries reuse the accepted inspection.
For a flagged step, **Check the page** requests a fresh anonymous read of the approved pages for this review.

If a page needs sign-in, contains a visible password field, or the scope has multiple environments or routes, the
activity line asks you to choose a page or complete sign-in. Use **Open target app** in the inspection panel. Enter
credentials only in the target browser, then use the existing exact-return and access-confirmation controls for
protected capture. An anonymous sign-in screen does not satisfy the automatic protected-access path.

Automatic browser attempts are not repeated after failure or uncertain cleanup. The panel shows when recovery is
required; preserve the original browser records and use Journey recovery rather than opening another uncertain effect.

## Pause, cancellation, and manual recovery

A preparation failure before canonical submission leaves the approved scenarios saved. The Preparation section shows
the recorded failure and the current number of prepared scenarios. When a mapping is definitively rejected before
submission and its sender has cleaned up, a separate manual preparation assignment may become available after the
original lease expires. It uses the same approved scenarios, consumes the original attempt budget, and does not
send another provider request. Execution still requires consent.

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
