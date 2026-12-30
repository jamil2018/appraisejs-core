import { Square } from 'lucide-react'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { ComposerSendButton } from '@/components/ui/composer-send-button'
import { useAutoResizeTextarea } from '@/components/ui/use-auto-resize-textarea'
import { useHydrated } from '@/hooks/use-hydrated'
import { chatGptModelLabel } from '@/lib/conversation/reply-selection-models'
import {
  chatReplyProviderNames,
  chatReplyProviderRoutes,
  chatReplySelectionSchema,
  type ChatReplySelection,
} from '@/lib/conversation/reply-selection'
import { AI_PROVIDERS_PATH } from '@/lib/project-scope'
import { useChatReplyCatalog } from '../conversations/use-chat-reply-catalog'
import { JourneyComposerSettings } from '../quality-journeys/journey-composer-settings'
import { ActionEnvironmentSelect, type ActionTryEnvironment } from './action-try-panel'
import type { ActionAgentSetup, ActionChat } from './use-action-chat'
import type { ActionDraft } from './use-action-draft'

const modelLabel = ({ model, provider }: ChatReplySelection) =>
  provider === 'CHATGPT' ? chatGptModelLabel(model) : model

function ProviderPicker({
  chat,
  disabled,
  reading,
}: {
  chat: ActionChat
  disabled: boolean
  reading: ReturnType<typeof useChatReplyCatalog>
}) {
  const { catalog, loading, onOpenChange, unavailableProviders } = reading
  const { provider: selection, setProvider } = chat
  const models = catalog?.[selection.provider].models ?? []
  const choose = (next: { provider?: string; model?: string | null; effort?: string }) => {
    const checked = chatReplySelectionSchema.safeParse({ ...selection, ...next })
    if (checked.success) setProvider(checked.data)
  }
  return (
    <JourneyComposerSettings
      mode="chat"
      provider={selection.provider}
      loadingModels={loading && !models.length}
      unavailableProviders={unavailableProviders}
      models={
        models.some(option => option.value === selection.model)
          ? models
          : [{ value: selection.model, label: modelLabel(selection), disabled: true }, ...models]
      }
      model={selection.model}
      effort={selection.effort ?? null}
      onEffortChange={effort => choose({ effort: effort ?? undefined })}
      onModelChange={model => choose({ model })}
      onProviderChange={provider => {
        if (provider !== 'CODEX') choose({ provider, model: catalog?.[provider].models[0]?.value, effort: undefined })
      }}
      onOpenChange={onOpenChange}
      disabled={disabled}
    />
  )
}

/** Where the person describes the action, picks the site to try it on and picks who does the work. */
export function ActionChatComposer({
  agent,
  chat,
  draft,
  environments,
  hint,
}: {
  agent: ActionAgentSetup
  chat: ActionChat
  draft: ActionDraft
  environments: ActionTryEnvironment[]
  hint: string
}) {
  const [text, setText] = useState('')
  const hydrated = useHydrated()
  const field = useAutoResizeTextarea(text, 144)
  const reading = useChatReplyCatalog(chat.projectId)
  const { provider } = chat.provider
  const name = chatReplyProviderNames[provider]
  const ready = reading.catalog
    ? reading.loading || reading.catalog[provider].models.length > 0
    : !agent.setupNeeded || provider !== agent.selection?.provider
  const waiting = !hydrated || Boolean(draft.work)
  const place = environments.find(item => item.id === draft.target.environmentId)

  const send = async () => {
    if (waiting || !text.trim()) return
    setText('')
    if (!(await chat.send(text))) setText(current => current || text)
  }
  return (
    <div className="space-y-2">
      <form
        className="journey-composer grid min-w-0 gap-2"
        onSubmit={event => {
          event.preventDefault()
          void send()
        }}
      >
        <textarea
          aria-label="Message the agent"
          className="journey-composer-field"
          enterKeyHint="send"
          maxLength={8000}
          placeholder={hint}
          ref={field}
          rows={1}
          value={text}
          onChange={event => setText(event.target.value)}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
            event.preventDefault()
            void send()
          }}
        />
        <div className="flex min-w-0 items-center justify-end gap-1">
          <div className="mr-auto flex min-w-0 items-center text-xs text-muted-foreground">
            <span aria-hidden="true" className="whitespace-nowrap pl-2">
              Try it on
            </span>
            <ActionEnvironmentSelect
              className="h-9 min-w-0 px-2 text-xs"
              disabled={waiting}
              environments={environments}
              value={draft.target.environmentId}
              variant="quiet"
              onChange={environmentId => draft.setTarget(current => ({ ...current, environmentId }))}
            />
          </div>
          <ProviderPicker chat={chat} disabled={waiting} reading={reading} />
          {chat.busy ? (
            <Button
              type="button"
              variant="outline"
              className="size-9 rounded-full p-0"
              aria-label="Stop the agent"
              title="Stop"
              onClick={chat.stop}
            >
              <Square aria-hidden="true" className="size-3.5 fill-current" />
            </Button>
          ) : (
            <ComposerSendButton
              className="size-9 rounded-full [&_span]:hidden"
              accessibleLabel="Send message"
              label="Send"
              hasDraft={Boolean(text.trim())}
              disabled={waiting || !text.trim()}
            />
          )}
        </div>
      </form>
      <p className="px-2 text-xs leading-5 text-muted-foreground">
        {ready ? (
          `${name} receives this chat, the action’s code and the text of the pages it opens on ${place?.name}. Passwords saved in AppraiseJS are removed from those pages. It asks before it changes anything on the site.`
        ) : (
          <>
            {name} isn’t connected, so the agent can’t reply yet.{' '}
            <a
              className="app-focus rounded font-medium text-foreground underline"
              href={`${AI_PROVIDERS_PATH}?${new URLSearchParams({ project: chat.projectId, provider: chatReplyProviderRoutes[provider], returnTo: '/actions/create' })}`}
            >
              Set up an AI provider
            </a>{' '}
            or write the action in Code.
          </>
        )}
      </p>
    </div>
  )
}
