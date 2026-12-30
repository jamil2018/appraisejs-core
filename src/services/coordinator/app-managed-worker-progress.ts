import { readableJourneyUpdate } from '@/lib/quality-journey/agent-narration'
import type { ManagedProviderProgress, ManagedWorkerProgressKind } from '@/lib/quality-journey/managed-progress'

type Scope = { journeyId: string; targetProjectId: string; attemptId: string }
type WorkerProgress = { updated: number; events: ManagedWorkerProgressKind[]; messages?: string[] }
const entriesLimit = 256
const expiryMs = 30 * 60_000
const messageLimit = 12
const runtime = globalThis as typeof globalThis & {
  appraiseManagedWorkerProgress?: Map<string, WorkerProgress>
}
const progress = (runtime.appraiseManagedWorkerProgress ??= new Map())

function scopeKey(scope: Scope) {
  return JSON.stringify([scope.targetProjectId, scope.journeyId, scope.attemptId])
}

/** Live, attempt-scoped updates. Keep only milestones and a bounded set of user-facing messages. */
export function recordAppManagedWorkerProgress(
  scope: Scope,
  update: ManagedWorkerProgressKind | ManagedProviderProgress,
) {
  const key = scopeKey(scope)
  const now = Date.now()
  const previous = progress.get(key)
  const events = previous?.events ?? []
  const messages = previous?.messages ?? []
  let next: WorkerProgress
  if (typeof update === 'string') {
    if (events.includes(update)) return
    next = { updated: now, events: [...events, update], messages }
  } else {
    const message = readableJourneyUpdate(update.text)
    if (!message || messages.includes(message)) return
    next = { updated: now, events, messages: [...messages.slice(1 - messageLimit), message] }
  }
  progress.delete(key)
  progress.set(key, next)
  if (progress.size > entriesLimit) {
    const oldest = progress.keys().next()
    if (!oldest.done) progress.delete(oldest.value)
  }
  return typeof update === 'string' ? undefined : next.messages?.at(-1)
}

export function readAppManagedWorkerProgress(scope: Scope) {
  const entry = progress.get(scopeKey(scope))
  if (!entry || Date.now() - entry.updated >= expiryMs) return { events: [], messages: [] }
  return { events: entry.events, messages: entry.messages ?? [] }
}
