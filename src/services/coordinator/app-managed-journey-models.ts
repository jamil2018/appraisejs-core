import { listManagedCodexModels } from '@/lib/quality-journey/codex-app-server/managed-analysis-sender'
import type { ManagedWorkerModelOption, ManagedWorkerProvider } from '@/lib/quality-journey/managed-worker-preferences'
import { getClaudeCodeModelOptions } from '@/services/provider-connection/claude-code-connection-service'
import { getCursorModelOptions } from '@/services/provider-connection/cursor-connection-service'

import { readChatGptJourneyModelOptions } from './chatgpt-journey-sender'

const fetchModels: Record<ManagedWorkerProvider, () => Promise<ManagedWorkerModelOption[] | undefined>> = {
  CHATGPT: readChatGptJourneyModelOptions,
  CODEX: listManagedCodexModels,
  CLAUDE_CODE: getClaudeCodeModelOptions,
  CURSOR: getCursorModelOptions,
}
const pending = new Map<ManagedWorkerProvider, Promise<ManagedWorkerModelOption[] | undefined>>()

export function fetchManagedJourneyModelOptions(provider: ManagedWorkerProvider) {
  return fetchModels[provider]()
}

/** Deduplicate simultaneous reads while letting subsequent requests observe account or CLI changes. */
export async function getManagedJourneyModelOptions(provider: ManagedWorkerProvider) {
  const existing = pending.get(provider)
  if (existing) return existing
  const reading = fetchManagedJourneyModelOptions(provider)
    .catch(() => undefined)
    .finally(() => pending.delete(provider))
  pending.set(provider, reading)
  return reading
}
