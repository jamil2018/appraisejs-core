import { chatReplyProviderNames, type ChatReplySelection } from '@/lib/conversation/reply-selection'

import { ProviderIcon } from '../quality-journeys/journey-composer-settings'
import { userMessageClass } from './conversation-message-styles'

export function UserMessage({ text }: { text: string }) {
  return (
    <div className="min-w-0 max-w-full space-y-2">
      <p className="text-right text-xs text-muted-foreground">You</p>
      <p className={userMessageClass}>{text}</p>
    </div>
  )
}

export function ProviderLabel({ provider, model }: { provider: ChatReplySelection['provider']; model?: string }) {
  return (
    <span className="flex items-center gap-2 text-xs text-muted-foreground">
      <ProviderIcon provider={provider} />
      {chatReplyProviderNames[provider]}
      {model && <span className="truncate">{model}</span>}
    </span>
  )
}
