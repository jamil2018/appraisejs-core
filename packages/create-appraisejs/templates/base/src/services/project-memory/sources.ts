import { frozenResults } from './frozen-results'
import type { Prisma } from '@prisma/client'
import { chatCaptureMarker } from '@/lib/conversation/chat-capture-marker'
import { captureScope, historyScope } from '@/services/conversation/chat-history'
import { createHash } from 'node:crypto'
import { digest, publicText, routeSchema } from './contracts'
import type { Source } from './types'

type DB = Prisma.TransactionClient
export async function chatSources(
  db: DB,
  projectId: string,
  accountKey?: string,
  linkedIds?: string[],
  replyId?: string,
) {
  if (!accountKey) return []
  const scope = historyScope('CHATGPT', createHash('sha256').update(accountKey).digest('hex'))
  const filter = {
    conversation: { targetProjectId: projectId },
    contextJson: null,
    caseDeletionReviewJson: null,
  }
  const user = { ...filter, role: 'USER' as const, recordsJson: null }
  // A picker limit must never retire a confirmed claim or hide an older conflict.
  const linked =
    linkedIds &&
    (await db.projectConversationMessage.findMany({
      where: { ...user, id: { in: linkedIds } },
      select: { conversationId: true, turnId: true, ordinal: true },
    }))
  if (linked && !linked.length) return []
  const completed = await db.projectConversationMessage.findMany({
    where: {
      ...filter,
      id: replyId,
      role: 'APPRAISE',
      OR: linked?.map(({ conversationId, turnId, ordinal }) => ({ conversationId, turnId, ordinal: ordinal + 1 })),
      AND: [
        {
          OR: [
            { recordsJson: null, chatTurn: { state: 'completed', historyScope: scope } },
            { recordsJson: { not: null }, chatTurn: { state: 'completed', historyScope: captureScope(scope) } },
          ],
        },
      ],
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { conversationId: true, turnId: true, ordinal: true, recordsJson: true },
    take: linked?.length ?? 40,
  })
  if (!completed.length) return []
  const rows = await db.projectConversationMessage.findMany({
    where: {
      ...user,
      OR: completed.map(({ conversationId, turnId, ordinal }) => ({ conversationId, turnId, ordinal: ordinal - 1 })),
    },
    select: { id: true, content: true, conversationId: true, ordinal: true },
    orderBy: { createdAt: 'desc' },
    take: linked?.length ?? 40,
  })
  return rows
    .filter(r => {
      const reply = completed.find(c => c.conversationId === r.conversationId && c.ordinal === r.ordinal + 1)
      return reply?.recordsJson === null || reply?.recordsJson === JSON.stringify([chatCaptureMarker(r.id)])
    })
    .filter(r => publicText(r.content) && r.content.length <= 800 && !r.content.startsWith('/'))
    .map(r => ({ id: r.id, text: r.content, conversation: r.conversationId }))
}

// A single typed navigation has a definite target. Never guess from prose,
// absolute URLs, dynamic inputs, or a flow which can cross multiple pages.
function caseRoute(steps: { invocationJson: string }[]) {
  if (steps.length !== 1) return ''
  try {
    const invocation = JSON.parse(steps[0].invocationJson)
    if (invocation?.step?.id !== 'browser.navigation.goto') return ''
    const route = routeSchema.safeParse(invocation.inputs?.url)
    return route.success ? route.data : ''
  } catch {
    return ''
  }
}

export async function caseSources(
  db: DB,
  targetProjectId: string,
  caseId?: string,
  onLimit?: () => void,
): Promise<Source[]> {
  const rows = await db.testCase.findMany({
    where: { targetProjectId, archivedAt: null, ...(caseId ? { id: caseId } : {}) },
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    take: 61,
    select: {
      id: true,
      title: true,
      updatedAt: true,
      archiveVersion: true,
      // A changed third or later invocation must also retire dependent evidence.
      steps: { select: { invocationJson: true }, orderBy: [{ order: 'asc' }, { id: 'asc' }], take: 101 },
      TestSuite: {
        where: { targetProjectId, archivedAt: null, module: { targetProjectId, archivedAt: null } },
        orderBy: { id: 'asc' },
        take: 2,
        select: { module: { select: { name: true, id: true } } },
      },
    },
  })
  return rows.flatMap(row => {
    const [first, second] = row.TestSuite
    if (row.steps.length > 100) onLimit?.()
    if (!first || second || row.steps.length > 100) return []
    return [
      {
        kind: 'TEST' as const,
        sourceId: row.id,
        revision: digest(row.updatedAt, row.title, row.archiveVersion, first.module, row.steps),
        subject: first.module.name,
        property: 'Test intent',
        value: row.title,
        environmentId: '',
        route: caseRoute(row.steps),
        mode: 'UNKNOWN' as const,
        href: '/test-cases/' + encodeURIComponent(row.id) + '?project=' + encodeURIComponent(targetProjectId),
        group: row.id,
        recordedAt: row.updatedAt,
      },
    ]
  })
}

// Only final, healthy run records. Historical outcomes are never used as the expected result.
export async function runSources(db: DB, targetProjectId: string): Promise<Source[]> {
  const rows = await db.testRunTestCase.findMany({
    where: {
      testRun: {
        targetProjectId,
        completedAt: { not: null },
        evidenceHealth: 'valid',
        environment: { targetProjectId, archivedAt: null },
      },
      testCase: { targetProjectId, archivedAt: null },
      result: { in: ['PASSED', 'FAILED'] },
    },
    orderBy: [{ testRun: { completedAt: 'desc' } }, { id: 'asc' }],
    take: 21,
    select: {
      id: true,
      result: true,
      testRun: {
        select: {
          id: true,
          completedAt: true,
          intent: true,
          environmentId: true,
          environmentSnapshotVersion: true,
          environment: { select: { scopeVersion: true } },
        },
      },
    },
  })
  const ids = rows.flatMap(({ testRun }) => (testRun.intent === 'QUALITY_JOURNEY' ? [testRun.id] : []))
  const sealed = await frozenResults(db, targetProjectId, ids)
  return rows.flatMap(({ testRun: run, ...row }) => {
    const binding = sealed.get(row.id)
    const result = digest(run.id, run.completedAt, row.result)
    if (run.environment.scopeVersion !== run.environmentSnapshotVersion || !run.completedAt) return []
    return [
      {
        kind: 'RESULT' as const,
        observedKey: binding?.key,
        executionRevision: binding?.snapshot,
        outcomeRevision: binding ? result : undefined,
        sourceId: row.id,
        revision: binding ? digest(result, binding) : result,
        subject: 'Saved test',
        property: 'Historical outcome',
        value: row.result,
        environmentId: run.environmentId,
        route: '',
        mode: 'UNKNOWN' as const,
        href: '/test-runs/' + encodeURIComponent(run.id) + '?project=' + encodeURIComponent(targetProjectId),
        group: run.id,
        recordedAt: run.completedAt,
      },
    ]
  })
}
