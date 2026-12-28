import { verifyMemoryStart } from '@/services/project-memory/planning'
import { currentRegressionScope } from '@/services/reconciliation/journey-regressions'
import type { AnalysisBrowserGrant } from '@/lib/quality-journey/analysis-browser'
import { bindJourneyTemplate } from './journey-template-service'
import { trustedHumanCoordinatorSession } from './quality-journey-coordinator-session'
import { createHash } from 'node:crypto'
import { Prisma, type PrismaClient, type QualityJourneyManagedWorkerProvider } from '@prisma/client'
import prisma from '@/config/db-config'
import {
  hashQualityJourneyDraft,
  hashQualityJourneyDraftReuseSeeds,
  hashQualityJourneyRequirement,
  parseQualityJourneyRequirement,
  parseQualityJourneyDraftRequirement,
  type QualityJourneyDraftRequirement,
} from '@/lib/quality-journey'
import { canonicalContractJson } from '@/lib/catalog-contracts'
import { ServiceError } from '@/services/shared/errors'
import {
  parseManagedWorkerPreferences,
  type ManagedWorkerPreferences,
} from '@/lib/quality-journey/managed-worker-preferences'
import type { JourneyAutonomy } from '@/lib/quality-journey/autonomy'
import {
  bindQualityJourneyAdvisoryReuseInputsInTransaction,
  createQualityJourneyInTransaction,
  submitDurableQualityJourneyCommandInTransaction,
} from './quality-journey-service'

type Db = PrismaClient | Prisma.TransactionClient
type DraftRow = Awaited<ReturnType<Prisma.TransactionClient['qualityJourneyDraft']['findFirst']>>
const json = (value: unknown) => canonicalContractJson(value)
const hash = (value: unknown) => `sha256:${createHash('sha256').update(json(value)).digest('hex')}`

export function guidedCopyRequestHash(input: { journeyId: string; provider: QualityJourneyManagedWorkerProvider }) {
  return hash({ kind: 'GUIDED_COPY', sourceJourneyId: input.journeyId, provider: input.provider })
}

function workerPreferences(
  provider: QualityJourneyManagedWorkerProvider,
  input: { managedWorkerModel?: unknown; managedWorkerEffort?: unknown },
) {
  try {
    return parseManagedWorkerPreferences(provider, input)
  } catch {
    throw new ServiceError('The selected model or effort is unavailable for this provider.', 'VALIDATION')
  }
}

function projection(row: NonNullable<DraftRow>) {
  const preferences = workerPreferences(row.managedWorkerProvider, row)
  return {
    id: row.id,
    targetProjectId: row.targetProjectId,
    status: row.status,
    managedWorkerProvider: row.managedWorkerProvider,
    ...preferences,
    requirement: parseQualityJourneyDraftRequirement(JSON.parse(row.requirementJson)),
    currentStep: row.currentStep,
    predecessorJourneyId: row.predecessorJourneyId ?? undefined,
    version: row.version,
    draftHash: row.draftHash,
    confirmedJourneyId: row.confirmedJourneyId ?? undefined,
    updatedAt: row.updatedAt,
  }
}

async function scopedDraft(input: { draftId: string; targetProjectId: string }, db: Db) {
  const row = await db.qualityJourneyDraft.findFirst({
    where: { id: input.draftId, targetProjectId: input.targetProjectId },
  })
  if (!row) throw new ServiceError('This draft was not found in the active workspace.', 'NOT_FOUND')
  return row
}

function draftValues(
  input: {
    requirement: QualityJourneyDraftRequirement
    currentStep: number
    predecessorJourneyId?: string
    version: number
    advisorySeedDigest?: string
    managedWorkerProvider: QualityJourneyManagedWorkerProvider
  } & ManagedWorkerPreferences,
) {
  const requirement = parseQualityJourneyDraftRequirement(input.requirement)
  return {
    requirement,
    currentStep: input.currentStep,
    predecessorJourneyId: input.predecessorJourneyId,
    draftHash: hashQualityJourneyDraft({
      requirement,
      predecessorJourneyId: input.predecessorJourneyId,
      version: input.version,
      advisorySeedDigest: input.advisorySeedDigest,
      managedWorkerProvider: input.managedWorkerProvider,
      managedWorkerModel: input.managedWorkerModel,
      managedWorkerEffort: input.managedWorkerEffort,
    }),
  }
}

async function advisorySeedDigest(draftId: string, db: Db) {
  const seeds = await db.qualityJourneyReuseSeed.findMany({
    where: { draftId },
    select: {
      kind: true,
      assetPortableId: true,
      sourceVersion: true,
      sourcePayloadHash: true,
      sourceRevision: true,
      contentHash: true,
    },
  })
  return seeds.length ? hashQualityJourneyDraftReuseSeeds(seeds) : undefined
}

export async function createQualityJourneyDraft(
  input: {
    targetProjectId: string
    idempotencyKey: string
    requirement?: unknown
    currentStep?: number
    predecessorJourneyId?: string
    managedWorkerProvider?: QualityJourneyManagedWorkerProvider
    guidedCopySourceJourneyId?: string
  } & ManagedWorkerPreferences,
  client: Db = prisma,
) {
  const requirement = parseQualityJourneyDraftRequirement(input.requirement ?? {})
  const currentStep = input.currentStep ?? 0
  if (!Number.isInteger(currentStep) || currentStep < 0 || currentStep > 3)
    throw new ServiceError('Draft step must be between 0 and 3.', 'VALIDATION')
  const managedWorkerProvider = input.managedWorkerProvider ?? 'CODEX'
  const preferences = workerPreferences(managedWorkerProvider, input)
  const requestHash = input.guidedCopySourceJourneyId
    ? guidedCopyRequestHash({ journeyId: input.guidedCopySourceJourneyId, provider: managedWorkerProvider })
    : hash({
        requirement,
        currentStep,
        predecessorJourneyId: input.predecessorJourneyId ?? null,
        ...(managedWorkerProvider !== 'CODEX' ? { managedWorkerProvider } : {}),
        ...(preferences.managedWorkerModel ? { managedWorkerModel: preferences.managedWorkerModel } : {}),
        ...(preferences.managedWorkerEffort ? { managedWorkerEffort: preferences.managedWorkerEffort } : {}),
      })
  const existing = await client.qualityJourneyDraft.findUnique({
    where: {
      targetProjectId_createIdempotencyKey: {
        targetProjectId: input.targetProjectId,
        createIdempotencyKey: input.idempotencyKey,
      },
    },
  })
  if (existing) {
    if (existing.createRequestHash !== requestHash)
      throw new ServiceError('Draft creation key was reused with different input.', 'CONFLICT')
    return { replayed: true, draft: projection(existing) }
  }
  const values = draftValues({
    requirement,
    currentStep,
    predecessorJourneyId: input.predecessorJourneyId,
    managedWorkerProvider,
    ...preferences,
    version: 1,
  })
  const data = {
    targetProjectId: input.targetProjectId,
    createIdempotencyKey: input.idempotencyKey,
    createRequestHash: requestHash,
    managedWorkerProvider,
    ...preferences,
    requirementJson: json(values.requirement),
    currentStep: values.currentStep,
    predecessorJourneyId: values.predecessorJourneyId,
    version: 1,
    draftHash: values.draftHash,
  }
  let row
  try {
    row = await client.qualityJourneyDraft.create({ data })
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error
    const raced = await client.qualityJourneyDraft.findUnique({
      where: {
        targetProjectId_createIdempotencyKey: {
          targetProjectId: input.targetProjectId,
          createIdempotencyKey: input.idempotencyKey,
        },
      },
    })
    if (!raced || raced.createRequestHash !== requestHash)
      throw new ServiceError('Draft creation key was reused with different input.', 'CONFLICT')
    return { replayed: true, draft: projection(raced) }
  }
  return { replayed: false, draft: projection(row) }
}

/** Copying a brief is intentionally not a follow-up: only an explicit linked
 * follow-up action may set predecessorJourneyId. */
export async function copyQualityJourneyBriefToDraft(
  input: {
    journeyId: string
    targetProjectId: string
    idempotencyKey: string
    guidedCopyProvider?: QualityJourneyManagedWorkerProvider
  },
  client: Db = prisma,
) {
  const journey = await client.qualityJourney.findFirst({
    where: { id: input.journeyId, targetProjectId: input.targetProjectId },
    select: {
      activeRevisionIdsJson: true,
      managedWorkerProvider: true,
      managedWorkerModel: true,
      managedWorkerEffort: true,
    },
  })
  if (!journey) throw new ServiceError('This Quality Journey was not found in the active workspace.', 'NOT_FOUND')
  const active = JSON.parse(journey.activeRevisionIdsJson) as { journey?: string }
  const revision = active.journey
    ? await client.qualityJourneyRevision.findFirst({
        where: { id: active.journey, journey: { targetProjectId: input.targetProjectId } },
      })
    : null
  if (!revision) throw new ServiceError('The immutable Journey brief is unavailable.', 'CONFLICT')
  const preferences = workerPreferences(journey.managedWorkerProvider, journey)
  return createQualityJourneyDraft(
    {
      targetProjectId: input.targetProjectId,
      idempotencyKey: input.idempotencyKey,
      requirement: JSON.parse(revision.contentJson),
      managedWorkerProvider: input.guidedCopyProvider ?? journey.managedWorkerProvider,
      managedWorkerModel: input.guidedCopyProvider ? undefined : preferences.managedWorkerModel,
      managedWorkerEffort: input.guidedCopyProvider === 'CURSOR' ? undefined : preferences.managedWorkerEffort,
      ...(input.guidedCopyProvider ? { guidedCopySourceJourneyId: input.journeyId } : {}),
      currentStep: 0,
    },
    client,
  )
}

export async function getQualityJourneyDraft(input: { draftId: string; targetProjectId: string }, client: Db = prisma) {
  return projection(await scopedDraft(input, client))
}

export async function listQualityJourneyDrafts(
  input: { targetProjectId: string; status?: 'ACTIVE' | 'ARCHIVED' | 'CONFIRMED' },
  client: Db = prisma,
) {
  const rows = await client.qualityJourneyDraft.findMany({
    where: { targetProjectId: input.targetProjectId, ...(input.status ? { status: input.status } : {}) },
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
  })
  return rows.map(projection)
}

export async function saveQualityJourneyDraft(
  input: {
    draftId: string
    targetProjectId: string
    expectedVersion: number
    requirement: unknown
    currentStep: number
    predecessorJourneyId?: string
    managedWorkerProvider?: QualityJourneyManagedWorkerProvider
    recoverCommittedSave?: boolean
  } & ManagedWorkerPreferences,
  client: Db = prisma,
) {
  const requirement = parseQualityJourneyDraftRequirement(input.requirement)
  if (!Number.isInteger(input.currentStep) || input.currentStep < 0 || input.currentStep > 3)
    throw new ServiceError('Draft step must be between 0 and 3.', 'VALIDATION')
  const nextVersion = input.expectedVersion + 1
  const current = await scopedDraft(input, client)
  const managedWorkerProvider = input.managedWorkerProvider ?? current.managedWorkerProvider
  const preferences = workerPreferences(managedWorkerProvider, {
    managedWorkerModel: input.managedWorkerModel === undefined ? current.managedWorkerModel : input.managedWorkerModel,
    managedWorkerEffort:
      input.managedWorkerEffort === undefined ? current.managedWorkerEffort : input.managedWorkerEffort,
  })
  const values = draftValues({
    requirement,
    currentStep: input.currentStep,
    predecessorJourneyId: input.predecessorJourneyId,
    version: nextVersion,
    advisorySeedDigest: await advisorySeedDigest(input.draftId, client),
    managedWorkerProvider,
    ...preferences,
  })
  const changed = await client.qualityJourneyDraft.updateMany({
    where: {
      id: input.draftId,
      targetProjectId: input.targetProjectId,
      status: 'ACTIVE',
      version: input.expectedVersion,
    },
    data: {
      requirementJson: json(values.requirement),
      managedWorkerProvider,
      managedWorkerModel: preferences.managedWorkerModel ?? null,
      managedWorkerEffort: preferences.managedWorkerEffort ?? null,
      currentStep: values.currentStep,
      predecessorJourneyId: values.predecessorJourneyId ?? null,
      version: nextVersion,
      draftHash: values.draftHash,
    },
  })
  if (changed.count !== 1) {
    const current = await scopedDraft(input, client)
    if (current.status !== 'ACTIVE') throw new ServiceError('Confirmed or archived drafts cannot be saved.', 'CONFLICT')
    // The exact next version may have committed before the departure response was interrupted.
    if (
      input.recoverCommittedSave &&
      current.version === nextVersion &&
      current.draftHash === values.draftHash &&
      current.currentStep === values.currentStep
    ) {
      return projection(current)
    }
    throw new ServiceError(
      'A newer saved version is available. Load it or save your edits as a new draft.',
      'CONFLICT',
      409,
      {
        current: projection(current),
      },
    )
  }
  return getQualityJourneyDraft({ draftId: input.draftId, targetProjectId: input.targetProjectId }, client)
}

async function moveDraft(
  input: { draftId: string; targetProjectId: string; expectedVersion: number; status: 'ACTIVE' | 'ARCHIVED' },
  client: Db,
) {
  const draft = await scopedDraft(input, client)
  const nextVersion = input.expectedVersion + 1
  const draftHash = hashQualityJourneyDraft({
    requirement: parseQualityJourneyDraftRequirement(JSON.parse(draft.requirementJson)),
    predecessorJourneyId: draft.predecessorJourneyId ?? undefined,
    version: nextVersion,
    advisorySeedDigest: await advisorySeedDigest(draft.id, client),
    managedWorkerProvider: draft.managedWorkerProvider,
    ...workerPreferences(draft.managedWorkerProvider, draft),
  })
  const changed = await client.qualityJourneyDraft.updateMany({
    where: {
      id: input.draftId,
      targetProjectId: input.targetProjectId,
      version: input.expectedVersion,
      status: { not: 'CONFIRMED' },
    },
    data: { status: input.status, version: nextVersion, draftHash },
  })
  if (changed.count !== 1)
    throw new ServiceError('This draft changed elsewhere. Reload it before trying again.', 'CONFLICT')
  return getQualityJourneyDraft({ draftId: input.draftId, targetProjectId: input.targetProjectId }, client)
}

export function archiveQualityJourneyDraft(
  input: { draftId: string; targetProjectId: string; expectedVersion: number },
  client: Db = prisma,
) {
  return moveDraft({ ...input, status: 'ARCHIVED' }, client)
}

export function restoreQualityJourneyDraft(
  input: { draftId: string; targetProjectId: string; expectedVersion: number },
  client: Db = prisma,
) {
  return moveDraft({ ...input, status: 'ACTIVE' }, client)
}

function replayConfirmedDraft(draft: NonNullable<DraftRow>, confirmationKey: string, requestHash: string) {
  if (
    draft.confirmationKey !== confirmationKey ||
    draft.confirmationRequestHash !== requestHash ||
    !draft.confirmedJourneyId
  )
    throw new ServiceError('This confirmed draft was retried with different confirmation input.', 'CONFLICT')
  return { replayed: true as const, journeyId: draft.confirmedJourneyId }
}

function requirementForConfirmation(draft: NonNullable<DraftRow>) {
  try {
    return parseQualityJourneyRequirement(JSON.parse(draft.requirementJson))
  } catch (error) {
    throw new ServiceError(
      error instanceof Error ? error.message : 'Add a requirement before starting this Journey.',
      'VALIDATION',
    )
  }
}

async function createAndSubmitDraftJourney(
  draft: NonNullable<DraftRow>,
  input: {
    draftId: string
    targetProjectId: string
    hostingMode?: 'EXTERNAL_LEGACY' | 'APP_SERVER_LOCAL_V1'
    browserGrant?: AnalysisBrowserGrant
    managedChatGptAccountKey?: string
    autonomy?: JourneyAutonomy
  },
  confirmationKey: string,
  requirement: ReturnType<typeof parseQualityJourneyRequirement>,
  requirementHash: string,
  tx: Prisma.TransactionClient,
) {
  const created = await createQualityJourneyInTransaction(
    {
      targetProjectId: input.targetProjectId,
      idempotencyKey: confirmationKey,
      ...(input.hostingMode ? { hostingMode: input.hostingMode } : {}),
      requirement,
      managedWorkerProvider: draft.managedWorkerProvider,
      managedChatGptAccountKey: input.managedChatGptAccountKey,
      ...(input.autonomy ? { autonomy: input.autonomy } : {}),
      ...workerPreferences(draft.managedWorkerProvider, draft),
      ...(draft.predecessorJourneyId ? { predecessorJourneyId: draft.predecessorJourneyId } : {}),
    },
    tx,
    'APP_SERVER_LOCAL_V1',
    input.browserGrant,
  )
  const journey = created.journey
  const revision = await tx.qualityJourneyRevision.findFirst({
    where: { id: journey.activeRevisionIds.journey, journeyId: journey.journeyId },
  })
  if (!revision || revision.contentHash !== requirementHash)
    throw new ServiceError('The saved brief could not be bound to its immutable Journey revision.', 'CONFLICT')
  const submitted = await submitDurableQualityJourneyCommandInTransaction(
    {
      schemaVersion: 'appraise.quality-journey/v1',
      commandId: `submit-requirement:${input.draftId}`,
      journeyId: journey.journeyId,
      targetProjectId: input.targetProjectId,
      actor: 'USER',
      command: 'SUBMIT_REQUIREMENT',
      expectedStateHash: journey.stateHash,
      idempotencyKey: `submit-requirement:${input.draftId}`,
      inputArtifactRefs: [],
      payload: { journeyRevisionId: journey.activeRevisionIds.journey, requirementHash },
    },
    tx,
    false,
    true,
    trustedHumanCoordinatorSession,
  )
  if (submitted.outcome !== 'COMMITTED') throw new ServiceError('Requirement submission did not commit.', 'CONFLICT')
  return journey.journeyId
}

async function markDraftConfirmed(
  draft: NonNullable<DraftRow>,
  input: { targetProjectId: string; expectedVersion: number; expectedDraftHash: string },
  confirmation: { key: string; requestHash: string; requirementHash: string; journeyId: string },
  tx: Prisma.TransactionClient,
) {
  const confirmed = await tx.qualityJourneyDraft.updateMany({
    where: {
      id: draft.id,
      targetProjectId: input.targetProjectId,
      status: 'ACTIVE',
      version: input.expectedVersion,
      draftHash: input.expectedDraftHash,
    },
    data: {
      status: 'CONFIRMED',
      version: { increment: 1 },
      confirmationKey: confirmation.key,
      confirmationRequestHash: confirmation.requestHash,
      confirmedRequirementHash: confirmation.requirementHash,
      confirmedSourceVersion: input.expectedVersion,
      confirmedDraftHash: input.expectedDraftHash,
      confirmedJourneyId: confirmation.journeyId,
      confirmedAt: new Date(),
    },
  })
  if (confirmed.count !== 1)
    throw new ServiceError('Draft confirmation conflicted. Reload before retrying.', 'CONFLICT')
}

export async function confirmQualityJourneyDraft(
  input: {
    draftId: string
    targetProjectId: string
    expectedVersion: number
    expectedDraftHash: string
    requirementHash: string
    templateVersionId?: string
    browserGrant?: AnalysisBrowserGrant
    hostingMode?: 'EXTERNAL_LEGACY' | 'APP_SERVER_LOCAL_V1'
    managedChatGptAccountKey?: string
    autonomy?: JourneyAutonomy
    memoryToken?: string
  },
  client: PrismaClient = prisma,
) {
  const confirmationKey = `draft-confirm:${input.draftId}`
  const { hostingMode: requestedHostingMode, managedChatGptAccountKey, memoryToken, ...legacyInput } = input
  if (requestedHostingMode !== undefined && !['EXTERNAL_LEGACY', 'APP_SERVER_LOCAL_V1'].includes(requestedHostingMode))
    throw new ServiceError('Quality Journey hosting mode is invalid.', 'VALIDATION')
  const requestHash = hash({
    ...legacyInput,
    confirmationKey,
    ...(requestedHostingMode === 'APP_SERVER_LOCAL_V1' ? { hostingMode: requestedHostingMode } : {}),
  })
  // Git reads stay outside the SQLite lock. The transaction verifies the same
  // scoped draft version and hash before binding its immutable requirement.
  const preview = await scopedDraft(input, client)
  if (
    preview.status === 'ACTIVE' &&
    preview.version === input.expectedVersion &&
    preview.draftHash === input.expectedDraftHash &&
    !(await currentRegressionScope(
      input.targetProjectId,
      parseQualityJourneyDraftRequirement(JSON.parse(preview.requirementJson)),
      client,
    ))
  )
    throw new ServiceError('Regression coverage changed. Review again and refresh before starting.', 'CONFLICT')
  return client.$transaction(async tx => {
    const draft = await scopedDraft(input, tx)
    if (draft.status === 'CONFIRMED') {
      const replay = replayConfirmedDraft(draft, confirmationKey, requestHash)
      if (draft.managedWorkerProvider === 'CHATGPT') {
        const journey = await tx.qualityJourney.findFirst({
          where: { id: replay.journeyId, targetProjectId: input.targetProjectId },
          select: { managedChatGptAccountKey: true },
        })
        if (!managedChatGptAccountKey || journey?.managedChatGptAccountKey !== managedChatGptAccountKey)
          throw new ServiceError('Reconnect the ChatGPT account originally used for this Journey.', 'CONFLICT')
      }
      return replay
    }
    if (draft.status !== 'ACTIVE') throw new ServiceError('Restore this draft before confirming it.', 'CONFLICT')
    if (draft.version !== input.expectedVersion || draft.draftHash !== input.expectedDraftHash)
      throw new ServiceError('A newer saved version is available. Reload before confirming.', 'CONFLICT')
    const expectedDraftHash = hashQualityJourneyDraft({
      requirement: parseQualityJourneyDraftRequirement(JSON.parse(draft.requirementJson)),
      predecessorJourneyId: draft.predecessorJourneyId ?? undefined,
      version: draft.version,
      advisorySeedDigest: await advisorySeedDigest(draft.id, tx),
      managedWorkerProvider: draft.managedWorkerProvider,
      ...workerPreferences(draft.managedWorkerProvider, draft),
    })
    if (expectedDraftHash !== draft.draftHash)
      throw new ServiceError('The selected reuse seeds changed. Reload before confirming.', 'CONFLICT')
    const requirement = requirementForConfirmation(draft)
    const normalizedRequirementHash = hashQualityJourneyRequirement(requirement)
    if (normalizedRequirementHash !== input.requirementHash)
      throw new ServiceError('The saved brief changed. Reload the review before confirming.', 'CONFLICT')
    await verifyMemoryStart(tx, { ...legacyInput, managedChatGptAccountKey, memoryToken }, draft, requirement)
    const journeyId = await createAndSubmitDraftJourney(
      draft,
      input,
      confirmationKey,
      requirement,
      normalizedRequirementHash,
      tx,
    )
    if (input.templateVersionId)
      await bindJourneyTemplate(tx, input.targetProjectId, journeyId, input.templateVersionId)
    await bindQualityJourneyAdvisoryReuseInputsInTransaction(
      { journeyId, targetProjectId: input.targetProjectId, draftId: draft.id },
      tx,
    )
    await markDraftConfirmed(
      draft,
      input,
      { key: confirmationKey, requestHash, requirementHash: normalizedRequirementHash, journeyId },
      tx,
    )
    return { replayed: false, journeyId }
  })
}
