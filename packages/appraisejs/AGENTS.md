# appraisejs Package Agent Guidance

This package provides the public AppraiseJS CLI, coordinator client, and MCP server. Follow root
`AGENTS.md` first, then this file for package-specific routing.

## Sources Of Truth

- CLI entry point: `src/cli.ts`.
- MCP server: `src/mcp.ts`.
- Coordinator client and project binding: `src/coordinator-client.ts`, `src/project-identity.ts` and `src/diagnostics.ts`.
- MCP operations and generated inventory: `src/mcp/contract.ts` and `src/agent-setup-capabilities.json`.
- Package contract: `docs/coordinator-api-mcp.md` and `docs/agent-mcp-setup.md`.

## Rules

- MCP supports stdio and Streamable HTTP; stdout is reserved for stdio protocol traffic.
- Diagnostics and recovery guidance should go to stderr when stdio MCP is active.
- A coordinator is bound to one canonical project fingerprint.
- MCP failures must be returned to the MCP client; do not automatically fall back to a CLI path.
- Keep `npm run setup:mcp` and docs aligned when endpoint, transport, or registration behavior changes.
- Update package docs, MCP docs, and agent lifecycle guidance when CLI commands, coordinator project binding, MCP tools,
  transports, setup output, recovery behavior, or package contracts change.

## Validation

- Run `npm --prefix packages/appraisejs run test` for package behavior changes.
- Run `npm run release:check:mcp-http` from the repository root for HTTP policy, registry, contract and build checks.
- Run `npm --prefix packages/appraisejs test -- src/mcp-transport-revocation.test.ts` for stdio and loopback HTTP
  revocation and reconnect behavior.
- Run `npm run build:appraisejs` for release-like CLI/MCP changes.
