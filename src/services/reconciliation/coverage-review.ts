import { createHash } from 'node:crypto'
import type { Prisma, PrismaClient } from '@prisma/client'
import prisma from '@/config/db-config'
import {
  hasTestCaseEditCoverage,
  prepareSharedResourceMutationInTransaction,
} from '@/services/coordinator/quality-journey-shared-resource-guard-service'
import { normalized, readCoverageNotes } from './feature-knowledge'
import { repository } from './feature-history'
import { type RepositorySignal, words } from './repository-signals'

type Ref = { id: string; title: string; detail?: string }
type Pair = {
  hash: string
  older: Ref
  replacement: Ref
  module: string
  reason: string
  blocked: string | null
  coverageOnly?: boolean
}
export type CoverageReviewData = {
  repository: string
  history?: ReturnType<Repo['describe']>[]
  notice: string
  pairs: Pair[]
}
type Db = Prisma.TransactionClient
type Repo = Awaited<ReturnType<typeof repository>>
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const brief = ({ id, title, detail }: Ref) => ({ id, title, detail })
const limit = 2000

export async function inventory(db: Db, targetProjectId: string, ids?: string[], includeArchived = false) {
  const cases = await db.testCase.findMany({
    where: { targetProjectId, archivedAt: includeArchived ? undefined : null, ...(ids ? { id: { in: ids } } : {}) },
    take: limit + 1,
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    select: {
      id: true,
      title: true,
      description: true,
      createdAt: true,
      updatedAt: true,
      archiveVersion: true,
      archivedAt: true,
      collaborationManaged: true,
      TestSuite: {
        orderBy: { id: 'asc' },
        select: {
          id: true,
          name: true,
          targetProjectId: true,
          archivedAt: true,
          collaborationManaged: true,
          module: {
            select: { targetProjectId: true, id: true, name: true, archivedAt: true, collaborationManaged: true },
          },
        },
      },
      steps: {
        orderBy: [{ order: 'asc' }, { id: 'asc' }],
        select: {
          gherkinStep: true,
          label: true,
          invocationJson: true,
          parameters: { orderBy: { order: 'asc' }, select: { value: true, locatorId: true, name: true } },
        },
      },
      TestRunTestCase: {
        where: { testRun: { status: { in: ['QUEUED', 'RUNNING', 'CANCELLING'] } } },
        select: { id: true },
        take: 1,
      },
    },
  })
  if (cases.length > limit) throw Error('Too many active tests for one comparison')
  const locatorIds = new Set(
    cases.flatMap(c => c.steps.flatMap(s => s.parameters.flatMap(p => (p.locatorId ? [p.locatorId] : [])))),
  )
  const locators = new Map<string, string>()
  if (locatorIds.size) {
    const rows = await db.locator.findMany({
      where: { targetProjectId, archivedAt: null },
      select: { id: true, name: true },
    })
    for (const row of rows) if (locatorIds.has(row.id)) locators.set(row.id, row.name)
  }
  const sources = await db.qualityJourneyAutomationMaterialization.findMany({
    where: {
      targetProjectId,
      status: 'MATERIALIZED',
      journey: { targetProjectId },
      testCaseId: ids ? { in: ids } : { not: null },
      decision: { decision: 'APPROVED' },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: {
      id: true,
      testCaseId: true,
      journeyId: true,
      createdAt: true,
      scenarioContentHash: true,
      scenarioRevision: { select: { stableScenarioId: true, behavioralIntentHash: true } },
    },
  })
  const newest = new Map<string, (typeof sources)[number]>()
  for (const source of sources)
    if (source.testCaseId && !newest.has(source.testCaseId)) newest.set(source.testCaseId, source)
  const guards = await db.qualityJourneySharedResourceGuard.findMany({
    where: { targetProjectId, kind: 'TEST_CASE' },
    select: { resourceId: true, epoch: true },
  })
  const epochs = new Map(guards.map(g => [g.resourceId, g.epoch]))
  return cases
    .flatMap(c => {
      const suites = c.TestSuite
      if (
        !suites.length ||
        suites.some(
          s =>
            s.targetProjectId !== targetProjectId ||
            s.module.targetProjectId !== targetProjectId ||
            s.archivedAt ||
            s.module.archivedAt ||
            s.module.id !== suites[0].module.id,
        )
      )
        return []
      const source = newest.get(c.id)
      const time = Math.max(c.createdAt.valueOf(), source?.createdAt.valueOf() ?? 0)
      return [
        {
          ...brief(c),
          archived: !!c.archivedAt,
          module: suites[0].module,
          suiteNames: suites.map(s => s.name),
          testTerms: words(
            c.steps
              .flatMap(s => [s.label, ...s.parameters.map(p => (p.locatorId ? locators.get(p.locatorId) : undefined))])
              .join(' '),
          ),
          source,
          time,
          detail:
            suites[0].name.slice(0, 100) +
            ' · ' +
            new Date(time).toISOString().slice(0, 10) +
            ' · ' +
            c.steps.length +
            ' steps',
          version: hash([{ ...c, TestRunTestCase: undefined }, source]),
          epoch: epochs.get(c.id),
          updatedAt: c.updatedAt,
          archiveVersion: c.archiveVersion,
          managed: c.collaborationManaged || suites.some(s => s.collaborationManaged || s.module.collaborationManaged),
          running: !!c.TestRunTestCase.length,
          terms: words(c.title),
          actions: c.steps.map(step => normalized(step.gherkinStep)),
          steps: hash(c.steps),
        },
      ]
    })
    .sort((a, b) => b.time - a.time)
}
type Case = Awaited<ReturnType<typeof inventory>>[number]
type Notes = Awaited<ReturnType<typeof readCoverageNotes>>
function matchingReason(older: Case, next: Case, metrics: ReturnType<typeof compareTerms>) {
  const a = older.source?.scenarioRevision,
    b = next.source?.scenarioRevision
  if (a && b && a.stableScenarioId === b.stableScenarioId && a.behavioralIntentHash !== b.behavioralIntentHash)
    return 'A later Journey changed the intent of the same scenario.'
  if (normalized(older.title) === normalized(next.title)) return sameTitleReason(older, next)
  return relatedReason(metrics, !!(a && b))
}
function relatedReason(metrics: ReturnType<typeof compareTerms>, bothRevisions: boolean) {
  const { common, overlap, sameFlow, removed, added, touched } = metrics
  if (removed && added && common.length >= 2)
    return 'Removed and added repository paths match different terms in these related tests.'
  if (sameFlow && overlap >= 0.5 && common.length >= 2)
    return 'These tests follow the same sequence of operations with closely related titles.'
  if (closelyRelated(common.length, overlap, touched, bothRevisions))
    return 'The newer test covers a closely matching behavior in the same module.'
  return ''
}
function closelyRelated(commonCount: number, overlap: number, touched: boolean, bothRevisions: boolean) {
  return commonCount >= 3 && overlap >= 0.7 && (touched || bothRevisions)
}
function sameTitleReason(older: Case, next: Case) {
  if (older.steps !== next.steps) return 'The newer test has the same title with different steps.'
  return older.actions.length
    ? 'The same title and saved steps appear twice.'
    : 'Both saved cases have the same title. Compare their descriptions before deciding.'
}
function compareTerms(older: Case, next: Case, repo: RepositorySignal) {
  const common = [...older.terms].filter(t => next.terms.has(t))
  const overlap = common.length / Math.max(1, older.terms.size, next.terms.size)
  const sameFlow =
    older.actions.length >= 2 &&
    older.actions.length === next.actions.length &&
    older.actions.every((action, i) => action === next.actions[i])
  const removed = [...older.terms].some(w => !next.terms.has(w) && repo.removed.has(w))
  const added = [...next.terms].some(w => !older.terms.has(w) && repo.added.has(w))
  const touched = [...words(older.module.name), ...common].some(
    w => repo.changed.has(w) || repo.added.has(w) || repo.removed.has(w),
  )
  return { common, overlap, sameFlow, removed, added, touched }
}
function explicitReplacement(older: Case, next: Case, notes: Notes) {
  const note = notes.replacements.get(older.id)
  if (!note || note.oldTitle !== normalized(older.title)) return { matched: false, evidence: undefined } as const
  if (note.id !== next.id || note.newTitle !== normalized(next.title))
    return { matched: true, evidence: undefined } as const
  return {
    matched: true,
    evidence: { reason: 'A saved Chat note identifies this replacement.', note: note.note },
  } as const
}
function compare(older: Case, next: Case, repo: RepositorySignal, notes: Notes) {
  const explicit = explicitReplacement(older, next, notes)
  if (explicit.matched) return explicit.evidence
  if (!isLaterIndependentCase(older, next)) return
  const metrics = compareTerms(older, next, repo)
  const { removed, added, touched } = metrics
  let reason = matchingReason(older, next, metrics)
  if (!reason) return
  if (touched) reason += ' The repository history contains related changes since the older test ran.'
  return { reason, commit: touched || (removed && added) ? repo.head : undefined }
}
function isLaterIndependentCase(older: Case, next: Case) {
  return next.time > older.time && (!next.source || next.source.journeyId !== older.source?.journeyId)
}

// Report the run as recorded. Only recommend an active replacement whose reviewed content still matches.
function validSuccessor(
  row: { olderId: string; replacementId: string; evidenceJson: string; scope: string; snapshotHash: string },
  old: Case | undefined,
  next: Case | undefined,
  targetProjectId: string,
) {
  if (!old || !next || next.archived || old.module.id !== next.module.id) return false
  if (row.scope === 'COVERAGE') return hash([targetProjectId, old.version, next.version]) === row.snapshotHash
  if (!old.archived) return false
  try {
    return JSON.parse(row.evidenceJson).replacementVersion === next.version
  } catch {
    return false
  }
}
export async function coverageSuccessors(db: Db, targetProjectId: string, caseIds: string[]) {
  if (!caseIds.length) return []
  const decisions = await db.$queryRaw<
    Array<{ olderId: string; replacementId: string; evidenceJson: string; scope: string; snapshotHash: string }>
  >`SELECT "olderId","replacementId","evidenceJson","scope","snapshotHash" FROM "CoverageDecision" WHERE "targetProjectId"=${targetProjectId} AND "decision"='ARCHIVE' ORDER BY "createdAt" DESC`
  const selected = new Set(caseIds)
  const relevant = decisions.filter(d => selected.has(d.olderId)).slice(0, 12)
  if (!relevant.length) return []
  const cases = await inventory(
    db,
    targetProjectId,
    [...new Set(relevant.flatMap(d => [d.olderId, d.replacementId]))],
    true,
  )
  const byId = new Map(cases.map(c => [c.id, c]))
  const results = new Map<string, Ref>()
  for (const row of relevant) {
    const old = byId.get(row.olderId),
      next = byId.get(row.replacementId)
    if (validSuccessor(row, old, next, targetProjectId) && next) results.set(next.id, brief(next))
  }
  return [...results.values()]
}

export async function coverageDecisions(db: Db, targetProjectId: string, items: Case[]) {
  const decisions = await db.$queryRaw<
    Array<{ snapshotHash: string; decision: string; olderId: string; replacementId: string }>
  >`SELECT "snapshotHash","decision","olderId","replacementId" FROM "CoverageDecision" WHERE "targetProjectId"=${targetProjectId} AND ("decision"='KEEP' OR "scope"='COVERAGE')`
  const dismissed = new Set(decisions.filter(d => d.decision === 'KEEP').map(d => d.snapshotHash))
  const byId = new Map(items.map(c => [c.id, c]))
  const superseded = new Set<string>()
  for (const d of decisions) {
    const old = byId.get(d.olderId),
      next = byId.get(d.replacementId)
    if (
      d.decision === 'ARCHIVE' &&
      old &&
      next &&
      hash([targetProjectId, old.version, next.version]) === d.snapshotHash
    )
      superseded.add(old.id)
  }
  return { dismissed, superseded }
}
// Count dismissed matches too. Keeping a pair cannot make another candidate unique.
function uniqueReplacement(older: Case, replacements: Case[], signals: RepositorySignal, notes: Notes) {
  let match: { next: Case; evidence: NonNullable<ReturnType<typeof compare>> } | undefined
  for (const next of replacements) {
    const evidence = compare(older, next, signals, notes)
    if (!evidence) continue
    if (match) return
    match = { next, evidence }
  }
  return match
}

async function suggestions(db: Db, targetProjectId: string, repo: Repo, items: Case[]) {
  const notes = await readCoverageNotes(db, targetProjectId)
  const { dismissed, superseded } = await coverageDecisions(db, targetProjectId, items)
  const modules = new Map<string, Case[]>()
  const pairs = []
  for (const older of items) {
    if (superseded.has(older.id)) continue
    const group = modules.get(older.module.id) ?? []
    modules.set(older.module.id, group)
    const explicit = notes.replacements.get(older.id)
    const replacements = explicit
      ? items.filter(item => item.id === explicit.id && item.module.id === older.module.id && !superseded.has(item.id))
      : group
    const match = uniqueReplacement(older, replacements, repo.signals(older.id), notes)
    if (match) {
      const { next, evidence } = match
      const snapshotHash = hash([targetProjectId, older.version, next.version, evidence])
      if (!dismissed.has(snapshotHash)) pairs.push(proposedPair(older, next, snapshotHash, evidence, repo))
    }
    group.push(older)
  }
  return { pairs, items, superseded }
}
function proposedPair(
  older: Case,
  next: Case,
  snapshotHash: string,
  evidence: NonNullable<ReturnType<typeof compare>>,
  repo: Repo,
) {
  const sources = [older.source?.id, next.source?.id]
  const digest = hash([
    snapshotHash,
    older.epoch,
    next.epoch,
    repo.identity(older.id),
    evidence,
    older.running,
    next.running,
  ])
  return { older, next, snapshotHash, sources, hash: digest, reason: evidence.reason }
}
type Match = Awaited<ReturnType<typeof suggestions>>['pairs'][number]
async function blockedReason(db: Db, targetProjectId: string, older: Case, next: Case) {
  if (older.managed || next.managed) return 'Managed by collaboration. Review this change with the project owner.'
  if (older.running || next.running) return 'Wait for the active run to finish before archiving.'
  if (!(await hasTestCaseEditCoverage(db, targetProjectId, older.id)))
    return 'Protected by a Journey or incomplete ownership checks. Archive is unavailable.'
  return null
}
async function present(db: Db, targetProjectId: string, pair: Match): Promise<Pair> {
  const { older, next } = pair
  const blocked = await blockedReason(db, targetProjectId, older, next)
  return {
    hash: pair.hash,
    older: brief(older),
    replacement: brief(next),
    module: older.module.name,
    reason: pair.reason,
    coverageOnly: !!blocked && !older.managed && !next.managed && !older.running && !next.running,
    blocked,
  }
}
export async function readCoverageReview(
  targetProjectId: string,
  scope: { journeyId?: string; feature?: string } = {},
  db: PrismaClient = prisma,
): Promise<CoverageReviewData> {
  const items = await inventory(db, targetProjectId)
  let feature = scope.feature && normalized(scope.feature)
  if (feature) {
    const { displayName } = await db.targetProject.findUniqueOrThrow({
      where: { id: targetProjectId },
      select: { displayName: true },
    })
    const prefix = normalized(displayName) + ' '
    if (feature.startsWith(prefix)) feature = feature.slice(prefix.length)
  }
  const matches = (c: Case) =>
    !feature || [c.module.name, c.title, ...c.suiteNames].some(name => normalized(name).includes(feature))
  const relevantModules = new Set(
    items
      .filter(c => matches(c) && (!scope.journeyId || c.source?.journeyId === scope.journeyId))
      .map(c => c.module.id),
  )
  const relevant = items.filter(c => relevantModules.has(c.module.id))
  const repo = await repository(db, targetProjectId, new Set(relevant.map(c => c.id)))
  const { pairs, superseded } = await suggestions(db, targetProjectId, repo, relevant)
  const filtered = pairs.filter(
    ({ older, next }) =>
      (!scope.journeyId || next.source?.journeyId === scope.journeyId) && (matches(older) || matches(next)),
  )
  const scoped = relevant.filter(c => !superseded.has(c.id) && matches(c))
  const count = relevant.length - superseded.size
  const rows = await Promise.all(filtered.slice(0, 12).map(pair => present(db, targetProjectId, pair)))
  return {
    repository: repo.head && !scoped.length ? 'No matching active tests in this project.' : repo.summary,
    history: repo.head ? scoped.map(repo.describe).sort((a, b) => Number(b.affected) - Number(a.affected)) : [],
    notice: `Compared ${count} ${count === 1 ? 'test' : 'tests'} by module. ${superseded.size ? superseded.size + ' marked superseded in coverage.' : ''} ${filtered.length} possible ${filtered.length === 1 ? 'replacement' : 'replacements'}${filtered.length > 12 ? ' (first 12 shown)' : ''}. Check the intended behavior before archiving.`,
    pairs: rows,
  }
}
export async function decideCoverage(
  input: { projectId: string; hash: string; decision: 'ARCHIVE' | 'KEEP' | 'SUPERSEDE' },
  db: PrismaClient = prisma,
) {
  const { projectId: targetProjectId, decision } = input
  const repo = await repository(db, targetProjectId)
  await repo.checkHead()
  const scope = decision === 'SUPERSEDE' ? 'COVERAGE' : 'TEST_CASE'
  const disposition = decision === 'KEEP' ? 'KEEP' : 'ARCHIVE'
  await db.$transaction(tx => persistDecision(tx, input, repo, scope, disposition))
}
async function archiveOlder(tx: Db, targetProjectId: string, older: Case, pair: Pair) {
  if (pair.blocked) throw Error('Protected case')
  await prepareSharedResourceMutationInTransaction(tx, targetProjectId, {
    existing: [{ kind: 'TEST_CASE', resourceId: older.id }],
    newRoots: [],
    deleted: [],
  })
  const changed = await tx.testCase.updateMany({
    where: {
      targetProjectId,
      id: older.id,
      archivedAt: null,
      updatedAt: older.updatedAt,
      archiveVersion: older.archiveVersion,
      collaborationManaged: false,
    },
    data: { archivedAt: new Date(), archiveVersion: { increment: 1 } },
  })
  if (changed.count !== 1) throw Error('Case changed')
}
async function persistDecision(
  tx: Db,
  input: { projectId: string; hash: string; decision: 'ARCHIVE' | 'KEEP' | 'SUPERSEDE' },
  repo: Repo,
  scope: string,
  disposition: string,
) {
  const { projectId: targetProjectId, decision } = input
  const [prior] = await tx.$queryRaw<
    Array<{ decision: string; scope: string }>
  >`SELECT "decision","scope" FROM "CoverageDecision" WHERE "hash"=${input.hash} AND "targetProjectId"=${targetProjectId}`
  if (prior) {
    if (prior.decision === disposition && prior.scope === scope) return
    throw Error('Already decided')
  }
  await repo.recheck(tx)
  const { pairs } = await suggestions(tx, targetProjectId, repo, await inventory(tx, targetProjectId))
  const match = pairs.find(pair => pair.hash === input.hash)
  if (!match) throw Error('Stale coverage review')
  const pair = await present(tx, targetProjectId, match)
  const { older, next, snapshotHash, sources } = match
  if (decision === 'SUPERSEDE' && !pair.coverageOnly) throw Error('Refresh review')
  if (decision === 'ARCHIVE') await archiveOlder(tx, targetProjectId, older, pair)
  const evidence = JSON.stringify({
    pair,
    sources,
    commit: repo.head,
    history: repo.identity(older.id),
    decision,
    replacementVersion: next.version,
  })
  const version = decision === 'SUPERSEDE' ? hash([targetProjectId, older.version, next.version]) : snapshotHash
  await tx.$executeRaw`INSERT INTO "CoverageDecision" ("hash","targetProjectId","olderId","replacementId","snapshotHash","decision","evidenceJson","scope") VALUES (${input.hash},${targetProjectId},${older.id},${next.id},${version},${disposition},${evidence},${scope})`
}
