import { bindCursorLookup } from '@/services/provider-connection/cursor-connection-service'

import type { ConversationLookupProvider } from './conversation-read-service'

export async function createCursorReadProvider(bindLookup = bindCursorLookup): Promise<ConversationLookupProvider> {
  const run = await bindLookup()
  return async ({ lookup, signal }) => {
    const authorized = await run(signal)
    if (!authorized) return 'failed'
    signal.throwIfAborted()
    await lookup()
    return 'completed'
  }
}
