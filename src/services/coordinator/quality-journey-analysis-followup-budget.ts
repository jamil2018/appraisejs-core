import type { Prisma, PrismaClient, QualityJourneyWorkItem, QualityJourneyWorkAuthorization } from '@prisma/client'

/** Attempts one authorization and one clarification round may use. */
export const analysisMaxAttempts = 3

/** Successful local rounds that a person answered or sent back keep their audit ordinals but consume no
 * retry capacity. Start the next retry budget after the most recent one, including any earlier failures. */
export async function readAnalysisFollowupAttemptBudget(
  item: Pick<QualityJourneyWorkItem, 'id' | 'journeyId' | 'currentAttempt'>,
  authorization: Pick<QualityJourneyWorkAuthorization, 'id' | 'maxAttempts'>,
  tx: PrismaClient | Prisma.TransactionClient,
) {
  const feedback = await tx.qualityJourneyArtifact.findMany({
    where: { journeyId: item.journeyId, kind: 'ANALYSIS_REVISION_FEEDBACK' },
    select: { revisionId: true },
  })
  const [authorizationAttempts, lifetimeAttempts, lastClarification] = await Promise.all([
    tx.qualityJourneyWorkAttempt.count({ where: { authorizationId: authorization.id } }),
    tx.qualityJourneyWorkAttempt.count({ where: { workItemId: item.id } }),
    tx.qualityJourneyAnalysisRevision.findFirst({
      orderBy: { revision: 'desc' },
      select: { submittedAttempt: { select: { attempt: true } } },
      where: {
        submittedWorkItemId: item.id,
        submittedAttempt: { status: 'COMPLETED', dispatchAdapterId: 'APP_SERVER_LOCAL_V1_ANALYSIS' },
        OR: [
          { questions: { some: { answers: { some: {} } } } },
          { artifactRevisionId: { in: feedback.flatMap(row => row.revisionId ?? []) } },
        ],
      },
    }),
  ])
  return {
    authorizationAttempts,
    authorizationMaxAttempts: authorization.maxAttempts,
    lifetimeAttempts,
    lastClarificationAttempt: lastClarification?.submittedAttempt.attempt ?? 0,
    currentAttempt: item.currentAttempt,
    maxAttempts: analysisMaxAttempts,
  }
}
