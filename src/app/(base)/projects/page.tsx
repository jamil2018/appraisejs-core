import { redirect } from 'next/navigation'
import type { Metadata } from 'next'

import PageHeader from '@/components/typography/page-header'
import { readActiveProjectCookie } from '@/lib/active-project'
import { journeyStudioEnabled } from '@/lib/journey-studio'
import { projectSelectionReturnTo, withProjectScope } from '@/lib/project-scope'
import { managedWorkerProviderLabels } from '@/lib/quality-journey/managed-worker-preferences'
import { listTargetProjects, resolveActiveProject } from '@/services/target-project/target-project-service'
import { readCurrentManagedJourneyProviderChoices } from '@/services/coordinator/app-managed-journey-provider-cache'
import { listLatestAgentPreflightReceipts } from '@/services/agent-preflight/agent-preflight-service'

import type { FirstJourneyProviders } from './first-journey-start'
import ProjectManagement from './project-management'

export const metadata: Metadata = { title: 'Projects' }

const newProjectWorkflowPaths = new Set([
  '/authoring',
  '/dashboard',
  '/knowledge',
  '/conversations/new',
  '/quality-journeys/new',
  '/test-runs',
  '/test-runs/create',
  '/environments',
  '/settings/environments',
  '/settings/project',
  ...(journeyStudioEnabled ? ['/studio'] : []),
  '/environments/create',
  '/modules/create',
  '/test-suites/create',
])

type ProjectSearchParams = {
  agentSetup?: string
  project?: string
  selectProject?: string
  returnTo?: string
  preflight?: string
  configure?: string
}

async function readFirstJourneyProviders(): Promise<FirstJourneyProviders> {
  // Connections belong to this computer, so they can be read before any project exists.
  const { readiness, refreshing } = await readCurrentManagedJourneyProviderChoices({ targetProjectId: '' })
  const connected = (['CHATGPT', 'CLAUDE_CODE', 'CURSOR'] as const).filter(provider => readiness[provider]?.ready)
  return { connected: connected.map(provider => managedWorkerProviderLabels[provider]), checking: refreshing }
}

export default async function ProjectsPage({ searchParams }: { searchParams?: Promise<ProjectSearchParams> }) {
  const [resolvedSearchParams, projects] = await Promise.all([searchParams, listTargetProjects()])
  if (resolvedSearchParams?.agentSetup === 'codex') {
    const project = await resolveActiveProject({
      urlProjectId: resolvedSearchParams.project,
      cookieProjectId: await readActiveProjectCookie(),
    })
    if (!project) redirect('/projects')
    const setup = new URLSearchParams({ provider: 'CHATGPT' })
    if (typeof resolvedSearchParams.returnTo === 'string') setup.set('returnTo', resolvedSearchParams.returnTo)
    redirect(withProjectScope('/settings/agent-setup?' + setup.toString(), project.id))
  }
  const preflightReceipts = resolvedSearchParams?.preflight
    ? await listLatestAgentPreflightReceipts(projects.map(project => project.id))
    : {}
  const returnTo =
    resolvedSearchParams?.selectProject === 'required'
      ? projectSelectionReturnTo(resolvedSearchParams.returnTo)
      : undefined

  const requested = returnTo?.split('?')[0]
  const workflow = requested === '/conversations' || requested === '/quality-journeys' ? requested + '/new' : requested
  const registrationReturnTo =
    workflow && newProjectWorkflowPaths.has(workflow)
      ? workflow
      : projects.length === 0
        ? '/quality-journeys/new'
        : undefined
  const selectedId = resolvedSearchParams?.project || (await readActiveProjectCookie())
  const activeProjectId = projects.find(project => project.id === selectedId)?.id

  return (
    <div className="min-w-0 space-y-4">
      <PageHeader>Projects</PageHeader>
      {returnTo !== undefined && projects.length > 0 && (
        <p className="app-subtle-surface p-3 text-sm text-foreground">
          Select a project to continue to the page you requested. You can register a project here if you need one.
        </p>
      )}
      <ProjectManagement
        nativeReview={process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1'}
        returnTo={returnTo}
        registrationReturnTo={registrationReturnTo}
        activeProjectId={activeProjectId}
        providers={projects.length ? undefined : await readFirstJourneyProviders()}
        settingsProjectId={resolvedSearchParams?.configure === '1' ? resolvedSearchParams.project : undefined}
        projects={projects.map(
          ({
            id,
            kind,
            displayName,
            description,
            automationFramework,
            canonicalIdentity,
            canonicalPath,
            normalizedRemoteOrigin,
            lastDetectedAt,
          }) => ({
            id,
            kind,
            displayName,
            description,
            automationFramework,
            canonicalIdentity,
            canonicalPath,
            normalizedRemoteOrigin,
            lastDetectedAt,
            preflight: preflightReceipts[id],
          }),
        )}
        highlightedPreflightId={resolvedSearchParams?.preflight}
      />
    </div>
  )
}
