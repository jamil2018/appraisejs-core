import { chatReplySelectionSchema, type ChatReplySelection } from '@/lib/conversation/reply-selection'

import { defaultManagedWorkerModel } from './managed-worker-preferences'
import type { JourneyProviderChoices } from './journey-provider-choices'

const commonProviders = ['CHATGPT', 'CLAUDE_CODE', 'CURSOR'] as const

/** Seed a new task from a connection and model observed to support both experiences. */
export function sharedTaskProviderDefault(choices: JourneyProviderChoices): ChatReplySelection | undefined {
  for (const provider of commonProviders) {
    if (!choices.readiness[provider]?.ready) continue
    const models = choices.availableModels[provider] ?? []
    const configuredDefault = defaultManagedWorkerModel[provider]
    const preferred = models.find(model => model.value === configuredDefault)
    const orderedModels = preferred ? [preferred, ...models.filter(model => model !== preferred)] : models
    for (const { value: model } of orderedModels) {
      const selection = chatReplySelectionSchema.safeParse({ provider, model })
      if (selection.success) return selection.data
    }
  }
}
