'use client'

import { useSyncExternalStore } from 'react'
import { AgentActivityLog } from '@/components/agent-activity/agent-activity'
import type { CompletedChatActivity } from '@/services/conversation/chat-reply-progress'

const labels: Record<CompletedChatActivity, string> = {
  query: 'Prepared a project query',
  interface: 'Built an interactive view',
  discovering: 'Found Appraise tools',
  delegating: 'Consulted the secondary model',
  counting: 'Counted saved test scenarios',
  reports: 'Read saved reports',
  outcomes: 'Summarized recent test runs',
  studio: 'Checked Studio inventory',
  searching: 'Searched project records',
  scenario: 'Read the saved scenario',
  run: 'Checked the test run',
  journey: 'Checked Journey progress',
  review: 'Looked up saved reviews',
}
export function ChatActivityLog({ stages }: { stages: CompletedChatActivity[] }) {
  return <AgentActivityLog entries={stages.map((stage, index) => ({ id: String(index), label: labels[stage] }))} />
}

// Browser-local display history only. Never store arguments, message text or provider output.
function key(project: string, conversation: string, message: string) {
  return 'appraise.chat-activity.v1:' + JSON.stringify([project, conversation, message])
}
export function saveChatActivities(
  project: string,
  conversation: string,
  message: string,
  stages: CompletedChatActivity[],
) {
  try {
    window.localStorage.setItem(key(project, conversation, message), JSON.stringify(stages))
  } catch {
    /* The live turn still shows the log when storage is disabled. */
  }
}
function subscribe(update: () => void) {
  window.addEventListener('storage', update)
  return () => window.removeEventListener('storage', update)
}
export function SavedChatActivities({
  projectId,
  conversationId,
  messageId,
}: {
  projectId: string
  conversationId: string
  messageId: string
}) {
  const value = useSyncExternalStore(
    subscribe,
    () => {
      try {
        return window.localStorage.getItem(key(projectId, conversationId, messageId))
      } catch {
        return null
      }
    },
    () => null,
  )
  if (!value || value.length > 1024) return null
  let stages: unknown
  try {
    stages = JSON.parse(value)
  } catch {
    return null
  }
  if (
    !Array.isArray(stages) ||
    stages.length > 32 ||
    !stages.every(stage => typeof stage === 'string' && Object.hasOwn(labels, stage))
  )
    return null
  return <ChatActivityLog stages={stages} />
}
