import prisma from '@/config/db-config'
import {
  chatContextFromJourney,
  journeyReferenceFromChat,
  type ChatContext,
  type ChatContextReference,
} from '@/lib/conversation/chat-context'
import { qualityJourneyIdentifierSchema } from '@/lib/quality-journey/contracts'
import { qualityJourneyRequirementSummary } from '@/lib/quality-journey/presentation'
import { loadJourneyRecordContext } from '@/services/coordinator/quality-journey-record-context'

export async function loadChatContext(
  projectId: string,
  { kind, id, reportStepId }: ChatContextReference,
): Promise<ChatContext | undefined> {
  if (reportStepId !== undefined) {
    if (
      kind !== 'REPORT' ||
      !qualityJourneyIdentifierSchema.safeParse(reportStepId).success ||
      !qualityJourneyIdentifierSchema.safeParse(id).success ||
      !projectId
    )
      return undefined
    const step = await prisma.reportStep.findFirst({
      where: {
        id: reportStepId,
        status: 'FAILED',
        hidden: false,
        reportScenario: {
          reportFeature: { report: { id, targetProjectId: projectId, testRun: { targetProjectId: projectId } } },
        },
      },
      select: { id: true, name: true },
    })
    if (!step) return undefined
    const name = step.name.trim().replace(/\s+/gu, ' ').slice(0, 100)
    return { kind, id, reportStepId: step.id, title: name ? `Failed step · ${name}` : 'Failed step' }
  }
  if (kind === 'QUALITY_JOURNEY') {
    const journey = await prisma.qualityJourney.findFirst({
      where: { id, targetProjectId: projectId },
      select: {
        id: true,
        revisions: { orderBy: { revision: 'asc' }, take: 1, select: { contentJson: true } },
      },
    })
    if (!journey) return undefined
    const revision = journey.revisions[0]?.contentJson
    const title = revision ? qualityJourneyRequirementSummary(revision).split('\n')[0].trim().slice(0, 512) : ''
    return { kind, id: journey.id, title: title || 'Quality Journey' }
  }
  const record = await loadJourneyRecordContext(projectId, journeyReferenceFromChat({ kind, id }))
  return record && chatContextFromJourney(record)
}
