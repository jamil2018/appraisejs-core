import { createHash } from 'node:crypto'
import type { PrismaClient } from '@prisma/client'
import prisma from '@/config/db-config'
import { historyScope } from '@/services/conversation/chat-history'
import { consolidate, monetaryAssertion, type Evidence } from './facts'
import { journeyEvidence } from './journeys'
import type { Feature, MemoryScope, MemoryResult } from './types'

const windowSize = 40

// A read-through projection. The immutable turn remains the audit record, including after a correction.
async function assertions(db: PrismaClient, scope: MemoryScope, features: (Feature & { updatedAt: Date })[]) {
  const facts: Evidence[] = []
  if (!scope.accountKey) return { facts, limited: true }
  const account = historyScope('CHATGPT', createHash('sha256').update(scope.accountKey).digest('hex'))
  const eligible = {
    contextJson: null,
    recordsJson: null,
    caseDeletionReviewJson: null,
    conversation: { targetProjectId: scope.projectId },
  }
  const answers = await db.projectConversationMessage.findMany({
    where: { ...eligible, role: 'APPRAISE', chatTurn: { state: 'completed', historyScope: account } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: windowSize + 1,
    select: { conversationId: true, ordinal: true, turnId: true },
  })
  const requests = await db.projectConversationMessage.findMany({
    where: {
      ...eligible,
      role: 'USER',
      OR: answers
        .slice(0, windowSize)
        .map(({ conversationId, ordinal, turnId }) => ({ conversationId, ordinal: ordinal - 1, turnId })),
    },
    select: { id: true, conversationId: true, ordinal: true, content: true, createdAt: true },
    orderBy: [{ createdAt: 'asc' }, { ordinal: 'asc' }],
    take: windowSize,
  })
  for (const request of requests) {
    const parsed = monetaryAssertion(
      request.content,
      features.filter(feature => feature.updatedAt <= request.createdAt),
    )
    if (!parsed) continue
    facts.push({
      kind: 'User assertion',
      id: 'chat:' + request.id,
      feature: parsed.feature.name,
      featureId: parsed.feature.id,
      subject: parsed.subject,
      scope: scope.projectId + '/' + account,
      correction: parsed.correction,
      statement: parsed.statement,
      freshness: 'Current',
      source: 'Chat',
      href:
        '/conversations/' +
        encodeURIComponent(request.conversationId) +
        '?project=' +
        encodeURIComponent(scope.projectId),
      revision: 'Message ' + request.ordinal,
      recordedAt: request.createdAt.toISOString(),
    })
  }
  return { facts, limited: answers.length > windowSize }
}

async function authoredCases(db: PrismaClient, targetProjectId: string) {
  const rows = await db.testCase.findMany({
    where: { targetProjectId, archivedAt: null },
    select: {
      id: true,
      title: true,
      updatedAt: true,
      TestSuite: {
        where: { targetProjectId, archivedAt: null, module: { targetProjectId, archivedAt: null } },
        select: { module: { select: { id: true, name: true } } },
        take: 2,
      },
    },
    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
    take: windowSize + 1,
  })
  const facts: Evidence[] = []
  for (const row of rows.slice(0, windowSize)) {
    const [first, other] = row.TestSuite
    if (!first || other) continue
    const stamp = row.updatedAt.toISOString()
    facts.push({
      kind: 'Test intent',
      id: 'case:' + row.id + ':' + stamp,
      feature: first.module.name,
      featureId: first.module.id,
      scope: targetProjectId,
      subject: row.id,
      statement: row.title.slice(0, 240),
      freshness: 'Current',
      source: 'Saved scenario',
      href: '/test-cases/' + encodeURIComponent(row.id) + '?project=' + encodeURIComponent(targetProjectId),
      revision: 'Edited ' + stamp.slice(0, 10),
      recordedAt: stamp,
    })
  }
  return { facts, limited: rows.length > windowSize }
}

export async function readProjectMemory(scope: MemoryScope, db: PrismaClient = prisma): Promise<MemoryResult> {
  const features = await db.module.findMany({
    where: { targetProjectId: scope.projectId, archivedAt: null },
    select: { id: true, name: true, updatedAt: true },
    orderBy: { id: 'asc' },
    take: windowSize + 1,
  })
  // Never guess from a partial module list. A longer or ambiguous name could change attribution.
  const overflow = features.length > windowSize
  const sources = await Promise.all([
    assertions(db, scope, overflow ? [] : features),
    authoredCases(db, scope.projectId),
    journeyEvidence(db, scope),
  ])
  const facts = consolidate(sources.flatMap(source => source.facts))
  return {
    facts: facts.slice(0, windowSize),
    limited: overflow || facts.length > windowSize || sources.some(source => source.limited),
  }
}
