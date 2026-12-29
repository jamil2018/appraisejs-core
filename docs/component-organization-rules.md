# Component Organization Rules

These rules are the working baseline for Appraise UI refactors.

## Placement

- Keep route-specific UI in `src/app/(base)/<entity>` by default.
- Move a component into `src/components/<feature>` after evidence shows multiple real consumers, an independently
  testable responsibility, or repeated state and error behavior. A single route may still extract a focused child or
  hook when that responsibility is independently coherent.
- Keep low-level controls and wrappers in `src/components/ui`.
- Do not let shared components import route-local actions, route-local types, or route-specific navigation assumptions.

## Module creation

Use the shared `CreateModulePopover` for the navigation tree, Modules list, scenario form and Journey setup.
The Modules heading creates a root module. Hover over a row or focus it with the keyboard to add a submodule
under that row. Touch users see the actions directly. The pencil opens an edit popup with the current
name and a parent selector for moving the module. Legacy create and edit links open the corresponding popup
on the Modules list and preserve the return destination.

## File Shape

- Route folders should stay consistent: `page.tsx`, `<entity>-form.tsx`, `<entity>-table.tsx`, `<entity>-table-columns.tsx`, plus narrowly named local helpers such as `helpers.ts`, `types.ts`, or `<entity>-form-helpers.ts`.
- Prefer domain names over abstract names. Use `tag-form-helpers.ts`, not `shared-form-utils.ts`.
- Keep each file focused on one concern: presentation, local interaction state, or async orchestration.

## Extraction Rules

- Extract a child component when the split is mostly visual and prop-driven.
- Extract a hook when the split owns lifecycle, async orchestration, or state transitions.
- Extract helpers for pure mapping, payload shaping, formatting, and validation.
- Do not build catch-all CRUD frameworks, speculative generic layers, or pass-through wrappers to normalize small
  forms. Prefer a small domain-named abstraction only after concrete duplication establishes its contract.

## Testing

- Co-locate tests with the code they protect.
- Shared interactive components need behavior tests for labels, keyboard paths, disabled states, and callback contracts.
- Route-local forms need at least one happy-path submit test and one validation or failure-path test.

## Review Checklist

- Non-trivial components have named `Props` types.
- No new `any`, `React.FC`, or unchecked `as unknown as`.
- Effects have one responsibility and clean up after themselves.
- Derived data stays derived instead of being copied into mirrored state.
- Icon-only actions expose accessible labels.

## Visual Language Contract

AppraiseJS defaults to a dark graphite palette, tinted toward the navy in the logo, and offers Light appearance from the desktop rail and Settings. The
approved Journey walkthrough, a populated Test scenarios table, and a Run Report are the reference screens for chat,
form, table, and report density. Use shared semantic tokens for solid canvas, panels, fields, borders, text, focus,
and interaction states. Keep dark foreground text soft rather than white. `app-surface` panels carry a faint top highlight and a short shadow
that separate them from the canvas. Use the shared primary button variant for the main action. Measure label contrast on its rendered fill when
changing the colors. Use blue markers for keyboard focus, active decisions, and
informational states. Keep selected navigation rows neutral. Use vivid emerald for confirmed success, amber for
attention or decisions, and coral red for failures and destructive actions. Use solid tinted fills on actionable
warnings and failures. Use distinct chart colors with readable data labels or summaries.

- Use subtle solid dividers for the desktop rail and its second pane. Keep the Projects heading fixed above an
  independently scrolling project list. Show Add project and Collapse all project chats on heading hover or keyboard
  focus and keep both visible on touch devices. Each project title toggles its chats and Journeys independently. Place the theme control at the bottom of the rail. Use `app-glass` for the mobile header
  and raised overlays. It owns the translucent fill, edge highlight, and
  backdrop blur, with an opaque fallback for increased contrast, reduced transparency, forced colors, and browsers without
  blur.
  Give each overlay one material surface. Use solid fills within content.
- Use system sans for product text and the shared monospace stack for code, IDs, and logs. Use the 4px spacing grid,
  32px compact and 36px standard controls, 44px mobile navigation targets, 8px control corners, and softly rounded
  panel corners. Standard cards use 20px padding and compact panels use 16px. Use thin rounded scrollbars throughout.
- Appraise owns the wrappers in `src/components/ui`. Use Base UI for interaction semantics and compose custom triggers
  through `render`. Use shared variants and tokens for state, emphasis, and density. Give buttons explicit submit intent
  and source Select labels from option data so closed controls display the saved label on first render.
- Keep the icon-only app rail visible at `lg` and wider. Let users collapse or reopen the context pane from the rail. Give rail icons accessible names and
  hover and focus tooltips. Keep branding and actions above the independently scrolling list. Below `lg`, use the mobile navigation shell so content starts
  in the first viewport; Sheet/Dialog controls must retain native focus trapping, Escape dismissal, and trigger focus
  restoration.
- Use the shell's padded content column for page headers and primary workspace surfaces, including on wide displays.
  Keep local width limits for readable prose, compact controls, and secondary guidance. Use 16px between major
  sections in dense workspaces.
- Keep the page heading visible when a collection is empty. Use a single primary action. Keep it in the title row
  when it applies on populated and empty views, as in Test scenarios. Use a compact panel for empty-state guidance.
- For data tables, preserve table semantics and use a contained, keyboard-focusable horizontal scroll surface with a
  stable minimum width. Name scroll regions for the content they contain and row action menus for the record they
  operate on. Keep search, view controls, and actions on one toolbar when they fit. Let toolbars and pagination wrap
  as needed while containing horizontal overflow in the table. Make an active search easy to clear. In the compact
  toolbars, show selection actions for selected rows that match the current search. Pass the collection and actual
  loaded project identity to `viewKey` for in-tab view restoration. Include normalized URL filters when they change
  the table’s record universe. Keep table state within its qualified collection and project. Use `NameCell`,
  `DateTimeCell`, and `TagBadgesCell` for those columns. The actions column stays pinned while a wide table scrolls.
- Lead every page with one `PageHeader` title without an icon. Use `BackLink` above it to return to a parent page, and
  `EntityHeader` when the page also has context or actions.
- `summary` elements get one shared chevron from `globals.css`. Add `list-none` only when the row draws its own icon. Use
  `NativeSelect` where a native menu is needed. React Flow takes its colors from the shared tokens in both themes.
- Keep picker search and footer actions reachable in short viewports. Let the results area scroll within the overlay
  so users can reach pagination while keeping the commit and cancel controls in view.
- Compose forms as responsive content-and-guidance grids. Use full-width primary cards with a deliberate max-width or
  grid track, and keep optional guidance secondary or below the primary task on narrow screens. Do not use
  `overflow-x-hidden` to conceal a form layout problem.
- Align the Journey brief and detail panels to the app content edges. Keep explanatory prose readable within the
  panel and use compact padding and spacing around the current action.
- Selects, multi-selects, Browse controls, and popovers should share compact control height, quiet borders, muted
  placeholders, visible keyboard focus, and the shared overlay material. Use the shared Select for app-styled option menus.
  Inline settings can use the quiet Select trigger with a focused surface highlight. Keep a visible selection indicator in
  the menu. Apply the shared overlay entry and exit motion and respect reduced-motion preferences. Selected values must
  wrap safely without forcing unexpected page overflow.
- Status labels must remain readable without color alone. Use the shared semantic status treatment for equivalent
  success, failure, warning, informational, and neutral states. Keep domain-specific mapping close to the feature,
  with text, icons, or visible markers that identify the same meaning without hue.
- Keep normal text at least 4.5:1 against its rendered surface. Keep any essential focus, selection, or control
  boundary at least 3:1 against adjacent areas. Use the input border token for fields and controls that need a
  boundary. Use the quieter structural border token for dividers and panel edges. Preserve contrast in open,
  selected, and focused states.
- Graph hosts should use the same solid graphite canvas, compact empty prompt, responsive minimum height, and
  labelled icon controls. Route-specific graph sizing is acceptable only when the workflow requires it.
- Use quick control transitions and overlay entry and exit motion where they clarify state. Respect reduced-motion
  preferences for every transition. Shared primitives require representative consumer checks.

## Entity screen comparison

Start with the affected screen and one established reference, such as Test scenarios, Runs, or Run Report. Inspect the
local [Button](../src/components/ui/button.tsx), [Select](../src/components/ui/select.tsx),
[Dialog](../src/components/ui/dialog.tsx), [toast](../src/components/ui/toast.tsx) and
[collection layout](../src/components/data-state/collection-layout.tsx) before building a new control. The local
Empty slots remain available where the existing collection uses them. Use the
[rendered navigation map](desktop-navigation-and-help.md) to find the user’s entry point.

Compare before and after with the same fixture, theme, desktop viewport and narrow viewport. Check headings,
primary action, density, alignment, contrast and overflow. For lists, compare populated, truly empty and no-match
states, then confirm search and Clear restore rows and scope. For editors and details, exercise labels, keyboard
selection or disclosure, cancel/save or back navigation, and focus return. Record the Playwright interaction and
the paired screenshots separately. For shared primitives, shell or token changes, include the Dashboard, Journey
brief, sidebar, a dense table and a run report across affected themes.

## Test-case authoring projections

Test-case and template-test-case forms keep one ordered exact `StepInvocation` flow as their domain state. The graph
is the default authoring projection; Linear is an explicit alternative for keyboard-oriented sequential work. Do not
add a view-specific reducer, persistence shape, or Template Step compatibility field. Shared authored-flow operations
own invocation construction, input mutation, ordering, and Gherkin presentation so changing views cannot lose node
identity, exact references, inputs, or flow-block membership.
