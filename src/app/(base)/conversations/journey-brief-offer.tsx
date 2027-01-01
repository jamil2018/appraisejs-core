import { readEffectiveDefaults } from '@/services/workspace-defaults/workspace-defaults-service'
import { journeyModelForChat, preferredEnvironment } from '@/lib/workspace-defaults/defaults'
import { listJourneyEnvironments } from '@/services/environment/environment-service'
import { prepareChatJourney } from '@/actions/conversation/conversation-actions'
import type { ChatReplySelection } from '@/lib/conversation/reply-selection'
import { listJourneyTemplates } from '@/services/coordinator/journey-template-service'
import Link from 'next/link'

import type { JourneyAutonomy } from '@/lib/quality-journey/autonomy'
import { withProjectScope } from '@/lib/project-scope'
import { readManagedJourneyProviderChoices } from '@/services/coordinator/app-managed-journey-provider-cache'
import { getQualityJourneyDraft } from '@/services/coordinator/quality-journey-draft-service'
import { QualityJourneyCreateForm } from '../quality-journeys/quality-journey-create-form'

export async function JourneyBriefOffer({
  draftId,
  offer,
  projectId,
  conversationId,
  autonomy,
}: {
  projectId: string
  conversationId: string
  /** The setting saved with this chat. */
  autonomy?: JourneyAutonomy
} & (
  | { draftId: string; offer?: never }
  | {
      draftId?: never
      offer: { messageId: string; objective: string; question: string; selection?: ChatReplySelection }
    }
)) {
  const draft = draftId ? await getQualityJourneyDraft({ draftId, targetProjectId: projectId }) : undefined
  const conversationHref = withProjectScope(`/conversations/${conversationId}`, projectId)
  if (draft?.confirmedJourneyId) {
    return (
      <Link
        className="app-focus inline-flex min-h-9 items-center rounded-lg px-2 text-sm text-selection hover:underline"
        href={withProjectScope(`/quality-journeys/${encodeURIComponent(draft.confirmedJourneyId)}`, projectId)}
      >
        Resume Journey
      </Link>
    )
  }
  const [environments, defaults] = await Promise.all([
    listJourneyEnvironments(projectId),
    draft ? undefined : readEffectiveDefaults(projectId),
  ])
  const selection = journeyModelForChat(offer?.selection, defaults?.journey)
  const providerScope = { targetProjectId: projectId, returnTo: conversationHref }
  return (
    <QualityJourneyCreateForm
      environments={environments}
      preferredEnvironmentId={
        defaults &&
        preferredEnvironment(
          environments.filter(env => env.browserScope),
          defaults,
          'journeyExplorationEnvironmentId',
        )
      }
      templateOptions={(await listJourneyTemplates(projectId)).map(({ id, name, description }) => ({
        id,
        name,
        description,
      }))}
      projectId={projectId}
      draft={draft}
      defaultSelection={selection}
      savedModelDefault={Boolean(selection && selection === defaults?.journey)}
      defaultAutonomy={autonomy ?? 'ASK'}
      chatOffer={
        offer
          ? {
              objective: offer.objective,
              question: offer.question,
              prepareAction: prepareChatJourney.bind(null, { projectId, conversationId, messageId: offer.messageId }),
            }
          : undefined
      }
      conversationHref={conversationHref}
      providerScope={providerScope}
      initialProviderChoices={readManagedJourneyProviderChoices(providerScope)}
    />
  )
}
