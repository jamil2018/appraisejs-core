import { BadgeCheck, Calculator, Languages, Plus, Sparkles, Square } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuGroup,
  DropdownMenuLabel,
} from '@/components/ui/dropdown-menu'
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
import { AddEnvironmentLink } from './add-environment-link'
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

const prompts = [
  {
    label: 'Calculate a discount',
    Icon: Calculator,
    text: 'Create calculateDiscount in Node.js. Take price and percent as numbers. Return the discounted price as a number. Generate and run tests including 0%, 20% and 100% off.',
  },
  {
    label: 'Format a name',
    Icon: Languages,
    text: 'Join firstName and lastName into a display name. Trim extra spaces and handle an empty last name. Test each case.',
  },
  {
    label: 'Check a price',
    Icon: BadgeCheck,
    text: 'On /products, check that the named product displays the expected price. Use product (string) and price (number) as parameters. Try Desk lamp at $42.',
  },
]
const generate =
  'Implement the current function definition. Preserve the parameters, return types and any tests I supplied. Generate additional test cases and run them.'

/** Uses the definition and trial target already in the editor. */
export function ActionChatComposer({
  agent,
  chat,
  draft,
  environments,
  hint,
  starting = false,
}: {
  agent: ActionAgentSetup
  chat: ActionChat
  draft: ActionDraft
  environments: ActionTryEnvironment[]
  hint: string
  starting?: boolean
}) {
  const { prompt: text, setPrompt: setText } = chat
  const hydrated = useHydrated()
  const field = useAutoResizeTextarea(text, 144)
  const reading = useChatReplyCatalog(chat.projectId, agent.setupNeeded)
  const { provider } = chat.provider
  const ready = reading.catalog
    ? reading.catalog[provider].models.some(model => model.value === chat.provider.model)
    : !agent.setupNeeded
  const waiting = !hydrated || Boolean(draft.work)
  const showSite = draft.usesPage && environments.length > 0
  const place = environments.find(item => item.id === draft.target.environmentId)

  const canSend = ready && !waiting
  const handleKey = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
    event.preventDefault()
    void submitPrompt(text)
  }
  const submitPrompt = async (request: string) => {
    if (!canSend || !request.trim()) return
    setText('')
    if (!(await chat.send(request))) setText(current => current || request)
  }
  return (
    <div className="min-w-0 space-y-2">
      <form
        className="journey-composer grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2"
        onSubmit={event => {
          event.preventDefault()
          void submitPrompt(text)
        }}
      >
        <textarea
          aria-label="Message the assistant"
          readOnly={!hydrated}
          className="journey-composer-field"
          enterKeyHint="send"
          maxLength={8000}
          placeholder={hint}
          ref={field}
          rows={1}
          value={text}
          onChange={event => setText(event.target.value)}
          onKeyDown={handleKey}
        />
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-1">
          {!chat.entries.length && draft.isNew && (
            <DropdownMenu>
              <DropdownMenuTrigger
                disabled={waiting}
                render={
                  <Button
                    type="button"
                    aria-label="Example prompts"
                    title="Example prompts"
                    variant="ghost"
                    size="icon"
                    className="size-9 shrink-0 rounded-full text-foreground [&_svg]:size-5"
                  >
                    <Plus aria-hidden="true" />
                  </Button>
                }
              />
              <DropdownMenuContent side="top" align="start">
                <DropdownMenuGroup>
                  <DropdownMenuLabel>Example prompts</DropdownMenuLabel>
                  {prompts.slice(0, showSite ? 3 : 2).map(({ label, Icon, text: suggestion }) => (
                    <DropdownMenuItem
                      key={label}
                      disabled={text.length + suggestion.length + 1 > 8000}
                      onClick={() => {
                        setText(current => (current.trim() ? current + '\n' + suggestion : suggestion))
                        requestAnimationFrame(() => field.current?.focus())
                      }}
                    >
                      <Icon aria-hidden="true" />
                      {label}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <BrowserSite {...{ showSite, starting, waiting, environments, draft, place }} />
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
              disabled={!canSend || !text.trim()}
            />
          )}
        </div>
      </form>
      <ComposerGuidance {...{ ready, chat, draft, waiting, send: submitPrompt, starting, showSite, place, reading }} />
    </div>
  )
}

function BrowserSite({
  showSite,
  starting,
  waiting,
  environments,
  draft,
  place,
}: {
  showSite: boolean
  starting: boolean
  waiting: boolean
  environments: ActionTryEnvironment[]
  draft: ActionDraft
  place?: ActionTryEnvironment
}) {
  return (
    <>
      {showSite &&
        (starting ? (
          <div className="flex min-w-0 flex-1 items-center gap-1 text-xs text-muted-foreground">
            <span className="hidden shrink-0 whitespace-nowrap pl-1 [@container(min-width:35rem)]:inline">
              Browser site
            </span>
            <ActionEnvironmentSelect
              className="h-9 min-w-0 max-w-44 px-2 text-xs"
              variant="quiet"
              disabled={waiting}
              environments={environments}
              value={draft.target.environmentId}
              onChange={environmentId => draft.setTarget(current => ({ ...current, environmentId }))}
            />
          </div>
        ) : (
          <a
            href="#action-tests"
            title="Change the test environment"
            className="app-focus mr-auto max-w-32 truncate pl-1 text-xs text-muted-foreground hover:underline"
          >
            {place?.name}
          </a>
        ))}
      {!showSite && <div className="mr-auto" />}
    </>
  )
}
function canGenerate(chat: ActionChat, draft: ActionDraft, ready: boolean) {
  return ready && !chat.prompt.trim() && !chat.entries.length && Boolean(draft.definition.intent.title.trim())
}
function ComposerGuidance({
  ready,
  chat,
  draft,
  waiting,
  send,
  starting,
  showSite,
  place,
  reading,
}: {
  ready: boolean
  chat: ActionChat
  draft: ActionDraft
  waiting: boolean
  send: (request: string) => Promise<void>
  starting: boolean
  showSite: boolean
  place?: ActionTryEnvironment
  reading: ReturnType<typeof useChatReplyCatalog>
}) {
  const { provider } = chat.provider
  const name = chatReplyProviderNames[provider]

  return (
    <>
      {canGenerate(chat, draft, ready) && (
        <Button type="button" className="w-full" disabled={waiting} onClick={() => void send(generate)}>
          <Sparkles aria-hidden="true" /> Generate and test
        </Button>
      )}
      {starting && !showSite && draft.usesPage && (
        <p className="px-2 text-xs text-muted-foreground">
          Need a browser? <AddEnvironmentLink />.
        </p>
      )}
      {ready ? (
        <p className="px-2 text-xs text-muted-foreground">
          {name} receives the chat, code, test inputs, expected values and failure details.
          {showSite && <> It can read pages on {place?.name} and asks before changing the site.</>}
        </p>
      ) : reading.catalog?.[provider].models.length ? (
        <p className="px-2 text-xs text-warning">Choose an available {name} model to continue.</p>
      ) : (
        <p className="px-2 text-xs text-muted-foreground">
          Provider setup needed for AI replies.{' '}
          <a
            className="app-focus rounded underline underline-offset-2"
            target="_blank"
            rel="noopener noreferrer"
            href={
              AI_PROVIDERS_PATH +
              '?' +
              new URLSearchParams({ project: chat.projectId, provider: chatReplyProviderRoutes[provider] })
            }
          >
            Open AI providers (new tab)
          </a>
        </p>
      )}
    </>
  )
}
