# Chat and provider setup

## Start locally

Select your project at the top of the sidebar. On a blank start page, choose **Chat** or **Journey** at the top to
switch composers in the same project. The switch carries your text, autonomy and explicit model choices in the current tab.
If you leave the model settings untouched, each mode uses its own [defaults](settings.md). Attachments stay specific to each mode. Switching projects keeps separate drafts in this tab. Reloading clears them.

Codex is available only for Journeys. Chat shows its own provider when you switch from Codex. Return to
Journey to resume with Codex, or pick a different provider or model in Chat to carry it back instead.

In Chat, send a message with the arrow button or Enter. Shift+Enter adds a line.
Use Ctrl+K (⌘K on macOS) to open the command palette and find tags, locator groups, scenario templates or actions.

In an empty chat composer, click **+** or type `/`, choose `/scenarios` and press Enter.
Compare the active count with your saved scenarios. A bare command works locally without a provider.
Press Escape to hide command suggestions without clearing the draft. Editing the command shows suggestions again.
Try `/runs` or `/report` for recent evidence. With **Ask agent**, adding a question sends that question
and a validated summary to the selected provider. See [command data boundaries](../chat-project-tools.md#local-commands-and-agent-analysis).

## Choose a model and effort

Open the model name in Chat or a Journey brief. For ChatGPT and Claude Code, choose **Default**, **Low**,
**Medium** or **High** under **Effort**. Default leaves the choice to the provider. If a model rejects an
effort level, switch back to Default. Grok Build includes effort in its model variants.

In Chat, expand **Model routing** and pick a secondary model to see the automatic routing and delegation
options. Both start off. Switching to Journey pauses Chat routing. Returning to Chat restores the
secondary model, routing options, worker limit and any one-message override. Changing providers or
making the secondary model primary clears incompatible routing. Effort applies to the primary model. [See which commands can use a secondary model](../chat-project-tools.md#optional-model-routing).

## Project memory

Ordinary Chat messages and Journey discussions can include up to eight relevant summaries from the selected
project’s [Understandings](journey.md#understandings). These can include behavior descriptions, observed facts,
feature paths and relationships. Delegated analysts can receive the same summaries. Run logs, source links and
test outcomes are excluded from memory. Chat still uses project tools to check current results.
Local slash commands and their optional summary requests do not include this memory.

## Find an older conversation

Open **Search chats and Journeys** and enter words from a title, a saved message or a Journey brief.
Search stays in the selected project. Results show titles. Open a result to read the matching conversation.
Use **Chats** or **Journeys** to narrow the list.

## Check a feature

Select the project, then ask “Check the latest test results for password reset”. Use a saved module, suite or scenario name for the most precise match. Chat shows matching test counts separately from the whole run and links to available records. A newer pending run can appear before an older completed run. A title-only match cannot establish a feature pass. See [feature results](../chat-project-tools.md#feature-results).

## Ask about your project

With a provider connected, ask in your own words. The provider looks up what it needs, then writes the answer, and
the records it used are linked underneath so you can check it. For example:

- “How many scenarios passed in the latest run?” and then “Which ones failed, and why?”
- “What is our pass rate on Staging this month?”
- “Which tests fail most often?” or “Which tests have never been run?”
- “What does the Guest checkout test do?”

To answer, the provider can receive names, results, times, addresses, test steps, error text and run logs from the
selected project. Errors and logs can contain text from your pages. Appraise removes the passwords your environments
use, and text that looks like a password, cookie or sign-in token. It cannot recognize every secret, so use test data.
Looking something up never runs or changes a test. Without a provider, use the commands above.

If you ask “What happened to the run?”, Chat answers about the run you were discussing, or else the newest one.

## Ask why a run failed

Ask “Why did it fail?” in the Journey’s own chat. Appraise answers from that Journey’s latest finished run, so you do
not need to attach anything. If you asked about an older run and a newer one has since finished, the answer is about
the newer one. The answer names the failed test, what it expected, what happened, the likely kind of problem and what
to do next. If several tests failed, it explains up to five. Tests you wrote yourself get the same kind of answer.
Open the failed step to see the full evidence, including the approval and report records. In a project chat, ask “Show recent failed runs” first, or attach the run.

## Connect a provider

Use authorized test data only.
Ordinary provider messages can include recent eligible turns and [project data](#ask-about-your-project). Keep secrets out of chat.

Open **Settings → AI providers** before writing a Journey brief. Choose a connection and finish sign-in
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

In the installed native app, ask “Run the Home smoke suite on Local”, “Run “Guest checkout”” or “Run my tests”.
This works without an AI provider. If you have several environments and name none, Chat asks which one to use.

Review the exact native source, environment and any proposed changes before starting a run, including a
read-only run. Download the retained source from the run. For independent scenarios, see
[Reviewing an independent native flow](running-tests.md#reviewing-an-independent-native-flow).
Whole-project Playwright export is unavailable in native mode.

### Earlier compatibility workspaces

- Tests that only open and read pages start right away.
- If any test clicks, types or uses a custom step, Chat lists the tests, marks those that may change data and
  waits for you to choose **Run**. The run doesn’t stop to ask again, so check the environment first.

The reply follows the run and explains each failure. An assistant can offer a run, but only you can start it.

Ask “Export my tests” to see what is ready and what is left out, then choose **Download tests**. The download
always covers the whole project. See [running exported tests](running-tests.md#run-journey-tests-outside-appraisejs).

## Review tests suggested in Chat

Ask for scenarios and name the feature module and suite for each group. Check the proposed steps,
Action functions and destinations. **Save tests** saves the reviewed set together. Leaving it in Chat
keeps it as a proposal. If a name is ambiguous, give the full module path and ask for a revised proposal.
A locked Journey suite stays unchanged. Check the proposed separate suite before saving.

In native projects, choose the project engine in **Settings → Project defaults** before asking for a draft. If the engine
changes, ask for a fresh draft. Selenium can reuse compatible saved CSS controls. For a new button,
check that its exact `aria-label` matches the proposed name. A visible-text check looks for the exact
text. If a control needs a different selector, save its CSS locator first.

Choose **Open scenario** or **View flow** to inspect a saved test. Saving a test leaves run permission
and Journey approval separate. See [Creating tests](creating-tests.md).

## Set autonomy for new Journeys

Native Journeys always ask at each step. Choosing a provider or engine gives no run permission.

In compatibility workspaces, **Autonomy** in the composer applies to Journeys you start from this chat. It starts at **Ask at each step**.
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

In the selected project, ask “Prune obsolete tests based on repo intelligence” or “Review obsolete tests for Billing”. Compare the linked test scenarios before deciding. A message cannot authorize archiving a test.

For new terminology or renamed flows, record an explicit statement in an ordinary chat. Use exact, unique names in quotes.

- `"Product discovery" belongs in "Search"` associates the phrase with an existing module for future Journey setup.
- `"Pay in the cart" replaces "Pay at checkout"` proposes a replacement for review. Both test scenarios must belong to the same module.

ChatGPT, Claude Code and Grok Build share this local review. Appraise rechecks saved test definitions, approved Journey records and recent project notes. Ask “What changed since we last tested Search?” to compare the registered local Git repository with each matching test scenario’s last completed test. A later run of another feature or only part of the suite leaves the other baselines intact. Ask “Which tests are affected by these changes?” for a project-wide list of **Suggested retests**. Expand each test scenario to see the run and commit range. Appraise compares the actual lines added and removed in JavaScript and TypeScript, including JSX and TSX. It traces directly imported JSON and stylesheets (CSS, SCSS and Less). It also looks for changes inside named functions and components and follows static imports back to the features that consume shared code. A change to a shared formatter can flag both Search and Checkout even if neither name appears in the commit.

The panel shows a changed line or an import path for each source match. File names and commit subjects provide additional clues. Check **Other changes in this range** for indirect effects the analysis could not trace. The links are inferred from module, suite, test, step and locator names. A suggested retest indicates possible impact. It cannot establish that a test is obsolete or that a regression occurred.

Appraise checks committed history locally, including merged branches, intermediate edits and reverts. Older runs without a recorded revision may show a clearly labeled estimate from the test time. Estimates cannot support replacement suggestions. Missing evidence, unreachable revisions and oversized comparisons are reported as gaps. This check reads committed source locally, skips sensitive and unsupported files, and never executes project code or contacts a remote. It excludes uncommitted changes. Computed imports, runtime wiring and unsupported languages can leave gaps. See [Journey decisions](journey.md#reconcile-changes-across-journeys).
