import type { ChatReplySelection } from '@/lib/conversation/reply-selection'
import { refreshChatProviders } from '@/services/coordinator/app-managed-journey-provider-cache'
import {
  prepareClaudeCodeChat,
  releaseClaudeCodeChat,
} from '@/services/provider-connection/claude-code-connection-service'
import {
  prepareCursorChatModels,
  updateCursorChatPresence,
} from '@/services/provider-connection/cursor-connection-service'
import { isChatGptReviewMode } from '@/services/provider-connection/chatgpt-connection-service'

// Readiness is a performance hint. The owning sender still verifies each dispatch.
export function createChatReadiness(deps: {
  refresh: () => Promise<boolean>
  prepareClaude: () => Promise<void>
  releaseClaude: () => void
  cursorPresence: typeof updateCursorChatPresence
  prepareCursor: typeof prepareCursorChatModels
}) {
  const tabs = new Map<string, number>()
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let nextRefresh = 0
  let latest: { project: string; model: string; secondary?: string } | undefined
  let preparing = false

  function drain() {
    if (preparing || !latest || !tabs.size) return
    const { project, model, secondary } = latest
    latest = undefined
    preparing = true
    void deps
      .prepareCursor(project, model, secondary)
      .catch(() => undefined)
      .finally(() => {
        preparing = false
        drain()
      })
  }
  function schedule() {
    clearTimeout(timer)
    const now = Date.now()
    for (const [tab, until] of tabs) if (until <= now) tabs.delete(tab)
    if (!tabs.size) {
      generation++
      nextRefresh = 0
      latest = undefined
      deps.releaseClaude()
      return
    }
    if (now >= nextRefresh) {
      nextRefresh = now + 60_000
      const epoch = generation
      void deps
        .refresh()
        .then(ready => {
          if (epoch !== generation) return
          if (ready) return deps.prepareClaude()
          deps.releaseClaude()
        })
        .catch(() => undefined)
    }
    timer = setTimeout(schedule, Math.max(0, Math.min(nextRefresh, ...tabs.values()) - now))
    timer.unref?.()
  }
  return {
    async presence(tab: string, event: 'open' | 'close' | 'resume') {
      if (event === 'close') {
        if (!tabs.delete(tab)) return
      } else {
        if (!tabs.has(tab) && tabs.size >= 128) return
        tabs.set(tab, Date.now() + 90_000)
      }
      schedule()
      await deps.cursorPresence(tab, event)
    },
    select(project: string, selection: ChatReplySelection) {
      if (selection.provider !== 'CURSOR' || !tabs.size) return
      const { model, routing } = selection
      const secondary = routing && (routing.autoRoute || routing.delegate) ? routing.secondaryModel : undefined
      latest = { project, model, secondary }
      drain()
    },
  }
}
const runtime = globalThis as typeof globalThis & { appraiseChatReadiness?: ReturnType<typeof createChatReadiness> }
export const chatReadiness = (runtime.appraiseChatReadiness ??= createChatReadiness({
  refresh: async () => !isChatGptReviewMode() && refreshChatProviders(),
  prepareClaude: prepareClaudeCodeChat,
  releaseClaude: releaseClaudeCodeChat,
  cursorPresence: updateCursorChatPresence,
  prepareCursor: prepareCursorChatModels,
}))
