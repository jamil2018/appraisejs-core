import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const limit = 2048
const id = value => typeof value === 'string' && value.length > 0 && value.length <= 256
const digest = value => typeof value === 'string' && /^sha256:[a-f0-9]{64}$/u.test(value)

export function inspectStageWorkerReferences(db, projectId) {
  const stage = { snapshots: 0, invalid: 0, parserUnavailable: 0, bounded: true }
  let canonical
  try {
    canonical = require('../../packages/cucumber-runtime/dist/canonical-json.js').canonicalOperationJson
  } catch {
    // The selected stage snapshots remain unqualified when the compiled parser is unavailable.
  }
  const versions = db
    .prepare(
      `
    SELECT id, stageKey, version, insertionPoint, definitionHash,
      CASE WHEN length(CAST(definitionJson AS BLOB)) <= 4096 THEN definitionJson END AS payload
    FROM JourneyStageVersion WHERE targetProjectId=? LIMIT ?
  `,
    )
    .iterate(projectId, limit + 1)
  let seen = 0
  for (const row of versions) {
    if (++seen > limit) {
      stage.bounded = false
      break
    }
    if (!canonical) {
      stage.parserUnavailable++
      continue
    }
    try {
      const definition = JSON.parse(row.payload)
      const hash = 'sha256:' + createHash('sha256').update(canonical(definition)).digest('hex')
      if (
        !id(row.id) ||
        !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(row.stageKey) ||
        row.stageKey.length > 80 ||
        !Number.isInteger(row.version) ||
        row.version < 1 ||
        !['BEFORE_EXECUTION', 'AFTER_RESULTS'].includes(row.insertionPoint) ||
        definition.insertionPoint !== row.insertionPoint ||
        hash !== row.definitionHash
      )
        throw new Error('Invalid stage seal')
      stage.snapshots++
    } catch {
      stage.invalid++
    }
  }

  const worker = {
    idle: 0,
    scopedSetups: 0,
    scopedArmed: 0,
    scopedWaits: 0,
    staleWaitState: 0,
    unresolved: 0,
    bounded: true,
  }
  const slots = db
    .prepare(
      `
    SELECT s.*, j.targetProjectId AS journeyProject, w.journeyId AS attemptJourney,
      aj.targetProjectId AS attemptProject
    FROM QualityJourneyManagedWorkerSlot s
    LEFT JOIN QualityJourney j ON j.id=s.journeyId
    LEFT JOIN QualityJourneyWorkAttempt a ON a.id=s.attemptId
    LEFT JOIN QualityJourneyWorkItem w ON w.id=a.workItemId
    LEFT JOIN QualityJourney aj ON aj.id=w.journeyId
    LIMIT ?
  `,
    )
    .iterate(limit + 1)
  seen = 0
  for (const row of slots) {
    if (++seen > limit) {
      worker.bounded = false
      break
    }
    const values = [row.reservationId, row.journeyId, row.targetProjectId, row.attemptId, row.setupExpiresAt]
    if (values.every(value => value === null)) {
      worker.idle++
      continue
    }
    const scoped =
      row.targetProjectId === projectId || row.journeyProject === projectId || row.attemptProject === projectId
    const exact =
      id(row.reservationId) &&
      id(row.journeyId) &&
      id(row.targetProjectId) &&
      row.journeyProject === row.targetProjectId
    const armed =
      id(row.attemptId) &&
      row.setupExpiresAt === null &&
      row.attemptJourney === row.journeyId &&
      row.attemptProject === row.targetProjectId
    const setup =
      row.attemptId === null && row.setupExpiresAt !== null && Number.isFinite(new Date(row.setupExpiresAt).getTime())
    if (!exact || (!armed && !setup)) worker.unresolved++
    else if (scoped && armed) worker.scopedArmed++
    else if (scoped) worker.scopedSetups++
  }
  const waits = db
    .prepare(
      `
    SELECT w.*, j.targetProjectId AS journeyProject, j.stateHash AS journeyState
    FROM QualityJourneyManagedWorkerWait w LEFT JOIN QualityJourney j ON j.id=w.journeyId
    WHERE w.targetProjectId=? OR j.targetProjectId=? OR j.id IS NULL LIMIT ?
  `,
    )
    .iterate(projectId, projectId, limit + 1)
  seen = 0
  for (const row of waits) {
    if (++seen > limit) {
      worker.bounded = false
      break
    }
    if (row.targetProjectId !== projectId || row.journeyProject !== projectId || !digest(row.expectedStateHash))
      worker.unresolved++
    else if (row.expectedStateHash !== row.journeyState) worker.staleWaitState++
    else worker.scopedWaits++
  }
  return [
    {
      code: 'STAGE_VERSION_SEAL_AND_INSERTION_POINT',
      status: !stage.bounded || stage.invalid || stage.parserUnavailable ? 'unsupported' : 'verified',
      counts: stage,
    },
    {
      code: 'WORKER_SLOT_AND_WAIT_LINEAGE',
      status: !worker.bounded || worker.unresolved || worker.staleWaitState ? 'unsupported' : 'verified',
      counts: worker,
    },
  ]
}
