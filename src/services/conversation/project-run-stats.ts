import type { PrismaClient } from '@prisma/client'

import prisma from '@/config/db-config'
import type { ConversationRecord } from '@/lib/conversation/workspace-records'
import { formatDateTime } from '@/lib/utils'
import { getProjectRunOutcomes } from '@/services/dashboard/dashboard-service'
import { RECENT_PERIOD_DAYS } from '@/services/shared/constants'

/** Render a saved chat reply with navigable sources for the standard recent period. */
export async function answerProjectRunStats(
  targetProjectId: string,
  client: PrismaClient = prisma,
  through = new Date(),
) {
  const from = new Date(through)
  from.setUTCDate(from.getUTCDate() - RECENT_PERIOD_DAYS)
  const { projectName, total, counts, recent } = await getProjectRunOutcomes({ targetProjectId, from, through }, client)
  const outcomes = { days: RECENT_PERIOD_DAYS, total, counts }
  const summary = `In ${projectName}, ${total} ${total === 1 ? 'run' : 'runs'} completed in the past ${RECENT_PERIOD_DAYS} days (${formatDateTime(from)} to ${formatDateTime(through)}).`
  if (!total) return { outcomes, content: summary, records: [] }

  const records: ConversationRecord[] = recent.map(run => ({
    kind: 'TEST_RUN',
    id: run.id,
    title: run.name.trim().slice(0, 512) || 'Untitled run',
  }))
  const breakdown = Object.entries(counts)
    .map(([result, count]) => `${count} ${result.toLowerCase()}`)
    .join(', ')
  const limited = recent.length < total ? ` The ${recent.length} most recent runs are linked below.` : ''
  return { outcomes, content: `${summary} ${breakdown}.${limited}`, records }
}
