# Production dependency review, 18 December 2026

The comparison starts at `2729397ad92b046d18b7dc549aedee4df7ae9aac` on `appraise-1.0`.
Run `npm audit --omit=dev --json` from the root, `packages/appraisejs` and
`packages/create-appraisejs` using the committed locks. The registry feed can change.
Count distinct advisory URLs in the object entries of each finding's `via` array.
String entries identify dependent packages and do not add advisory IDs.

| Workspace         | npm findings before → after | Unique advisory IDs before → after |
| ----------------- | --------------------------: | ---------------------------------: |
| Root              |                      34 → 0 |                             45 → 0 |
| appraisejs        |                      10 → 0 |                             55 → 0 |
| create-appraisejs |                       1 → 0 |                              3 → 0 |
| Across all three  |                      45 → 0 |                             79 → 0 |

[GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)
affects Zod below 4.6.6. Upgrading only the root dependency to 4.6.7 in a disposable
resolution left Zod 3.25.76 under `@a2ui/web_core` and CopilotKit's `a2ui-renderer`,
`core` and `shared`. The root now uses Zod 4.6.7. Its only CopilotKit use was dispatch
of one validated AG-UI event. The existing review card now receives the parsed
content directly, removing CopilotKit React 1.90.2 and its A2UI subtree. The root, CLI and
starter locks resolve only Zod 4.6.7. The generator has no Zod dependency. No Zod override is needed.

Both the root and generated app preserve UUID-shaped historical identifiers,
minute-precision UTC timestamps, sparse permission changes and the original
optional behavior of opaque payload fields. Approval remains explicit. The
worker schema tests compare the serialized draft-07 definitions, role prompts
and triage output with the pre-migration contracts.

## Resolution changes

The new resolutions use a 2026-12-11 UTC publication cutoff. Registry integrity and
publication dates were checked for the new or changed package/version pairs.

| Package                   | Root                       | appraisejs        | create-appraisejs |
| ------------------------- | -------------------------- | ----------------- | ----------------- |
| cross-spawn               | 7.0.6 → 7.1.2              | 7.0.6 → 7.1.2     | 7.0.6 → 7.1.2     |
| @modelcontextprotocol/sdk | 1.29.0 → 1.32.2            | 1.29.0 → 1.32.2   | —                 |
| @hono/node-server         | 1.19.17 → 2.1.11           | 1.19.14 → 2.1.11  | —                 |
| hono                      | 4.13.13 → 4.13.24          | 4.12.25 → 4.13.24 | —                 |
| body-parser               | 2.3.0 → 2.4.0              | 2.2.2 → 2.4.0     | —                 |
| fast-uri                  | 3.1.8 → 3.1.9              | 3.1.2 → 3.1.9     | —                 |
| ip-address                | 10.7.4 → 10.7.7            | 10.2.0 → 10.7.7   | —                 |
| proxy-addr                | 2.0.8 unchanged            | 2.0.7 → 2.0.8     | —                 |
| qs                        | 6.16.1 → 6.17.2            | 6.15.2 → 6.17.2   | —                 |
| zod                       | 3.25.76 → 4.6.7            | 4.4.3 → 4.6.7     | —                 |
| baseline-browser-mapping  | 2.10.43 → 2.11.43          | —                 | —                 |
| brace-expansion           | 5.0.7 → 5.1.4              | —                 | —                 |
| archiver                  | 7.0.1 → removed            | —                 | —                 |
| archiver-utils → glob     | 10.5.0 removed with parent | —                 | —                 |
| minimatch                 | 10.2.4 → dev only          | —                 | —                 |
| deepmerge-ts              | 7.1.5 → 8.0.2              | —                 | —                 |
| effect                    | 3.21.0 → 3.22.6            | —                 | —                 |
| dompurify                 | 3.4.8 → 3.5.1              | —                 | —                 |
| katex                     | 0.16.47 → removed          | —                 | —                 |

The previous unbounded minimatch override forced minimatch 11 under glob 11,
which expects 10. The operation projection check then discovered zero steps.
The two ZIP downloads now use zip-stream directly (6.0.1 transitive → 7.0.5
direct). This removes the production directory walker and the need for that
override. Development tools resolve their declared minimatch ranges. They are
outside the production audit and still require separate security review.

## Compatibility checks for future refreshes

- Keep the MCP schema fixture unchanged when updating the SDK and Zod. The wire
  contract includes minute-precision UTC timestamps and slash-prefixed routes.
- Exercise both ZIP downloads against real ZIP streams. Playwright exports
  must keep deterministic entry order, contents and timestamps.
- Recheck the scoped overrides when their parent packages change. Prisma 6 pins
  older merge and effect libraries. Run client generation, migration validation
  and scaffold database preparation after any change.
- The Monaco override updates the installed DOMPurify dependency. Monaco 0.56.0
  embeds a separate 3.4.8 copy in its ESM sources. The React loader defaults to
  Monaco 0.55.1. A local Chromium test using that integrity-checked distribution
  rendered a Markdown hover and recorded execution inside the bundled DOMPurify
  3.2.7 module. The npm audit covers the dependency tree only. Updating the editor
  distribution and its embedded code requires separate work.
