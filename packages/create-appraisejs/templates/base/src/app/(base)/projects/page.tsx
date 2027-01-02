import { redirect } from 'next/navigation'
import type { Metadata } from 'next'

import PageHeader from '@/components/typography/page-header'
import { readActiveProjectCookie } from '@/lib/active-project'
import { journeyStudioEnabled } from '@/lib/journey-studio'
import { projectSelectionReturnTo, withProjectScope } from '@/lib/project-scope'
import { managedWorkerProviderLabels } from '@/lib/quality-journey/managed-worker-preferences'
import { listTargetProjects } from '@/services/target-project/target-project-service'
import { readCurrentManagedJourneyProviderChoices } from '@/services/coordinator/app-managed-journey-provider-cache'
import { listLatestAgentPreflightReceipts } from '@/services/agent-preflight/agent-preflight-service'

import type { FirstJourneyProviders } from './first-journey-start'
import ProjectManagement from './project-management'

export const metadata: Metadata = { title: 'Project setup' }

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
  const [params, projects, cookieProjectId] = await Promise.all([
    searchParams,
    listTargetProjects(),
    readActiveProjectCookie(),
  ])
  const requestedProject = projects.find(project => project.id === params?.project)
  const cookieProject = projects.find(project => project.id === cookieProjectId)
  const recentProject = [...projects].sort(
    (left, right) => right.lastDetectedAt.getTime() - left.lastDetectedAt.getTime(),
  )[0]
  const activeProject = requestedProject ?? cookieProject ?? recentProject

  if (params?.agentSetup === 'codex' && activeProject) {
    const setup = new URLSearchParams({ provider: 'CHATGPT' })
    if (typeof params.returnTo === 'string') setup.set('returnTo', params.returnTo)
    redirect(withProjectScope('/settings/agent-setup?' + setup.toString(), activeProject.id))
  }

  const returnTo = params?.selectProject === 'required' ? projectSelectionReturnTo(params.returnTo) : undefined
  const requested = returnTo?.split('?')[0]
  const workflow = requested === '/conversations' || requested === '/quality-journeys' ? requested + '/new' : requested
  const registrationReturnTo = workflow && newProjectWorkflowPaths.has(workflow) ? workflow : '/quality-journeys/new'

  if (activeProject && params?.configure !== '1' && !params?.preflight) {
    redirect(withProjectScope(returnTo ?? '/quality-journeys/new', activeProject.id))
  }

  const selectedProject = params?.configure === '1' || Boolean(params?.preflight) ? activeProject : undefined
  const preflightReceipt =
    selectedProject && params?.preflight
      ? (await listLatestAgentPreflightReceipts([selectedProject.id]))[selectedProject.id]
      : undefined

  return (
    <div
      className={
        selectedProject
          ? 'mx-auto w-full max-w-3xl space-y-6 py-6'
          : 'mx-auto flex min-h-[calc(100dvh-6rem)] max-w-3xl items-center justify-center py-8'
      }
    >
      <div className="w-full min-w-0 space-y-5">
        <PageHeader>{selectedProject ? 'Project settings' : 'Welcome to AppraiseJS'}</PageHeader>
        <ProjectManagement
          nativeReview={process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1'}
          project={
            selectedProject
              ? {
                  id: selectedProject.id,
                  kind: selectedProject.kind,
                  displayName: selectedProject.displayName,
                  description: selectedProject.description,
                  automationFramework: selectedProject.automationFramework,
                  canonicalIdentity: selectedProject.canonicalIdentity,
                  canonicalPath: selectedProject.canonicalPath,
                  normalizedRemoteOrigin: selectedProject.normalizedRemoteOrigin,
                  lastDetectedAt: selectedProject.lastDetectedAt,
                  preflight: preflightReceipt,
                }
              : undefined
          }
          providers={projects.length ? undefined : await readFirstJourneyProviders()}
          registrationReturnTo={registrationReturnTo}
          highlightedPreflightId={params?.preflight}
        />
      </div>
    </div>
  )
}
