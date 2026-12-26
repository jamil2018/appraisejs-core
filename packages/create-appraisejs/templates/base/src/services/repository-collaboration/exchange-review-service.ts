import type { Prisma, PrismaClient } from '@prisma/client'
import { z } from 'zod'

import prisma from '@/config/db-config'
import {
  collaborationHash,
  collaborationRecordSchema,
  describeSharedRecord,
  readIncomingCommits,
  recordKey,
  sharedChanges,
  sharedNameLookup,
  sharedRecordLabel,
  sharedRecordName,
  testsAffectedBy,
  type CollaborationRecord,
  type IncomingCommit,
} from '@/lib/repository-collaboration'
import { missingManifestGuidance } from '@/lib/repository-collaboration/reader'

import { describeInterruptedStep, stepFailureBoundary } from './interrupted-step'
import { hasStarted, missingPermissions } from './operation-continuation-service'
import { readPublicationMessage } from './publication-message-service'
import { preparedExchange } from './shared-exchange-service'

type VersionName = 'Last shared' | 'Yours' | 'Incoming' | 'Proposed'
type Exchange = ReturnType<typeof preparedExchange> & { proposed: CollaborationRecord[] | null }

const reviewFields = {
  id: true,
  bindingId: true,
  intent: true,
  state: true,
  blockerJson: true,
  preparedJson: true,
  completedAt: true,
  policyVersion: true,
  sourceRevision: true,
  binding: {
    select: {
      targetProjectId: true,
      repositoryRoot: true,
      remoteName: true,
      trackedBranch: true,
      policyVersion: true,
      policyGrants: { where: { revokedAt: null, enabled: true }, select: { permission: true, policyVersion: true } },
    },
  },
  steps: { orderBy: { ordinal: 'asc' }, select: { kind: true, state: true, requiredPermission: true } },
  journalEntries: {
    where: { boundary: stepFailureBoundary },
    orderBy: { sequence: 'desc' },
    take: 1,
    select: { detailsJson: true },
  },
  decisions: { select: { recordKey: true, kind: true, provenance: true, createdAt: true } },
  attempts: {
    where: { state: 'PROPOSAL_SUBMITTED' },
    orderBy: { attemptNumber: 'desc' },
    take: 1,
    select: { completedAt: true, worker: { select: { workerIdentity: true } } },
  },
  tickets: {
    where: { redeemedAt: { not: null } },
    orderBy: { redeemedAt: 'desc' },
    take: 1,
    select: { redeemedBy: true },
  },
  artifacts: {
    where: { kind: { in: ['DIVERGENT_PROPOSAL_REVIEW', 'ENGINEER_DIRECTION', 'GIT_RECEIVE_SOURCE'] } },
    orderBy: { revision: 'desc' },
    select: { kind: true, payloadJson: true, payloadHash: true },
  },
} satisfies Prisma.CollaborationOperationSelect

type ReviewRow = Prisma.CollaborationOperationGetPayload<{ select: typeof reviewFields }>

function artifactPayload<T>(row: ReviewRow, kind: string, schema: z.ZodType<T>): T | null {
  const artifact = row.artifacts.find(candidate => candidate.kind === kind)
  if (!artifact) return null
  const payload = JSON.parse(artifact.payloadJson) as unknown
  if (artifact.payloadHash !== collaborationHash(payload)) return null
  return schema.safeParse(payload).data ?? null
}

const blockerSchema = z.object({ kind: z.string().optional(), message: z.string().optional() })

const identityMismatch = 'Portable project identity does not match the local binding.'

const blockerGuidance: Partial<Record<string, (branch: string, message?: string) => string>> = {
  NAME_COLLISION: (_branch, message) => message ?? unknownBlocker(),
  RECEIVE_POST_FETCH_VALIDATION_FAILED: invalidSharedFiles,
  LOCAL_AHEAD: branch =>
    `Nothing new to receive. Your checkout has commits that are not on ${branch}. Push them with Git, unless Sync offers to finish publishing them.`,
  UNRELATED_HISTORY: branch =>
    `Your checkout and ${branch} have no commit in common. Check that this project tracks the right remote and branch.`,
  FOREIGN_PATH_DIVERGENCE: branch =>
    `Your checkout and ${branch} both have new commits, and some change files outside your shared tests. Merge or rebase them with Git, then prepare receive again. AppraiseJS does not merge application code.`,
  FOREIGN_PATHS_AHEAD: branch =>
    `${branch} also has commits that change files outside your shared tests. Run git pull --ff-only in your checkout, then prepare receive again.`,
  RECEIVE_FETCH_FAILED: (_branch, message) => `Nothing was received. ${message ?? 'Prepare receive again.'}`,
  RECEIVE_FETCH_RECOVERY_REQUIRED: () =>
    'The last fetch did not finish. Cancel this operation, then prepare receive again.',
  DIVERGENT_PROPOSAL_MUTATION_RECOVERY_REQUIRED: () =>
    'Checking the proposed resolution did not finish. Cancel this operation, then prepare receive again.',
  DIVERGENT_REJECT_CLEANUP_REQUIRED: () =>
    'The proposal was rejected and nothing was applied, but its temporary checkout could not be removed.',
}

function invalidSharedFiles(branch: string, message?: string) {
  if (message === missingManifestGuidance) return missingManifestGuidance
  if (message === identityMismatch) {
    return `The shared tests on ${branch} belong to a different AppraiseJS project than the one you exchanged before. Check the remote and branch.`
  }
  return `The shared test files on ${branch} are not valid. This can happen when a Git conflict in appraise/collaboration is resolved by hand. Restore that folder from the last good commit, push it, then prepare receive again.`
}

const unknownBlocker = () => 'This operation stopped and cannot continue. Cancel it, then prepare a new one.'

function readBlocker(row: ReviewRow): z.infer<typeof blockerSchema> {
  return blockerSchema.safeParse(row.blockerJson ? JSON.parse(row.blockerJson) : {}).data ?? {}
}

/** Plain next steps only. Raw Git diagnostics and checkout paths stay out of the page. */
function guidanceFor(row: ReviewRow): string | null {
  if (row.state !== 'BLOCKED' && row.state !== 'FAILED') return null
  const { kind = '', message } = readBlocker(row)
  if (!kind && stepCompleted(row, 'CREATE_COMMIT')) return teammatePushedFirst
  const explain = blockerGuidance[kind] ?? unknownBlocker
  return explain(`${row.binding.remoteName}/${row.binding.trackedBranch}`, message)
}

const teammatePushedFirst =
  'The tracked branch moved before your commit reached it. Your commit is safe in your checkout. Receive to combine both.'

function stepCompleted(row: ReviewRow, kind: string) {
  return row.steps.some(step => step.kind === kind && step.state === 'COMPLETED')
}

/** The step that started without a result, with the reason Git gave if there was one. */
function interruptedStep(row: ReviewRow): string | null {
  const running = row.steps.find(step => step.state === 'RUNNING')
  if (row.state !== 'APPLYING' || !running) return null
  const [failure] = row.journalEntries
  const details = failure ? (JSON.parse(failure.detailsJson) as { kind?: unknown; reason?: unknown }) : {}
  return describeInterruptedStep(running.kind, details.kind === running.kind ? details.reason : null)
}

/** Work that is already in the checkout but has not reached the tracked branch. */
function unpushedCommit(row: ReviewRow): string | null {
  const pushPending = row.steps.some(step => step.kind === 'PUSH_REMOTE' && step.state !== 'COMPLETED')
  const committed = stepCompleted(row, 'CREATE_COMMIT') || stepCompleted(row, 'CREATE_MERGE_COMMIT')
  return pushPending && committed ? row.sourceRevision : null
}

function permissionReview(row: ReviewRow) {
  const open = ['QUEUED', 'WAITING_FOR_DECISION', 'READY', 'APPLYING'].includes(row.state)
  const started = hasStarted(row.steps)
  return {
    missingPermissions: open ? missingPermissions(row) : [],
    /** A permission changed after this was prepared, and nothing has run yet. */
    prepareAgain: open && !started && row.policyVersion !== row.binding.policyVersion,
  }
}

function editableCommitMessage(row: ReviewRow, client: PrismaClient) {
  const pending = row.steps.some(step => step.kind === 'CREATE_COMMIT' && step.state === 'PENDING')
  return row.intent === 'PUBLISH' && row.state === 'READY' && pending ? readPublicationMessage(client, row) : null
}

function keyed(records: CollaborationRecord[]) {
  return new Map(records.map(record => [recordKey(record), record]))
}

function readyGuidance(row: ReviewRow, { baselines, incoming }: Exchange): string | null {
  if (row.intent !== 'RECEIVE' || row.state !== 'READY' || sharedChanges(baselines, incoming).length) return null
  return 'Nothing new to receive.'
}

function changedBy(row: ReviewRow, input: { yours: boolean; incoming: boolean }) {
  if (row.intent === 'PUBLISH') return 'Your change'
  if (input.yours && input.incoming) return 'Changed on both sides'
  return input.yours ? 'Only you changed this' : 'Only the tracked branch changed this'
}

function reviewItems(row: ReviewRow, exchange: Exchange) {
  const { baselines, local, incoming, proposed } = exchange
  const name = sharedNameLookup(...(proposed ? [proposed] : []), incoming, local, baselines)
  const keyChanged = (before: CollaborationRecord[], after: CollaborationRecord[]) =>
    new Set(sharedChanges(before, after).map(change => change.recordKey))
  const localChanged = keyChanged(baselines, local)
  const incomingChanged = row.intent === 'PUBLISH' ? new Set<string>() : keyChanged(baselines, incoming)
  const versions: Array<[VersionName, Map<string, CollaborationRecord>]> = [
    ['Last shared', keyed(baselines)],
    ['Yours', keyed(local)],
  ]
  if (row.intent !== 'PUBLISH') versions.push(['Incoming', keyed(incoming)])
  if (proposed) versions.push(['Proposed', keyed(proposed)])
  // Both sides already hold the same version, so there is nothing to compare.
  const agreed = (key: string) => {
    const [mine, theirs] = [keyed(local).get(key), keyed(incoming).get(key)]
    return row.intent !== 'PUBLISH' && mine && theirs && collaborationHash(mine) === collaborationHash(theirs)
  }
  const changed = [...new Set([...localChanged, ...incomingChanged])].filter(key => !agreed(key))
  return changed.map(key => {
    const present = versions.map(([version, records]) => ({ version, record: records.get(key) }))
    const named =
      present.find(entry => entry.version === 'Yours' && entry.record) ?? present.findLast(entry => entry.record)!
    return {
      recordKey: key,
      label: sharedRecordLabel(named.record!),
      changedBy: changedBy(row, { yours: localChanged.has(key), incoming: incomingChanged.has(key) }),
      versions: present.map(({ version, record }) => ({
        version,
        fields: record ? describeSharedRecord(record, name) : null,
      })),
    }
  })
}

async function unmatchedEnvironments(row: ReviewRow, exchange: Exchange, client: PrismaClient) {
  if (row.intent === 'PUBLISH' || ['COMPLETED', 'CANCELLED', 'SUPERSEDED', 'BLOCKED'].includes(row.state)) return null
  const incoming = exchange.incoming.filter(record => record.kind === 'environment-reference' && !record.archived)
  const matched = await client.collaborationEntityMap.findMany({
    where: {
      bindingId: row.bindingId,
      kind: 'ENVIRONMENT_REFERENCE',
      portableId: { in: incoming.map(record => record.portableId) },
    },
    select: { portableId: true },
  })
  const known = new Set(matched.map(map => map.portableId))
  const shared = incoming
    .filter(record => !known.has(record.portableId))
    .map(record => ({ portableId: record.portableId, name: sharedRecordName(record) }))
  if (!shared.length) return null
  const local = await client.environment.findMany({
    where: { targetProjectId: row.binding.targetProjectId, archivedAt: null },
    orderBy: { name: 'asc' },
    select: { id: true, name: true, baseUrl: true, scopeVersion: true },
  })
  return { shared, local }
}

/** Tests either side changed, each with its result in a run started after the exchange was applied. */
async function affectedTests(row: ReviewRow, exchange: Exchange, client: PrismaClient) {
  if (row.intent === 'PUBLISH' || row.state !== 'COMPLETED' || !row.completedAt) return []
  const { baselines, local, incoming, proposed } = exchange
  const changes = [...sharedChanges(baselines, incoming), ...sharedChanges(baselines, local)]
  const affected = testsAffectedBy(changes, [...keyed([...local, ...incoming, ...(proposed ?? [])]).values()])
  const maps = await client.collaborationEntityMap.findMany({
    where: {
      bindingId: row.bindingId,
      kind: 'TEST_CASE',
      portableId: { in: affected.map(record => record.portableId) },
    },
    select: { portableId: true, localEntityId: true },
  })
  const runs = await client.testRunTestCase.findMany({
    where: {
      testCaseId: { in: maps.flatMap(map => map.localEntityId ?? []) },
      testRun: { startedAt: { gt: row.completedAt } },
    },
    orderBy: { testRun: { startedAt: 'desc' } },
    select: { testCaseId: true, result: true },
  })
  // The engineer sees the title the test has now, which a decision or a later edit may have changed.
  const current = await client.testCase.findMany({
    where: { id: { in: maps.flatMap(map => map.localEntityId ?? []) } },
    select: { id: true, title: true },
  })
  return affected
    .map(record => {
      const localId = maps.find(map => map.portableId === record.portableId)?.localEntityId
      const latest = runs.find(run => run.testCaseId === localId)?.result
      const title = current.find(test => test.id === localId)?.title
      return { name: title ?? sharedRecordName(record), result: latest === 'UNTESTED' ? null : (latest ?? null) }
    })
    .sort((left, right) => left.name.localeCompare(right.name))
}

async function incomingCommits(row: ReviewRow): Promise<IncomingCommit[]> {
  const source = artifactPayload(
    row,
    'GIT_RECEIVE_SOURCE',
    z.object({ sourceRevision: z.string(), targetRevision: z.string() }),
  )
  if (!source) return []
  return readIncomingCommits({
    repositoryRoot: row.binding.repositoryRoot,
    base: source.targetRevision,
    head: source.sourceRevision,
    limit: 20,
  }).catch(() => [])
}

function provenance(row: ReviewRow) {
  const [proposal] = row.attempts
  const [handoff] = row.tickets
  const [decision] = row.decisions
  return {
    proposedBy: proposal
      ? { agent: handoff?.redeemedBy ?? proposal.worker?.workerIdentity ?? 'Unknown agent', at: proposal.completedAt }
      : null,
    decision: decision
      ? {
          rejected: decision.kind === 'REJECT',
          through: decision.provenance === 'local-ui' ? ('app' as const) : ('receipt' as const),
          at: decision.createdAt,
        }
      : null,
  }
}

function direction(row: ReviewRow) {
  return artifactPayload(row, 'ENGINEER_DIRECTION', z.object({ direction: z.string() }))?.direction ?? null
}

/** Everything an engineer needs to understand one exchange: what changed, on which side, and by whom. */
export async function readCollaborationExchangeReview(
  targetProjectId: string,
  operationId: string,
  client: PrismaClient = prisma,
) {
  const row = await client.collaborationOperation.findFirst({
    where: { id: operationId, binding: { targetProjectId } },
    select: reviewFields,
  })
  if (!row) return null
  const proposal = artifactPayload(
    row,
    'DIVERGENT_PROPOSAL_REVIEW',
    z.object({ records: z.array(collaborationRecordSchema) }).loose(),
  )
  const exchange: Exchange = { ...preparedExchange(row.preparedJson), proposed: proposal?.records ?? null }
  const [environments, tests, commits, commitMessage] = await Promise.all([
    unmatchedEnvironments(row, exchange, client),
    affectedTests(row, exchange, client),
    incomingCommits(row),
    editableCommitMessage(row, client),
  ])
  return {
    guidance: guidanceFor(row) ?? readyGuidance(row, exchange),
    interrupted: interruptedStep(row),
    unpushedCommit: unpushedCommit(row),
    commitMessage,
    ...permissionReview(row),
    items: reviewItems(row, exchange),
    environments,
    tests,
    commits,
    direction: direction(row),
    ...provenance(row),
  }
}

export type CollaborationExchangeReview = NonNullable<Awaited<ReturnType<typeof readCollaborationExchangeReview>>>
