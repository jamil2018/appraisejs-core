import { planDecisionCleanup } from '@/services/reconciliation/decision-retention'
import prisma from '@/config/db-config'
import { scenarioDraftContentSchema } from '@/lib/authoring-scenario-draft'
import { encodeCleanPublicationBindingV2 } from '@/lib/quality-journey/first-publication-binding-v2'
import { inspectCleanFirstPublicationInTransaction } from '@/services/authoring/first-publication-v2-census'
import { withFirstPublicationV2Custody } from '@/services/authoring/first-publication-v2-custody'
import { inspectStoredFirstPublicationV2 } from '@/services/authoring/first-publication-v2-reader'
import storageV2 from '../../../scripts/first-scenario-review/storage-v2-pins.json' with { type: 'json' }
import { createHash, randomUUID } from 'node:crypto'
import { testCaseSchema } from '@/constants/form-opts/test-case-form-opts'
import { generateUniqueTestCaseIdentifier } from '@/lib/test-case-utils'
import {
  templateTestCaseToTestCaseConverter,
  validateConvertedTestCaseData,
} from '@/lib/transformers/template-test-case-converter'
import {
  canonicalSharedResourceJson,
  isSharedResourceDigest,
  isSharedResourceId,
  sharedResourceBounds,
  sharedResourceKinds,
} from '@/lib/quality-journey/shared-resource-contract'
import { TagType, type Prisma } from '@prisma/client'
import type { z } from 'zod'
import type { TestCasePickerRow } from '@/types/test-case-picker'
import { ServiceError } from '@/services/shared/errors'
import { createTestSuiteInTransaction } from '@/services/test-suite/test-suite-service'
import { authoringEditVersion, throwIfStaleAuthoringUpdate } from '@/services/shared/authoring-edit-version'
import { flowBlockCreates, testCaseStepCreates } from '@/services/shared/authored-step-persistence'
import { resolveReadyExactStepDefinitions } from '@/services/shared/step-invocation-validation'
import {
  prepareManualResourceDeletion,
  prepareManualCaseMutation,
  contendSharedResourceDomainsForJourneyCreation,
  prepareSharedResourceMutationInTransaction,
  type SharedResourceMutationKey,
} from '@/services/coordinator/quality-journey-shared-resource-guard-service'

type Tx = Prisma.TransactionClient
type TestCaseInput = z.input<typeof testCaseSchema>
type Examined = { count: number }
const rowLimit = 65_536
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
const caseSelect = {
  id: true,
  targetProjectId: true,
  archivedAt: true,
  collaborationManaged: true,
  updatedAt: true,
} as const
const reviewedCaseSelect = { ...caseSelect, title: true } as const
const reviewedCaseDeletionLimit = 32
type ReviewedTestCaseDeletionRecord = Readonly<{ id: string; title: string; updatedAt: string; guardEpoch: number }>
const tagSelect = {
  id: true,
  targetProjectId: true,
  name: true,
  tagExpression: true,
  type: true,
  archivedAt: true,
} as const
const refuse: (reason: string) => never = reason => {
  throw new ServiceError('Test case mutation requires exact bounded shared-resource effects.', 'CONFLICT', 409, {
    protocol: 'M06_SHARED_TEST_CASE_MUTATION_EFFECTS_V1',
    reason,
  })
}
const relationships: () => never = () => {
  throw new ServiceError(
    'Test case project relationships are invalid or a referenced Step Definition is not ready and exact',
    'VALIDATION',
    400,
  )
}
const missing: () => never = () => {
  throw new ServiceError('Test case not found', 'NOT_FOUND', 404)
}

/** Rename only the live, scoped case whose title still matches the attached snapshot. The caller owns this transaction. */
export async function renameTestCaseTitleInTransaction(
  tx: Tx,
  input: { targetProjectId: string; testCaseId: string; expectedTitle: string; nextTitle: string },
): Promise<{ id: string; title: string }> {
  const { targetProjectId, testCaseId, expectedTitle } = input
  if (!isSharedResourceId(targetProjectId) || !isSharedResourceId(testCaseId) || typeof expectedTitle !== 'string')
    relationships()
  if (typeof input.nextTitle !== 'string') relationships()
  const title = input.nextTitle.trim()
  if (title.length < 3 || title.length > 512 || Buffer.byteLength(title, 'utf8') > 2_048) relationships()
  const current = await tx.testCase.findFirst({
    where: { id: testCaseId, targetProjectId, archivedAt: null },
    select: { id: true, targetProjectId: true, title: true, archivedAt: true },
  })
  if (
    !current ||
    current.id !== testCaseId ||
    current.targetProjectId !== targetProjectId ||
    current.archivedAt !== null
  )
    missing()
  if (current.title !== expectedTitle) {
    throw new ServiceError('The attached test case title changed. Refresh it before renaming.', 'CONFLICT', 409)
  }
  await prepareSharedResourceMutationInTransaction(tx, targetProjectId, {
    existing: keys([testCaseId], []),
    newRoots: [],
    deleted: [],
  })
  const result = await tx.testCase.updateMany({
    where: { id: testCaseId, targetProjectId, archivedAt: null, title: expectedTitle },
    data: { title },
  })
  if (result.count !== 1) {
    throw new ServiceError('The attached test case changed during renaming.', 'CONFLICT', 409)
  }
  return { id: testCaseId, title }
}
function examined<T extends { id: string }>(rows: T[], budget: Examined) {
  budget.count += rows.length
  if (budget.count > rowLimit) refuse('ROW_BOUND')
  const seen = new Set<string>()
  for (const row of rows) {
    if (!isSharedResourceId(row.id) || seen.has(row.id)) refuse('ROW_IDENTITY')
    seen.add(row.id)
  }
  return rows
}
function scoped<T extends { id: string; targetProjectId: string }>(
  rows: T[],
  targetProjectId: string,
  budget: Examined,
) {
  examined(rows, budget)
  if (rows.some(row => row.targetProjectId !== targetProjectId)) refuse('RELATED_SCOPE')
  return rows
}
function inputIds(ids: string[]) {
  if (
    !Array.isArray(ids) ||
    ids.length > sharedResourceBounds.keys ||
    ids.some(id => !isSharedResourceId(id)) ||
    new Set(ids).size !== ids.length
  )
    relationships()
  return [...ids]
}
function snapshot(value: TestCaseInput, targetProjectId: string) {
  if (!isSharedResourceId(targetProjectId)) relationships()
  const input = structuredClone(value)
  input.testSuiteIds = inputIds(input.testSuiteIds)
  input.tagIds = inputIds(input.tagIds ?? [])
  if (!Array.isArray(input.steps) || !Array.isArray(input.flowBlocks ?? [])) relationships()
  let count = input.steps.length + (input.flowBlocks?.length ?? 0)
  for (const step of input.steps) {
    if (!Array.isArray(step.parameters)) relationships()
    count += step.parameters.length
  }
  for (const block of input.flowBlocks ?? []) {
    if (!Array.isArray(block.nodeIds)) relationships()
    count += block.nodeIds.length
  }
  if (count > rowLimit) refuse('ROW_BOUND')
  return input
}
function keys(caseIds: string[], suiteIds: string[]): SharedResourceMutationKey[] {
  const result: SharedResourceMutationKey[] = [
    ...[...new Set(caseIds)].map(resourceId => ({ kind: 'TEST_CASE' as const, resourceId })),
    ...[...new Set(suiteIds)].map(resourceId => ({ kind: 'TEST_SUITE' as const, resourceId })),
  ]
  if (result.length > sharedResourceBounds.keys) refuse('RESOURCE_BOUND')
  return result.sort((a, b) => compare(a.kind, b.kind) || compare(a.resourceId, b.resourceId))
}
async function suiteModules(tx: Tx, moduleIds: string[], targetProjectId: string, budget: Examined) {
  const ids = [...new Set(moduleIds)]
  if (!ids.length) return
  if (ids.some(id => !isSharedResourceId(id))) refuse('MODULE_ENDPOINT')
  const modules = scoped(
    await tx.module.findMany({
      where: { id: { in: ids } },
      select: { id: true, targetProjectId: true },
      take: rowLimit - budget.count + 1,
    }),
    targetProjectId,
    budget,
  )
  if (modules.length !== ids.length || modules.some(row => !ids.includes(row.id))) refuse('MODULE_ENDPOINT')
}
async function validateTestCaseRelationships(tx: Tx, value: TestCaseInput, targetProjectId: string, budget: Examined) {
  const suites = examined(
    await tx.testSuite.findMany({
      where: { id: { in: value.testSuiteIds } },
      select: { id: true, targetProjectId: true, moduleId: true, archivedAt: true },
      take: rowLimit - budget.count + 1,
    }),
    budget,
  )
  if (
    suites.length !== value.testSuiteIds.length ||
    suites.some(
      row => !value.testSuiteIds.includes(row.id) || row.targetProjectId !== targetProjectId || row.archivedAt !== null,
    )
  )
    relationships()
  await suiteModules(
    tx,
    suites.map(row => row.moduleId),
    targetProjectId,
    budget,
  )
  const tags = examined(
    await tx.tag.findMany({
      where: { id: { in: value.tagIds ?? [] } },
      select: tagSelect,
      take: rowLimit - budget.count + 1,
    }),
    budget,
  )
  if (
    tags.length !== (value.tagIds ?? []).length ||
    tags.some(
      row =>
        !(value.tagIds ?? []).includes(row.id) ||
        row.targetProjectId !== targetProjectId ||
        row.archivedAt !== null ||
        (row.type !== TagType.IDENTIFIER && row.type !== TagType.FILTER),
    )
  )
    relationships()
  const definitions = await resolveReadyExactStepDefinitions(value.steps, tx)
  if (!definitions) relationships()
  return definitions
}
function prepareTestCaseWrites(
  value: TestCaseInput,
  definitions: Awaited<ReturnType<typeof validateTestCaseRelationships>>,
) {
  return { steps: testCaseStepCreates(value.steps, definitions), flowBlocks: flowBlockCreates(value.flowBlocks) }
}
async function oldRelationships(tx: Tx, ids: string[], targetProjectId: string, budget: Examined) {
  const suites = scoped(
    await tx.testSuite.findMany({
      where: { testCases: { some: { id: { in: ids } } } },
      select: { id: true, targetProjectId: true, moduleId: true, archivedAt: true },
      orderBy: { id: 'asc' },
      take: rowLimit - budget.count + 1,
    }),
    targetProjectId,
    budget,
  )
  await suiteModules(
    tx,
    suites.map(row => row.moduleId),
    targetProjectId,
    budget,
  )
  const tags = scoped(
    await tx.tag.findMany({
      where: { testCases: { some: { id: { in: ids } } } },
      select: tagSelect,
      orderBy: { id: 'asc' },
      take: rowLimit - budget.count + 1,
    }),
    targetProjectId,
    budget,
  )
  if (
    tags.some(
      tag =>
        typeof tag.name !== 'string' ||
        typeof tag.tagExpression !== 'string' ||
        (tag.type !== TagType.IDENTIFIER && tag.type !== TagType.FILTER),
    )
  )
    refuse('TAG_TYPE')
  return { suites, tags }
}
async function children(tx: Tx, ids: string[], targetProjectId: string, budget: Examined) {
  const steps = examined(
    await tx.testCaseStep.findMany({
      where: { testCaseId: { in: ids } },
      select: { id: true, testCaseId: true },
      take: rowLimit - budget.count + 1,
    }),
    budget,
  )
  if (steps.some(row => !ids.includes(row.testCaseId))) refuse('STEP_ENDPOINT')
  const stepIds = steps.map(row => row.id)
  const parameters = examined(
    await tx.testCaseStepParameter.findMany({
      where: { testCaseStepId: { in: stepIds } },
      select: { id: true, testCaseStepId: true, locatorId: true },
      take: rowLimit - budget.count + 1,
    }),
    budget,
  )
  if (
    parameters.some(
      row => !stepIds.includes(row.testCaseStepId) || (row.locatorId !== null && !isSharedResourceId(row.locatorId)),
    )
  )
    refuse('PARAMETER_ENDPOINT')
  const locatorIds = [...new Set(parameters.flatMap(row => (row.locatorId === null ? [] : [row.locatorId])))]
  if (locatorIds.length) {
    const locators = scoped(
      await tx.locator.findMany({
        where: { id: { in: locatorIds } },
        select: { id: true, targetProjectId: true },
        take: rowLimit - budget.count + 1,
      }),
      targetProjectId,
      budget,
    )
    if (locators.length !== locatorIds.length || locators.some(row => !locatorIds.includes(row.id)))
      refuse('LOCATOR_ENDPOINT')
  }
  const blocks = examined(
    await tx.testCaseFlowBlock.findMany({
      where: { testCaseId: { in: ids } },
      select: { id: true, testCaseId: true },
      take: rowLimit - budget.count + 1,
    }),
    budget,
  )
  if (blocks.some(row => !ids.includes(row.testCaseId))) refuse('FLOW_BLOCK_ENDPOINT')
  const blockIds = blocks.map(row => row.id)
  const nodes = examined(
    await tx.testCaseFlowBlockNode.findMany({
      where: { flowBlockId: { in: blockIds } },
      select: { id: true, flowBlockId: true },
      take: rowLimit - budget.count + 1,
    }),
    budget,
  )
  if (nodes.some(row => !blockIds.includes(row.flowBlockId))) refuse('FLOW_NODE_ENDPOINT')
  return { stepIds, parameterIds: parameters.map(row => row.id), blockIds }
}
async function removeChildren(tx: Tx, ids: string[], owned: Awaited<ReturnType<typeof children>>) {
  if (owned.parameterIds.length)
    await tx.testCaseStepParameter.deleteMany({
      where: { id: { in: owned.parameterIds }, testCaseStepId: { in: owned.stepIds } },
    })
  if (owned.stepIds.length)
    await tx.testCaseStep.deleteMany({ where: { id: { in: owned.stepIds }, testCaseId: { in: ids } } })
  if (owned.blockIds.length)
    await tx.testCaseFlowBlock.deleteMany({ where: { id: { in: owned.blockIds }, testCaseId: { in: ids } } })
}
async function deletionReferences(tx: Tx, ids: string[], targetProjectId: string, budget: Examined) {
  // No historical source proof exists for erasure or a dangling bare Case identity.
  const where = { testCaseId: { in: ids } },
    select = { id: true }
  if (
    (await tx.testRunTestCase.findFirst({ where, select })) ||
    (await tx.review.findFirst({ where, select })) ||
    (await tx.linkedJiraTicket.findFirst({ where, select })) ||
    (await tx.reportTestCase.findFirst({ where, select })) ||
    (await tx.qualityJourneyAutomationMaterialization.findFirst({ where, select })) ||
    (await tx.qualityJourneyAutomationTargetBinding.findFirst({ where, select }))
  )
    refuse('HISTORICAL_CASE_REFERENCE')
  // Metrics are an excluded derived projection; validate its exact cascade scope.
  const metrics = scoped(
    await tx.testCaseMetrics.findMany({
      where,
      select: { id: true, targetProjectId: true, testCaseId: true },
      take: rowLimit - budget.count + 1,
    }),
    targetProjectId,
    budget,
  )
  if (metrics.some(row => !ids.includes(row.testCaseId))) refuse('METRICS_ENDPOINT')
}
async function orphanIdentifiers(
  tx: Tx,
  tags: Awaited<ReturnType<typeof oldRelationships>>['tags'],
  ids: string[],
  targetProjectId: string,
  budget: Examined,
) {
  const candidates = tags.filter(tag => tag.type === TagType.IDENTIFIER && tag.name.startsWith('tc_'))
  if (candidates.length > sharedResourceBounds.keys) refuse('IDENTIFIER_TAG_BOUND')
  const orphanIds: string[] = []
  for (const candidate of candidates) {
    const tag = await tx.tag.findFirst({
      where: { id: candidate.id },
      select: {
        ...tagSelect,
        testCases: { select: { id: true, targetProjectId: true }, take: rowLimit - budget.count + 1 },
        testSuites: { select: { id: true, targetProjectId: true }, take: rowLimit - budget.count + 1 },
        testRuns: { select: { id: true, targetProjectId: true }, take: rowLimit - budget.count + 1 },
      },
    })
    if (
      !tag ||
      tag.id !== candidate.id ||
      tag.targetProjectId !== targetProjectId ||
      tag.type !== TagType.IDENTIFIER ||
      !tag.name.startsWith('tc_')
    )
      refuse('IDENTIFIER_TAG_SCOPE')
    examined([tag], budget)
    scoped(tag.testCases, targetProjectId, budget)
    scoped(tag.testSuites, targetProjectId, budget)
    scoped(tag.testRuns, targetProjectId, budget)
    if (!tag.testSuites.length && !tag.testRuns.length && tag.testCases.every(row => ids.includes(row.id)))
      orphanIds.push(tag.id)
  }
  return orphanIds
}

async function invalidateSuiteEditors(tx: Tx, targetProjectId: string, changedSuiteIds: string[]) {
  if (changedSuiteIds.length) {
    // Invalidate other open suite editors before changing the join rows.
    const suites = await tx.testSuite.findMany({
      where: { id: { in: changedSuiteIds }, targetProjectId, archivedAt: null },
      select: { id: true, updatedAt: true },
    })
    if (suites.length !== changedSuiteIds.length) relationships()
    const next = new Date(Math.max(Date.now(), ...suites.map(suite => suite.updatedAt.getTime() + 1)))
    const touched = await tx.testSuite.updateMany({
      where: { id: { in: changedSuiteIds }, targetProjectId, archivedAt: null },
      data: { updatedAt: next },
    })
    if (touched.count !== changedSuiteIds.length) relationships()
  }
}

async function createTestCaseFromSnapshotInTransaction(
  tx: Tx,
  input: TestCaseInput,
  targetProjectId: string,
  id: string,
  manual = false,
) {
  const definitions = await validateTestCaseRelationships(tx, input, targetProjectId, { count: 0 })
  const prepared = prepareTestCaseWrites(input, definitions),
    existing = keys([], input.testSuiteIds)
  if (existing.length + 1 > sharedResourceBounds.keys) refuse('RESOURCE_BOUND')
  const batch = { existing, newRoots: [{ kind: 'TEST_CASE' as const, resourceId: id }], deleted: [] }
  if (manual && existing.length)
    await prepareManualCaseMutation(tx, targetProjectId, {
      operation: 'create',
      caseId: id,
      suiteIds: input.testSuiteIds,
      steps: input.steps,
    })
  else await prepareSharedResourceMutationInTransaction(tx, targetProjectId, batch)
  if (manual) await invalidateSuiteEditors(tx, targetProjectId, input.testSuiteIds)
  return storePreparedCase(tx, input, targetProjectId, id, prepared)
}

async function storePreparedCase(
  tx: Tx,
  input: TestCaseInput,
  targetProjectId: string,
  id: string,
  prepared: ReturnType<typeof prepareTestCaseWrites>,
) {
  const name = generateUniqueTestCaseIdentifier()
  const identifier = await tx.tag.create({
    data: { name, type: TagType.IDENTIFIER, tagExpression: `@${name}`, targetProjectId },
  })
  return tx.testCase.create({
    data: {
      id,
      title: input.title,
      description: input.description ?? '',
      targetProjectId,
      TestSuite: { connect: input.testSuiteIds.map(resourceId => ({ id: resourceId })) },
      tags: { connect: [identifier.id, ...(input.tagIds ?? [])].map(tagId => ({ id: tagId })) },
      steps: { create: prepared.steps },
      flowBlocks: { create: prepared.flowBlocks },
    },
    include: { TestSuite: { select: { id: true } } },
  })
}

type FirstPublicationSelection = Readonly<{
  projectId: string
  draftId: string
  draftVersion: number
  suiteId: string
}>

function publicationRefusal(reason: string): never {
  throw new ServiceError('The exact first scenario publication could not be verified.', 'CONFLICT', 409, {
    protocol: 'FIRST_SCENARIO_PUBLICATION_V2',
    reason,
  })
}

function publicationHash(value: unknown) {
  return createHash('sha256').update(canonicalSharedResourceJson(value)).digest('hex')
}

function exactPublicationSelection(selection: FirstPublicationSelection) {
  const { projectId, draftId, draftVersion, suiteId } = selection
  if (
    ![projectId, draftId, suiteId].every(isSharedResourceId) ||
    !Number.isSafeInteger(draftVersion) ||
    draftVersion < 1
  )
    return publicationRefusal('PUBLICATION_SELECTION_INVALID')
  return { projectId, draftId, draftVersion, suiteId }
}

async function readFirstPublicationSelection(tx: Tx, selection: FirstPublicationSelection) {
  const { projectId, draftId, draftVersion, suiteId } = selection
  const draft = await tx.authoringScenarioDraft.findFirst({ where: { id: draftId, targetProjectId: projectId } })
  const suite = await tx.testSuite.findFirst({
    where: {
      id: suiteId,
      targetProjectId: projectId,
      archivedAt: null,
      module: { targetProjectId: projectId, archivedAt: null },
    },
    select: { name: true, updatedAt: true, module: { select: { id: true, name: true, updatedAt: true } } },
  })
  if (!draft || !suite || draft.version !== draftVersion || draft.suiteId !== suiteId)
    return publicationRefusal('PUBLICATION_SELECTION_STALE')
  const observedEpochs = await tx.qualityJourneySharedResourceCoverage.findMany({
    where: { targetProjectId: projectId, protocolVersion: 1 },
    orderBy: { kind: 'asc' },
    select: { kind: true, epoch: true },
    take: sharedResourceKinds.length + 1,
  })
  if (observedEpochs.length !== sharedResourceKinds.length)
    return publicationRefusal('PUBLICATION_DOMAIN_SCOPE_CHANGED')
  const epochs = observedEpochs.map(row => {
    const kind = sharedResourceKinds.find(value => value === row.kind)
    if (!kind) return publicationRefusal('PUBLICATION_DOMAIN_SCOPE_CHANGED')
    return { kind, epoch: row.epoch }
  })
  const reviewHash = publicationHash({
    protocol: 'FIRST_SCENARIO_PUBLICATION_REVIEW_V2',
    selection,
    contentJson: draft.contentJson,
    suite: {
      ...suite,
      updatedAt: suite.updatedAt.toISOString(),
      module: { ...suite.module, updatedAt: suite.module.updatedAt.toISOString() },
    },
    epochs,
  })
  return { draft, reviewHash, epochs }
}

/** Internal review of one saved draft. A review hash carries no publication or run authority. */
export async function reviewFirstScenarioDraftV2(input: FirstPublicationSelection) {
  const selection = exactPublicationSelection(input)
  const current = await prisma.$transaction(tx => readFirstPublicationSelection(tx, selection))
  return { ...selection, reviewHash: current.reviewHash }
}

/** Internal signed-install writer for the narrow, Journey-free first publication. No public action calls this service. */
export async function publishFirstScenarioDraftV2(
  input: FirstPublicationSelection & Readonly<{ requestId: string; reviewHash: string }>,
) {
  const selection = exactPublicationSelection(input)
  const { projectId: targetProjectId, draftId, draftVersion, suiteId } = selection
  const { requestId, reviewHash } = input
  if (!isSharedResourceId(requestId) || !isSharedResourceDigest(reviewHash))
    return publicationRefusal('PUBLICATION_REQUEST_INVALID')

  return withFirstPublicationV2Custody(custody =>
    prisma.$transaction(
      async tx => {
        const { releaseManifestDigest, artifactCustodyDigest } = custody
        const identity = {
          targetProjectId,
          draftId,
          draftVersion,
          suiteId,
          requestId,
          requestHash: publicationHash({
            selection,
            requestId,
            reviewHash,
            releaseManifestDigest,
            artifactCustodyDigest,
          }),
        }
        // Acquire SQLite's write position before reading. No row is updated, including on receipt replay.
        await tx.$executeRaw`UPDATE "TargetProject" SET "id"="id" WHERE "id"=${targetProjectId} AND 0`
        const receipt = await inspectStoredFirstPublicationV2(tx, identity, releaseManifestDigest)
        if (receipt.status === 'recorded_unqualified') {
          custody.assertCurrent()
          return { outcome: 'PUBLISHED' as const, testCaseId: receipt.testCaseId, receiptId: receipt.receiptId }
        }
        if (receipt.status !== 'missing') return publicationRefusal('PUBLICATION_RECEIPT_CONFLICT')
        const current = await readFirstPublicationSelection(tx, selection)
        if (current.reviewHash !== reviewHash) return publicationRefusal('PUBLICATION_REVIEW_STALE')

        await contendSharedResourceDomainsForJourneyCreation(tx, targetProjectId)
        const census = await inspectCleanFirstPublicationInTransaction(tx, selection)
        if (
          !census.censusDigest ||
          !census.profile?.profileDigest ||
          !census.descriptor ||
          !census.draftContentDigest ||
          !census.epochs ||
          !census.retainedGuards
        )
          return publicationRefusal(`CLEAN_PUBLICATION_CENSUS_REFUSED:${census.issues.join(',')}`)
        const suiteGuard = census.retainedGuards.find(
          guard => guard.kind === 'TEST_SUITE' && guard.resourceId === suiteId,
        )
        const moduleGuard = census.retainedGuards.find(guard => guard.kind === 'MODULE')
        if (!suiteGuard?.coverageDigest || !moduleGuard?.coverageDigest)
          return publicationRefusal('PUBLICATION_GUARD_MISSING')

        const content = scenarioDraftContentSchema.parse(JSON.parse(current.draft.contentJson))
        const caseInput = snapshot({ ...content, testSuiteIds: [suiteId] }, targetProjectId)
        const definitions = await validateTestCaseRelationships(tx, caseInput, targetProjectId, { count: 0 })
        const prepared = prepareTestCaseWrites(caseInput, definitions)
        const proof = encodeCleanPublicationBindingV2({
          ...selection,
          releaseManifestDigest,
          draftContentDigest: census.draftContentDigest,
          schemaDigest: storageV2.sqliteSchemaSha256,
          profileDigest: census.profile.profileDigest,
          censusDigest: publicationHash({ census: census.censusDigest, artifactCustodyDigest }),
          descriptorDigest: census.descriptor.dependencyDigest,
          before: current.epochs,
          after: census.epochs,
          guards: census.retainedGuards,
        })
        await tx.$executeRaw`INSERT INTO "FirstPublicationProofV2"
      (digest, kind, targetProjectId, draftId, draftVersion, suiteId, moduleId,
        releaseManifestDigest, suiteGuardDigest, moduleGuardDigest, bindingJson, guardSetJson)
      VALUES (${proof.digest}, 'JOURNEY_FREE_V2', ${targetProjectId}, ${draftId}, ${draftVersion}, ${suiteId},
        ${moduleGuard.resourceId}, ${releaseManifestDigest}, ${suiteGuard.coverageDigest}, ${moduleGuard.coverageDigest},
        ${proof.body}, ${canonicalSharedResourceJson(census.retainedGuards)})`

        // The V2 census verified the whole Use/Claim universe while this transaction holds the write position.
        // Change only the original suite guard's epoch. Keep its digest and all V1 coverage semantics.
        const advanced = await tx.qualityJourneySharedResourceGuard.updateMany({
          where: {
            targetProjectId,
            kind: 'TEST_SUITE',
            resourceId: suiteId,
            epoch: suiteGuard.epoch,
            coverageDigest: suiteGuard.coverageDigest,
            coverageState: 'COMPLETE_V1',
            resourceState: 'LIVE',
            deletedAt: null,
          },
          data: { epoch: { increment: 1 } },
        })
        if (advanced.count !== 1) return publicationRefusal('PUBLICATION_SUITE_GUARD_CHANGED')
        const caseId = randomUUID()
        await prepareSharedResourceMutationInTransaction(tx, targetProjectId, {
          existing: [],
          newRoots: [{ kind: 'TEST_CASE', resourceId: caseId }],
          deleted: [],
        })
        const created = await storePreparedCase(tx, caseInput, targetProjectId, caseId, prepared)
        const receiptId = randomUUID()
        await tx.$executeRaw`INSERT INTO "ScenarioDraftPublicationReceiptV2"
      (id, proofDigest, targetProjectId, requestId, requestHash, draftId, draftVersion, suiteId, testCaseId)
      VALUES (${receiptId}, ${proof.digest}, ${targetProjectId}, ${requestId}, ${identity.requestHash},
        ${draftId}, ${draftVersion}, ${suiteId}, ${created.id})`
        custody.assertCurrent()
        return { outcome: 'PUBLISHED' as const, testCaseId: created.id, receiptId }
      },
      { timeout: 20_000 },
    ),
  )
}

/** Use the canonical guarded case writer inside a caller-owned transaction. */
export async function createTestCaseFromInputInTransaction(tx: Tx, value: TestCaseInput, targetProjectId: string) {
  return createTestCaseFromSnapshotInTransaction(tx, snapshot(value, targetProjectId), targetProjectId, randomUUID())
}

/** Keep the manual writer's validated input snapshot and generated identity before its first database await. */
export async function createTestCaseFromInput(value: TestCaseInput, targetProjectId: string) {
  const input = snapshot(value, targetProjectId),
    id = randomUUID()
  return prisma.$transaction(tx => createTestCaseFromSnapshotInTransaction(tx, input, targetProjectId, id, true))
}

/** Save an authored scenario shell. Legacy editors and run preflight still require real steps. */
export async function createTestCaseDraft(
  value: {
    title: string
    description: string
    moduleId?: string
    suite: { kind: 'existing'; id: string } | { kind: 'new'; name: string }
  },
  targetProjectId: string,
) {
  const input = structuredClone(value)
  const id = randomUUID()
  return prisma.$transaction(async tx => {
    let suiteId: string
    if (input.suite.kind === 'existing') {
      const suite = await tx.testSuite.findFirst({
        where: {
          id: input.suite.id,
          targetProjectId,
          archivedAt: null,
          moduleId: input.moduleId,
          module: { targetProjectId, archivedAt: null },
        },
        select: { id: true },
      })
      if (!suite) throw new ServiceError('Select an active suite in this scope.', 'VALIDATION', 400)
      suiteId = suite.id
    } else {
      if (!input.moduleId) throw new ServiceError('Select a module for the new suite.', 'VALIDATION', 400)
      const suite = await createTestSuiteInTransaction(
        tx,
        { name: input.suite.name, moduleId: input.moduleId },
        targetProjectId,
      )
      suiteId = suite.id
    }
    const snapshotInput = snapshot(
      {
        title: input.title,
        description: input.description,
        testSuiteIds: [suiteId],
        steps: [],
        flowBlocks: [],
      },
      targetProjectId,
    )
    return createTestCaseFromSnapshotInTransaction(tx, snapshotInput, targetProjectId, id)
  })
}

/** Create one self-contained linear case from a same-project template in the caller's saved-chat transaction. */
export async function createTestCaseFromExactTemplateInTransaction(
  tx: Tx,
  input: { targetProjectId: string; templateName: string; title: string },
): Promise<{ id: string; title: string; templateName: string }> {
  const { targetProjectId, templateName, title } = input
  if (
    !isSharedResourceId(targetProjectId) ||
    typeof templateName !== 'string' ||
    !templateName ||
    templateName.length > 160 ||
    Buffer.byteLength(templateName, 'utf8') > 640 ||
    typeof title !== 'string' ||
    title.length < 3 ||
    title.length > 512 ||
    Buffer.byteLength(title, 'utf8') > 2_048
  )
    relationships()
  const templates = await tx.templateTestCase.findMany({
    where: { targetProjectId, name: templateName, archivedAt: null },
    include: {
      steps: { include: { parameters: { orderBy: { order: 'asc' }, take: 33 } }, orderBy: { order: 'asc' }, take: 33 },
      flowBlocks: { include: { nodes: { take: 1 } }, take: 1 },
    },
    take: 2,
  })
  if (
    templates.length !== 1 ||
    templates[0].targetProjectId !== targetProjectId ||
    templates[0].name !== templateName ||
    templates[0].archivedAt !== null
  )
    throw new ServiceError('The named template must identify one active template in this project.', 'CONFLICT', 409)
  const template = templates[0]
  if (
    template.flowBlocks.length ||
    template.steps.length < 1 ||
    template.steps.length > 32 ||
    new Set(template.steps.map(step => step.order)).size !== template.steps.length ||
    template.steps.some(
      step =>
        !Number.isSafeInteger(step.order) ||
        step.order < 0 ||
        step.parameters.length > 32 ||
        new Set(step.parameters.map(parameter => parameter.order)).size !== step.parameters.length ||
        step.parameters.some(
          parameter =>
            !Number.isSafeInteger(parameter.order) ||
            parameter.order < 0 ||
            parameter.type === 'LOCATOR' ||
            parameter.locatorId !== null ||
            parameter.defaultLocatorId !== null,
        ),
    ) ||
    new Set(template.steps.map((step, index) => step.flowNodeId ?? `node-${index}`)).size !== template.steps.length
  )
    throw new ServiceError('This template needs choices in the case editor before it can be created.', 'CONFLICT', 409)
  let saved: TestCaseInput
  try {
    const converted = templateTestCaseToTestCaseConverter(template)
    if (
      Object.keys(converted.nodesOrder).length !== template.steps.length ||
      !validateConvertedTestCaseData(converted).isValid
    )
      throw new Error('Incomplete template conversion')
    const parsed = testCaseSchema.safeParse({
      title,
      description: converted.description,
      testSuiteIds: [],
      tagIds: [],
      flowBlocks: [],
      steps: Object.values(converted.nodesOrder).sort((a, b) => a.order - b.order),
    })
    if (!parsed.success) throw new Error('Invalid case input')
    saved = snapshot(parsed.data, targetProjectId)
  } catch {
    throw new ServiceError(
      'This template has invalid or unresolved steps. Open it in the case editor.',
      'CONFLICT',
      409,
    )
  }
  const created = await createTestCaseFromSnapshotInTransaction(tx, saved, targetProjectId, randomUUID())
  return { id: created.id, title: created.title, templateName }
}

export async function updateTestCaseFromInput(
  value: TestCaseInput,
  id: string,
  targetProjectId: string,
  expectedUpdatedAt?: string,
  expectedSuiteIds?: string[],
) {
  const expected = expectedSuiteIds === undefined ? undefined : inputIds(expectedSuiteIds)
  const input = snapshot(value, targetProjectId)
  if (!isSharedResourceId(id)) missing()
  return prisma.$transaction(async tx => {
    const current = await tx.testCase.findFirst({ where: { id }, select: caseSelect })
    if (!current || current.id !== id || current.targetProjectId !== targetProjectId || current.archivedAt !== null)
      missing()
    const editVersion = authoringEditVersion(current.updatedAt, expectedUpdatedAt)
    const budget = { count: 0 }
    examined([current], budget)
    const definitions = await validateTestCaseRelationships(tx, input, targetProjectId, budget)
    const prepared = prepareTestCaseWrites(input, definitions)
    const old = await oldRelationships(tx, [id], targetProjectId, budget)
    const owned = await children(tx, [id], targetProjectId, budget)
    const tagIds = [
      ...new Set([
        ...old.tags.filter(tag => tag.type === TagType.IDENTIFIER && tag.archivedAt === null).map(tag => tag.id),
        ...(input.tagIds ?? []),
      ]),
    ]
    // Only the versioned editor supplies its original membership. A suite-side
    // change can leave the case timestamp untouched, so compare both snapshots.
    const changedSuiteIds: string[] = []
    if (expected !== undefined) {
      const currentIds = new Set(old.suites.map(suite => suite.id))
      if (
        !editVersion ||
        old.suites.some(suite => suite.archivedAt !== null) ||
        currentIds.size !== expected.length ||
        expected.some(suiteId => !currentIds.has(suiteId))
      )
        throw new ServiceError('Suite membership changed. Reload the case before saving.', 'CONFLICT', 409)
      const selected = new Set(input.testSuiteIds)
      for (const suiteId of currentIds) if (!selected.has(suiteId)) changedSuiteIds.push(suiteId)
      for (const suiteId of selected) if (!currentIds.has(suiteId)) changedSuiteIds.push(suiteId)
    }
    await prepareManualCaseMutation(tx, targetProjectId, {
      operation: 'edit',
      caseId: id,
      expectedUpdatedAt,
      ...(changedSuiteIds.length ? { changedSuiteIds } : {}),
      steps: input.steps,
    })
    await invalidateSuiteEditors(tx, targetProjectId, changedSuiteIds)
    await removeChildren(tx, [id], owned)
    try {
      return await tx.testCase.update({
        where: { id, ...(editVersion ? { targetProjectId, archivedAt: null, updatedAt: editVersion.expected } : {}) },
        data: {
          title: input.title,
          description: input.description ?? '',
          ...(changedSuiteIds.length ? { TestSuite: { set: input.testSuiteIds.map(id => ({ id })) } } : {}),
          tags: { set: tagIds.map(tagId => ({ id: tagId })) },
          steps: { create: prepared.steps },
          flowBlocks: { create: prepared.flowBlocks },
          ...(editVersion ? { updatedAt: editVersion.next } : {}),
        },
        include: { steps: true },
      })
    } catch (error) {
      throwIfStaleAuthoringUpdate(error)
    }
  })
}

/** Resolve exact live titles for a destructive review. The caller owns this read transaction. */
export async function resolveReviewedTestCaseDeletionInTransaction(
  tx: Tx,
  input: { targetProjectId: string; exactTitles: string[] },
): Promise<ReviewedTestCaseDeletionRecord[]> {
  const { targetProjectId, exactTitles } = input
  if (
    !isSharedResourceId(targetProjectId) ||
    !Array.isArray(exactTitles) ||
    exactTitles.length === 0 ||
    exactTitles.length > reviewedCaseDeletionLimit ||
    exactTitles.some(
      title =>
        typeof title !== 'string' ||
        title.length === 0 ||
        title.length > 512 ||
        Buffer.byteLength(title, 'utf8') > 2_048,
    ) ||
    new Set(exactTitles).size !== exactTitles.length
  )
    refuse('REVIEWED_TITLES')
  const titles = [...exactTitles]
  const rows = await tx.testCase.findMany({
    where: { targetProjectId, archivedAt: null, title: { in: titles } },
    select: reviewedCaseSelect,
    take: reviewedCaseDeletionLimit + 1,
  })
  const budget = { count: 0 }
  scoped(rows, targetProjectId, budget)
  if (
    rows.length !== titles.length ||
    new Set(rows.map(row => row.title)).size !== titles.length ||
    rows.some(row => !titles.includes(row.title) || row.archivedAt !== null || row.collaborationManaged)
  )
    throw new ServiceError(
      'Each name must match one active test case in this project that can be deleted.',
      'CONFLICT',
      409,
      {
        reason: 'REVIEWED_CASE_CHANGED',
      },
    )
  const guards = await tx.qualityJourneySharedResourceGuard.findMany({
    where: { targetProjectId, kind: 'TEST_CASE', resourceId: { in: rows.map(row => row.id) } },
    select: {
      targetProjectId: true,
      kind: true,
      resourceId: true,
      epoch: true,
      coverageState: true,
      coverageDigest: true,
      resourceState: true,
      deletedAt: true,
      createdAt: true,
    },
    take: reviewedCaseDeletionLimit + 1,
  })
  const ids = new Set(rows.map(row => row.id))
  if (
    guards.length !== rows.length ||
    new Set(guards.map(guard => guard.resourceId)).size !== rows.length ||
    guards.some(
      guard =>
        guard.targetProjectId !== targetProjectId ||
        guard.kind !== 'TEST_CASE' ||
        !ids.has(guard.resourceId) ||
        !Number.isSafeInteger(guard.epoch) ||
        guard.epoch < 0 ||
        guard.epoch >= sharedResourceBounds.epoch ||
        guard.coverageState !== 'COMPLETE_V1' ||
        !isSharedResourceDigest(guard.coverageDigest) ||
        guard.resourceState !== 'LIVE' ||
        guard.deletedAt !== null ||
        !(guard.createdAt instanceof Date) ||
        !Number.isFinite(guard.createdAt.getTime()),
    )
  )
    refuse('REVIEWED_CASE_GUARD')
  const guardById = new Map(guards.map(guard => [guard.resourceId, guard]))
  return rows
    .map(row => {
      const guard = guardById.get(row.id)
      if (!guard) refuse('REVIEWED_CASE_GUARD')
      return { id: row.id, title: row.title, updatedAt: row.updatedAt.toISOString(), guardEpoch: guard.epoch }
    })
    .sort((a, b) => compare(a.id, b.id))
}

/** Consume only the complete live selection that was shown for review, inside the caller's transaction. */
export async function deleteReviewedTestCasesInTransaction(
  tx: Tx,
  input: { targetProjectId: string; reviewedCases: ReviewedTestCaseDeletionRecord[] },
  origin: 'standard' | 'human-chat-review' = 'standard',
): Promise<void> {
  const { targetProjectId, reviewedCases } = input
  if (
    !isSharedResourceId(targetProjectId) ||
    !Array.isArray(reviewedCases) ||
    reviewedCases.length === 0 ||
    reviewedCases.length > reviewedCaseDeletionLimit ||
    reviewedCases.some(
      row =>
        !row ||
        !isSharedResourceId(row.id) ||
        typeof row.title !== 'string' ||
        row.title.length === 0 ||
        row.title.length > 512 ||
        Buffer.byteLength(row.title, 'utf8') > 2_048 ||
        typeof row.updatedAt !== 'string' ||
        !Number.isFinite(Date.parse(row.updatedAt)) ||
        new Date(row.updatedAt).toISOString() !== row.updatedAt ||
        !Number.isSafeInteger(row.guardEpoch) ||
        row.guardEpoch < 0 ||
        row.guardEpoch >= sharedResourceBounds.epoch,
    ) ||
    new Set(reviewedCases.map(row => row.id)).size !== reviewedCases.length ||
    new Set(reviewedCases.map(row => row.title)).size !== reviewedCases.length
  )
    refuse('REVIEWED_CASES')
  const reviewed = reviewedCases
    .map(row => ({ id: row.id, title: row.title, updatedAt: row.updatedAt, guardEpoch: row.guardEpoch }))
    .sort((a, b) => compare(a.id, b.id))
  const current = await resolveReviewedTestCaseDeletionInTransaction(tx, {
    targetProjectId,
    exactTitles: reviewed.map(row => row.title),
  })
  if (
    current.length !== reviewed.length ||
    current.some(
      (row, index) =>
        row.id !== reviewed[index].id ||
        row.title !== reviewed[index].title ||
        row.updatedAt !== reviewed[index].updatedAt ||
        row.guardEpoch !== reviewed[index].guardEpoch,
    )
  )
    throw new ServiceError('The reviewed test cases changed. Review the selection again.', 'CONFLICT', 409, {
      reason: 'REVIEWED_CASE_CHANGED',
    })
  await deleteTestCasesInTransaction(
    tx,
    reviewed.map(row => row.id),
    targetProjectId,
    origin === 'human-chat-review',
  )
}

async function deleteTestCasesInTransaction(
  tx: Tx,
  requested: string[],
  targetProjectId: string,
  manual = false,
): Promise<void> {
  const budget = { count: 0 }
  const cases = scoped(
    await tx.testCase.findMany({ where: { id: { in: requested } }, select: caseSelect, take: rowLimit + 1 }),
    targetProjectId,
    budget,
  )
  if (cases.length !== requested.length || cases.some(row => !requested.includes(row.id))) refuse('CASE_SCOPE')
  if (cases.some(row => row.collaborationManaged))
    throw new ServiceError('Collaboration-managed test cases must be archived, not deleted.', 'CONFLICT', 409)
  const activeIds = cases
    .filter(row => row.archivedAt === null)
    .map(row => row.id)
    .sort(compare)
  if (!activeIds.length) return
  await deletionReferences(tx, activeIds, targetProjectId, budget)
  const cleanDecisions = await planDecisionCleanup(tx, targetProjectId, activeIds)
  const old = await oldRelationships(tx, activeIds, targetProjectId, budget)
  const owned = await children(tx, activeIds, targetProjectId, budget)
  const orphanIds = await orphanIdentifiers(tx, old.tags, activeIds, targetProjectId, budget)
  const deleted = keys(activeIds, [])
  const batch = {
    existing: keys(
      activeIds,
      old.suites.map(row => row.id),
    ),
    newRoots: [],
    deleted,
  }
  let finish: (() => Promise<void>) | undefined
  if (manual) finish = await prepareManualResourceDeletion(tx, targetProjectId, batch, 'TEST_CASE', activeIds)
  else await prepareSharedResourceMutationInTransaction(tx, targetProjectId, batch)
  await cleanDecisions()
  await removeChildren(tx, activeIds, owned)
  const result = await tx.testCase.deleteMany({
    where: { id: { in: activeIds }, targetProjectId, archivedAt: null, collaborationManaged: false },
  })
  if (result.count !== activeIds.length) refuse('DELETE_COUNT')
  if (orphanIds.length) {
    const cleanup = await tx.tag.deleteMany({
      where: {
        id: { in: orphanIds },
        targetProjectId,
        type: TagType.IDENTIFIER,
        name: { startsWith: 'tc_' },
        testCases: { none: {} },
        testSuites: { none: {} },
        testRuns: { none: {} },
      },
    })
    if (cleanup.count !== orphanIds.length) refuse('IDENTIFIER_DELETE_COUNT')
  }
  if (finish) await finish()
}

export async function deleteTestCasesByIds(ids: string[], targetProjectId: string, manual = false): Promise<void> {
  if (
    !isSharedResourceId(targetProjectId) ||
    !Array.isArray(ids) ||
    ids.length > sharedResourceBounds.keys ||
    ids.some(id => !isSharedResourceId(id))
  )
    refuse('REQUESTED_IDS')
  const requested = [...new Set(ids)].sort(compare)
  if (!requested.length) return
  await prisma.$transaction(tx => deleteTestCasesInTransaction(tx, requested, targetProjectId, manual))
}

function savedScenarios(targetProjectId: string) {
  return { targetProjectId, archivedAt: null }
}

export async function countSavedScenarios(targetProjectId: string) {
  return prisma.testCase.count({ where: savedScenarios(targetProjectId) })
}

export async function listTestCases(targetProjectId: string): Promise<TestCasePickerRow[]> {
  return prisma.testCase.findMany({
    where: savedScenarios(targetProjectId),
    include: {
      steps: { select: { id: true } },
      tags: { where: { archivedAt: null }, select: { id: true, name: true } },
    },
  })
}

export async function getTestCaseByIdOrThrow(id: string, targetProjectId: string) {
  const testCase = await prisma.testCase.findFirst({
    where: { id, targetProjectId, archivedAt: null },
    include: {
      steps: {
        include: {
          parameters: true,
        },
      },
      flowBlocks: {
        include: {
          nodes: true,
        },
      },
      TestSuite: {
        select: {
          id: true,
        },
      },
      tags: {
        select: {
          id: true,
        },
        where: {
          type: TagType.FILTER,
          archivedAt: null,
        },
      },
    },
  })

  if (!testCase) {
    throw new ServiceError('Test case not found', 'NOT_FOUND', 404)
  }

  return {
    ...testCase,
    testSuiteIds: testCase.TestSuite.map(suite => suite.id),
    tagIds: testCase.tags.map(tag => tag.id),
  }
}
