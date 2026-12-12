import { listJourneyTemplates } from '@/services/coordinator/journey-template-service'
import Link from 'next/link'

import { withProjectScope } from '@/lib/project-scope'
import { readManagedJourneyProviderChoices } from '@/services/coordinator/app-managed-journey-provider-cache'
import { getQualityJourneyDraft } from '@/services/coordinator/quality-journey-draft-service'
import { QualityJourneyCreateForm } from '../quality-journeys/quality-journey-create-form'

export async function JourneyBriefOffer({
  draftId,
  projectId,
  conversationId,
}: {
  draftId: string
  projectId: string
  conversationId: string
}) {
  const draft = await getQualityJourneyDraft({ draftId, targetProjectId: projectId })
  const conversationHref = withProjectScope(`/conversations/${conversationId}`, projectId)
  if (draft.confirmedJourneyId) {
    return (
      <Link
        className="app-focus inline-flex min-h-9 items-center rounded-lg px-2 text-sm text-selection hover:underline"
        href={withProjectScope(`/quality-journeys/${encodeURIComponent(draft.confirmedJourneyId)}`, projectId)}
      >
        Resume Journey
      </Link>
    )
  }
  const providerScope = { targetProjectId: projectId, returnTo: conversationHref }
  return (
    <QualityJourneyCreateForm
      templateOptions={(await listJourneyTemplates(projectId)).map(({ id, name, description }) => ({
        id,
        name,
        description,
      }))}
      projectId={projectId}
      draft={draft}
      conversationHref={conversationHref}
      providerScope={providerScope}
      initialProviderChoices={readManagedJourneyProviderChoices(providerScope)}
    />
  )
}
