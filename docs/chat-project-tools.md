# Project tools in Chat

## Shared catalogue

ChatGPT uses the signed-in account over HTTPS. Claude Code and Grok Build use the signed-in subscription CLIs. Start the local server with APPRAISE_LOCAL_CLAUDE_JOURNEY_ENABLED=true to enable Claude Code. Each can select the four direct reads or request catalogue groups. Discovery uses one additional sender bound to the same provider identity and selected model. Appraise sends the current question and the requested definitions, then validates a single tool call. Native Chat does not send the local tool result back to the CLI. Explicit command questions separately opt into the summaries above. The CLIs have no direct workspace tool access. Journey requests retain structured output.

The last one or two discovered group names can be reused for five minutes within the same project, conversation, provider identity and model. The process keeps at most 128 entries. Each send rebuilds definitions from current permissions and reads fresh data.

Claude Chat reuses a successful model-picker or Chat account fingerprint for initial binding for up to two minutes within a matching executable digest and sign-in revision. Every send still verifies the executable and account before dispatch. Active Chat can stage one private executable copy in the background. A matching send claims it once and immediately starts one replacement while Chat is active. The standby runs only `--version` in a disposable directory with networking disabled and no account profile. A foreground send without a standby follows the regular cold path. The staged binary's integrity check starts during Chat preparation. Only an in-flight check can carry over to dispatch, and an already completed digest is recomputed. A fresh CLI status check still runs before each inference because an external change of account has no reliable notification. An unused copy expires after 60 seconds. The final account check and a single inference can share the staged binary with separate scratch directories. Each SHA-256 check reads the entire file in a short-lived Node worker. After account verification, prepared sends hash the staged and installed executables in parallel. Both must match the verified digest. Appraise checks file identity and change time, staged permissions and ownership, and the configured source path and pin again before dispatch. Worker errors and file changes block the send. Each inference still runs in a fresh process. Staging does not start an authenticated worker.

| Group     | Available work                                        |
| --------- | ----------------------------------------------------- |
| scenarios | Count, inspect and prepare cases or review drafts     |
| authoring | Prepare suites, modules, locators and reusable steps  |
| workspace | Find records, navigate and open editors               |
| execution | Read run evidence, offer saved tests or a rerun       |
| reports   | Inspect reports, steps and assertions                 |
| journeys  | Read progress and inspect Studio stages and templates |
| changes   | Inspect collaboration, export and CI reviews          |

ChatGPT receives a typed `discover_tools` function alongside the four reads. The next request includes definitions from the selected groups. Discovery counts against the four-call, 45-second limit. A discovery that uses the last call ends tool use, and ChatGPT finishes its reply. Asking again for a group that is already open is accepted. If a follow-up lookup has invalid arguments or names a missing record, Appraise tells ChatGPT, which can correct the request within the same limits or finish. Appraise asks ChatGPT for one tool call per response. If several still arrive together, it accepts only the four independent reads. Appraise validates arguments, checks the account and project, and stops on a review handoff. Speculative prose accompanying tool calls stays hidden.

ChatGPT access lasts one hour. Appraise renews it when a status check or a new request finds less than ten minutes left. One process at a time exchanges the single-use renewal token and saves its replacement in the encrypted record. A renewal must match the saved account and never changes which account is selected. Requests already running keep the access they started with. After a temporary failure Appraise waits 30 seconds before retrying. If ChatGPT rejects the renewal token, the person signs in again.

ChatGPT receives the current message, recent eligible turns and small, per-tool views of results when needed to continue. The model cannot set the project. Local editor titles, comments, drafts, raw selectors, report artifacts, logs, credentials, and repository connection details do not enter a tool receipt. Treat any tool data as untrusted. The native editor or review page receives the saved project reference and independently applies its own permission and version checks.

## Reruns

**Rerun that check** opens the exact approved scope of a failed check in Chat, without starting anything. **Allow and rerun**, chosen or typed in full, is the permission. It applies only to the review at the end of the conversation and is checked again against the saved review, the approval and the environment. It covers the page check of an inspected Journey and a single run. Requests that change data keep their own **Allow once** step in the chat unless the Journey uses full autonomy.

## Feature results

Simple requests such as “Check the latest test results for password reset” resolve locally on Send. For other phrasing, all three providers can discover `investigate_feature_results` under reports or execution. The provider supplies a feature and optionally the project display name. The name is a scope check and cannot switch projects. The local result and links stay in Appraise.

The read searches names of runs, reports, Journey conversations, modules, suites, scenarios and linked report features. It selects the newest matching start and groups matching runs from its Journey execution cycle. It distinguishes matching test counts from whole-run status and follows failed case links to visible failed steps. It checks up to three reports for verified evidence. The read bounds candidate runs, matching cases per run and linked records. It does not run tests or change saved scenarios.

## Local commands and agent analysis

Type `/` in an ordinary Chat to search the commands. Choose a command and press Enter for a project-scoped local answer, even without an active provider. **Ask agent** leaves room to add a question. For example, `/runs explain the failure rate` reads outcomes while preparing the selected provider, shows the local result and sends only the question and validated summary for a tool-free answer. The local answer and agent analysis share the saved turn. Each new message reads fresh data.

| Command      | Summary sent only with a question                           |
| ------------ | ----------------------------------------------------------- |
| `/scenarios` | Active saved scenario count                                 |
| `/report`    | Report availability, run status, result and evidence health |
| `/runs`      | Window length, total and counts by result                   |
| `/inventory` | Published stage and current template counts                 |

Project names, record titles, raw reports, IDs and links from these command lookups remain local. The agent cannot infer individual causes from aggregate counts. Commands do not accept review decisions, attachments or Journey context.

## Background readiness

The app starts shared provider discovery on startup. Active tabs share a one-minute refresh schedule. It reuses pending connection and model lookups, checks ChatGPT and Grok Build readiness ahead of expiry and prepares Claude Code after a successful readiness check. A pending check for another provider does not hold up Claude. The final tab closing or expiring stops the Chat schedule and discards unused Claude preparation. The existing app-wide catalogue refresh has its own lifetime. Preparation never sends a draft or starts inference.

When Chat timing is enabled, ChatGPT reports request start, response headers, first body chunk, first event frame and first text. Where the Node transport exposes matching events, the trace includes the socket connection milestone or observed reuse and outgoing headers. Missing events leave reuse unknown. This does not isolate DNS, TLS and provider queueing. Claude records standby hits and misses plus status command start, child spawn, first output, exit and completion. The timing log excludes request headers, prompts, status output and replies.

## Optional model routing

Open the Chat model picker, choose a different secondary model from the same provider and enable either option. The conversation remembers these choices. Both options start off. **Use primary model for the next message** bypasses both once.

- Automatic routing sends exactly `/scenarios summarize`, `/report summarize`, `/runs summarize` and `/inventory summarize` to the secondary model after the local read. These exact summaries use a shorter prompt with the same scoped observation. No model classifies complexity. Ordinary questions and other command questions stay on the primary.
- Delegation lets the primary request one batch of one or two distinct perspectives on an ordinary message up to 4,000 characters. The choices are risks, edge cases, test strategy, summary and comparison. Workers receive the message and a fixed assignment without project tools, approval rights, history or further delegation. Appraise passes at most 1,400 characters per worker as untrusted notes to a tool-free primary synthesis. Each worker and the synthesis can use additional quota. The batch timeout is 20 seconds for parallel ChatGPT workers and 60 seconds for sequential native workers. Appraise records the worker count only after all notes validate, then tells the primary which analyses have completed. A failed batch does not automatically replay.
- Set `APPRAISE_CHAT_TIMINGS=1` for correlated timing stages and numeric usage where available. Missing usage is unknown. Preparation sends no inference prompt. A local lookup appearing before model text is measured separately from the agent answer.

## Starting a chat or Journey

In a connected Chat, questions like “Can you check the number of test scenarios available in this project?” and “What is the latest report?” go to the selected provider for lookup selection. Saved scenario counts exclude archived cases. The latest report uses the most recently created saved report linked to a run in the selected project. A project without reports returns an explicit empty result.

For ordinary Chat, the assistant asks one relevant next-step question when an Appraise action would help. A recognizable feature request such as “We need test the search feature of Blogen” gets a Journey question under the latest reply. The editable objective, template and provider appear directly under the question. **Not now** and **Open editor** leave the choice highlighted and both controls disabled. These preferences are saved in this browser by project and reply, without storing message text or creating a draft. A separate link can reopen the editor. **Start journey** checks the saved project, thread and latest completed turn, saves the displayed brief and confirms its exact revision in one click. After confirmation the Journey chat takes over the original transcript. The saved brief displays the selected **Start journey** choice and a link to the Journey’s current work. The sidebar and history show the Journey once, and ordinary bookmarks to the earlier chat open its Journey. Unconfirmed offers remain ordinary chats. Provider readiness and later execution approvals still apply. Editor offers use project-scoped Appraise routes and keep Save in the editor. Existing action-specific reviews, permissions and exact commands still apply. Provider prose cannot supply an executable action or URL.

Explicit authoring requests such as “Test guest checkout” still offer a Journey brief. An unconfirmed brief stays editable while you continue chatting. Ordinary follow-ups include up to 12 recent exchanges (24,000 characters) in the same project and conversation. Appraise matches the provider and account using a hash on the completed ChatTurn. Older exchanges without that hash stay in the local transcript and are excluded from follow-up requests. Command summaries, linked records, local tool output and incomplete turns stay out of history. Previous messages cannot authorize an action. Starting a new chat starts fresh. Confirmed Journeys, attached records, files and collaboration reviews retain their separate context restrictions. Workspace commands, approvals and execution permissions remain under Appraise control.

Enter submits the message or starts an eligible Journey brief. Shift+Enter adds a line. A new Journey groups its brief, template, and provider controls under the centered heading. After it starts, the conversation stays above the composer at the bottom of the workspace.

Use the project picker below a new chat or Journey to switch projects. Hover over **Projects** in the chat sidebar or tab to its controls to add a project or collapse all project chats. Expand a project again by selecting its name.

Chat and Journeys share the account model catalog. Grok Build’s Auto option keeps the provider’s exact model ID. ChatGPT choices come from GPT text models listed by the connected account. The picker can show cached choices while providers refresh. Appraise checks availability again before dispatch and never substitutes a different model for an explicit selection.

The Journey form opened from Chat uses the same local dependency check as New Journey for ChatGPT,
Claude and Grok. The check runs before Start and requires no provider request. Only approved regression
references enter the brief. Confirmation rechecks their project, scope, case version and Git evidence.
Each reference must have a distinct requirement and coverage obligation during managed analysis.
Approving extra scope grants no execution permission.

## Live replies

Claude Code and Grok Build use the signed-in subscription CLIs. Start the local server with APPRAISE_LOCAL_CLAUDE_JOURNEY_ENABLED=true to enable Claude Code. For an ordinary message the CLI can answer in text or select up to four distinct independent reads by name in one response. Appraise supports saved scenario inventory, latest saved report, recent run outcomes and Studio inventory. It checks the selection, supplies the project locally and displays the saved facts. The CLI receives no lookup results, project identifiers or filesystem access from this mechanism. Ordinary text previews stream as they arrive. Lookup selections wait for the complete response and cannot supply arguments or chain actions. Journey requests keep their structured output. ChatGPT withholds mixed tool responses until terminal validation. Tool-free synthesis can stream to the user while worker text stays private. A complete terminal frame can be processed while the transport closes. When a CLI adds words before or after a lookup command, Appraise runs the first command that starts a line and ignores the rest. It refuses a reply with several direct read commands.

If Claude Code cannot renew access, unlock the macOS login keychain if needed and reconnect in **Integrations → AI providers**. A local CLI sign-in check alone cannot confirm that the provider accepts a request.

While a reply is in progress, Chat shows the provider, elapsed time and current activity. Connection checks, provider dispatch, project lookups and streamed text update the same row. The working label can mention scenarios or reports from your question. This hint does not route the request. “Counting saved test scenarios” appears only when Appraise begins the scoped count. Fast steps can pass immediately and never delay the answer. The activity row is temporary and excludes private reasoning, tool arguments and credentials.

Stop cancels the request and preserves the draft. Press Enter with the unchanged draft to recover the same turn. A saved interruption is never replaced by a partial answer. Send a new turn to ask again after a confirmed interruption.

Successful model lists can be reused for five minutes for the same account and runtime. A request in the final minute starts one background refresh while the list is still valid. ChatGPT can use the verified picker list and keys the cache by a token digest. Claude Code reuses a recent Chat account fingerprint for model selection and still checks the live subscription before every write. Both native providers can check the bound account in parallel with resolving the current verified executable. A changed identity or digest blocks dispatch. Appraise rechecks account identity before sending. Set `APPRAISE_CHAT_TIMINGS=1` for per-send random trace IDs and elapsed server milliseconds. The Grok path distinguishes cold and warm transports and separates account, catalogue, reservation, final verification, profile access, launch, ACP setup, prompt write, first update, first emitted text, terminal validation and persistence. Prompt write to first update includes upstream and transport time. Browser paint requires separate measurement. Receipts exclude message text, paths, accounts, model names and tokens.

### Agent control bus

Apply database migrations before starting the updated app. All app-managed agent conversations enter through the same server-side control bus. The old `APPRAISE_CHAT_CONTROL` switch has no effect. An active operation holds its project and conversation scope until the adapter settles. The bus rejects overlapping calls in that scope, checks cancellation before sending and discards late responses. It never resends a failed prompt. Provider transports, credentials and output contracts remain provider-specific.

- Ordinary ChatGPT, Claude Code and Grok Build replies reserve a durable ChatTurn before dispatch. Appraise commits the final message and verified records together. A conversation accepts one active ordinary reply. An unchanged interrupted draft recovers its saved reply by ID. Stop requests local cancellation. An unconfirmed outcome remains unknown unless completion won or the provider confirmed cancellation. A new message is required to try again.
- Managed Journey analysis, discovery, scenario automation and triage dispatch through the same bus after the worker reservation is armed. The Journey attempt remains the durable owner of the work, including deadlines, approval decisions, output validation and cleanup. Stage proposals and advisory reviews use separate scoped calls and cannot approve or execute work.
- Provider-assisted workspace lookups retain their durable read reservation. Local commands without an agent and explicit review actions remain local. Catalogue discovery, delegated subcalls and synthesis stay inside their parent turn. Background readiness sends no user prompt.

### Grok Build connection reuse

Appraise launches Grok Build ACP in Ask mode with `--trust` for its own disposable working directory.
The CLI receives that directory for each new session. The project checkout is outside the sandbox.
The read-only workspace policy denies file tools, shell commands, web fetches and MCP, and Appraise rejects tool requests.

On macOS the server caches one compressed public Grok Build release archive in `~/.appraise-cursor-cli-cache`. Each cold start still reads the current release metadata and checksum. Appraise verifies a private copy before extraction and runs the compatibility probe. A missing or mismatched archive requires a verified download. A pinned CLI uses its original path. The cache contains no sign-in data.

Appraise keeps an initialized Grok Build process warm after model discovery or a successful Chat send while the app is open. Without a browser pulse, unclaimed discovery expires after 20 seconds and a completed send after 60 seconds. The first ordinary Chat send can claim it after the account, sign-in revision and bundle match. Discovery sends no user message. If discovery finishes before a browser connects, the first tab triggers missing session preparation. The Chat composer requests preparation after Grok model choices settle for 300 ms. Appraise checks project scope, the current account and the listed models before preparing sessions. While a tab is present or during the post-send grace period the idle process prepares fresh empty sessions without prompts. With routing or delegation enabled, each selected model gets its own supervised ACP process, private workspace and ordered response reader. At most two idle processes are kept. This trades extra idle memory for independent preparation. A send waits only for preparation on its own process. Each process prepares its own empty session for the next cold start. A failed preparation discards the affected worker. The initial cold handshake has a 35-second preparation budget and subsequent refills have 15 seconds. A catalogue refresh can borrow a matching idle process without changing its project or model binding. When no warm process matches the first send, Appraise opens one while it checks the account. The prompt waits for both, and a failed check closes the process.

Each app tab sends a random page ID and presence event to the same-origin loopback endpoint every 20 seconds. The heartbeat sends no prompts and does not initiate sign-in. Explicitly closing the last tab allows 60 seconds for reopening. If the browser crashes or suspends timers, a missing heartbeat expires after 90 seconds. Ordinary background tabs remain eligible. A suspended or discarded tab may need a cold start. A pending response can finish before release.

There is no prompt-count limit. After two hours the idle process retires and the next live heartbeat requests fresh model discovery. Network recovery and long pauses can also trigger replacement. A failed refresh leaves the next send on the cold path. Appraise retains the local CLI process, not a guaranteed remote socket. The private workspace, constrained relay and encrypted profile lease stay open with that process. Idle expiry or rotation closes them through the original supervisor. Parallel conversations never send simultaneously through the same process.

Messages and new conversations can share a transport only within one project, account, sign-in revision, CLI bundle and selected model or configured model pair. Switching between the two models preserves that binding. An unused prepared session older than 30 seconds is discarded on access. This local limit is independent of the process lifetime. Every message checks Ask mode and model selection. The server rejects duplicate session IDs and mismatched reply updates. It checks the current account and CLI before dispatch even on a warm hit. A quick preparation skips the connection banner. A dead idle process is replaced before use. Failed or cancelled turns with uncertain outcomes discard their transport without automatically resending a prompt. Signing in or out retires both idle processes.

For ordinary Grok Build replies, Appraise can reuse the conversation’s ACP session when the account, project, model, routing and last completed reply still match. Each live process retains up to eight sessions for up to 30 minutes of inactivity. The process can exit sooner. A restart or cache miss rebuilds the prompt from eligible, completed exchanges in the local conversation. Appraise considers the most recent 24 rows and includes up to 24,000 characters of scoped history. ChatGPT and Claude Code use the same recovery history if their sessions are unavailable.

For ChatGPT, Appraise opens a dedicated [Responses WebSocket](https://developers.openai.com/api/docs/guides/websocket-mode) for each eligible conversation or Journey role. It keeps up to eight idle connections for at most 30 minutes from opening. Only a verified previous response on the same connection can supply context. Requests keep `store: false`. If the connection cannot open, the ordinary HTTP request includes the full local context. Changing sign-in closes the connections. A failed request after dispatch requires normal recovery.

Claude Code uses `--session-id` for new sessions and `--resume` for confirmed follow-ups. The CLI still starts a fresh process and checks the account and executable on each dispatch. Its private Appraise profile can contain transcripts of prompts and replies. Protect that profile alongside the local database. On subsequent use, Appraise prunes inactive sessions after 24 hours and limits retained scopes to 128. Missing or expired transcripts cause a new session with the saved context. Standalone lookups, commands, titles and delegated work do not resume the conversation.

If Appraise cannot verify that a Claude child process stopped, it blocks reuse and leaves that transcript for inspection. Verify that the original process has stopped and reconcile the outstanding attempt before restarting the app. A restart creates a new session scope and restores the next authorized turn from saved records. Never resend an uncertain assignment solely because a session expired.

When a reused Grok Build session explicitly reports that it expired or is missing during the Ask mode check, Appraise opens a fresh session before sending the full prompt. Once a prompt has been written, the transport never replays it. A disconnect during a reply leaves the outcome uncertain. Check the saved conversation before sending again.

After a crash, reopen the conversation. An expired reservation reconciles on read or the next reservation after 185 seconds. Keep the additive migration and saved conversations. See the [local measurements](../tasks/agent-runtime/local-warm-chat-evidence.md) for coverage and limitations.

## Review and editing paths

Catalogue operations can read, navigate, prepare an editable draft or offer a human handoff. There is no provider operation for confirming, deleting, starting a run or saving a change. Existing exact user-entered workspace commands retain their own semantics. Appraise binds the test-case deletion review to the project, conversation, message and exact case revisions. Delete expires after 15 minutes. Keep remains available, and the recorded decision is idempotent. Changes to the reviewed cases invalidate deletion. Execution and collaboration still require their respective first-party approvals.

- Guided scenario, module, locator, and suite suggestions lead to editable forms. Scenario, module, and locator suggestions use the exact saved Chat receipt. The ordinary save path decides what to persist. A scenario draft is not runnable, and existing scenario steps are edited in the native scenario editor.
- Find supported saved workspace entities or unpublished scenario drafts by name, then open a specific native editor. Locator selectors and setup inputs remain in their own screens. Appearance and provider setup use native human flows.
- Reusable Step Definition proposals carry editable title, purpose and readable Gherkin text. The project-scoped receipt opens an unsaved proposal in the shared library. Only explicit native Save creates a draft. Reopening the same proposal resumes its saved draft. New versions of existing definitions open at the exact ready reference, with a separate native confirmation. Source-managed versions use source registration. Binding, conformance verification, review and publication remain native human actions.
- Studio can find a stage, preview a known version against a standard synthetic fixture, and open the exact published version for review. Existing preview and publication rules apply. A superseded stage cannot be the basis for another version. Current template links select the exact version, without replacing an open local draft. Older template references require choosing the current version in Studio.
- Run evidence distinguishes the saved outcome from the current availability and verification of the report. Find a saved step in a project report, then verify the exact archived approval, linked step and retained bytes before saying it passed or failed. Incomplete, missing and stale evidence do not establish an outcome. Only the linked reference and categorical evidence state can enter a tool receipt. Open the native run or report for details and attachments.
- “Run the Checkout smoke suite on Staging”, “Run my tests” and similar requests resolve the saved suite or test and the environment locally. If every step is an unchanged built-in step that opens, waits for or reads a page, the person’s own message starts the run. Otherwise the reply lists the tests, marks those that may change data and waits for **Run**. The click is refused if the tests or environment changed since the list was shown. One reply starts at most one run. A provider can call `offer_saved_test_run` to show the same list, but it always waits for the click, even for tests that only read. These runs are ordinary independent test runs, so they do not stop to ask before a sensitive step. In a Journey chat, “Run my tests” keeps its Journey meaning.
- Export readiness uses the canonical approved package check. “Export my tests” or `review_standalone_export` lists what is ready, what is left out and which tests may change data. **Download tests** in that reply and in Export & CI use the same native fingerprinted request, which is refused if the tests changed. Local CI readiness is separate from remote GitHub status. Follow the scoped GitHub Actions link to check GitHub in the status screen. Chat neither registers workflows nor changes the repository.

## Timing and worker qualification

With `APPRAISE_CHAT_TIMINGS=1`, Chat records preparation, turn reservation, provider verification, transport wait where applicable, prompt dispatch, first text and settlement separately. Intervals can overlap. A completed account status invocation is not proof of authorization. Only a successful identity comparison produces the verified event. Grok transport failures use fixed categories without error payloads, text or session IDs. An unconfirmed prompt is never resent automatically.

The Claude worker lifecycle experiment in `tasks/agent-runtime/claude-worker-prototype.ts` is offline only. Its tests require fresh identity and scope proof from the worker that would receive the prompt. A cached catalogue identity or a separate CLI status invocation cannot establish that proof for a persistent worker. Production continues to verify the live account and executable before each dispatch, including when resuming a transcript.

## Coverage review and knowledge

All three provider selections share the local pruning request handler and the scenarios catalogue handoff `review_superseded_tests`. Providers cannot choose decision IDs or write decisions. The comparison runs on the server as a streamed panel, including during Journey automation and later stages. Only explicit user statements paired with locally resolved case or module references can supply Chat mappings. Up to 256 recent resolved notes are considered per project. Saved case identity, module, scenario lineage, steps and the latest approved materialization are read again with each comparison.

The comparison considers up to 2,000 active cases in one project. It skips ambiguous module membership, compares inside a module, and presents up to 12 suggestions at once. A review digest binds the project, both definitions, source evidence, guard epochs, run activity and repository revision. Confirmation repeats the comparison and the relevant ownership checks in an Appraise transaction. Coverage-only retirement keeps the authored case active. A later historical results lookup recommends the confirmed successor only while its reviewed version is current. Guarded archive updates the archive timestamp and version. Neither operation deletes tests or rewrites run evidence. Project and test deletion owners may clean up dismissals only as part of an otherwise authorized deletion. Confirmed replacements are retained history.

The reports and execution catalogues expose `review_feature_history` for provider-selected questions about changes since testing. The result opens a local panel. Git paths, subjects, source and extracted symbols stay outside the provider tool projection. A feature of `*` requests all active modules. Appraise groups identical baselines and queries the committed range through a pinned local HEAD. A single comparison supports 1,024 commits and 8,192 file changes, subject to Git output and runtime limits. Oversized ranges are reported as unavailable. Hidden, generated, dependency and unsupported paths are counted as exclusions. The panel separates code-based retest suggestions from path and subject clues. Appraise reads regular Git blobs by full object ID, checks content hashes, filters sensitive paths and text, and parses supported JS/TS sources locally. Each commit is compared to its first parent, replaying branch-specific file inventories in topological order. Line changes and enclosing declarations supply direct matches. Reverse imports on both sides include re-exports, CommonJS, literal dynamic imports and supported aliases from the nearest tsconfig.json or jsconfig.json. Directly imported JSON, CSS, SCSS and Less files can also lead back to JS/TS consumers. Stylesheet-internal dependencies, inherited config and dynamic runtime resolution may be missed. Matching uses case, module, suite, step and locator labels. No raw diffs or source-derived identifiers are saved in Chat. The review reports partial analysis for exclusions and limits. Each range supports up to 5,000 blob versions, 192 KiB per blob, 16 MiB of source and 32 starting trees. The import traversal visits up to 1,000 consumers and 32 files per chain. Unresolved runtime dependencies and additional languages may need manual review. Decisions recheck the local head before the transaction and the run baselines inside it.

## Project memory requests

An eligible plain ChatGPT reply may use the terminal tool `capture_chat_facts` as its only
action before or after names-only discovery while a tool slot remains. Discovery in the fourth
slot closes with prose only. Project operations (including a failed follow-up) and mixed action batches
exclude capture. It takes a reply and up to six assertion or inference proposals with short
labels, a value excerpt, a route, a relation and an optional quoted anchor. The local validator requires
a single-line message of at most 800 characters, an unambiguous path, bounded word matches
and sensitive-data filters. It cannot establish the truth of labels, interpretations or excerpts.
Only the winning completed journal transition can persist provisional claims, scoped to the
source message, account and project. Captured pairs are excluded from automatic history.
Capture grants the provider no ledger access and schedules no extra model call.

The single offered capture call uses a dedicated 8,192-character JSON envelope. Other tools
keep their existing limits. A valid short reply and each of one to six proposals are checked
independently. A bad proposal cannot authorize an action or suppress its valid siblings.
Diagnostics use only fixed validation categories and counts. Unknown envelopes, oversized data
and malformed JSON yield zero proposals. Invalid call wrappers, replay, mixed actions or
attempts after a project operation still fail closed.

The provider classifies a current claim as NEW, COMPLEMENT, CORRECTION or EXCEPTION.
The latter two on an assertion request typed reconciliation. For cross-label matches
the short anchor must occur in the same sentence as the excerpt. The local resolver checks
direct Chat assertions in the same account, project, exact route and environment scope.
It prefers an exact key, then a specific multiword anchor with a matching property, then
other matches to that anchor. It can check words immediately before a previously clipped
value in its unchanged linked message. Matching is conservative and can miss synonyms or
flag independent rules. No prior ID or content returns through ordinary Chat.

For eligible ordinary replies with omitted, rejected or differently classified proposals, a
local comparison can also hold an earlier direct Chat assertion. It looks for three distinct
shared words of four or more characters including an adjacent pair in one changed declarative
sentence. An unchanged short excerpt can be expanded from its unique source sentence.
This cannot establish semantic equivalence, detect intent reliably or prove a contradiction.
The local review can recover a bounded sentence from the current, still-authorized message.
No message content is copied to the hold. A matching inference or exhausted capture budget
allows no direct replacement from that hold. Reviews can outlive the recent message picker.

A pending link stores opaque revision IDs. The earlier assertion becomes disputed and
unshareable, including under an older authorization. Alternative claims remain unconfirmed.
The local user can keep the original or confirm a replacement with both sources still valid.
Declining a same-key alternative retires that value. Other dismissed links leave independent
claims intact. Replacing retains the original identity and links the new value to its own
source. Forgetting a candidate leaves an opaque hold until review. Journey requirements
and observation records are outside this process. Existing records without typed links
are not retroactively classified.

The [composers and memory dialog](product/chat.md#project-memory) offer an isolated request on Chat and
Journey pages. Ordinary Send, background Journey workers, title generation and native CLI calls have no
new data grant. The ChatGPT integration uses the signed-in Responses transport, workspace discovery and
the existing four-call budget. Existing Journey discussion and Chat context remain separate. Memory
requests run without prior history, resumable provider sessions, secondary workers or ordinary tools.
Requests produce local advice and optional drafts. They never advance a stage.

A one-use authorization expires after two minutes. The process retains a fingerprint rather than
question text. The active project, page context, ChatGPT profile, applicable model, source versions,
selected fields, question and environment scope must still match. The provider receives the question
and tool definitions. A valid `read_project_memory` call may then retrieve the selected subject,
property, preview, route, kind, status, approval mode, citation and group. IDs are for correlation.
Project and account IDs, unrelated turns, raw reports, selectors and private browser sessions are
excluded. `propose_project_memory` and `draft_memory_checks` return local suggestions. Only the user
can save a proposal from the dialog. Composer requests use the selected model. Existing discussions
require a compatible bound ChatGPT model. Native tool-result transfer requires separate review.

A Journey with one explicit environment page and interactive approval can adopt typed checks
citing a single direct, fresh, established Journey requirement on that page. The user reviews
the displayed lines separately from the one-use lookup. Starting the Journey persists those
checks with versioned source references as part of its normal immutable brief. This is durable
input for later stages. Raw lookup results and the authorization are excluded. Confirmation
rechecks the account, model, objective, page, environment version, current source set, approval,
and exact lines in the draft transaction. A five-minute in-process receipt binds one draft and
cannot dispatch a request. Editing or reopening requires fresh review. The analyzer must cite
each selected line with a separate requirement and obligation. Reusing a check does not create
independent confirmation. The usual approval and execution gates still apply.

SQLite stores explicit claims and pointers to derived evidence. Commands that delete source messages
or cases cascade to their linked entries. Manual case saves and managed design inspections
index eligible evidence locally after commit. Local reads reconcile missed updates. Each view reads
up to 40 completed eligible message pairs, 60 active case candidates, 20 healthy completed run links,
12 public Journey candidates, 96 Journey fields and 100 older evidence pointers per view. Linked
Chat sources are revalidated separately from the picker. A single typed navigation can bind test
intent to a page. Ambiguous cases are excluded from page-specific advice. When Journey coverage
is incomplete, requirement sharing is withheld. Optional evidence limits leave decisions available.
The local and selected account partitions share a limit of 400 unretired assertions and inferences,
including stale entries. At capacity only replacements and confirmations of existing entries can
be saved. If an account change or older database exposes more than 400, sharing and new decisions
pause to avoid hidden conflicts. Superseded revisions stay local in pages of 40 with opaque cursors.
Forgetting a successor leaves its retirement links intact. Existing approvals with unknown
provenance remain unverified. A change to a case, active discovery, module, grant, account or
environment can retire its supporting evidence. Source pointers enable citation without storing a
second copy of a title, transcript or browser capture. A historical pointer cannot recreate deleted
content.

For sealed Journey results the local view can show the hash of the frozen inputs. The provider
receives no snapshot or receipt. Comparison requires the same retained scenario revision, frozen
selection, execution resources and environment. Independent and unverified results provide only
historical context. See [run attribution and the paging checks](../e2e/memory-history.md).

### Local search and correction labels

Browse and the Chat and Journey selectors rank scoped entries using the current query. The
selectors leave all eligible choices available. Ranking never sends or selects an entry.
A human-confirmed replacement can associate the proposed label with its immediate successor
while both source references validate. A later typed correction can request review using that
label. The authorized lookup tool tries an exact subject first and can match related terms only
within the checked fields. Local aliases and case titles stay out of this lookup. See the
[retrieval measurements](../e2e/memory-retrieval.md).
