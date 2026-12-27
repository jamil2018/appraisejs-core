# Reusable Playwright Step Definitions

AppraiseJS publishes reusable browser behavior as ready, versioned Step Definitions. Generated Cucumber wrappers in
`automation/steps` are execution projections only; neither a Step Definition database row nor an installable registry
fragment is an authoring or runtime authority.

## Step Definition draft authoring boundary

Human authoring clients use the same shared, versioned Step Definition registry as built-in registration and agent
authoring. The supported draft transition adapters are:

- Coordinator tools for [project-scoped draft proposals](../packages/appraisejs/README.md#agent-authored-step-definition-drafts).
  Return the review link to the author. An updated definition or handler requires fresh checks and review.
- Server Actions in `src/actions/step-definition/step-definition-actions.ts`.
- HTTP routes under `/api/step-definitions/drafts` for bounded create, read, revise, delete, validate, preview, and
  reviewed-artifact staging only. Review, publication, and deprecation compatibility HTTP routes are deleted.

These adapters parse transport input, preserve optimistic draft revisions, map registry errors, and invalidate the
shared library view. Business rules remain in `StepDefinitionRegistryService`. The create route opens the schema-driven
Step Definition draft editor; incomplete definitions are saved under a resumable draft URL and only exact reviewed,
conformant drafts become immutable ready versions.

The shared library lists human drafts and coordinator proposals separately from immutable published versions. A draft can be resumed or
deleted with its exact optimistic revision. A human-authored published version can be modified only by creating a new
version draft; source-owned definitions remain versioned through source registration. Deprecation removes a ready
version from default discovery while preserving exact historical resolution. Published versions are never deleted.
Give each new version a distinct readable Gherkin sentence. A deprecated version keeps its sentence and existing
scenarios keep their exact reference. If a sentence is already in use, edit the draft, then validate and review it again.

A project proposal and any version drafts of the resulting step stay in the owning project.
Publication and subsequent test editing links keep that selection even if another project is active in a different tab.

The code editor loads from the local installation on demand. Choose **Use plain text editor** to keep editing
the same handler without syntax highlighting. If the editor cannot load, plain text opens automatically.

The human editor separates technical execution checks, exact publication review, and immutable publication into
distinct actions. Untouched generated handler scaffolds cannot pass execution checks. A successful publication keeps
its version receipt visible until the user explicitly opens the library or starts another draft. The legacy
`/template-steps` URL redirects to the canonical `/step-definitions` library.

User-owned TypeScript handlers are edited in Monaco with the generated `contract.ts` loaded into the same virtual
TypeScript workspace. Monaco provides syntax highlighting, completion, and immediate language diagnostics; Appraise
compilation, static policy, and conformance remain the authoritative readiness gates. Server compilation diagnostics
are also attached to the editor and retained in the verification phase. The server checks the handler against
the generated input and output types before running examples, including when you use the plain text editor.
A mismatched assignment shows its source line. If an example fails, Verify readiness shows its name and a
short error message. Correct the handler or example and run the checks again before review.

Behavioral examples run each handler in a separate Node process started with the permission model and
`--disallow-code-generation-from-strings`, with no environment variables. The handler cannot read or write files,
start processes or workers, or build code from strings, even if it gets past the static policy. The Node permission
model does not restrict network access, so the static policy's ban on network globals remains part of the defence.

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
