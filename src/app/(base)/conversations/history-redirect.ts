import { redirect } from 'next/navigation'
import { readActiveProjectCookie } from '@/lib/active-project'
import { resolveActiveProject } from '@/services/target-project/target-project-service'
import {
  parseHistorySearch,
  workspaceHistoryHref,
  type HistoryFilter,
  type HistoryParams,
} from '@/lib/conversation/workspace-history'

export type HistoryBookmark = { searchParams: Promise<HistoryParams & { project?: string; view?: string }> }

export async function redirectHistory({ searchParams }: HistoryBookmark, filter: HistoryFilter) {
  const params = await searchParams
  if (params.project !== undefined && (typeof params.project !== 'string' || !params.project.trim()))
    redirect('/projects')
  const project = await resolveActiveProject({
    urlProjectId: params.project,
    cookieProjectId: await readActiveProjectCookie(),
  })
  if (!project) redirect('/projects')
  const history =
    filter === 'journeys' && (params.view === 'drafts' || params.view === 'archived') ? params.view : filter
  redirect(workspaceHistoryHref(project.id, parseHistorySearch({ ...params, history })))
}
