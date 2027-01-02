import { readFile } from 'node:fs/promises'
import { beforeAll, describe, expect, it } from 'vitest'

import { createAppraiseMcpServer } from './mcp/server-factory.js'
import {
  assertCanonicalMcpDefinitions,
  assertUniqueMcpDefinitions,
  mcpContractForServer,
  type McpContractDefinition,
} from './mcp/registry.js'
import {
  canonicalMcpResourceAnnotations,
  canonicalMcpToolAnnotations,
  canonicalMcpToolNames,
  externalMcpToolNames,
} from './mcp/contract.js'
import { mcpCapabilities, mcpContractHash } from './mcp/shared.js'

type ContractFixture = {
  schemaVersion: 3
  default: McpContractDefinition[]
  externalTools: McpContractDefinition[]
}

async function fixture(): Promise<ContractFixture> {
  return JSON.parse(await readFile(new URL('./mcp-contract.fixture.json', import.meta.url), 'utf8'))
}

async function publishedContract(externalTools?: boolean): Promise<McpContractDefinition[]> {
  const server = await createAppraiseMcpServer({ cwd: process.cwd(), baseUrl: 'http://127.0.0.1:3000', externalTools })
  try {
    return [...mcpContractForServer(server)].sort(
      (left, right) => left.kind.localeCompare(right.kind) || left.name.localeCompare(right.name),
    )
  } finally {
    await server.close()
  }
}

describe('canonical MCP contract registry', () => {
  let contract: readonly McpContractDefinition[]
  beforeAll(async () => {
    contract = await publishedContract()
  })

  it('matches the complete Journey-only names and schemas without depending on registration order', async () => {
    const expected = await fixture()
    expect(contract).toEqual(expected.default)
  })

  it('publishes the legacy external Journey tools only when the server is started with them', async () => {
    const expected = await fixture()
    const withExternalTools = await publishedContract(true)
    const names = (definitions: readonly McpContractDefinition[]) => definitions.map(definition => definition.name)

    expect(names(contract).filter(name => externalMcpToolNames.includes(name))).toEqual([])
    expect(
      names(withExternalTools)
        .filter(name => !names(contract).includes(name))
        .sort(),
    ).toEqual([...externalMcpToolNames].sort())
    expect(withExternalTools.filter(definition => externalMcpToolNames.includes(definition.name))).toEqual(
      expected.externalTools,
    )
  })

  it('reports a contract identity that matches the published surface', async () => {
    const expected = await fixture()
    expect(mcpCapabilities().compact).toMatchObject({
      externalToolsEnabled: false,
      mcpContractHash: mcpContractHash(expected.default),
      workflowCriticalToolCount: canonicalMcpToolNames.length,
    })
    expect(mcpCapabilities(true).compact).toMatchObject({
      externalToolsEnabled: true,
      workflowCriticalToolCount: canonicalMcpToolNames.length + externalMcpToolNames.length,
    })
    expect(mcpCapabilities(true).compact.mcpContractHash).not.toBe(mcpCapabilities().compact.mcpContractHash)
  })

  it('has the exact Journey allowlist, real handlers, and annotations', () => {
    expect(() => assertCanonicalMcpDefinitions(contract)).not.toThrow()
    for (const definition of contract) {
      if (definition.kind === 'tool')
        expect(definition.annotations).toEqual(canonicalMcpToolAnnotations[definition.name])
      else expect(definition.annotations).toEqual(canonicalMcpResourceAnnotations[definition.name])
    }
  })

  it('marks collaboration status as an open-world scheduler operation, not a read-only lookup', () => {
    expect(canonicalMcpToolAnnotations.collaboration_status).toMatchObject({
      readOnlyHint: false,
      openWorldHint: true,
    })
  })

  it('retires Journey redemption while preserving historical reads and collaboration redemption', () => {
    const names = contract.map(definition => definition.name)
    expect(names).not.toContain('quality_journey_handoff_redeem')
    expect(canonicalMcpToolNames).not.toContain('quality_journey_handoff_redeem')
    expect(names).toContain('collaboration_handoff_redeem')
    expect(
      contract.find(definition => definition.name === 'quality_journey_handoff_inspect')?.annotations,
    ).toMatchObject({ readOnlyHint: true })
  })

  it('exposes Journey-scoped locator inputs and no legacy qualityPlanId input', () => {
    for (const name of ['locator_search', 'locator_graph_query', 'locator_ensure']) {
      const schema = contract.find(definition => definition.name === name)?.inputSchema as {
        properties?: Record<string, unknown>
      }
      expect(schema.properties).toHaveProperty('journeyId')
      expect(schema.properties).not.toHaveProperty('qualityPlanId')
    }
  })

  it('fails fast for duplicate, invalid, and unknown definitions', () => {
    const tool = { kind: 'tool', name: 'duplicate' } as const
    expect(() => assertUniqueMcpDefinitions([tool, tool])).toThrow('Duplicate or invalid MCP definition')
    expect(() => assertUniqueMcpDefinitions([{ kind: 'tool', name: '' }])).toThrow(
      'Duplicate or invalid MCP definition',
    )
    expect(() => assertUniqueMcpDefinitions([{ kind: 'unknown', name: 'operation' } as never])).toThrow(
      'Unknown MCP definition kind',
    )
  })
})
