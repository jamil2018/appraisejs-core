import { workspaceTitle } from '@/lib/conversation/workspace-title'
import {
  managedWorkerProviderSchema,
  type ManagedWorkerProvider,
} from '@/lib/quality-journey/managed-worker-preferences'
import type { PrismaClient } from '@prisma/client'

import prisma from '@/config/db-config'
import { journeyConversationPrefix } from '@/lib/conversation/journey-thread'
import {
  type HistoryFilter,
  workspaceHistoryPageSize,
  workspaceHistoryQueryLimit,
} from '@/lib/conversation/workspace-history'

export { workspaceHistoryPageSize }

export type WorkspaceHistoryItem = {
  id: string
  kind: 'chat' | 'journey'
  title: string
  provider?: ManagedWorkerProvider
}

// SQLite lower() folds ASCII only. For non-ASCII searches, compare in
// bounded batches on the server, using the same casing rules as titles.
async function matchingThreads(client: PrismaClient, ids: string[], term: string) {
  const remaining = new Set(ids)
  const found = new Set<string>()
  let after: string | undefined
  while (remaining.size) {
    const messages: { id: string; conversationId: string; content: string }[] =
      await client.projectConversationMessage.findMany({
        where: { conversationId: { in: [...remaining] }, ...(after && { id: { gt: after } }) },
        select: { id: true, conversationId: true, content: true },
        orderBy: { id: 'asc' },
        take: 64,
      })
    for (const message of messages) {
      if (!message.content.toLowerCase().includes(term)) continue
      found.add(message.conversationId)
      remaining.delete(message.conversationId)
    }
    if (messages.length < 64) break
    after = messages.at(-1)?.id
  }
  return found
}

export async function listWorkspaceHistory(
  projectId: string,
  query: string,
  page: number,
  client: PrismaClient = prisma,
  filter: HistoryFilter = 'all',
) {
  const term = query.trim().slice(0, workspaceHistoryQueryLimit).toLowerCase()
  // Two non-ASCII characters lowercase to sequences containing ASCII in JS.
  // Match both in the SQLite path, retaining the combining dot on capital İ.
  const unicode = /[^\u0000-\u007f]/u.test(term)
  const offset = (page - 1) * workspaceHistoryPageSize
  // Older titles are synthesized at read time. Page compact project-scoped
  // rows in bounded batches. Only check saved message content after paging,
  // and return a match flag so message text never enters the history response.
  const items: WorkspaceHistoryItem[] = []
  let skip = term ? offset : 0
  const batch = term ? 128 : workspaceHistoryPageSize + 1
  for (let cursor = term ? 0 : offset; ; cursor += batch) {
    const rows = await client.$queryRaw<
      Array<{
        id: string
        kind: 'chat' | 'journey'
        title: string
        provider: string | null
        original: string | null
        threadId: string | null
        bodyMatch: number | bigint
      }>
    >`
    WITH journey_titles AS (
      SELECT j.id, j.updatedAt, CASE WHEN j.hostingMode='APP_SERVER_LOCAL_V1' THEN j.managedWorkerProvider END provider,
        (SELECT c.id FROM ProjectConversation c WHERE c.targetProjectId=j.targetProjectId AND
          (c.initialIdempotencyKey=${journeyConversationPrefix} || j.id OR c.journeyDraftId=(SELECT d.id FROM QualityJourneyDraft d WHERE d.confirmedJourneyId=j.id AND d.targetProjectId=j.targetProjectId)) LIMIT 1) threadId,
        (
        SELECT r.contentJson FROM QualityJourneyRevision r
        WHERE r.journeyId = j.id ORDER BY r.revision ASC LIMIT 1
      ) AS brief
      FROM QualityJourney j WHERE j.targetProjectId = ${projectId} AND ${filter} IN ('all', 'journeys')
    ),
    history AS (
      SELECT c.id, 'chat' AS kind, c.updatedAt, c.title, CASE WHEN json_valid(c.replySelectionJson) THEN json_extract(c.replySelectionJson,'$.provider') END provider,NULL original,c.id threadId
      FROM ProjectConversation c
      WHERE c.targetProjectId = ${projectId} AND ${filter} IN ('all', 'chats')
        AND substr(coalesce(c.initialIdempotencyKey, ''), 1, ${journeyConversationPrefix.length}) <> ${journeyConversationPrefix}
        AND NOT EXISTS (
          SELECT 1 FROM QualityJourneyDraft d WHERE d.id = c.journeyDraftId
            AND d.targetProjectId = c.targetProjectId AND d.confirmedJourneyId IS NOT NULL
        )
      UNION ALL
      SELECT j.id, 'journey', j.updatedAt, coalesce(c.title,
        coalesce(nullif(trim(CASE WHEN json_valid(brief)
          THEN json_extract(brief, '$.objective') END), ''), 'Untitled Journey')), provider,CASE WHEN json_valid(brief) THEN json_extract(brief,'$.objective') END, j.threadId
      FROM journey_titles j LEFT JOIN ProjectConversation c ON c.id = j.threadId
    )
    SELECT h.id, h.kind, h.title, h.provider, h.original, h.threadId,
      CASE WHEN ${unicode || !term} THEN 0
        ELSE EXISTS (
          SELECT 1 FROM ProjectConversationMessage m
          WHERE m.conversationId = h.threadId AND instr(lower(replace(replace(m.content, 'K', 'k'), 'İ', 'i' || char(775))), ${term}) > 0
        )
      END AS bodyMatch
    FROM (
      SELECT * FROM history ORDER BY updatedAt DESC, kind ASC, id ASC
      LIMIT ${batch} OFFSET ${cursor}
    ) h
    ORDER BY h.updatedAt DESC, h.kind ASC, h.id ASC
  `
    const matching = unicode
      ? await matchingThreads(
          client,
          rows.flatMap(row => (row.threadId ? [row.threadId] : [])),
          term,
        )
      : null
    for (const row of rows) {
      const title = workspaceTitle(row.title, row.kind === 'chat' ? 'Chat' : 'Quality Journey')
      if (
        term &&
        !row.bodyMatch &&
        !(row.threadId && matching?.has(row.threadId)) &&
        ![title, row.title, row.original].some(value => typeof value === 'string' && value.toLowerCase().includes(term))
      )
        continue
      if (skip > 0) {
        skip--
        continue
      }
      if (items.length === workspaceHistoryPageSize) return { items, hasMore: true }
      const provider = managedWorkerProviderSchema.safeParse(row.provider).data
      items.push({ kind: row.kind, id: row.id, title, ...(provider && { provider }) })
    }
    if (rows.length < batch || !term) return { items, hasMore: false }
  }
}
