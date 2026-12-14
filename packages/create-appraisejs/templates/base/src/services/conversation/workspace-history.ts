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
}

export async function listWorkspaceHistory(
  projectId: string,
  query: string,
  page: number,
  client: PrismaClient = prisma,
  filter: HistoryFilter = 'all',
) {
  const term = query.trim().slice(0, workspaceHistoryQueryLimit)
  const offset = (page - 1) * workspaceHistoryPageSize
  // Select compact projections and apply the project predicate to each source before matching titles.
  const rows = await client.$queryRaw<WorkspaceHistoryItem[]>`
    WITH journey_titles AS (
      SELECT j.id, j.updatedAt, (
        SELECT r.contentJson FROM QualityJourneyRevision r
        WHERE r.journeyId = j.id ORDER BY r.revision ASC LIMIT 1
      ) AS brief
      FROM QualityJourney j WHERE j.targetProjectId = ${projectId} AND ${filter} IN ('all', 'journeys')
    ),
    history AS (
      SELECT c.id, 'chat' AS kind, c.updatedAt, c.title
      FROM ProjectConversation c
      WHERE c.targetProjectId = ${projectId} AND ${filter} IN ('all', 'chats')
        AND substr(coalesce(c.initialIdempotencyKey, ''), 1, ${journeyConversationPrefix.length}) <> ${journeyConversationPrefix}
        AND NOT EXISTS (
          SELECT 1 FROM QualityJourneyDraft d WHERE d.id = c.journeyDraftId
            AND d.targetProjectId = c.targetProjectId AND d.confirmedJourneyId IS NOT NULL
        )
      UNION ALL
      SELECT id, 'journey', updatedAt,
        coalesce(nullif(trim(CASE WHEN json_valid(brief)
          THEN json_extract(brief, '$.objective') END), ''), 'Untitled Journey')
      FROM journey_titles
    )
    SELECT id, kind, title FROM history
    WHERE instr(lower(title), lower(${term})) > 0
    ORDER BY updatedAt DESC, kind ASC, id ASC
    LIMIT ${workspaceHistoryPageSize + 1} OFFSET ${offset}
  `

  return { items: rows.slice(0, workspaceHistoryPageSize), hasMore: rows.length > workspaceHistoryPageSize }
}
