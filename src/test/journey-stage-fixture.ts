import type { PrismaClient } from '@prisma/client'
import type { JourneyStageDefinition } from '@/lib/quality-journey/stage-definition'
import {
  pinJourneyStage,
  previewJourneyStageForPublication,
  publishJourneyStage,
} from '@/services/coordinator/journey-stage-registry'

export async function pinRequiredStage(
  client: PrismaClient,
  scope: { targetProjectId: string; journeyId: string },
  insertionPoint: JourneyStageDefinition['insertionPoint'],
) {
  const before = insertionPoint === 'BEFORE_EXECUTION'
  const stageKey = before ? 'verify-preparation' : 'verify-results'
  const definition: JourneyStageDefinition = {
    title: stageKey,
    insertionPoint,
    behavior: {
      kind: 'EVIDENCE_REVIEW',
      mode: 'REQUIRE_READY',
      input: before ? 'READINESS' : 'RUN_EVIDENCE',
      output: 'FINDING',
    },
    presentation: { layout: 'SUMMARY' },
  }
  const fixture = before ? 'READINESS_READY' : 'RESULT_PASSED'
  const { previewHash } = previewJourneyStageForPublication(definition, fixture)
  const version = await publishJourneyStage(
    { targetProjectId: scope.targetProjectId, stageKey, expectedVersion: 0, definition, fixture, previewHash },
    client,
  )
  return pinJourneyStage({ ...scope, stageVersionId: version.id, definitionHash: version.definitionHash }, client)
}
