import { randomUUID } from 'node:crypto'
import { appendConversationTurn } from '../../src/services/conversation/conversation-service'
import { controlledChatReply } from '../../src/services/conversation/controlled-chat-reply'
import { nativeProjectRead } from '../../src/services/conversation/native-project-read'
import { bindProjectChatTools } from '../../src/services/conversation/project-chat-tools'
import prisma from '../../src/config/db-config'

// Only the provider's two text outputs are fixtures. Discover and execute the real
// project tool, then commit its records through the ordinary Chat journal.
async function propose(project: string, conversation: string, groups: object[]) {
  const generation = randomUUID()
  const content = 'Write the requested feature tests grouped by module and suite.'
  const selection = { provider: 'CLAUDE_CODE', model: 'opus' } as const
  const turn = await appendConversationTurn({
    targetProjectId: project,
    conversationId: conversation,
    idempotencyKey: randomUUID(),
    content,
    replySelection: selection,
    plainProviderReply: true,
    chatGeneration: generation,
    reply: { content: 'Waiting for test suggestions' },
  })
  const ask = Object.assign(
    async (prompt: string, signal: AbortSignal) => {
      const read = nativeProjectRead(bindProjectChatTools(project, { shareResults: true }), prompt)
      const result = await read.resolveWithDiscovery(
        'APPRAISE_DISCOVER:scenarios',
        signal,
        async () => 'APPRAISE_TOOL:' + JSON.stringify({ name: 'save_drafted_tests', arguments: { groups } }),
      )
      return { ...result, status: 'completed' as const, localOutput: read.localOutput }
    },
    { identity: { accountFingerprint: 'fixture', executableSha256: 'fixture' } },
  )
  const owner = { project, conversation, generation, messageId: turn.messages[1].id }
  if (!(await controlledChatReply(ask, selection, owner, content, 'Fixture')))
    throw new Error('Chat reply unavailable.')
}

await propose(process.argv[2], process.argv[3], JSON.parse(process.argv[4])).finally(() => prisma.$disconnect())
