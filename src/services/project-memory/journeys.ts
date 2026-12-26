import type { Prisma, PrismaClient } from '@prisma/client'
import { analysisCharterSchema, hashCanonical } from '@/lib/quality-journey/analysis-contracts'
import { reviewedDesignContext } from '@/services/coordinator/journey-design-knowledge'
import type { Evidence } from './facts'
import type { MemoryScope } from './types'

const include = {
  journey: { include: { designer: { select: { environmentId: true, scopeHash: true, discoveryRevisionId: true } } } },
  analysisDecision: { include: { artifact: { select: { artifactJson: true, targetProjectId: true } } } },
  analysisRevision: { include: { artifact: { select: { artifactJson: true, targetProjectId: true } } } },
} as const
type Discovery = Prisma.QualityJourneyDiscoveryRevisionGetPayload<{ include: typeof include }>

function isUserApproval(row: Discovery) {
  const { analysisRevision: revision, analysisDecision: decision, targetProjectId, journeyId } = row
  return (
    decision.decision === 'APPROVED' &&
    decision.actor === 'USER' &&
    decision.analysisRevisionId === revision.id &&
    [decision, revision].every(
      part =>
        part.journeyId === journeyId &&
        part.contentHash === row.analysisRevisionContentHash &&
        part.artifact.targetProjectId === targetProjectId,
    )
  )
}

function approvedSource(row: Discovery) {
  if (!isUserApproval(row)) return
  const { analysisRevision: revision, analysisDecision: decision, targetProjectId, journeyId } = row
  const approval = JSON.parse(decision.artifact.artifactJson)
  const charter = analysisCharterSchema.parse(JSON.parse(revision.artifact.artifactJson))
  if (
    hashCanonical(approval) !== row.analysisApprovalContentHash ||
    hashCanonical(charter) !== revision.contentHash ||
    charter.targetProjectId !== targetProjectId ||
    charter.journeyId !== journeyId ||
    charter.analysisRevisionId !== revision.artifactRevisionId
  )
    return
  return { charter, target: approval.discoveryTarget }
}

async function projectDiscovery(db: PrismaClient, row: Discovery, environment: { id: string; name: string }) {
  const source = approvedSource(row)
  const { journey, journeyId, targetProjectId, analysisRevision: revision } = row
  if (!source || source.target?.environmentId !== environment.id || typeof source.target.locatorGroupId !== 'string')
    return []
  const { scopeHash } = await reviewedDesignContext(journey, row, environment.id, db)
  const group = await db.locatorGroup.findFirst({
    where: { id: source.target.locatorGroupId, targetProjectId, module: { targetProjectId, archivedAt: null } },
    select: { module: { select: { name: true, id: true } } },
  })
  if (!group) return []
  const shared = {
    feature: group.module.name,
    featureId: group.module.id,
    scope: scopeHash,
    environment: environment.name,
  }
  const facts: Evidence[] = source.charter.requirements.slice(0, 6).map(req => ({
    ...shared,
    kind: 'Approved requirement',
    id: 'requirement:' + revision.id + ':' + req.requirementId,
    subject: journeyId + '/' + req.requirementId,
    statement: req.statement.slice(0, 240),
    freshness: 'Current',
    source: 'Requirement review',
    href:
      '/knowledge/requirements/' + encodeURIComponent(revision.id) + '?project=' + encodeURIComponent(targetProjectId),
    revision: 'Revision ' + revision.revision,
    recordedAt: row.analysisDecision.createdAt.toISOString(),
  }))
  if (journey.designer?.scopeHash !== scopeHash || journey.designer.discoveryRevisionId !== row.id) return facts
  return facts.concat(await observations(db, row, shared))
}

async function observations(
  db: PrismaClient,
  row: Discovery,
  shared: Pick<Evidence, 'feature' | 'featureId' | 'scope' | 'environment'>,
) {
  const { journeyId, targetProjectId } = row
  const scopeHash = shared.scope
  const facts: Evidence[] = []
  const checks = await db.journeyVerification.findMany({
    where: { journeyId, targetProjectId, discoveryRevisionId: row.id, scopeHash, method: 'OWNED_CHROMIUM_V1' },
    select: {
      id: true,
      checkedAt: true,
      status: true,
      reason: true,
      claim: { select: { id: true, revision: true, subjectKey: true, subject: true, signal: true } },
    },
    orderBy: { checkedAt: 'desc' },
    take: 6,
  })
  for (const check of checks) {
    if (!check.claim) continue
    const verified = check.status === 'VERIFIED'
    facts.push({
      ...shared,
      kind: 'Observation',
      id: 'check:' + check.id,
      subject: check.claim.subjectKey,
      disputed: !verified,
      freshness: verified ? 'Current' : 'Stale',
      statement: verified
        ? (check.claim.subject + ' · ' + check.claim.signal).slice(0, 240)
        : 'Check unresolved · ' + check.reason,
      source: 'Journey evidence',
      href: '/quality-journeys/' + encodeURIComponent(journeyId) + '?project=' + encodeURIComponent(targetProjectId),
      revision: 'Claim ' + check.claim.revision + ' · ' + check.id.slice(0, 8),
      recordedAt: check.checkedAt.toISOString(),
    })
  }
  return facts
}

export async function journeyEvidence(db: PrismaClient, { projectId: targetProjectId, accountKey }: MemoryScope) {
  const facts: Evidence[] = []
  if (!accountKey) return { facts, limited: true }
  // This pilot has no environment picker. Refuse to blend signals when more than one scope is possible.
  const environments = await db.environment.findMany({
    where: { targetProjectId, archivedAt: null },
    select: { id: true, name: true },
    take: 2,
  })
  if (environments.length !== 1) return { facts, limited: true }
  const rows = await db.qualityJourneyDiscoveryRevision.findMany({
    where: {
      targetProjectId,
      invalidatedAt: null,
      supersededAt: null,
      analysisRevision: { targetProjectId },
      activeForJourney: { targetProjectId, managedWorkerProvider: 'CHATGPT', managedChatGptAccountKey: accountKey },
    },
    include,
    orderBy: { createdAt: 'desc' },
    take: 5,
  })
  let limited = rows.length === 5
  for (const row of rows.slice(0, 4)) {
    try {
      const current = await projectDiscovery(db, row, environments[0])
      if (!current.length || current.length >= 6) limited = true
      facts.push(...current)
    } catch {
      // A changed binding or invalid artifact does not make another project's evidence eligible.
      limited = true
    }
  }
  return { facts, limited }
}
