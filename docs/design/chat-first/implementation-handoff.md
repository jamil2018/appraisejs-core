# Journey redesign implementation checkpoint

The user approved [the walkthrough design](journey-design-direction.md) and asked to apply it to the main Appraise experience and to the shared UI throughout the app. The `codex/journey-ux-redesign` branch carries the implementation checkpoint and the approved walkthrough.

## Implemented in this working tree

- The main `/quality-journeys/[journeyId]` route now uses a conversation layout with connected lifecycle markers, a pinned compact composer, an anchored Original brief bubble, inline stage cards, and an animated Jump to latest button. The ordinary saved chat uses the same transcript and message styling. Existing Journey stage work and recovery still use their canonical controls.
- Sending the first Journey follow-up creates or reuses a project-scoped conversation and imports the saved original brief once. Later replies reuse the same thread and stay on the Journey route. Review commands use the existing exact review, question, scenario, permission, and run-stop contracts. The ordinary chat route still serves previously linked discussions.
- Journey intake and chat have autosizing composers. Intake has the compact model and effort picker and retains the existing draft/provider setup behavior. Production provider capabilities still determine what is offered. There is no Fast toggle in the current managed Journey path.
- Scenario review has Steps and Flow with selected and expanded step details, animated technical disclosure, and approval icons. Since the runtime bindings are issued after review, prepared operations come from persisted capsule manifests. The latest recorded run projection selects its frozen capsule IDs. Only a display projection of supported values goes to the client.
- Graphite tokens, structural borders, shared Base UI controls, rounded surfaces, scrollbar styling, desktop rail and Projects sidebar, and mobile navigation carry the approved language into other workspaces.
- The prototype, documentation, and prior Base UI edits were already present in the tree. The implementation builds on them.

## Checks at the checkpoint

- TypeScript, focused ESLint and Prettier, and the whitespace check passed.
- The six-file Journey and conversation suite passed all 47 tests. The follow-up check for the final page and chat focus passed all 27 tests. The separate composer and shared UI checks also passed.
- Browser acceptance, the updated end-to-end spec, and the production build remain pending. The app source graph was refreshed for the checkpoint.

## Resume here

1. Review the working diff and run the focused test files, then verify in the bundled Browser at desktop and a narrow mobile viewport. Check the new brief, picker keyboard controls, anchored brief dismissal, one-click and typed answers, refresh/resume, the current scenario review, preparation, separate run permission, results, and Jump to latest. For global style, check Dashboard, a populated Test Cases table, a Run Report, and the sidebar in light and dark.
2. Test the new Journey conversation bridge against a migrated disposable SQLite database. Cover first typed answer, repeat/retry without a duplicate brief, project isolation, and scroll/decision freshness. Check that a single Journey appears in project navigation after its conversation is created. The automatic conversation is currently discoverable by normal chat listings as well, so decide whether to route that entry back to the Journey. Check historical and empty pages.
3. Test the prepared flow projection with multi-operation source steps, frozen capsule selection after a rerun, and credential or qualified locator inputs. Confirm the UI represents only inputs available at the stage being shown. Keep scenario and run authorization bound to their original records.
4. Finish focused lint/format, TypeScript, the production Turbopack build, relevant E2E, and `npm run graphify:auto`. Review provider qualification separately if needed. The shared styling needs visual verification on representative live app routes.
5. Use an isolated `DATABASE_URL` for browser fixtures. A standard dev startup applied eight pending migrations to the local `dev.db` before its step-definition sync failed on a sandbox IPC restriction. Run the migration and fixture scripts against a fresh temporary database, then start Next dev with that database. A loopback run may need host permission. No new provider connection or real test target was used during this checkpoint.
6. The routing receipt command encountered a pre-existing `line 486.run: invalid modelUse` validation failure in the local swarm journal. Leave the journal intact and report that limitation if it remains relevant. This is independent of the application redesign.
