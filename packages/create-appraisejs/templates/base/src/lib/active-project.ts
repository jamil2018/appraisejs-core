import { cookies, headers } from 'next/headers'
import { cache } from 'react'
import {
  listTargetProjects,
  resolveActiveProject,
  type ActiveProjectContext,
} from '@/services/target-project/target-project-service'
import { ServiceError } from '@/services/shared/errors'
import { ACTIVE_PROJECT_COOKIE, APPRAISE_REQUEST_TARGET_HEADER, isProjectScopedPath } from '@/lib/project-scope'

export { ACTIVE_PROJECT_COOKIE } from '@/lib/project-scope'

export const listProjectNavigationOptions = cache(async () =>
  (await listTargetProjects()).map(project => ({
    id: project.id,
    displayName: project.displayName,
    description: project.description,
    automationFramework: project.automationFramework,
    canonicalPath: project.canonicalPath ?? project.normalizedRemoteOrigin ?? project.canonicalIdentity,
  })),
)

export async function readActiveProjectCookie(): Promise<string | undefined> {
  const cookieStore = await cookies()
  return cookieStore.get(ACTIVE_PROJECT_COOKIE)?.value
}

export async function requireActiveProject(urlProjectId?: string | null): Promise<ActiveProjectContext> {
  const cookieProjectId = await readActiveProjectCookie()
  const project = await resolveActiveProject({ urlProjectId, cookieProjectId })
  if (!project) throw new ServiceError('Select an active project before accessing project data.', 'VALIDATION', 400)
  return project
}

export async function requireActiveProjectForMutation(
  callerTargetProjectId?: string | null,
): Promise<ActiveProjectContext> {
  // The proxy sets this from the actual action request, including the project in a workspace link.
  const requestTarget = (await headers()).get(APPRAISE_REQUEST_TARGET_HEADER)
  const requestUrl =
    requestTarget?.startsWith('/') && !requestTarget.startsWith('//')
      ? new URL(requestTarget, 'http://appraise.local')
      : null
  const linkProjectId =
    requestUrl &&
    ((requestUrl.pathname !== '/' && isProjectScopedPath(requestUrl.pathname)) ||
      requestUrl.pathname === '/api/quality-journeys/drafts' ||
      requestUrl.pathname === '/api/conversations/send')
      ? requestUrl.searchParams.get('project')
      : null
  const project = await requireActiveProject(linkProjectId || callerTargetProjectId)
  if (callerTargetProjectId && callerTargetProjectId !== project.id) {
    throw new ServiceError('Caller project scope conflicts with the active project.', 'CONFLICT', 409)
  }
  return project
}
