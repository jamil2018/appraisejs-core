import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Prisma } from '@prisma/client'
import {
  bootstrapDirectJourneyIdModels,
  bootstrapDirectTargetProjectIdModels,
} from '@/lib/quality-journey/shared-resource-bootstrap-contract'
import {
  sharedResourceDigest,
  sharedResourceKinds,
  type SharedResourceKind,
} from '@/lib/quality-journey/shared-resource-contract'
import { resolveSharedResourceDescriptors } from '@/services/coordinator/quality-journey-shared-resource-descriptor-service'
import { verifiedDatabaseMigrations } from '../../../scripts/lib/migration-inventory.mjs'
import {
  cleanProfileColumnsSql,
  createCleanProfileReader,
} from '../../../scripts/first-scenario-review/clean-profile-contract.mjs'
import storageV2 from '../../../scripts/first-scenario-review/storage-v2-pins.json' with { type: 'json' }
import { scenarioDraftContentSchema } from '@/lib/authoring-scenario-draft'
import {
  builtInStepDefinitions,
  canonicalStepDefinitionJson,
  computeStepDefinitionHashes,
  computeStepReferenceHash,
  stepDefinitionContentHash,
  stepPublicationReceiptSchema,
  computeStepExecutableReadiness,
} from '../../../packages/cucumber-runtime/src/step-definitions/index'
import { browserOperationHandlerDescriptors } from '../../../packages/cucumber-runtime/src/operations/index'

type Tx = Prisma.TransactionClient
type SchemaRow = { type: string; name: string; tbl_name: string; sql: string | null }
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const migrationProjectId = '00000000-0000-4000-8000-000000000001'

// Only the existing assertion profile and the exact built-in receipt pair are reviewed.
export function matchCleanPublicationDraftBody(value: string | null) {
  if (value === null) return null
  try {
    const content = scenarioDraftContentSchema.parse(JSON.parse(value))
    if (content.tagIds.length || content.flowBlocks.length || ![1, 2].includes(content.steps.length)) return null
    const steps = [...content.steps].sort((left, right) => left.order - right.order)
    const matches = (step: (typeof steps)[number], id: string) => {
      const definition = builtInStepDefinitions.find(item => item.identity.id === id && item.identity.version === '1')
      return (
        definition &&
        step.invocation.step.id === definition.identity.id &&
        step.invocation.step.version === definition.identity.version &&
        step.invocation.step.definitionHash === computeStepReferenceHash(definition)
      )
    }
    const title = steps[steps.length - 1]
    const { expected } = title.invocation.inputs
    const firstOrder = steps.length === 1 ? 0 : 1
    if (
      !steps.every((step, index) => step.order === firstOrder + index) ||
      !matches(title, 'browser.browser.assertion.assert.page.title') ||
      Object.keys(title.invocation.inputs).length !== 1 ||
      typeof expected !== 'string' ||
      !expected.length
    )
      return null
    if (steps.length === 1) {
      if (title.parameters.length !== 0) return null
    } else {
      const [navigate] = steps
      const [mirror] = title.parameters
      if (
        !matches(navigate, 'browser.navigation.navigate.to.environment.base.url') ||
        Object.keys(navigate.invocation.inputs).length ||
        navigate.parameters.length ||
        title.parameters.length !== 1 ||
        mirror.name !== 'expected' ||
        mirror.order !== 0 ||
        mirror.type !== 'STRING' ||
        mirror.value !== expected
      )
        return null
    }
    return createHash('sha256').update(value).digest('hex')
  } catch {
    return null
  }
}

async function observeFreshBuiltInRegistry(tx: Tx) {
  const source = new Map(
    builtInStepDefinitions.map(definition => [
      JSON.stringify([definition.identity.id, definition.identity.version]),
      definition,
    ]),
  )
  const prior: { id: string; version: string; definitionHash: string }[] = []
  const manifests = new Map<string, string>()
  const compare = (left: string, right: string) => (left < right ? -1 : left === right ? 0 : 1)
  for (const [key, definition] of source) {
    const current = {
      id: definition.identity.id,
      version: definition.identity.version,
      definitionHash: computeStepDefinitionHashes(definition).definitionHash,
    }
    manifests.set(
      key,
      stepDefinitionContentHash([
        ...prior.toSorted((a, b) => compare(a.id, b.id) || compare(a.version, b.version)),
        current,
      ]),
    )
    prior.push(current)
  }
  const outcomes = ['draft_created', 'validation_passed', 'reviewed', 'published']
  const [definitions, telemetry] = await Promise.all([
    tx.stepDefinition.findMany({
      include: { humanProjection: true, executionBinding: true, publicationReceipt: true },
      take: source.size + 1,
    }),
    tx.stepDefinitionTelemetryEvent.findMany({
      take: source.size * outcomes.length + 1,
      select: {
        stepId: true,
        stepVersion: true,
        outcome: true,
        surface: true,
        payloadJson: true,
        journeyId: true,
        correlationId: true,
      },
    }),
  ])
  let matched = 0
  for (const row of definitions) {
    const sourceKey = JSON.stringify([row.id, row.version])
    const definition = source.get(sourceKey)
    if (!definition || row.status !== 'ready' || row.definitionJson !== canonicalStepDefinitionJson(definition))
      continue
    const hashes = computeStepDefinitionHashes(definition)
    const stored = row.publicationReceipt
    if (
      !stored ||
      stored.reviewAuthority !== 'appraise:source-review' ||
      stored.registryManifestHash !== manifests.get(sourceKey) ||
      definition.execution.kind !== 'operation'
    )
      continue
    const ref = `${definition.execution.handlerId}@${definition.execution.handlerVersion}`
    const handler = browserOperationHandlerDescriptors[ref]
    if (
      !handler ||
      stored.conformanceRunId !==
        stepDefinitionContentHash({
          kind: 'trusted-browser-handler',
          ref,
          contentHash: handler.contentHash,
        })
    )
      continue
    let receipt
    try {
      receipt = stepPublicationReceiptSchema.parse(JSON.parse(stored.receiptJson))
    } catch {
      continue
    }
    if (
      !Object.entries(hashes).every(
        ([key, value]) => row[key as keyof typeof hashes] === value && receipt[key as keyof typeof hashes] === value,
      ) ||
      row.humanProjection?.projectionJson !== canonicalStepDefinitionJson(definition.human) ||
      row.humanProjection?.projectionHash !== hashes.humanProjectionHash ||
      row.humanProjection?.signature !== definition.human.signature ||
      row.humanProjection?.groupId !== definition.human.groupId ||
      row.executionBinding?.kind !== 'operation' ||
      row.executionBinding?.bindingJson !== canonicalStepDefinitionJson(definition.execution) ||
      row.executionBinding?.bindingHash !== hashes.executionHash ||
      stored.receiptHash !== stepDefinitionContentHash(receipt) ||
      receipt.step.id !== row.id ||
      receipt.step.version !== row.version ||
      receipt.registryManifestHash !== stored.registryManifestHash ||
      receipt.reviewAuthority !== stored.reviewAuthority ||
      receipt.conformanceRunId !== stored.conformanceRunId ||
      receipt.publishedAt !== stored.publishedAt.toISOString() ||
      canonicalStepDefinitionJson(receipt.executableReadiness) !==
        canonicalStepDefinitionJson(
          computeStepExecutableReadiness(definition, stored.registryManifestHash, stored.conformanceRunId),
        )
    )
      continue
    matched++
  }
  const events = new Set<string>()
  for (const event of telemetry) {
    if (
      event.journeyId !== null ||
      event.correlationId !== null ||
      event.surface !== 'human' ||
      event.payloadJson !== '{}' ||
      !source.has(JSON.stringify([event.stepId, event.stepVersion])) ||
      !outcomes.includes(event.outcome)
    )
      continue
    events.add(JSON.stringify([event.stepId, event.stepVersion, event.outcome]))
  }
  return {
    matched,
    events: events.size,
    exact:
      matched === source.size &&
      definitions.length === source.size &&
      events.size === source.size * outcomes.length &&
      telemetry.length === events.size,
  }
}

/**
 * A deliberately narrow DB observation for repository QA, after contention on all five domains.
 * The output supplies no proof, no writer closure, and no source/parser attestation.
 */
export async function inspectCleanFirstPublicationInTransaction(
  tx: Tx,
  selection: { projectId: string; draftId: string; draftVersion: number; suiteId: string },
) {
  const schema = await tx.$queryRaw<SchemaRow[]>`
    SELECT type, name, tbl_name, sql FROM sqlite_schema
    WHERE name NOT GLOB 'sqlite_*' AND tbl_name <> '_prisma_migrations'
    ORDER BY type, name LIMIT 2049
  `
  if (
    schema.length > 2048 ||
    digest(schema.map(({ type, name, tbl_name, sql }) => ({ type, name, tbl_name, sql }))) !==
      storageV2.sqliteSchemaSha256
  )
    return { outcome: 'BLOCKED', issues: ['SQLITE_SCHEMA_DRIFT'] } as const

  const migrations = verifiedDatabaseMigrations(process.cwd())
  const ledger = await tx.$queryRaw<
    { name: string; checksum: string; finished: bigint; rolledBack: bigint; steps: bigint }[]
  >`
    SELECT migration_name AS name, checksum, CAST(finished_at IS NOT NULL AS INTEGER) AS finished,
      CAST(rolled_back_at IS NULL AS INTEGER) AS rolledBack, applied_steps_count AS steps
    FROM _prisma_migrations ORDER BY migration_name LIMIT ${migrations.length + 1}
  `
  if (
    digest(migrations) !== storageV2.migrationsSha256 ||
    ledger.length !== migrations.length ||
    ledger.some(
      (row, i) =>
        row.name !== migrations[i]?.name ||
        row.checksum !== migrations[i]?.checksum ||
        Number(row.finished) !== 1 ||
        Number(row.rolledBack) !== 1 ||
        Number(row.steps) !== 1,
    )
  )
    return { outcome: 'BLOCKED', issues: ['MIGRATION_LEDGER_DRIFT'] } as const

  const { matchCleanProfile, cleanProfilePresenceSql } = createCleanProfileReader(
    readFileSync(join(process.cwd(), 'scripts', 'first-scenario-review', 'clean-profile-v2.json')),
  )
  const direct = await tx.$queryRawUnsafe<{ model: string; field: string }[]>(cleanProfileColumnsSql)
  const { mustBeEmpty: tables, ...profile } = matchCleanProfile(direct, 2)
  if (!profile.exact) return { outcome: 'BLOCKED', issues: ['CLEAN_PROFILE_V2_SCHEMA_DRIFT'], profile } as const
  const directInventory = [
    ['journeyId', bootstrapDirectJourneyIdModels],
    ['targetProjectId', bootstrapDirectTargetProjectIdModels],
  ] as const
  const contractDrift = directInventory.map(([field, models]) => {
    const actual = direct
      .filter(
        row =>
          row.field === field &&
          row.model !== 'FirstPublicationProofV2' &&
          row.model !== 'ScenarioDraftPublicationReceiptV2',
      )
      .map(row => row.model)
    const expected = new Set<string>(models)
    return {
      field,
      observed: actual.length,
      missing: actual.filter(model => !expected.has(model)),
      extra: [...expected].filter(model => !actual.includes(model)),
    }
  })

  const occupied: string[] = []
  // The identifiers come exclusively from the exact matched schema. All selects are constant EXISTS probes.
  for (const table of tables) {
    const result = await tx.$queryRawUnsafe<{ present: bigint }[]>(cleanProfilePresenceSql(table))
    if (Number(result[0]?.present) !== 0) occupied.push(table)
  }
  const foreignKeyViolations = (await tx.$queryRaw`SELECT 1 FROM pragma_foreign_key_check LIMIT 1`) as unknown[]
  const registry = await observeFreshBuiltInRegistry(tx)
  const issues = ['QUERY_AND_EXTRACTOR_AUTHORITY_UNQUALIFIED']
  if (contractDrift.some(item => item.missing.length || item.extra.length))
    issues.push('BOOTSTRAP_MODEL_INVENTORY_DRIFT')
  if (occupied.length) issues.push('OUTSIDE_CLEAN_PROFILE_ROWS_PRESENT')
  if (foreignKeyViolations.length) issues.push('FOREIGN_KEY_VIOLATION')
  if (!registry.exact) issues.push('FRESH_BUILT_IN_REGISTRY_OR_TELEMETRY_MISMATCH')

  const { projectId, draftId, draftVersion, suiteId } = selection
  const target = { targetProjectId: projectId }
  const [projects, modules, suites, drafts, coverage, guards, workerSlots, tags, suiteTags] = await Promise.all([
    tx.targetProject.findMany({ select: { id: true, kind: true, displayName: true, fingerprint: true }, take: 3 }),
    tx.module.findMany({ select: { id: true, targetProjectId: true, archivedAt: true, parentId: true }, take: 2 }),
    tx.testSuite.findMany({ select: { id: true, targetProjectId: true, archivedAt: true, moduleId: true }, take: 2 }),
    tx.$queryRaw<
      { id: string; targetProjectId: string; suiteId: string; version: bigint; contentJson: string | null }[]
    >`
      SELECT id, targetProjectId, suiteId, version,
        CASE WHEN length(CAST(contentJson AS BLOB)) <= 1048576 THEN contentJson END AS contentJson
      FROM AuthoringScenarioDraft LIMIT 2
    `,
    tx.qualityJourneySharedResourceCoverage.findMany({ orderBy: { kind: 'asc' }, take: 11 }),
    tx.qualityJourneySharedResourceGuard.findMany({ orderBy: { kind: 'asc' }, take: 3 }),
    tx.qualityJourneyManagedWorkerSlot.findMany({ orderBy: { id: 'asc' }, take: 4 }),
    tx.tag.findMany({
      select: { id: true, targetProjectId: true, name: true, tagExpression: true, type: true, archivedAt: true },
      take: 2,
    }),
    tx.$queryRaw<{ A: string; B: string }[]>`SELECT A, B FROM "_TagToTestSuite" LIMIT 2`,
  ])
  const [module] = modules,
    [suite] = suites,
    [draft] = drafts
  const legacy = projects.find(project => project.id === migrationProjectId)
  const isExactMigrationProject =
    legacy?.kind === 'LOCAL_WORKSPACE' &&
    legacy.displayName === 'Legacy AppraiseJS' &&
    legacy.fingerprint === 'sha256:' + '0'.repeat(63) + '1'
  const exactRoots =
    projectId !== migrationProjectId &&
    projects.length === 2 &&
    isExactMigrationProject &&
    projects.some(project => project.id === projectId) &&
    modules.length === 1 &&
    module?.targetProjectId === projectId &&
    !module.archivedAt &&
    !module.parentId &&
    suites.length === 1 &&
    suite?.id === suiteId &&
    suite.targetProjectId === projectId &&
    !suite.archivedAt &&
    suite.moduleId === module.id &&
    drafts.length === 1 &&
    draft?.id === draftId &&
    draft.targetProjectId === projectId &&
    draft.suiteId === suiteId &&
    Number(draft.version) === draftVersion
  if (!exactRoots) issues.push('CLEAN_PROFILE_ROOT_OR_DRAFT_MISMATCH')
  const draftContentDigest = exactRoots ? matchCleanPublicationDraftBody(draft!.contentJson) : null
  if (!draftContentDigest) issues.push('CLEAN_PROFILE_DRAFT_INVOCATION_UNSUPPORTED')
  const [tag] = tags
  const exactSuiteIdentifier =
    tags.length === 1 &&
    tag?.targetProjectId === projectId &&
    tag.archivedAt === null &&
    tag.type === 'IDENTIFIER' &&
    /^ts_[a-f0-9]{16}$/u.test(tag.name) &&
    tag.tagExpression === '@' + tag.name &&
    suiteTags.length === 1 &&
    suiteTags[0]?.A === tag.id &&
    suiteTags[0]?.B === suiteId
  if (!exactSuiteIdentifier) issues.push('CLEAN_PROFILE_SUITE_IDENTIFIER_MISMATCH')
  if (
    workerSlots.length !== 3 ||
    workerSlots.some(
      (slot, index) =>
        slot.id !== index + 1 ||
        slot.reservationId !== null ||
        slot.journeyId !== null ||
        slot.targetProjectId !== null ||
        slot.attemptId !== null ||
        slot.setupExpiresAt !== null,
    )
  )
    issues.push('CLEAN_PROFILE_WORKER_SLOT_MISMATCH')
  const exactUnknownDomains = (ownerId: string) =>
    sharedResourceKinds.every(kind =>
      coverage.some(
        row =>
          row.targetProjectId === ownerId &&
          row.kind === kind &&
          row.protocolVersion === 1 &&
          (ownerId !== migrationProjectId || row.epoch === 0) &&
          row.state === 'UNKNOWN' &&
          row.proofKind === null &&
          row.completedAt === null &&
          row.writerClosureDigest === null &&
          row.readerClosureDigest === null &&
          row.sourceUniverseDigest === null &&
          row.reconciliationDigest === null,
      ),
    )
  const exactCoverage =
    coverage.length === sharedResourceKinds.length * 2 &&
    exactUnknownDomains(projectId) &&
    exactUnknownDomains(migrationProjectId)
  if (!exactCoverage) issues.push('CLEAN_PROFILE_COVERAGE_MISMATCH')

  const roots = exactRoots
    ? [
        { kind: 'MODULE' as const, resourceId: module!.id },
        { kind: 'TEST_SUITE' as const, resourceId: suiteId },
      ]
    : []
  const exactFreshGuards =
    roots.length > 0 &&
    guards.length === roots.length &&
    roots.every(root =>
      guards.some(
        row =>
          row.targetProjectId === projectId &&
          row.kind === root.kind &&
          row.resourceId === root.resourceId &&
          row.resourceState === 'LIVE' &&
          row.deletedAt === null &&
          row.epoch === 0 &&
          row.coverageState === 'COMPLETE_V1' &&
          row.coverageDigest ===
            sharedResourceDigest('M06_SHARED_FRESH_INSERT_V1', { ...target, ...root, protocolVersion: 1 }),
      ),
    )
  if (!exactFreshGuards) issues.push('CLEAN_PROFILE_FRESH_GUARD_MISMATCH')
  const descriptor =
    exactRoots && exactSuiteIdentifier && !occupied.length && !foreignKeyViolations.length
      ? await resolveSharedResourceDescriptors(tx, projectId, roots)
      : null
  const censusDigest = issues.every(
    issue => issue === 'QUERY_AND_EXTRACTOR_AUTHORITY_UNQUALIFIED' || issue === 'BOOTSTRAP_MODEL_INVENTORY_DRIFT',
  )
    ? digest({ version: 2, projectId, profileDigest: profile.profileDigest, absentTables: tables, registry })
    : null
  return {
    outcome: 'BLOCKED',
    issues,
    contractDrift,
    profile,
    censusDigest,
    occupied,
    observedEmptyTableCount: tables.length - occupied.length,
    epochs: coverage
      .filter(row => row.targetProjectId === projectId)
      .map(row => ({ kind: row.kind as SharedResourceKind, epoch: row.epoch })),
    descriptor,
    exactFreshGuards,
    retainedGuards: exactFreshGuards
      ? guards.map(row => ({
          kind: row.kind as SharedResourceKind,
          resourceId: row.resourceId,
          epoch: row.epoch,
          coverageState: 'COMPLETE_V1' as const,
          coverageDigest: row.coverageDigest,
          resourceState: 'LIVE' as const,
          createdAt: row.createdAt.toISOString(),
          deletedAt: null,
        }))
      : [],
    draftContentDigest,
    exactSuiteIdentifier,
    registry,
  } as const
}
