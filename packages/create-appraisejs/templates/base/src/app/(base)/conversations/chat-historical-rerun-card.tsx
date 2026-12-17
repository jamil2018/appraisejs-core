import Link from 'next/link'
import type { ConversationRecord } from '@/lib/conversation/workspace-records'
import { workspaceRecordHref } from '@/lib/conversation/workspace-records'
import { answerRerunOutcome, readChatRerunReview } from '@/services/conversation/chat-historical-rerun'
import { HistoricalRerunControl } from '../test-runs/[id]/historical-rerun-control'
import { RefreshRerunStatus } from './refresh-rerun-status'

export async function ChatHistoricalRerunCard({
  projectId,
  testRunId,
  binding,
  conversationId,
  messageId,
}: {
  projectId: string
  testRunId: string
  binding: NonNullable<ConversationRecord['historicalRerun']>
  conversationId: string
  messageId: string
}) {
  const review = await readChatRerunReview(projectId, testRunId, binding)
  if (!review)
    return (
      <p className="mt-2 text-sm text-muted-foreground">
        This saved review is stale. Ask for a fresh review of the original failure.
      </p>
    )
  if (review.status === 'started') {
    const outcome = await answerRerunOutcome(projectId, testRunId, undefined, binding.scenarioRevisionId)
    return (
      <section aria-label="Successor rerun" className="mt-2 space-y-2 rounded-lg border p-3 text-sm">
        <h3 className="font-medium">Successor rerun</h3>
        <p className="break-words">{outcome.content}</p>
        {outcome.records.map(record => (
          <Link
            key={record.id}
            className="app-focus block w-fit underline"
            href={workspaceRecordHref(projectId, record)}
          >
            {record.title}
          </Link>
        ))}
        <RefreshRerunStatus />
      </section>
    )
  }
  return (
    <div className="mt-2">
      <p className="mb-2 text-sm font-medium">Would you like to review this run before rerunning it?</p>
      <HistoricalRerunControl
        review={review}
        projectId={projectId}
        testRunId={testRunId}
        artifactView={false}
        chat={{ conversationId, messageId }}
      />
    </div>
  )
}
