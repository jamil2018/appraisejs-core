import { History } from 'lucide-react'
import type { Metadata } from 'next'
import Image from 'next/image'
import Link from 'next/link'

import ProjectSelector from '@/components/navigation/project-selector'
import { withProjectScope } from '@/lib/project-scope'
import { listProjectNavigationOptions, requireActiveProject } from '@/lib/active-project'

import { JourneyChatFocus } from '../../quality-journeys/[journeyId]/journey-chat-focus'
import { loadChatAttachment, type ContextParams } from '../chat-attachment'
import { ConversationComposer } from '../conversation-composer'

export const metadata: Metadata = { title: 'New chat' }

export default async function NewConversationPage({ searchParams }: { searchParams: Promise<ContextParams> }) {
  const params = await searchParams
  const [project, projects] = await Promise.all([requireActiveProject(params.project), listProjectNavigationOptions()])
  const context = await loadChatAttachment(project.id, params)
  return (
    <section
      aria-labelledby="new-chat-title"
      className="mx-auto grid min-h-[calc(100dvh-5.5rem)] max-w-3xl grid-rows-[1fr_auto] gap-6 lg:min-h-[calc(100dvh-2.5rem)]"
    >
      <div className="flex flex-col items-center justify-center gap-4 px-3 py-8 text-center lg:pb-20">
        <div className="grid size-12 place-items-center rounded-2xl border border-border bg-card">
          <Image src="/logo.svg" alt="" width={32} height={32} className="[.light_&]:invert" />
        </div>
        <h1 id="new-chat-title" className="text-2xl font-medium tracking-tight sm:text-3xl">
          What are we testing?
        </h1>
      </div>
      <div className="min-w-0 space-y-1.5">
        {context?.kind === 'QUALITY_JOURNEY' && <JourneyChatFocus projectId={project.id} journeyId={context.id} />}
        <div className="mx-2 flex min-w-0 items-center justify-between gap-2 rounded-t-xl border border-border/60 bg-muted/40 px-3 py-1 text-xs text-muted-foreground">
          <ProjectSelector projects={projects} cookieProjectId={project.id} composer className="h-8" />
          <Link
            className="app-focus flex min-h-8 shrink-0 items-center gap-1.5 rounded-md px-1 hover:text-foreground"
            href={withProjectScope('/conversations', project.id)}
          >
            <History className="size-3.5" aria-hidden="true" />
            Chat history
          </Link>
        </div>
        <ConversationComposer
          key={JSON.stringify([project.id, context])}
          projectId={project.id}
          initialContext={context}
        />
      </div>
    </section>
  )
}
