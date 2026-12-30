# Reusable Playwright Step Definitions

The app calls these **Actions**. Code, saved data, API routes and MCP tools keep the name Step Definition.

AppraiseJS publishes reusable browser behavior as ready, versioned Step Definitions. Generated Cucumber wrappers in
`automation/steps` are execution projections only; neither a Step Definition database row nor an installable registry
fragment is an authoring or runtime authority.

## Step Definition draft authoring boundary

Human authoring clients use the same shared, versioned Step Definition registry as built-in registration and agent
authoring. The supported draft transition adapters are:

- Server Actions in `src/actions/step-definition/step-definition-actions.ts`.
- HTTP routes under `/api/step-definitions/drafts` for bounded create, read, revise, delete, validate, preview, and
  reviewed-artifact staging only. Review, publication, and deprecation compatibility HTTP routes are deleted.

These adapters parse transport input, preserve optimistic draft revisions, map registry errors, and invalidate the
shared library view. Business rules remain in `StepDefinitionRegistryService`. The create route opens the
Step Definition draft editor; incomplete definitions are saved under a resumable draft URL and only exact reviewed,
conformant drafts become immutable ready versions.

The shared library lists human-authored drafts separately from immutable published versions. A draft can be resumed or
deleted with its exact optimistic revision. A human-authored published version can be modified only by creating a new
version draft; source-owned definitions remain versioned through source registration. Deprecation removes a ready
version from default discovery while preserving exact historical resolution. Published versions are never deleted.
Give each new version a distinct readable Gherkin sentence. A deprecated version keeps its sentence and existing
scenarios keep their exact reference. If a sentence is already in use, edit the draft, then validate and review it again.

Creating and editing happen on one screen: the name, the sentence, the code, "Try it" and publishing. Untouched
generated handler scaffolds cannot pass a try. "Review and publish" stays off until the current code has passed, and
the person must confirm that they read the code. Nothing else publishes an action. The legacy `/template-steps` and
`/step-definitions` URLs redirect to the canonical `/actions` library.

User-owned TypeScript handlers are edited in Monaco, served from the installed `monaco-editor` package, so it works
offline. The generated `contract.ts` and Playwright's own types are loaded beside the code, which gives completion and
immediate diagnostics. Appraise compilation, static policy, and conformance remain the authoritative readiness gates.
Problems the server finds, and the line a try failed on, are marked in the code. The server checks the handler against
the generated input and output types before running examples, including when you use the plain text editor.

### Making an action in Chat

`/actions/create` opens on Chat when a project is open. `POST /api/actions/agent` runs one reply and streams what
happens as JSON lines (`src/lib/step-definition/action-chat.ts`). `DELETE` with the reply's ID stops it.

- `action-agent.ts` runs the reply. The provider has no tools. It answers each request with one move: ask, look at a
  page, write the action, or answer. AppraiseJS carries the move out through the same draft services as the Code tab.
- A reply makes at most 12 requests and 5 tries. It ends when a try passes, when it asks something, or when it stops.
- During a try, requests other than GET, HEAD and OPTIONS are held back. A held try never counts as passed, and the
  person must allow the change. That covers one reply. A site that changes data on GET isn't caught by this.
- The agent never publishes. It won't write over a change made in another window or editor, and it closes the link to
  VS Code or Cursor before it writes.
- The chat is saved as `chat.json` in the draft's folder.
- The provider gets the chat, the draft's code and examples, and the text and structure of opened pages. Saved
  passwords and values that look like tokens are removed from the pages and results, not from what the person types.

### Editing in VS Code or Cursor

The Code tab shows "Open in VS Code" and "Open in Cursor" when `src/services/step-definition/action-editors.ts` finds
them on the computer that runs AppraiseJS. Cursor was renamed Grok Build in November 2026, and the button uses the
name of the installed copy. It looks at the `PATH` and at the usual install folders on macOS, Windows and Linux.

Opening links the draft to the editor. The link is `editor.json` in `.appraise/step-definitions/drafts/<id>/`:

- While it is there, `handler.ts` in that folder is the draft's latest code. The Code tab is read-only.
- The page asks for changes while it is open, and brings a save in through the normal draft save, so earlier checks no
  longer count. A page that isn't open picks up the save the next time someone opens the draft.
- `saveDraftArtifact` stores the file's code instead of the code passed to it, and never writes the file. Use the code
  in its result. Any other caller that needs to replace the code must call `closeDraftEditor(draftId)` first.
- "Edit here instead" removes the link. Later saves in the other editor no longer change the draft.

### Writing handler code

A handler receives its inputs and a context. For a browser action, the context has the Playwright `page`, the
environment's `baseUrl`, `resolveLocator(reference)` for a locator input, and a `signal` that aborts when the page
closes. `page.goto('/products')` opens a path on the environment. `expect` is the only value a handler can import from
`@playwright/test`. Types can be imported freely.

```ts
import { expect } from '@playwright/test'
import type { ActionHandler } from './contract.js'

export const handler: ActionHandler = async ({ product, price }, { page }) => {
  const card = page.getByRole('listitem').filter({ hasText: product })
  await expect(card.locator('b')).toHaveText(`$${price}`)
  return {}
}
```

### Try it

"Try it" checks the code, then runs each example. A browser action runs on a page of an environment you choose. The
result shows whether it passed, the failing source line, messages from the code, the final address, and a picture of
the page. An action can be published only after its current code passes.

Other callers use the same entry point,
`tryDraftArtifact(draftId, expectedRevision, { projectId, environmentId, path }, signal)` in
`src/services/step-definition/step-definition-extension-service.ts`. The Server Action is
`tryStepDefinitionDraftAction`. A result for a draft that changed while it ran is refused with a conflict.

The code runs in a separate Node process started with the permission model and
`--disallow-code-generation-from-strings`, with no environment variables. The browser stays in the AppraiseJS process.
The code only holds stand-ins for the page and its locators, and
`src/services/step-definition/action-page-bridge.ts` carries out only the calls on its list.

The code can:

- Open web addresses, find elements, click, type, choose, drag, and scroll.
- Read the page, and run a function inside it.
- Use `expect`, frames, dialogs, popups, and downloads, and upload a file whose content is in the code.
- Run for 45 seconds an example, and 180 seconds in all.

The code can't:

- Read or write files on the computer, or start programs.
- Use saved passwords, or keep a sign-in. Every example starts in a new, signed-out browser.
- Open AppraiseJS's own addresses in the browser.
- Use `page.context()`, `page.request`, `page.route()`, or take screenshots.

The action acts on the real site, so anything it changes there stays changed. The browser can open other websites, as
it can in a test run. The Node permission model does not restrict network access from the code's own process, so the
static policy's ban on network globals, and their removal from that process, remain part of the defence.

An action that needs something the code can't do won't pass "Try it", so it can't be published. Published code runs in
test runs without these limits, which is why a person must read it before publishing.

## Selection Order

Validation authors and agents should choose browser behavior in this order:

1. Use a ready Step Definition whose human projection matches the intent.
2. Use a structured locator or page operation when the Playwright mechanic is uncommon but allowlisted.
3. Propose a custom step only for application-specific behavior or a documented catalog gap.

Use `step_search` before proposing a custom step. It is the shared human-and-agent discovery surface: each result
contains one Step Reference plus its human, agent, and execution-readiness projections, while
user-authored steps participate in the same ranking. Results include intent scores, semantic-concept matches,
parameter compatibility, signatures, descriptions, ordered parameters, group metadata, and the canonical group path.
`validation_context_read` exposes the same selection metadata for bounded reads. Lower-level canonical catalog
inspection remains available through `operation_categories`, `operation_search`, and `operation_read`.

## Semantic Coverage

The bundled catalog covers pointer and coordinate actions, drag-and-drop, focus and blur, scrolling, keyboard keys and
shortcuts, sequential typing, form controls, dropdown selection, dates, content-editable fields, uploads, navigation,
viewport changes, cookies, local and session storage, stored-variable reuse, tabs, popups, frames, dialogs, downloads,
request and response synchronization, screenshots, stored diagnostics, and browser and element assertions.

Step descriptions intentionally include likely search terms. Prefer the most specific semantic step even when a
structured operation could perform the same action.

## Structured Operations

The structured fallback accepts an operation name, a JSON argument array, and a JSON options object. Values captured by
an earlier step can be referenced anywhere inside either JSON value with this exact object shape:

```json
{ "$stored": "variableName" }
```

JSON is limited to 20,000 characters, ten nested levels, and fifty items per array. Each operation validates its
argument count and types plus its own option allowlist before invoking Playwright. Unsupported operations and options
fail with an explicit error. The fallback never accepts callbacks, regular-expression objects, executable source, or
arbitrary JavaScript evaluation.

Allowlisted locator operations are:

- `blur`, `check`, `click`, `dblclick`, `dispatchEvent`, `fill`, `focus`, `hover`, `press`, `pressSequentially`
- `screenshot`, `scrollIntoViewIfNeeded`, `selectOption`, `selectText`, `setInputFiles`, `tap`, `uncheck`

Allowlisted page operations are:

- `goBack`, `goForward`, `goto`, `reload`, `screenshot`, `setViewportSize`
- `waitForLoadState`, `waitForTimeout`, `waitForURL`

Screenshot fallback options intentionally omit filesystem paths; semantic download and screenshot steps expose
results through stored variables. `setInputFiles` accepts only a path string or an array of path strings.

## Authoring And Distribution

Built-in handler semantics live under `packages/cucumber-runtime/src/operations/builtins`; reviewed descriptors and
projection metadata live in `packages/cucumber-runtime/src/operations/definitions.json`. Run
`npm run operation:projections` to generate Cucumber wrappers under `automation/steps/*/generated`; those wrappers
must contain delegation only and must not be hand edited. Run `npm run sync-step-definitions` to register canonical
built-ins through the Step Definition registry.

After root changes, run `npm --prefix packages/create-appraisejs run prepare-template`. Do not edit prepared template
copies directly.
