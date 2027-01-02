import type { Metadata } from 'next'
import Link from 'next/link'
import { Suspense } from 'react'
import { LoaderCircle } from 'lucide-react'

import { readChatGptConnection, readChatGptProfiles } from '@/actions/provider-connection/chatgpt-actions'
import { readClaudeCodeConnection } from '@/actions/provider-connection/claude-actions'
import { readCursorConnection } from '@/actions/provider-connection/cursor-actions'
import { ProviderIcon } from '@/components/quality-journey/provider-icon'
import PageHeader from '@/components/typography/page-header'
import { readActiveProjectCookie } from '@/lib/active-project'
import { AI_PROVIDERS_PATH } from '@/lib/project-scope'
import { recentDisconnectedProvider } from '@/services/coordinator/app-managed-journey-provider-cache'
import { prepareCursorSignIn } from '@/services/provider-connection/cursor-cli'
import { resolveActiveProject } from '@/services/target-project/target-project-service'

import { ProviderConnectionCard } from '../provider-connection-card'
import { providerIcons } from '../provider-icons'
import { ChatGptSettings } from '../chatgpt-settings'
import { ClaudeCodeSettings } from '../claude-code-settings'
import { CursorSettings } from '../cursor-settings'
import { resolveSavedWorkReturn } from '../saved-work-return'

export const metadata: Metadata = { title: 'AI providers' }

const providers = [
  { id: 'chatgpt', name: 'ChatGPT' },
  { id: 'claude-code', name: 'Claude Code' },
  { id: 'cursor', name: 'Grok Build' },
] as const

type Provider = (typeof providers)[number]

function CheckingConnection({ provider }: { provider: Provider }) {
  return (
    <ProviderConnectionCard
      provider={provider.id}
      name={provider.name}
      label="Checking"
      description={`Checking your ${provider.name} connection…`}
      actions={<LoaderCircle aria-hidden="true" className="size-5 text-muted-foreground motion-safe:animate-spin" />}
    />
  )
}

async function providerControls(provider: Provider['id']) {
  if (provider === 'chatgpt') {
    const [status, profiles] = await Promise.all([readChatGptConnection(), readChatGptProfiles()])
    return <ChatGptSettings initialStatus={status} profiles={profiles} />
  }
  if (provider === 'claude-code')
    return (
      <ClaudeCodeSettings
        initialStatus={recentDisconnectedProvider('CLAUDE_CODE') ?? (await readClaudeCodeConnection())}
      />
    )
  return <CursorSettings initialStatus={recentDisconnectedProvider('CURSOR') ?? (await readCursorConnection())} />
}

type SavedWork = Awaited<ReturnType<typeof resolveSavedWorkReturn>>
type Search = Record<string, string | string[] | undefined>

const link = 'app-focus rounded text-sm text-primary underline underline-offset-4'

function providerHref(path: string, projectId?: string, savedWork?: SavedWork, provider?: string) {
  const url = new URL(path, 'http://appraise.local')
  if (projectId) url.searchParams.set('project', projectId)
  if (savedWork) url.searchParams.set('returnTo', savedWork.href)
  if (provider) url.searchParams.set('provider', provider)
  return url.pathname + url.search
}

function ReturnToWork({ savedWork, projectId }: { savedWork: SavedWork; projectId?: string }) {
  // Without a project there is no work to return to yet, and Projects is the next step.
  if (!savedWork)
    return projectId ? null : (
      <Link className={link} href="/projects">
        Return to project setup
      </Link>
    )
  return (
    <Link className={link} href={savedWork.href}>
      {savedWork.kind === 'chat' ? 'Return to chat' : 'Return to Journey'}
    </Link>
  )
}

export default async function AiProvidersPage({ searchParams }: { searchParams: Promise<Search> }) {
  if (process.env.APPRAISE_CHATGPT_REVIEW_MODE !== '1') prepareCursorSignIn()
  const query = await searchParams
  const requested = providers.find(provider => provider.id === query.provider)
  const selected = requested ?? providers[0]
  const explicitProject = typeof query.project === 'string' ? query.project : undefined
  const project = await resolveActiveProject({
    urlProjectId: explicitProject,
    cookieProjectId: await readActiveProjectCookie(),
  })
  const savedWork = await resolveSavedWorkReturn(query.returnTo, explicitProject)
  const projectId = project?.id
  const controls = providerControls(selected.id).catch(() => (
    <ProviderConnectionCard
      provider={selected.id}
      name={selected.name}
      attention
      label="Check failed"
      description={`Couldn’t check your ${selected.name} connection.`}
      actions={
        <a
          className={link}
          href={providerHref(AI_PROVIDERS_PATH, savedWork ? projectId : undefined, savedWork, selected.id)}
        >
          Try again
        </a>
      }
    />
  ))
  return (
    <div className="min-w-0 max-w-5xl space-y-4">
      <ReturnToWork savedWork={savedWork} projectId={projectId} />
      <header className="space-y-1">
        <PageHeader>AI providers</PageHeader>
        <p className="text-sm text-muted-foreground">
          Manage the accounts AppraiseJS uses for Chat and Journeys on this computer.
        </p>
      </header>
      <nav
        aria-label="AI providers"
        className="flex w-fit max-w-full flex-wrap gap-1 rounded-xl border border-border/60 bg-muted/30 p-1"
      >
        {providers.map(provider => {
          return (
            <Link
              key={provider.id}
              className="app-focus flex min-h-10 items-center gap-2 rounded-lg border border-transparent px-2.5 text-sm hover:bg-muted aria-[current=page]:border-border aria-[current=page]:bg-background"
              aria-current={selected === provider ? 'page' : undefined}
              prefetch={false}
              href={providerHref(AI_PROVIDERS_PATH, savedWork ? projectId : undefined, savedWork, provider.id)}
            >
              <ProviderIcon provider={providerIcons[provider.id]} className="size-4" />
              {provider.name}
            </Link>
          )
        })}
      </nav>
      {query.provider !== undefined && !requested && (
        <p role="status" className="text-sm text-muted-foreground">
          That provider is unavailable. Showing {selected.name}.
        </p>
      )}
      <section className="min-w-0 rounded-xl border border-border/60 bg-card/35" aria-label={selected.name}>
        <Suspense key={selected.id} fallback={<CheckingConnection provider={selected} />}>
          {controls}
        </Suspense>
      </section>
    </div>
  )
}
