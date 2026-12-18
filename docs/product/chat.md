# Chat and provider setup

## Start locally

Select your project in **Chats**. In an ordinary chat, type `/`, choose `/scenarios` and press Enter.
Compare the active count with your saved scenarios. A bare command works locally without a provider.
Try `/runs` or `/report` for recent evidence. With **Ask agent**, adding a question sends that question
and a validated summary to the selected provider. See [command data boundaries](../chat-project-tools.md#local-commands-and-agent-analysis).

## Connect a provider

Provider workflows are previews. Live qualification is pending. Use authorized test data only.
Ordinary provider messages can include recent eligible turns and project information. Keep secrets out of chat.

Open **Integrations → AI providers** before writing a Journey brief. Choose a connection and finish sign-in
in the provider window. Return to Appraise and wait for the connection and model list.

- **ChatGPT** — Choose **Connect ChatGPT** and authorize the intended account. Use macOS Keychain or a Linux
  desktop with Secret Service and `secret-tool`. On Node 20 also provide the SQLite CLI.
- **Claude Code** — On macOS install the native CLI, use Keychain and start the server with
  `APPRAISE_LOCAL_CLAUDE_JOURNEY_ENABLED=true npm run start` after building. Connect Claude Code in Appraise.
- **Grok Build** — On macOS connect from Appraise so it can stage and verify its CLI bundle.
  An existing desktop sign-in alone does not establish the Appraise connection.

Select the lookup provider in Chat. Try asking “How many active scenarios are in this project?”
Check the answer against the local command. If no models appear, check the account and host prerequisites,
then reopen provider setup. A successful lookup alone does not establish Journey readiness.

## Continue a conversation

ChatGPT, Claude Code and Grok Build can continue a confirmed conversation. In a Journey, each agent role
has separate context within a cycle. After a session expires, Appraise can supply the current assignment
from saved records. Those records determine approvals. If a reply is interrupted, check the saved turn
before retrying. An uncertain disconnect does not authorize replay. See [provider session details](../chat-project-tools.md#grok-build-connection-reuse)
for connection and transcript handling.

## Next step

Choose the provider and model separately for a [Journey](journey.md). Review the
[operator setup details](../quality-journey-operator-guide.md#start-a-local-server-with-managed-workers)
if a connection expires or the selected worker is unavailable.
