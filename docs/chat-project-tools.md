# Project tools in Chat

In an ordinary project Chat with the connected ChatGPT provider, AppraiseJS advertises typed project tools when you press Enter. Appraise resolves the selected project, validates each call, and executes the allowlisted read or creates a local review link. A turn allows up to four calls within 45 seconds. Calls are sequential, repeated requests are stopped, and a human review ends the tool sequence. Appraise displays its verified observations as they arrive. It does not show speculative provider prose during a tool turn.

The provider receives the current message and small, per-tool views of results when needed to continue. The model cannot set the project. Local editor titles, comments, drafts, raw selectors, report artifacts, logs, credentials, and repository connection details do not enter a tool receipt. Treat any tool data as untrusted. The native editor or review page receives the saved project reference and independently applies its own permission and version checks.

## Starting a chat or Journey

Enter submits the message or starts an eligible Journey brief. Shift+Enter adds a line. A new Journey groups its brief, template, and provider controls under the centered heading. After it starts, the conversation stays above the composer at the bottom of the workspace.

Use the project picker below a new chat or Journey to switch projects. Hover over **Projects** in the chat sidebar or tab to its controls to add a project or collapse all project chats. Expand a project again by selecting its name.

Chat and Journeys share the account model catalog. Grok Build’s Auto option keeps the provider’s exact model ID. ChatGPT choices come from GPT text models listed by the connected account. The picker can show cached choices while providers refresh. Appraise checks availability again before dispatch and never substitutes a different model for an explicit selection.

## Live replies

Claude Code and Grok Build use the signed-in subscription CLIs. Start the local server with APPRAISE_LOCAL_CLAUDE_JOURNEY_ENABLED=true to enable Claude Code. Ordinary chat sends the message without project tools and previews assistant text as it arrives. Journey requests keep their structured output. ChatGPT project tools continue to withhold unverified prose.

If Claude Code cannot renew access, unlock the macOS login keychain if needed and reconnect in **Integrations → AI providers**. A local CLI sign-in check alone cannot confirm that the provider accepts a request.

The composer shows connection and model checks before waiting for a reply. Stop cancels the request and preserves the draft. Press Enter with the unchanged draft to recover the same turn. A saved interruption is never replaced by a partial answer. Send a new turn to ask again after a confirmed interruption.

Native model lists can be reused for five minutes for the same account and CLI build. Appraise rechecks account identity before sending. Set `APPRAISE_CHAT_TIMINGS=1` for per-send random trace IDs and elapsed server milliseconds. The one-shot Grok path separates account, catalogue, reservation, final verification, profile access, launch, ACP setup, prompt write, first update, first emitted text, terminal validation and persistence. Prompt write to first update includes upstream and transport time. Browser paint requires separate measurement. Receipts exclude message text, paths, accounts, model names and tokens.

### Experimental ordinary native Chat control

After applying migrations, set `APPRAISE_CHAT_CONTROL=1` only in an isolated evaluation server. This opts new ordinary native Chat sends into durable lifecycle tracking with the same one-shot transports. There is no SDK, session memory or automatic failover. ChatGPT HTTP and Journey remain on their existing paths. A conversation accepts one controlled send at a time. Once reserved, Enter on an unchanged interrupted draft checks its saved reply by ID. Stop requests local cancellation. After dispatch the app reports unknown unless either completion won or the provider actually confirmed cancellation. Disconnect and timeout may also trigger local cancellation.

After a crash reopen the conversation with control enabled. An expired reservation reconciles on read or the next controlled reservation after 185 seconds. The app never replays the prompt. To roll back, stop admitting sends, wait for pending turns to settle or reconcile, then unset the switch and restart. Keep the additive migration and saved conversations. Verify a fresh send on the original path. Live reuse and promotion remain blocked. See the [experiment record](../tasks/agent-runtime/cloud-evidence.md).

## Review and editing paths

- Guided scenario, module, locator, and suite suggestions lead to editable forms. Scenario, module, and locator suggestions use the exact saved Chat receipt. The ordinary save path decides what to persist. A scenario draft is not runnable, and existing scenario steps are edited in the native scenario editor.
- Find supported saved workspace entities or unpublished scenario drafts by name, then open a specific native editor. Locator selectors and setup inputs remain in their own screens. Appearance and provider setup use native human flows.
- Reusable Step Definition proposals carry editable title, purpose and readable Gherkin text. The project-scoped receipt opens an unsaved proposal in the shared library. Only explicit native Save creates a draft. Reopening the same proposal resumes its saved draft. New versions of existing definitions open at the exact ready reference, with a separate native confirmation. Source-managed versions use source registration. Binding, conformance verification, review and publication remain native human actions.
- Studio can find a stage, preview a known version against a standard synthetic fixture, and open the exact published version for review. Existing preview and publication rules apply. A superseded stage cannot be the basis for another version. Current template links select the exact version, without replacing an open local draft. Older template references require choosing the current version in Studio.
- Run evidence distinguishes the saved outcome from the current availability and verification of the report. Find a saved step in a project report, then verify the exact archived approval, linked step and retained bytes before saying it passed or failed. Incomplete, missing and stale evidence do not establish an outcome. Only the linked reference and categorical evidence state can enter a tool receipt. Open the native run or report for details and attachments.
- Export readiness uses the canonical approved package check. The reviewed package is downloaded from Export & CI using the native fingerprinted request. Local CI readiness is separate from remote GitHub status. Follow the scoped GitHub Actions link to check GitHub in the status screen. Chat neither registers workflows nor changes the repository.
