# Chat and provider setup

## Start locally

Select your project in **Chats**. In an ordinary chat, type `/`, choose `/scenarios` and press Enter.
Compare the active count with your saved scenarios. A bare command works locally without a provider.
Try `/runs` or `/report` for recent evidence. With **Ask agent**, adding a question sends that question
and a validated summary to the selected provider. See [command data boundaries](../chat-project-tools.md#local-commands-and-agent-analysis).

## Check a feature

Select the project, then ask “Check the latest test results for password reset”. Use a saved module, suite or scenario name for the most precise match. Chat shows matching test counts separately from the whole run and links to available records. A newer pending run can appear before an older completed run. A title-only match cannot establish a feature pass. See [feature results](../chat-project-tools.md#feature-results).

## Connect a provider

Provider workflows are previews. Live qualification is pending. Use authorized test data only.
Ordinary provider messages can include recent eligible turns and project information. Keep secrets out of chat.

Open **Integrations → AI providers** before writing a Journey brief. Choose a connection and finish sign-in
in the provider window. Return to Appraise and wait for the connection and model list.
While Appraise checks a connection, you can switch providers or return to your work. If a check fails,
choose **Try again** on the provider card.

On macOS, opening AI providers starts preparing the public Grok Build CLI in the background. The first
download can be large. Preparation does not start a sign-in. If you see **Preparing**, wait for the
provider window. You only need to click Connect once.

If you close a provider tab before finishing, return to **AI providers** and select **Cancel sign-in**.
Closing an external tab alone may leave the provider waiting for up to five minutes. Cancelling stops
the pending attempt and lets you reconnect. It does not clear a saved account.

- **ChatGPT** — Choose **Connect ChatGPT** and authorize the intended account. If your browser blocks the new tab,
  choose **Continue with ChatGPT**. Use macOS Keychain, Windows Credential Manager or a Linux
  desktop with Secret Service and `secret-tool`. On Node 20 also provide the SQLite CLI. On Windows use
  Node 22.13 or later, and keep your user folder on an NTFS drive.
- **Claude Code** — On macOS install the native CLI, use Keychain and start the server with
  `APPRAISE_LOCAL_CLAUDE_JOURNEY_ENABLED=true npm run start` after building. Connect Claude Code in Appraise.
- **Grok Build** — On macOS connect from Appraise so it can stage and verify its CLI bundle.
  An existing desktop sign-in alone does not establish the Appraise connection.

On Windows, connect ChatGPT for Chat and Journeys. Claude Code and Grok Build cannot connect there yet because
Appraise cannot isolate their command-line tools or protect their saved sign-ins as it does on macOS.

Select the lookup provider in Chat. Try asking “How many active scenarios are in this project?”
Check the answer against the local command. If no models appear, check the account and host prerequisites,
then reopen provider setup. A successful lookup alone does not establish Journey readiness.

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

## Experimental project memory

On the pilot branch, set `APPRAISE_PROJECT_MEMORY_PILOT=1` on the local server to try **Project memory**.
It is off by default. Use the button in Chat, a Journey or the test case editor. Open a source to
check the original record. **Refresh** reads the current project again and **Show history** reveals
superseded statements in the current window. Nothing in this view edits a brief, approves criteria,
authorizes execution or sends context to a model.

Try a disposable project with one active environment and a module named **Free shipping**. In a
completed ordinary ChatGPT conversation, state “Our free shipping threshold is $50.” Open a new
Journey and check **Project memory**. In another Chat, say “Correction, free shipping threshold is
$75.” The current assertion should now say $75. Its source is still a user statement. Confirm the
intended rule in your brief and review the criteria.

The trial recognizes a narrow set of monetary statements associated with one active module. It
uses saved case titles as test intent and shows approved criteria separately from browser evidence.
**Reverify** means you need confirmation or a new check. The panel cannot establish that an earlier
observation is still true. See [pilot scope and limits](../../e2e/project-memory.md).
