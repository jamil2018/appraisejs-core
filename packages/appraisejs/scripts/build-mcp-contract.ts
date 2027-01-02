import { writeFile } from 'node:fs/promises'
import path from 'node:path'

import { externalMcpToolNames } from '../src/mcp/contract.js'
import { mcpContractForServer } from '../src/mcp/registry.js'
import { createAppraiseMcpServer } from '../src/mcp/server-factory.js'

async function contract(externalTools: boolean) {
  const server = await createAppraiseMcpServer({ cwd: process.cwd(), baseUrl: 'http://127.0.0.1:3000', externalTools })
  const definitions = [...mcpContractForServer(server)].sort(
    (left, right) => left.kind.localeCompare(right.kind) || left.name.localeCompare(right.name),
  )
  await server.close()
  return definitions
}

const fixture = {
  schemaVersion: 3,
  default: await contract(false),
  externalTools: (await contract(true)).filter(definition => externalMcpToolNames.includes(definition.name)),
}
await writeFile(path.resolve('src/mcp-contract.fixture.json'), `${JSON.stringify(fixture, null, 2)}\n`)
await writeFile(
  path.resolve('src/agent-setup-capabilities.json'),
  `${JSON.stringify(
    {
      tools: fixture.default.filter(definition => definition.kind === 'tool').map(definition => definition.name),
      resources: fixture.default
        .filter(
          (definition): definition is typeof definition & { uri: string } =>
            definition.kind === 'resource' && typeof definition.uri === 'string',
        )
        .map(definition => definition.uri),
    },
    null,
    2,
  )}\n`,
)
