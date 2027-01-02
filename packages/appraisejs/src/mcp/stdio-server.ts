import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'

import { createAppraiseMcpServer, type AppraiseMcpServerOptions } from './server-factory.js'

export async function runAppraiseMcp(options: AppraiseMcpServerOptions): Promise<void> {
  const server = await createAppraiseMcpServer(options)
  await server.connect(new StdioServerTransport())
}
