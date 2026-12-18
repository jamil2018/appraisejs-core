# Production dependency review, 18 December 2026

The comparison starts at `2729397ad92b046d18b7dc549aedee4df7ae9aac` on `appraise-1.0`.
Run `npm audit --omit=dev --json` from the root, `packages/appraisejs` and
`packages/create-appraisejs` using the committed locks. The registry feed can change.
Count distinct advisory URLs in the object entries of each finding's `via` array.
String entries identify dependent packages and do not add advisory IDs.

| Workspace         | npm findings before → after | Unique advisory IDs before → after |
| ----------------- | --------------------------: | ---------------------------------: |
| Root              |                      34 → 9 |                             45 → 1 |
| appraisejs        |                      10 → 0 |                             55 → 0 |
| create-appraisejs |                       1 → 0 |                              3 → 0 |
| Across all three  |                      45 → 9 |                             79 → 1 |

The root audit still fails. [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)
affects Zod below 4.6.6. Upgrading only the root dependency to 4.6.7 in a disposable
resolution left Zod 3.25.76 under `@a2ui/web_core` and CopilotKit's `a2ui-renderer`,
`core` and `shared`. A complete migration needs compatible upstream dependencies
and verification of validation errors, coordinator JSON schemas and Journey review cards.

## Resolution changes

The new resolutions use a 2026-12-11 UTC publication cutoff. Registry integrity and
publication dates were checked for all 30 new or changed package/version pairs.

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
| zod                       | 3.25.76 unchanged          | 4.4.3 → 4.6.7     | —                 |
| baseline-browser-mapping  | 2.10.43 → 2.11.43          | —                 | —                 |
| brace-expansion           | 5.0.7 → 5.1.4              | —                 | —                 |
| archiver                  | 7.0.1 → 8.0.0              | —                 | —                 |
| archiver-utils → glob     | 10.5.0 removed with parent | —                 | —                 |
| minimatch                 | 10.2.4 → 11.0.12           | —                 | —                 |
| deepmerge-ts              | 7.1.5 → 8.0.2              | —                 | —                 |
| effect                    | 3.21.0 → 3.22.6            | —                 | —                 |
| dompurify                 | 3.4.8 → 3.5.1              | —                 | —                 |
| katex                     | 0.16.47 → 0.18.4           | —                 | —                 |

## Compatibility checks for future refreshes

- Keep the MCP schema fixture unchanged when updating the SDK and Zod. The wire
  contract includes minute-precision UTC timestamps and slash-prefixed routes.
- Exercise both ZIP downloads against Archiver's real streams. Playwright exports
  must keep deterministic entry order, contents and timestamps.
- Recheck the scoped overrides when their parent packages change. Prisma 6 pins
  older merge and effect libraries. Run client generation, migration validation
  and scaffold database preparation after any change.
- CopilotKit's math dependency uses KaTeX 0.18.4 because subsequent 0.18 releases
  pull Commander 15, which requires Node 22.12 or later. Preserve Node 20.19 support.
- The Monaco override updates the installed DOMPurify dependency. Monaco 0.56.0
  also embeds a separate 3.4.8 copy in its ESM sources. The React loader defaults
  to externally hosted Monaco 0.55.1. Review the actual shipped editor asset
  separately before claiming runtime coverage from the npm audit.
