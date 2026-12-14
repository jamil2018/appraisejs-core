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

export function displayChatModel(provider: ChatReplySelection['provider'], model: string) {
  return provider === 'CURSOR'
    ? model.replace(/^default\[\](?= · |$)/, 'Auto').replace(/( × )default\[\]$/, '$1Auto')
    : model
}

export function ProviderLabel({ provider, model }: { provider: ChatReplySelection['provider']; model?: string }) {
  return (
    <span className="flex items-center gap-2 text-xs text-muted-foreground">
      <ProviderIcon provider={provider} />
      {chatReplyProviderNames[provider]}
      {model && <span className="truncate">{displayChatModel(provider, model)}</span>}
    </span>
  )
}
