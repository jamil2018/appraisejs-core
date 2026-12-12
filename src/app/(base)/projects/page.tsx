import { redirect } from 'next/navigation'
import type { Metadata } from 'next'

import PageHeader from '@/components/typography/page-header'
import { readActiveProjectCookie } from '@/lib/active-project'
import { projectSelectionReturnTo, withProjectScope } from '@/lib/project-scope'
import { listTargetProjects, resolveActiveProject } from '@/services/target-project/target-project-service'
import { listLatestAgentPreflightReceipts } from '@/services/agent-preflight/agent-preflight-service'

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
  '/settings/environments',
  '/studio',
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
        returnTo={returnTo}
        registrationReturnTo={registrationReturnTo}
        activeProjectId={activeProjectId}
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
