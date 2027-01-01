import { readEffectiveDefaults } from '@/services/workspace-defaults/workspace-defaults-service'
import { chatDefaultForNewTask } from '@/lib/workspace-defaults/defaults'
import { History } from 'lucide-react'
import type { Metadata } from 'next'
import Image from 'next/image'
import { ComposerModeSwitch } from '@/components/navigation/composer-mode-switch'
import { WorkspaceHistorySearch } from '@/components/navigation/workspace-history-search'

import ProjectSelector from '@/components/navigation/project-selector'
import { withProjectScope } from '@/lib/project-scope'
import { listProjectNavigationOptions, requireActiveProject } from '@/lib/active-project'
import { sharedTaskProviderDefault } from '@/lib/quality-journey/shared-task-provider-default'
import { readCurrentManagedJourneyProviderChoices } from '@/services/coordinator/app-managed-journey-provider-cache'
import { isChatGptReviewMode } from '@/services/provider-connection/chatgpt-connection-service'
import { cn } from '@/lib/utils'
import { parseHistorySearch, type HistoryParams } from '@/lib/conversation/workspace-history'

import { JourneyChatFocus } from '../../quality-journeys/[journeyId]/journey-chat-focus'
import { loadChatAttachment, type ContextParams } from '../chat-attachment'
import { ChatLiveTurnProvider, ChatThreadHeader } from '../chat-live-turn'
import { ConversationViewport } from '../conversation-viewport'
import { ConversationComposer } from '../conversation-composer'

import { ReviewChatDraft } from './review-chat-draft'

export const metadata: Metadata = { title: 'New chat' }

export default async function NewConversationPage({
  searchParams,
}: {
  searchParams: Promise<ContextParams & HistoryParams & { review?: string }>
}) {
  const params = await searchParams
  if (params.review !== undefined) return <ReviewChatDraft query={params} />
  const [project, projects] = await Promise.all([requireActiveProject(params.project), listProjectNavigationOptions()])
  const context = await loadChatAttachment(project.id, params)
  const choices =
    !context && !isChatGptReviewMode()
      ? await readCurrentManagedJourneyProviderChoices({
          targetProjectId: project.id,
          returnTo: withProjectScope('/conversations/new', project.id),
        })
      : undefined
  const defaults = await readEffectiveDefaults(project.id)
  const initialReplySelection = choices && chatDefaultForNewTask(defaults, choices, sharedTaskProviderDefault(choices))
  const defaultAutonomy = context ? undefined : defaults.autonomy
  const readiness = choices?.readiness[initialReplySelection?.provider ?? 'CHATGPT']
  const projectTools = (
    <div
      className={cn(
        'flex min-w-0 items-center justify-between gap-2 text-xs text-muted-foreground',
        context ? 'mx-2 rounded-t-xl border border-border/60 bg-muted/40 px-3 py-1' : 'px-1',
      )}
    >
      <ProjectSelector projects={projects} cookieProjectId={project.id} composer className="h-8" />
      <WorkspaceHistorySearch
        key={JSON.stringify([project.id, params.history, params.q, params.page])}
        projectId={project.id}
        bookmark={params.history ? parseHistorySearch(params) : undefined}
        label="Search project history"
        className="app-focus flex min-h-8 shrink-0 items-center gap-1.5 rounded-lg px-2 hover:bg-muted hover:text-foreground"
      >
        <History className="size-3.5" aria-hidden="true" />
        History
      </WorkspaceHistorySearch>
    </div>
  )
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
            {context && projectTools}
            <ConversationComposer
              projectId={project.id}
              initialContext={context}
              initialReplySelection={initialReplySelection}
              defaultAutonomy={defaultAutonomy}
              providerSetupNeeded={!!readiness && !readiness.ready && !choices?.refreshing}
              allowProviderReply={!context}
            />
            {!context && <div className="group-data-[chat-empty=false]/chat:hidden">{projectTools}</div>}
          </div>
        }
      />
    </ChatLiveTurnProvider>
  )
}
