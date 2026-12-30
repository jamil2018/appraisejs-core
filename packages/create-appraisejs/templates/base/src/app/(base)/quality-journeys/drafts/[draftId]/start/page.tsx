import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { requireActiveProject } from '@/lib/active-project'
import { getQualityJourneyDraft } from '@/services/coordinator/quality-journey-draft-service'

import { journeyDisplayTitle } from '../../../[journeyId]/journey-display-title'
import { JourneyStart } from './journey-start'

export const metadata: Metadata = { title: 'Starting Journey' }

export default async function JourneyStartPage({
  params,
  searchParams,
}: {
  params: Promise<{ draftId: string }>
  searchParams: Promise<{ project?: string }>
}) {
  const [{ draftId }, query] = await Promise.all([params, searchParams])
  const project = await requireActiveProject(query.project)
  const draft = await getQualityJourneyDraft({ draftId, targetProjectId: project.id }).catch(() => null)
  if (!draft) notFound()
  const { objective = '' } = draft.requirement
  return (
    <JourneyStart
      key={draft.id}
      draftId={draft.id}
      projectId={project.id}
      title={journeyDisplayTitle(objective)}
      objective={objective}
      provider={draft.managedWorkerProvider}
      // The client opens it. A redirect here would also run while the start action refreshes this page.
      journeyId={draft.confirmedJourneyId ?? undefined}
    />
  )
}
