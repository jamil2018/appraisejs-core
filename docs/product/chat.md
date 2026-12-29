# Chat and provider setup

## Start locally

Select your project in **Chats**. Send a message with the arrow button or Enter. Shift+Enter adds a line.
Use Ctrl+K (⌘K on macOS) to open the command palette and find tags, locator groups, scenario templates or step definitions.

In an ordinary chat, type `/`, choose `/scenarios` and press Enter.
Compare the active count with your saved scenarios. A bare command works locally without a provider.
Press Escape to hide command suggestions without clearing the draft. Editing the command shows suggestions again.
Try `/runs` or `/report` for recent evidence. With **Ask agent**, adding a question sends that question
and a validated summary to the selected provider. See [command data boundaries](../chat-project-tools.md#local-commands-and-agent-analysis).

## Find an older conversation

Open **Search chats and Journeys** and enter words from a title, a saved message or a Journey brief.
Search stays in the selected project. Results show titles. Open a result to read the matching conversation.
Use **Chats** or **Journeys** to narrow the list.

## Check a feature

Select the project, then ask “Check the latest test results for password reset”. Use a saved module, suite or scenario name for the most precise match. Chat shows matching test counts separately from the whole run and links to available records. A newer pending run can appear before an older completed run. A title-only match cannot establish a feature pass. See [feature results](../chat-project-tools.md#feature-results).

## Ask why a run failed

Ask “Why did it fail?” in the Journey’s own chat. Appraise answers from that Journey’s latest finished run, so you do
not need to attach anything. If you asked about an older run and a newer one has since finished, the answer is about
the newer one. The answer names the failed test, what it expected, what happened, the likely kind of problem and what
to do next. If several tests failed, it explains up to five. Tests you wrote yourself get the same kind of answer.
Open the failed step to see the full evidence, including the approval and report records. In a project chat, ask “Show recent failed runs” first, or attach the run.

## Project memory

In a normal ChatGPT conversation, a reply can save short product details from your latest
message as provisional facts. There's no extra extraction request. Choose **Review captured
facts** below the reply to see what was recorded. You can forget an entry or confirm an
assertion. A model's inference always needs verification. Keep secrets and personal data out
of your messages. Captured exchanges stay out of automatic Chat history sent to the provider.

When you correct or narrow a rule, Appraise can flag a possible change to a confirmed Chat
assertion. While disputed, the original is withheld from evidence sharing. The new claim is
unconfirmed. In **Review captured facts** or **Project memory**, compare both sources. Choose
**Confirm replacement** only if the proposed wording covers the whole rule. If several changes
are listed, dismiss unrelated links first. **Keep original assertion** rejects a proposed change
to the same field. A differently labeled claim stays provisional. Forgetting a proposal alone
does not restore trust in the original.

If a reply reports skipped input, Appraise kept only the proposals it could validate. A possible
change can still put an earlier assertion on hold, even if the reply has no capture call.
**Review captured facts** can show a sentence from your own message for recovery. Confirm only
if the sentence is accurate, complete and certain. Unverified inferences require separate
verification. Use **Keep original assertion** for a false alarm.

Capture and matching can miss changes. If the expected review is missing, check **Project memory**
and use **Record** with **Corrects** to link the exact assertion and the new source. Check the
route and account before relying on a rule. A confirmed Chat assertion never approves a Journey criterion.

Browse can find related terms, initials and labels from a confirmed correction. Chat and Journey
rank the available evidence as you type. You choose what to share. Changed observations move to
history when newer, comparable evidence disagrees. Recheck the behavior before acting.

Appraise can hold 400 assertions and inferences across this project and your connected account.
At the limit, new claims pause. You can still confirm or replace an existing claim. Check the
whole proposed correction before confirming. Stale claims count until superseded or forgotten.
In **Browse**, open **History** and choose **Older claims** to page through superseded revisions.
The filter searches the displayed page. **Provenance** shows which entry replaced an earlier
revision. Forget permanently removes the selected entry and leaves its predecessor retired.

To use earlier evidence, type your question and choose **Use project evidence** in the composer.
Check the account and model, select the fields to send, then choose **Authorize once** and
**Send** in the evidence section. The answer appears there. Ordinary Send does not share
your selection. Close the section or edit the question to discard the authorization.

For a new ChatGPT Journey, choose **Ask at each step** and include a single full page URL from
the selected environment in the objective. The planning question shows the path without the
site origin. Select a directly approved criterion for that page. If the provider suggests checks,
compare them with **View approved source**, then choose **Add checks to brief**. You can remove
them before starting. Starting saves the checks and citation IDs as Journey input for later
stages. The normal criteria review still applies. Start within five minutes or review again.
Reopened drafts need a fresh selection.

Open **Project memory** in a Chat, Journey or test case. **Browse** and **Record** work locally.
Expand **Provenance** for the source, revision and evidence group. Matching groups share an origin.
A saved case describes test intent. A browser observation describes what happened on a particular
page. Either can prompt investigation. Neither defines the expected outcome.

A saved test result describes a past execution. For a Journey with verified execution records,
**Provenance** shows the **Run snapshot** hash. Editing the case later leaves that reference
unchanged. Check the current behavior before drawing conclusions from any earlier result.

1. In **Record**, enter a subject, property and value. Choose a source and the narrowest applicable
   environment and route. Use **Save provisional** when uncertain. **Confirm assertion** records your
   decision locally. Journey approval and execution still require their normal steps.
2. To correct an assertion, choose it under **Corrects**. Keep the same subject, property and scope.
   For a Chat assertion, select a new eligible message using the same account. History preserves
   the predecessor. **Forget** under Provenance removes that saved entry. The original Chat,
   Journey, case or run has its own retention rules.
3. In Chat or Journey, choose **Ask** to use the connected ChatGPT account shown in the dialog.
   Write a question or select one of your eligible messages. Check the displayed question, page and
   environment. Select up to six entries. Their previews show the fields available to the provider.
   Saved case titles stay local. Never include secrets or personal information.
4. Choose **Authorize once**, then **Send**. Edits cancel the grant. Use **Revoke** before sending
   to prevent dispatch. During a request cancellation is best effort. Already transmitted data
   cannot be recalled. Another question needs a new decision.
5. Review any proposal in this dialog before saving it. To include checks in a new Journey,
   use the Journey composer described above. Observations,
   inferences and delegated decisions require verification. Resolve disputed values before reuse.

For example, select the approved shipping criterion and recent quotes and ask which carts to
check. If the observed discount starts early, preserve the criterion and investigate the difference.
A design suggestion never produces an execution verdict.

The [tool contract and limits](../chat-project-tools.md#project-memory-requests) describe supported
providers and the bounded source window. Live-provider qualification is pending.

## Connect a provider

Provider workflows are previews. Live qualification is pending. Use authorized test data only.
Ordinary provider messages can include recent eligible turns and project information. Keep secrets out of chat.

Open **Integrations → AI providers** before writing a Journey brief. Choose a connection and finish sign-in
in the provider window. Return to Appraise and wait for the connection and model list.
While Appraise checks a connection, you can switch providers or return to your work. If a check fails,
choose **Try again** on the provider card.

On macOS and Windows, opening AI providers starts preparing the public Grok Build CLI in the background. The first
download can be large. Preparation does not start a sign-in. If you see **Preparing**, wait for the
provider window. You only need to click Connect once.

If you close a provider tab before finishing, return to **AI providers** and select **Cancel sign-in**.
Closing an external tab alone may leave the provider waiting for up to five minutes. Cancelling stops
the pending attempt and lets you reconnect. It does not clear a saved account.

- **ChatGPT** — Choose **Connect ChatGPT** and authorize the intended account. If your browser blocks the new tab,
  choose **Continue with ChatGPT**. Use macOS Keychain, Windows Credential Manager or a Linux
  desktop with Secret Service and `secret-tool`. On Node 20 also provide the SQLite CLI. On Windows use
  Node 22.13 or later, and keep your user folder on an NTFS drive. Appraise renews this sign-in while you use it. Sign in again if the account goes unused for 30 days or ChatGPT refuses the renewal.
- **Claude Code** — On macOS or Windows install the native CLI. On Windows, Appraise finds it whether you used
  Anthropic's installer or `winget install Anthropic.ClaudeCode`. Start the server with
  `APPRAISE_LOCAL_CLAUDE_JOURNEY_ENABLED=true npm run start` after building. In PowerShell run
  `$env:APPRAISE_LOCAL_CLAUDE_JOURNEY_ENABLED='true'; npm run start`. Connect Claude Code in Appraise. The sign-in is
  kept in macOS Keychain or Windows Credential Manager, separate from your own Claude Code sign-in. Claude
  Code renews it there while you use it.
- **Grok Build** — On macOS or Windows connect from Appraise so it can stage and verify its CLI bundle.
  An existing desktop sign-in alone does not establish the Appraise connection.

Appraise runs Claude Code with its tools turned off. On both systems the operating system also stops it from starting
other programs and from writing outside its own folders. The one exception is on macOS, where it can use Apple's Keychain
tool and save its renewed sign-in in your login keychain. On macOS the system additionally blocks it from reading your
other files and from connecting anywhere except Anthropic. Windows has no equivalent, so there Appraise relies on
Claude Code to respect those two limits. Appraise accepts only a copy that Anthropic signed.

The same differences apply to Grok Build. On Windows it encrypts its sign-in for your Windows account, separate from
your own Grok Build sign-in, and it starts Windows PowerShell each time to do so. Appraise therefore cannot block other
programs there as it does on macOS, but they run under the same restrictions. Appraise checks that Windows encryption
works before each sign-in. If Grok Build ever saves a readable sign-in instead, Appraise deletes it when the command
ends and you need to connect again.

Select the lookup provider in Chat. Try asking “How many active scenarios are in this project?”
Check the answer against the local command. If no models appear, check the account and host prerequisites,
then reopen provider setup. A successful lookup alone does not establish Journey readiness.

## Run or export saved tests

In an ordinary chat, ask “Run the Home smoke suite on Local”, “Run “Guest checkout”” or “Run my tests”.
This works without an AI provider. If you have several environments and name none, Chat asks which one to use.

- Tests that only open and read pages start right away.
- If any test clicks, types or uses a custom step, Chat lists the tests, marks those that may change data and
  waits for you to choose **Run**. The run doesn’t stop to ask again, so check the environment first.

The reply follows the run and explains each failure. An assistant can offer a run, but only you can start it.

Ask “Export my tests” to see what is ready and what is left out, then choose **Download tests**. The download
always covers the whole project. See [running exported tests](running-tests.md#run-journey-tests-outside-appraisejs).

## Set autonomy for new Journeys

**Autonomy** in the composer applies to Journeys you start from this chat. It starts at **Ask at each step**.
See [what each setting allows](journey.md#choose-how-much-appraise-does-on-its-own) before you raise it.

## Continue a conversation

ChatGPT, Claude Code and Grok Build can continue a confirmed conversation. In a Journey, each agent role
has separate context within a cycle. After a session expires, Appraise can supply the current assignment
from saved records. Those records determine approvals. If a reply is interrupted, check the saved turn
before retrying. An uncertain disconnect does not authorize replay. See [provider session details](../chat-project-tools.md#grok-build-connection-reuse)
for connection and transcript handling.

If a ChatGPT request fails, Chat and the Journey stage show the reason, such as a usage limit, a rejected sign-in,
an unavailable model or a setting that OpenAI does not accept. Appraise writes this explanation itself. It never
shows or saves OpenAI's original message, because that text can include account details.

If OpenAI refuses or ends a Journey request, fix the cause and choose **Try again** on the Journey. Appraise sends
the same step again with the Journey's saved model. The failed step does not hold a worker while you decide. If the
connection drops or times out, Appraise cannot tell whether OpenAI received the request, so it does not offer a retry.

## Next step

Choose the provider and model separately for a [Journey](journey.md). Review the
[operator setup details](../quality-journey-operator-guide.md#start-a-local-server-with-managed-workers)
if a connection expires or the selected worker is unavailable.

## Review obsolete tests

In the selected project, ask “Prune obsolete tests based on repo intelligence” or “Review obsolete tests for Billing”. Compare the linked cases before deciding. A message cannot authorize archiving a test.

For new terminology or renamed flows, record an explicit statement in an ordinary chat. Use exact, unique names in quotes.

- `"Product discovery" belongs in "Search"` associates the phrase with an existing module for future Journey setup.
- `"Pay in the cart" replaces "Pay at checkout"` proposes a replacement for review. Both cases must belong to the same module.

ChatGPT, Claude Code and Grok Build share this local review. Appraise rechecks saved test definitions, approved Journey records and recent project notes. Ask “What changed since we last tested Search?” to compare the registered local Git repository with each matching case’s last completed test. A later run of another feature or only part of the suite leaves the other baselines intact. Ask “Which tests are affected by these changes?” for a project-wide list of **Suggested retests**. Expand each case to see the run and commit range. Appraise compares the actual lines added and removed in JavaScript and TypeScript, including JSX and TSX. It traces directly imported JSON and stylesheets (CSS, SCSS and Less). It also looks for changes inside named functions and components and follows static imports back to the features that consume shared code. A change to a shared formatter can flag both Search and Checkout even if neither name appears in the commit.

The panel shows a changed line or an import path for each source match. File names and commit subjects provide additional clues. Check **Other changes in this range** for indirect effects the analysis could not trace. The links are inferred from module, suite, test, step and locator names. A suggested retest indicates possible impact. It cannot establish that a test is obsolete or that a regression occurred.

Appraise checks committed history locally, including merged branches, intermediate edits and reverts. Older runs without a recorded revision may show a clearly labeled estimate from the test time. Estimates cannot support replacement suggestions. Missing evidence, unreachable revisions and oversized comparisons are reported as gaps. This check reads committed source locally, skips sensitive and unsupported files, and never executes project code or contacts a remote. It excludes uncommitted changes. Computed imports, runtime wiring and unsupported languages can leave gaps. See [Journey decisions](journey.md#reconcile-changes-across-journeys).
