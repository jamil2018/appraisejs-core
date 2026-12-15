import prisma from '../../src/config/db-config'
import { assertExecutionStageReady, readJourneyStageGate } from '../../src/services/coordinator/journey-stage-gate'
import { createQualityJourney } from '../../src/services/coordinator/quality-journey-service'

async function blockedStageTitle(targetProjectId: string, journeyId: string) {
  const gate = await readJourneyStageGate({ targetProjectId, journeyId }, 'BEFORE_EXECUTION')
  if (!gate?.blocked || gate.input.kind !== 'READINESS' || gate.input.prepared)
    throw new Error('The pinned stage must block when approved preparation is missing.')
  return gate.version.definition.title
}

async function prepareStageFixture() {
  const database = process.env.DATABASE_URL
  if (!database?.startsWith('file:/') || database.includes('project.db'))
    throw new Error('The stage fixture needs disposable SQLite storage.')
  const [mode, targetProjectId, value, idempotencyKey] = process.argv.slice(2)
  if (!targetProjectId || !value) throw new Error('Missing fixture scope.')
  if (mode === 'create' && idempotencyKey) {
    const created = await createQualityJourney({
      targetProjectId,
      idempotencyKey,
      requirement: { objective: value },
    })
    return created.journey.journeyId
  }
  if (mode === 'blocked-stage') return blockedStageTitle(targetProjectId, value)
  if (mode === 'rejection') {
    try {
      await prisma.$transaction(tx => assertExecutionStageReady({ targetProjectId, journeyId: value }, { ids: [] }, tx))
    } catch (error) {
      if (error instanceof Error) return error.message
      throw error
    }
    throw new Error('Required preparation unexpectedly allowed execution.')
  }
  throw new Error('Unknown stage fixture mode.')
}

prepareStageFixture()
  .then(result => console.log('APPRAISE_STAGE_FIXTURE=' + JSON.stringify(result)))
  .finally(() => prisma.$disconnect())
