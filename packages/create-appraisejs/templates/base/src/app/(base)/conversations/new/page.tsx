import { readEffectiveDefaults } from '@/services/workspace-defaults/workspace-defaults-service'
import type { Metadata } from 'next'
import Image from 'next/image'
import { ComposerModeSwitch } from '@/components/navigation/composer-mode-switch'
import { WorkspaceHistorySearch } from '@/components/navigation/workspace-history-search'

import { withProjectScope } from '@/lib/project-scope'
import { requireActiveProject } from '@/lib/active-project'
import { sharedTaskProviderDefault } from '@/lib/quality-journey/shared-task-provider-default'
import { readCurrentManagedJourneyProviderChoices } from '@/services/coordinator/app-managed-journey-provider-cache'
import { isChatGptReviewMode } from '@/services/provider-connection/chatgpt-connection-service'
import { parseHistorySearch, type HistoryParams } from '@/lib/conversation/workspace-history'

import { JourneyChatFocus } from '../../quality-journeys/[journeyId]/journey-chat-focus'
import { loadChatAttachment, type ContextParams } from '../chat-attachment'
import { ChatLiveTurnProvider, ChatThreadHeader } from '../chat-live-turn'
import { ConversationViewport } from '../conversation-viewport'
import { ConversationComposer } from '../conversation-composer'

import { ReviewChatDraft } from './review-chat-draft'

export const metadata: Metadata = { title: 'New chat' }

type ProviderChoices = Awaited<ReturnType<typeof readCurrentManagedJourneyProviderChoices>>

function savedModelCatalog(choices: ProviderChoices, chat: Awaited<ReturnType<typeof readEffectiveDefaults>>['chat']) {
  if (!chat) return
  const state = choices.readiness[chat.provider]?.state
  if (state === 'unavailable' || state === 'install') return []
  return choices.availableModels[chat.provider]
}

async function newChatPreferences(projectId: string, attached: boolean) {
  if (attached) return {}
  const defaults = await readEffectiveDefaults(projectId)
  if (isChatGptReviewMode()) return { defaultAutonomy: defaults.autonomy }
  const choices = await readCurrentManagedJourneyProviderChoices({
    targetProjectId: projectId,
    returnTo: withProjectScope('/conversations/new', projectId),
  })
  const initialReplySelection = defaults.chat ?? sharedTaskProviderDefault(choices)
  const readiness = choices.readiness[initialReplySelection?.provider ?? 'CHATGPT']
  return {
    initialReplySelection,
    savedModelDefault: Boolean(defaults.chat),
    initialModels: savedModelCatalog(choices, defaults.chat),
    defaultAutonomy: defaults.autonomy,
    providerSetupNeeded: readiness?.ready === false && !choices.refreshing,
  }
}

export default async function NewConversationPage({
  searchParams,
}: {
  searchParams: Promise<ContextParams & HistoryParams & { review?: string }>
}) {
  const params = await searchParams
  if (params.review !== undefined) return <ReviewChatDraft query={params} />
  const project = await requireActiveProject(params.project)
  const context = await loadChatAttachment(project.id, params)
  const composer = await newChatPreferences(project.id, Boolean(context))
  const hero = (
    <div className="flex flex-col items-center gap-2 text-center">
      <div className="relative grid h-12 w-[4.25rem] place-items-center">
        <Image
          src="/logo.svg"
          alt=""
          width={68}
          height={68}
          className="absolute [.light_&]:content-[url(/logo-light.svg)]"
        />
      </div>
      <h1 id="new-chat-title" className="text-2xl">
        What are we testing?
      </h1>
    </div>
  )
  return (
    <ChatLiveTurnProvider key={JSON.stringify([project.id, context])}>
      {params.history && (
        <WorkspaceHistorySearch
          key={JSON.stringify([project.id, params.history, params.q, params.page])}
          projectId={project.id}
          bookmark={parseHistorySearch(params)}
        />
      )}
      <ConversationViewport
        label="Chat messages"
        header={<ChatThreadHeader projectName={project.displayName} />}
        emptyContent={
          <>
            {!context && <ComposerModeSwitch current="Chat" projectId={project.id} />}
            {hero}
          </>
        }
        composer={
          <div className="space-y-1.5">
            {context?.kind === 'QUALITY_JOURNEY' && <JourneyChatFocus projectId={project.id} journeyId={context.id} />}
            <ConversationComposer
              projectId={project.id}
              initialContext={context}
              {...composer}
              useJourneyDefaults={!context}
              allowProviderReply={!context}
            />
          </div>
        }
      />
    </ChatLiveTurnProvider>
  )
}
