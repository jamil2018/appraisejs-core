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

export async function listWorkspaceHistory(
  projectId: string,
  query: string,
  page: number,
  client: PrismaClient = prisma,
  filter: HistoryFilter = 'all',
) {
  const term = query.trim().slice(0, workspaceHistoryQueryLimit).toLowerCase()
  const offset = (page - 1) * workspaceHistoryPageSize
  // Older titles are synthesized at read time. Page compact project-scoped
  // rows in bounded batches so both the displayed label and brief can match.
  const items: WorkspaceHistoryItem[] = []
  let skip = term ? offset : 0
  const batch = term ? 128 : workspaceHistoryPageSize + 1
  for (let cursor = term ? 0 : offset; ; cursor += batch) {
    const rows = await client.$queryRaw<
      Array<{ id: string; kind: 'chat' | 'journey'; title: string; provider: string | null; original: string | null }>
    >`
    WITH journey_titles AS (
      SELECT j.id, j.updatedAt, CASE WHEN j.hostingMode='APP_SERVER_LOCAL_V1' THEN j.managedWorkerProvider END provider,
        (SELECT c.title FROM ProjectConversation c WHERE c.targetProjectId=j.targetProjectId AND
          (c.initialIdempotencyKey=${journeyConversationPrefix} || j.id OR c.journeyDraftId=(SELECT d.id FROM QualityJourneyDraft d WHERE d.confirmedJourneyId=j.id AND d.targetProjectId=j.targetProjectId)) LIMIT 1) saved,
        (
        SELECT r.contentJson FROM QualityJourneyRevision r
        WHERE r.journeyId = j.id ORDER BY r.revision ASC LIMIT 1
      ) AS brief
      FROM QualityJourney j WHERE j.targetProjectId = ${projectId} AND ${filter} IN ('all', 'journeys')
    ),
    history AS (
      SELECT c.id, 'chat' AS kind, c.updatedAt, c.title, CASE WHEN json_valid(c.replySelectionJson) THEN json_extract(c.replySelectionJson,'$.provider') END provider,NULL original
      FROM ProjectConversation c
      WHERE c.targetProjectId = ${projectId} AND ${filter} IN ('all', 'chats')
        AND substr(coalesce(c.initialIdempotencyKey, ''), 1, ${journeyConversationPrefix.length}) <> ${journeyConversationPrefix}
        AND NOT EXISTS (
          SELECT 1 FROM QualityJourneyDraft d WHERE d.id = c.journeyDraftId
            AND d.targetProjectId = c.targetProjectId AND d.confirmedJourneyId IS NOT NULL
        )
      UNION ALL
      SELECT id, 'journey', updatedAt, coalesce(saved,
        coalesce(nullif(trim(CASE WHEN json_valid(brief)
          THEN json_extract(brief, '$.objective') END), ''), 'Untitled Journey')), provider,CASE WHEN json_valid(brief) THEN json_extract(brief,'$.objective') END
      FROM journey_titles
    )
    SELECT id, kind, title,provider,original FROM history
    ORDER BY updatedAt DESC, kind ASC, id ASC
    LIMIT ${batch} OFFSET ${cursor}
  `
    for (const row of rows) {
      const title = workspaceTitle(row.title, row.kind === 'chat' ? 'Chat' : 'Quality Journey')
      if (
        term &&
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
