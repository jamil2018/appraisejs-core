import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'

import prisma from '@/config/db-config'
import { canonicalContractJson } from '@/lib/catalog-contracts/canonical-json'
import type { ActiveProjectContext } from '@/services/target-project/target-project-service'

import { readHelperScenarioReview, type HelperReview } from './scenario-helper-review'

const digest = (value: unknown) => createHash('sha256').update(canonicalContractJson(value)).digest('hex')
const seal = z.string().regex(/^[a-f0-9]{64}$/)
const attempt = z.string().uuid()
const view = z.enum(['working', 'staged'])
const name = z.enum(['verifyRouteAndTitle', 'confirmRouteAndPageTitle'])
const context = { view, revision: seal, previewHash: seal }
export const helperProposalRequest = z.discriminatedUnion('action', [
  z.object({ action: z.literal('load'), ...context }).strict(),
  z.object({ action: z.literal('start'), ...context, previous: seal.nullable(), name }).strict(),
  z.object({ action: z.literal('advance'), ...context, attempt }).strict(),
  z.object({ action: z.literal('cancel'), ...context, attempt }).strict(),
])
export type HelperProposalRequest = z.infer<typeof helperProposalRequest>

type Proposal = {
  revision: string
  previous: string | null
  name: z.infer<typeof name>
  signature: string
  affected: { id: string; title: string; path: string; call: string; diff: HelperReview['consumers'][number]['diff'] }[]
}
type HistoryEntry = { attempt: string; proposal: Proposal }
const proposal = z.object({
  revision: seal,
  previous: seal.nullable(),
  name,
  signature: z.string(),
  affected: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      path: z.string(),
      call: z.string(),
      diff: z.object({
        edits: z.array(z.object({ line: z.number(), text: z.string() })),
        context: z.array(z.string()),
      }),
    }),
  ),
})

function proposed(helper: HelperReview, proposedName: z.infer<typeof name>, previous: string | null): Proposal {
  const named = proposedName === 'confirmRouteAndPageTitle'
  const affected = helper.consumers.map(consumer => ({
    id: consumer.id,
    title: consumer.title,
    path: consumer.path,
    call: named
      ? proposedName + '(' + JSON.stringify({ route: consumer.input.route, title: consumer.input.title }) + ')'
      : proposedName + '(' + JSON.stringify(consumer.input.route) + ', ' + JSON.stringify(consumer.input.title) + ')',
    diff: consumer.diff,
  }))
  const core = {
    previous,
    name: proposedName,
    signature: proposedName + (named ? '({ route, title })' : '(route, title)'),
    affected,
  }
  return { ...core, revision: digest({ source: helper.revision, preview: helper.previewHash, core }) }
}

async function currentHelper(
  project: ActiveProjectContext,
  input: Pick<HelperProposalRequest, 'view' | 'revision' | 'previewHash'>,
) {
  const observed = await readHelperScenarioReview(project, input.view)
  const helper = observed?.helper
  return helper?.revision === input.revision &&
    helper.previewHash === input.previewHash &&
    helper.status !== 'unavailable'
    ? helper
    : null
}

function identity(project: ActiveProjectContext, input: Pick<HelperProposalRequest, 'revision'>) {
  return { targetProjectId: project.id, sourceRevision: input.revision }
}

type StoredHistoryRow = {
  id: string
  resultRevision: string | null
  proposalJson: string | null
  position: number | null
}

function decodeProposal(json: string | null): Proposal | null {
  try {
    const parsed = proposal.safeParse(json && JSON.parse(json))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

function validHistoryRow(
  row: StoredHistoryRow,
  candidate: Proposal | null,
  input: Pick<HelperProposalRequest, 'revision' | 'previewHash'>,
  previous: string | null,
  position: number,
) {
  if (!candidate) return false
  const { revision, ...core } = candidate
  return (
    row.resultRevision === revision &&
    revision === digest({ source: input.revision, preview: input.previewHash, core }) &&
    candidate.previous === previous &&
    row.position === position
  )
}

function historyFromRows(
  rows: StoredHistoryRow[],
  input: Pick<HelperProposalRequest, 'revision' | 'previewHash'>,
): HistoryEntry[] | null {
  const history: HistoryEntry[] = []
  for (const row of rows) {
    const candidate = decodeProposal(row.proposalJson)
    if (!validHistoryRow(row, candidate, input, history.at(-1)?.proposal.revision ?? null, history.length)) return null
    history.push({ attempt: row.id, proposal: candidate! })
  }
  return history
}

async function activeJob(
  tx: import('@prisma/client').Prisma.TransactionClient,
  activeAttempt: string | null | undefined,
  project: ActiveProjectContext,
  revision: string,
) {
  if (!activeAttempt) return null
  const active = await tx.scenarioHelperProposalJob.findUnique({ where: { id: activeAttempt } })
  return active?.targetProjectId === project.id && active.sourceRevision === revision
    ? { attempt: active.id, state: active.status }
    : null
}

async function read(
  tx: import('@prisma/client').Prisma.TransactionClient,
  project: ActiveProjectContext,
  input: Pick<HelperProposalRequest, 'revision' | 'previewHash'>,
) {
  const key = identity(project, input)
  const [scope, rows] = await Promise.all([
    tx.scenarioHelperProposalScope.findUnique({ where: { targetProjectId_sourceRevision: key } }),
    tx.scenarioHelperProposalJob.findMany({
      where: { ...key, status: 'ready' },
      orderBy: [{ position: 'asc' }],
    }),
  ])
  if (scope && scope.previewHash !== input.previewHash) return { status: 'stale' as const }
  const history = historyFromRows(rows, input)
  if (!history || (scope?.latestRevision ?? null) !== (history.at(-1)?.proposal.revision ?? null))
    return { status: 'unavailable' as const }
  return {
    status: 'ok' as const,
    history,
    active: await activeJob(tx, scope?.activeAttempt, project, input.revision),
  }
}

async function start(project: ActiveProjectContext, input: Extract<HelperProposalRequest, { action: 'start' }>) {
  if (!(await currentHelper(project, input))) return { status: 'stale' as const }
  const key = identity(project, input)
  const id = randomUUID()
  return prisma.$transaction(async tx => {
    await tx.scenarioHelperProposalScope.upsert({
      where: { targetProjectId_sourceRevision: key },
      create: { ...key, previewHash: input.previewHash },
      update: {},
    })
    const prior = input.previous
      ? await tx.scenarioHelperProposalJob.findFirst({
          where: { ...key, resultRevision: input.previous, status: 'ready' },
        })
      : null
    if (input.previous && (!prior || prior.proposedName === input.name)) return { status: 'stale' as const }
    if ((await tx.scenarioHelperProposalJob.count({ where: { ...key, status: 'ready' } })) >= 12)
      return { status: 'limit' as const }
    const claimed = await tx.scenarioHelperProposalScope.updateMany({
      where: { ...key, previewHash: input.previewHash, latestRevision: input.previous, activeAttempt: null },
      data: { activeAttempt: id },
    })
    if (claimed.count !== 1) return { status: 'stale' as const }
    await tx.scenarioHelperProposalJob.create({
      data: {
        id,
        ...key,
        previewHash: input.previewHash,
        view: input.view,
        previousRevision: input.previous,
        proposedName: input.name,
        status: 'queued',
      },
    })
    return { status: 'queued' as const, attempt: id }
  })
}

async function cancel(project: ActiveProjectContext, input: Extract<HelperProposalRequest, { action: 'cancel' }>) {
  const key = identity(project, input)
  return prisma.$transaction(async tx => {
    const job = await tx.scenarioHelperProposalJob.findUnique({ where: { id: input.attempt } })
    if (
      !job ||
      job.targetProjectId !== project.id ||
      job.sourceRevision !== input.revision ||
      job.previewHash !== input.previewHash
    )
      return { status: 'stale' as const }
    if (job.status === 'ready') return { status: 'ready' as const }
    if (job.status === 'cancelled') return { status: 'cancelled' as const }
    const changed = await tx.scenarioHelperProposalJob.updateMany({
      where: { id: job.id, status: { in: ['queued', 'preparing'] } },
      data: { status: 'cancelled' },
    })
    if (changed.count !== 1) return { status: 'stale' as const }
    await tx.scenarioHelperProposalScope.updateMany({
      where: { ...key, activeAttempt: job.id },
      data: { activeAttempt: null },
    })
    return { status: 'cancelled' as const }
  })
}

async function advance(project: ActiveProjectContext, input: Extract<HelperProposalRequest, { action: 'advance' }>) {
  const key = identity(project, input)
  const claimed = await prisma.scenarioHelperProposalJob.updateMany({
    where: { id: input.attempt, ...key, previewHash: input.previewHash, view: input.view, status: 'queued' },
    data: { status: 'preparing' },
  })
  if (claimed.count !== 1) return { status: 'stale' as const }
  const job = await prisma.scenarioHelperProposalJob.findUnique({ where: { id: input.attempt } })
  if (!job) return { status: 'stale' as const }
  const helper = await currentHelper(project, input).catch(() => null)
  const result = helper ? proposed(helper, name.parse(job.proposedName), job.previousRevision) : null
  return prisma.$transaction(async tx => {
    const scope = await tx.scenarioHelperProposalScope.findUnique({ where: { targetProjectId_sourceRevision: key } })
    const latest = await tx.scenarioHelperProposalJob.findUnique({ where: { id: input.attempt } })
    if (!scope || !latest || scope.activeAttempt !== job.id || latest.status !== 'preparing')
      return { status: 'cancelled' as const }
    if (scope.latestRevision !== job.previousRevision || !result) {
      await tx.scenarioHelperProposalJob.update({ where: { id: job.id }, data: { status: 'stale' } })
      await tx.scenarioHelperProposalScope.update({
        where: { targetProjectId_sourceRevision: key },
        data: { activeAttempt: null },
      })
      return { status: 'stale' as const }
    }
    const position = await tx.scenarioHelperProposalJob.count({ where: { ...key, status: 'ready' } })
    await tx.scenarioHelperProposalJob.update({
      where: { id: job.id },
      data: { status: 'ready', resultRevision: result.revision, proposalJson: JSON.stringify(result), position },
    })
    await tx.scenarioHelperProposalScope.update({
      where: { targetProjectId_sourceRevision: key },
      data: { activeAttempt: null, latestRevision: result.revision },
    })
    return { status: 'ready' as const }
  })
}

export async function handleHelperProposalJob(project: ActiveProjectContext, input: HelperProposalRequest) {
  if (input.action === 'start') return start(project, input)
  if (input.action === 'cancel') return cancel(project, input)
  if (input.action === 'advance') return advance(project, input)
  if (!(await currentHelper(project, input))) return { status: 'stale' as const }
  return prisma.$transaction(tx => read(tx, project, input))
}
