'use server'
import { after } from 'next/server'
import { z } from 'zod'
import prisma from '@/config/db-config'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { investigation } from '@/services/coordinator/investigation-service'

export async function investigationAction(input: {
  journeyId: string
  reportId: string
  scenarioId?: string
  mode: 'read' | 'start' | 'retry'
}) {
  const { journeyId, reportId, scenarioId, mode } = z
    .object({
      journeyId: z.string().min(1).max(256),
      reportId: z.string().min(1).max(256),
      scenarioId: z.string().min(1).max(256).optional(),
      mode: z.enum(['read', 'start', 'retry']),
    })
    .strict()
    .parse(input)
  const { id: targetProjectId } = await requireActiveProjectForMutation()
  return investigation(prisma, { journeyId, reportId, targetProjectId, scenarioId }, mode, task => after(task))
}
