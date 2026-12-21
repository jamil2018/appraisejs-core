import { createHash } from 'node:crypto'
import {
  stepInvocationSchema,
  validateStepInvocationInputs,
} from '../../../packages/cucumber-runtime/src/step-definitions/contracts'
import { TagType, type Prisma } from '@prisma/client'
import {
  isSharedResourceId,
  sharedResourceBounds,
  sharedResourceDigest,
  sharedResourceKinds,
  type SharedResourceKind,
} from '@/lib/quality-journey/shared-resource-contract'
import inventory from '../../../prisma/migration-inventory.json' with { type: 'json' }

// Reviewed SQLite layout including the origin-revocation triggers. A migration
// needs a new review of both the association tables and the exclusions below.
const schemaPin = '9dba85ac18b159218abf58757e95078acf045338aab14009d73d00f31cb7cdc7'
type Tx = Prisma.TransactionClient
type SchemaRow = { type: string; name: string; tbl_name: string; sql: string | null }
export type ManualCaseSave = { caseId: string; steps: { invocation: unknown }[] } & (
  | { operation: 'create'; suiteIds: string[] }
  | { operation: 'edit'; expectedUpdatedAt?: string; changedSuiteIds?: string[] }
)
export type ManualResourceEdit = {
  operation: 'resource'
  kind: 'MODULE' | 'TEST_SUITE' | 'LOCATOR_GROUP' | 'LOCATOR'
  resourceId: string
}
export type ManualDeletion = {
  operation: 'delete' | 'verify-deletion'
  deleted: readonly { kind: SharedResourceKind; resourceId: string }[]
}
export type ManualTagNameEdit = {
  operation: 'tag-name'
  tagId: string
  currentName: string
  tagExpression: string
  expectedUpdatedAt: string
  linked: readonly { kind: 'TEST_CASE' | 'TEST_SUITE'; resourceId: string }[]
}
type Selection = ManualDeletion | ManualResourceEdit | ManualCaseSave | ManualTagNameEdit | { operation: 'preview'; caseId: string }
const roots = {
  MODULE: 'Module',
  LOCATOR_GROUP: 'LocatorGroup',
  LOCATOR: 'Locator',
  TEST_SUITE: 'TestSuite',
  TEST_CASE: 'TestCase',
} as const

async function reviewedStorage(tx: Tx, projectId: string) {
  const schema = await tx.$queryRaw<
    SchemaRow[]
  >`SELECT type,name,tbl_name,sql FROM main.sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type,name LIMIT 2049`
  if (schema.length > 2048 || createHash('sha256').update(JSON.stringify(schema)).digest('hex') !== schemaPin)
    return false
  const migrations = await tx.$queryRaw<{ name: string; checksum: string; ok: bigint }[]>`
 SELECT migration_name AS name,checksum,CAST(finished_at IS NOT NULL AND rolled_back_at IS NULL AND applied_steps_count=1 AS INTEGER) AS ok
 FROM main._prisma_migrations ORDER BY migration_name LIMIT ${inventory.migrations.length + 1}`
  if (
    migrations.length !== inventory.migrations.length ||
    migrations.some(
      (row, i) =>
        row.name !== inventory.migrations[i].name ||
        row.checksum !== inventory.migrations[i].checksum ||
        row.ok !== BigInt(1),
    )
  )
    return false
  // Exclude retained, indirect, orphaned and in-progress sources as well as
  // live Journeys. No inference from absence of a claim for just one ID.
  const protectedTables = schema.filter(
    row =>
      row.type === 'table' &&
      (/^(QualityJourney|Journey|Collaboration|ProjectResource)/.test(row.name) ||
        [
          'FirstPublicationProofV2',
          'ScenarioDraftPublicationReceiptV2',
          'CoverageDecision',
          'ConflictResolution',
        ].includes(row.name)) &&
      ![
        // These two owner rows have no direct authored-resource edges.
        // Check them by project below. Retained children remain global.
        'QualityJourney',
        'CollaborationBinding',
        'QualityJourneyManagedWorkerSlot',
        'QualityJourneySharedResourceCoverage',
        'QualityJourneySharedResourceGuard',
      ].includes(row.name),
  )
  const occupied = await tx.$queryRawUnsafe<unknown[]>(
    protectedTables.map(({ name }) => 'SELECT 1 FROM main."' + name + '"').join(' UNION ALL ') + ' LIMIT 1',
  )
  if (occupied.length) return false
  const invalid = await tx.$queryRaw<unknown[]>`
 SELECT 1 FROM sqlite_temp_schema
 UNION ALL SELECT 1 FROM QualityJourney WHERE targetProjectId=${projectId}
 UNION ALL SELECT 1 FROM CollaborationBinding WHERE targetProjectId=${projectId}
 UNION ALL SELECT 1 FROM TestRun r JOIN Environment e ON r.environmentId=e.id WHERE r.targetProjectId<>e.targetProjectId
 UNION ALL SELECT 1 WHERE (SELECT count(*) FROM QualityJourneyManagedWorkerSlot)<>3
 UNION ALL SELECT 1 FROM QualityJourneyManagedWorkerSlot WHERE id NOT IN (1,2,3) OR reservationId IS NOT NULL OR journeyId IS NOT NULL OR targetProjectId IS NOT NULL OR attemptId IS NOT NULL OR setupExpiresAt IS NOT NULL
 UNION ALL SELECT 1 FROM StepDefinitionSearchReceipt WHERE journeyId IS NOT NULL
 UNION ALL SELECT 1 FROM StepDefinitionTelemetryEvent WHERE journeyId IS NOT NULL
 UNION ALL SELECT 1 FROM TestRun WHERE intent<>'INDEPENDENT' OR (targetProjectId=${projectId} AND status NOT IN ('COMPLETED','CANCELLED'))
 UNION ALL SELECT 1 FROM pragma_foreign_key_check LIMIT 1`
  return invalid.length === 0
}

// A fresh root increments its domain once. Each manual change advances a
// domain once and each affected guard once. Batch offsets record the difference. Any other history fails closed.
async function verifiedRoots(tx: Tx, projectId: string) {
  const limit = sharedResourceBounds.keys
  const guards = await tx.qualityJourneySharedResourceGuard.findMany({
    where: { targetProjectId: projectId },
    take: limit + 1,
  })
  const domains = await tx.qualityJourneySharedResourceCoverage.findMany({
    where: { targetProjectId: projectId },
    take: 6,
  })
  if (
    guards.length > limit ||
    domains.length !== sharedResourceKinds.length ||
    guards.some(g => !sharedResourceKinds.some(kind => g.kind === kind))
  )
    return null
  const offsets = await tx.manualAuthoringBatchOffset.findMany({ where: { projectId }, take: 6 })
  if (
    offsets.length > sharedResourceKinds.length ||
    offsets.some(
      row => !sharedResourceKinds.some(kind => kind === row.kind) || !Number.isSafeInteger(row.extra) || row.extra < 1,
    )
  )
    return null
  const all = new Map<SharedResourceKind, Set<string>>()
  for (const kind of sharedResourceKinds) {
    const rows = await tx.$queryRawUnsafe<{ id: string; active: bigint }[]>(
      'SELECT id, CAST(archivedAt IS NULL AND collaborationManaged=0 AND archiveVersion=0 AS INTEGER) AS active FROM main."' +
        roots[kind] +
        '" WHERE targetProjectId=? LIMIT ?',
      projectId,
      limit + 1,
    )
    if (rows.length > limit || rows.some(r => !isSharedResourceId(r.id) || r.active !== BigInt(1))) return null
    const ids = new Set(rows.map(r => r.id))
    all.set(kind, ids)
    const owned = guards.filter(g => g.kind === kind)
    // Deletion is a terminal guard transition. It does not erase the original
    // insertion, its domain epoch, or any subsequent mutation epochs.
    if (owned.filter(g => g.resourceState === 'LIVE').length !== ids.size) return null
    if (owned.some(g => g.resourceState === 'DELETED')) {
      const reused = await tx.$queryRawUnsafe<unknown[]>(
        'SELECT 1 FROM QualityJourneySharedResourceGuard g JOIN main."' +
          roots[kind] +
          '" r ON r.id=g.resourceId WHERE g.targetProjectId=? AND g.kind=? AND g.resourceState=? LIMIT 1',
        projectId,
        kind,
        'DELETED',
      )
      if (reused.length) return null
    }
    let epoch = 0
    for (const g of owned) {
      if (
        !isSharedResourceId(g.resourceId) ||
        (g.resourceState === 'LIVE'
          ? !ids.has(g.resourceId) || g.deletedAt !== null
          : g.resourceState !== 'DELETED' ||
            ids.has(g.resourceId) ||
            g.epoch < 1 ||
            !g.deletedAt ||
            !Number.isFinite(g.deletedAt.getTime()) ||
            g.deletedAt < g.createdAt) ||
        g.coverageState !== 'COMPLETE_V1' ||
        !Number.isSafeInteger(g.epoch) ||
        g.epoch < 0 ||
        !Number.isFinite(g.createdAt.getTime()) ||
        g.coverageDigest !==
          sharedResourceDigest('M06_SHARED_FRESH_INSERT_V1', {
            targetProjectId: projectId,
            kind,
            resourceId: g.resourceId,
            protocolVersion: 1,
          })
      )
        return null
      epoch += g.epoch + 1
    }
    const row = domains.find(d => d.kind === kind)
    if (
      !row ||
      row.state !== 'UNKNOWN' ||
      row.protocolVersion !== 1 ||
      row.epoch !== epoch - (offsets.find(offset => offset.kind === kind)?.extra ?? 0) ||
      row.epoch < owned.length ||
      owned.some(g => g.epoch > row.epoch - owned.length) ||
      epoch >= sharedResourceBounds.epoch ||
      !Number.isFinite(row.createdAt.getTime()) ||
      [
        row.writerClosureDigest,
        row.readerClosureDigest,
        row.sourceUniverseDigest,
        row.reconciliationDigest,
        row.proofKind,
        row.completedAt,
      ].some(value => value !== null)
    )
      return null
  }
  return all
}

// Draft suite IDs and invocation inputs are not all foreign keys. Reject
// removal while any surviving authored record still points to the selection.
async function preservesReferences(tx: Tx, deleted: ManualDeletion['deleted']) {
  const selected = (kind: SharedResourceKind) => deleted.filter(key => key.kind === kind).map(key => key.resourceId)
  const suites = selected('TEST_SUITE')
  if (
    suites.length &&
    (await tx.authoringScenarioDraft.findFirst({
      where: { suiteId: { in: suites } },
      select: { id: true },
    }))
  )
    return false
  const locators = selected('LOCATOR')
  if (!locators.length) return true
  const keys = JSON.stringify(locators)
  const referenced = await tx.$queryRaw<unknown[]>`
    WITH selected(id) AS (SELECT value FROM json_each(${keys}))
    SELECT 1 FROM TestCaseStepParameter WHERE locatorId IN selected OR value IN selected
    UNION ALL SELECT 1 FROM TemplateTestCaseStepParameter
      WHERE locatorId IN selected OR defaultLocatorId IN selected OR defaultValue IN selected
    UNION ALL SELECT 1 FROM TestCaseStep s, json_tree(s.invocationJson) j WHERE j.atom IN selected
    UNION ALL SELECT 1 FROM TemplateTestCaseStep s, json_tree(s.invocationJson) j WHERE j.atom IN selected
    UNION ALL SELECT 1 FROM AuthoringScenarioDraft d, json_tree(d.contentJson) j WHERE j.atom IN selected
    LIMIT 1`
  return referenced.length === 0
}

export async function verifyManualAuthoringScope(tx: Tx, projectId: string, selection: Selection) {
  const origin = await tx.manualAuthoringOrigin.findUnique({
    where: { projectId },
    select: { canonicalIdentity: true, project: { select: { canonicalIdentity: true, kind: true } } },
  })
  if (
    !origin ||
    origin.project.kind !== 'LOCAL_WORKSPACE' ||
    origin.canonicalIdentity !== origin.project.canonicalIdentity ||
    !(await reviewedStorage(tx, projectId))
  )
    return false
  const all = await verifiedRoots(tx, projectId)
  if (!all) return false
  if ('deleted' in selection) {
    if (
      !selection.deleted.length ||
      selection.deleted.some(key => all.get(key.kind)?.has(key.resourceId) !== (selection.operation === 'delete'))
    )
      return false
    if (selection.operation === 'delete' && !(await preservesReferences(tx, selection.deleted))) return false
  } else if (selection.operation === 'tag-name') {
    const tag = await tx.tag.findUnique({ where: { id: selection.tagId }, select: {
      id: true, targetProjectId: true, type: true, archivedAt: true, collaborationManaged: true,
      name: true, tagExpression: true, updatedAt: true,
    } })
    if (!tag || tag.targetProjectId !== projectId || tag.type !== TagType.FILTER ||
      tag.archivedAt !== null || tag.collaborationManaged || tag.name !== selection.currentName ||
      tag.tagExpression !== selection.tagExpression || tag.updatedAt.toISOString() !== selection.expectedUpdatedAt ||
      !selection.linked.length || selection.linked.length > sharedResourceBounds.keys) return false
    const linked = [
      ...(await tx.testCase.findMany({ where: { tags: { some: { id: tag.id } } },
        select: { id: true, targetProjectId: true }, take: sharedResourceBounds.keys + 1 }))
        .map(row => ({ kind: 'TEST_CASE' as const, resourceId: row.id, targetProjectId: row.targetProjectId })),
      ...(await tx.testSuite.findMany({ where: { tags: { some: { id: tag.id } } },
        select: { id: true, targetProjectId: true }, take: sharedResourceBounds.keys + 1 }))
        .map(row => ({ kind: 'TEST_SUITE' as const, resourceId: row.id, targetProjectId: row.targetProjectId })),
    ]
    const key = (row: { kind: string; resourceId: string }) => `${row.kind}\0${row.resourceId}`
    const expected = selection.linked.map(key).sort()
    const actual = linked.map(key).sort()
    if (linked.length !== selection.linked.length || linked.some(row => row.targetProjectId !== projectId ||
      !all.get(row.kind)?.has(row.resourceId)) || new Set(expected).size !== expected.length ||
      expected.some((value, index) => value !== actual[index])) return false
  } else if (selection.operation === 'resource') {
    if (!all.get(selection.kind)?.has(selection.resourceId)) return false
  } else if (selection.operation === 'create') {
    if (selection.suiteIds.length !== 1 || !all.get('TEST_SUITE')?.has(selection.suiteIds[0])) return false
  } else {
    if (!all.get('TEST_CASE')?.has(selection.caseId)) return false
    if (selection.operation === 'edit') {
      const current = await tx.testCase.findUnique({ where: { id: selection.caseId }, select: { updatedAt: true } })
      if (!current || current.updatedAt.toISOString() !== selection.expectedUpdatedAt) return false
    }
  }
  if (selection.operation === 'create' || selection.operation === 'edit') {
    if (!selection.steps.length || selection.steps.length > 512) return false
    const { resolveReadyExactStepDefinitions } = await import('@/services/shared/step-invocation-validation')
    const definitions = await resolveReadyExactStepDefinitions(selection.steps, tx)
    if (!definitions) return false
    for (const [i, definition] of definitions.entries()) {
      const { inputs } = stepInvocationSchema.parse(selection.steps[i].invocation)
      validateStepInvocationInputs(definition, inputs)
      for (const field of definition.inputs) {
        if (field.type !== 'locator') continue
        const id = Object.hasOwn(inputs, field.name) ? inputs[field.name] : field.defaultValue
        if (id === undefined && !field.required) continue
        if (!isSharedResourceId(id) || !all.get('LOCATOR')?.has(id)) return false
      }
    }
  }
  const invalid = await tx.$queryRaw<unknown[]>`
 SELECT 1 FROM Module m JOIN Module p ON p.id=m.parentId WHERE m.targetProjectId<>p.targetProjectId
 UNION ALL SELECT 1 FROM LocatorGroup g JOIN Module m ON m.id=g.moduleId WHERE g.targetProjectId<>m.targetProjectId
 UNION ALL SELECT 1 FROM Locator l JOIN LocatorGroup g ON g.id=l.locatorGroupId WHERE l.targetProjectId<>g.targetProjectId
 UNION ALL SELECT 1 FROM TestSuite s JOIN Module m ON s.moduleId=m.id WHERE s.targetProjectId<>m.targetProjectId
 UNION ALL SELECT 1 FROM _TestSuiteTestCases j JOIN TestCase c ON j.A=c.id JOIN TestSuite s ON j.B=s.id WHERE c.targetProjectId<>s.targetProjectId
 UNION ALL SELECT 1 FROM _TagToTestSuite j JOIN Tag t ON j.A=t.id JOIN TestSuite s ON j.B=s.id WHERE t.targetProjectId<>s.targetProjectId
 UNION ALL SELECT 1 FROM _TagToTestCase j JOIN Tag t ON j.A=t.id JOIN TestCase c ON j.B=c.id WHERE t.targetProjectId<>c.targetProjectId
 UNION ALL SELECT 1 FROM TestRunTestCase j JOIN TestRun r ON j.testRunId=r.id JOIN TestCase c ON c.id=j.testCaseId LEFT JOIN TestSuite s ON s.id=j.testSuiteId WHERE r.targetProjectId<>c.targetProjectId OR s.targetProjectId<>c.targetProjectId
 UNION ALL SELECT 1 FROM QualityJourneySharedResourceGuard a JOIN QualityJourneySharedResourceGuard b ON a.kind=b.kind AND a.resourceId=b.resourceId WHERE a.targetProjectId=${projectId} AND b.targetProjectId<>a.targetProjectId LIMIT 1`
  return invalid.length === 0
}

// Advisory only. A browser read cannot supply or cache a proof for a write.
export async function canOpenManualCaseEditor(db: Tx, projectId: string, caseId: string) {
  return verifyManualAuthoringScope(db, projectId, { operation: 'preview', caseId })
}
