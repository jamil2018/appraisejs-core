import { redirect } from 'next/navigation'
import type { Metadata } from 'next'

import PageHeader from '@/components/typography/page-header'
import { readActiveProjectCookie } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'
import { listTargetProjects, resolveActiveProject } from '@/services/target-project/target-project-service'
import { listLatestAgentPreflightReceipts } from '@/services/agent-preflight/agent-preflight-service'

import ProjectManagement from './project-management'
import ProjectSelectionDialog from './project-selection-dialog'

export const metadata: Metadata = { title: 'Projects' }

type ProjectSearchParams = {
  agentSetup?: string
  project?: string
  selectProject?: string
  returnTo?: string
  preflight?: string
  configure?: string
}

function ProjectSelectionPrompt({
  searchParams,
  projects,
}: {
  searchParams?: ProjectSearchParams
  projects: Array<{ id: string; displayName: string; targetIdentity: string }>
}) {
  if (searchParams?.selectProject !== 'required') return null
  return <ProjectSelectionDialog projects={projects} returnTo={searchParams.returnTo ?? '/'} />
}

export default async function ProjectsPage({ searchParams }: { searchParams?: Promise<ProjectSearchParams> }) {
  const [resolvedSearchParams, projects] = await Promise.all([searchParams, listTargetProjects()])
  if (resolvedSearchParams?.agentSetup === 'codex') {
    const project = await resolveActiveProject({
      urlProjectId: resolvedSearchParams.project,
      cookieProjectId: await readActiveProjectCookie(),
    })
    if (!project) redirect('/projects')
    const setup = new URLSearchParams({ provider: 'CODEX' })
    if (typeof resolvedSearchParams.returnTo === 'string') setup.set('returnTo', resolvedSearchParams.returnTo)
    redirect(withProjectScope('/settings/agent-setup?' + setup.toString(), project.id))
  }
  const preflightReceipts = resolvedSearchParams?.preflight
    ? await listLatestAgentPreflightReceipts(projects.map(project => project.id))
    : {}
  const projectOptions = projects.map(project => ({
    id: project.id,
    displayName: project.displayName,
    targetIdentity: project.canonicalPath ?? project.normalizedRemoteOrigin ?? project.canonicalIdentity,
  }))

  return (
    <div className="min-w-0 space-y-4">
      <PageHeader>Projects</PageHeader>
      <ProjectManagement
        settingsProjectId={resolvedSearchParams?.configure === '1' ? resolvedSearchParams.project : undefined}
        projects={projects.map(
          ({
            id,
            kind,
            displayName,
            description,
            canonicalIdentity,
            canonicalPath,
            normalizedRemoteOrigin,
            lastDetectedAt,
          }) => ({
            id,
            kind,
            displayName,
            description,
            canonicalIdentity,
            canonicalPath,
            normalizedRemoteOrigin,
            lastDetectedAt,
            preflight: preflightReceipts[id],
          }),
        )}
        highlightedPreflightId={resolvedSearchParams?.preflight}
      />
      <ProjectSelectionPrompt searchParams={resolvedSearchParams} projects={projectOptions} />
    </div>
  )
}
