'use server'

import { z } from 'zod'
import { revalidatePath } from 'next/cache'
import prisma from '@/config/db-config'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { saveNativeSessionConfiguration } from '@/services/engine-native/native-session-authoring-service'

const inputSchema = z
  .object({
    projectId: z.guid(),
    caseId: z.guid(),
    expectedUpdatedAt: z.iso.datetime(),
    configuration: z.string().max(20000).nullable(),
  })
  .strict()

export async function saveNativeSessionResourcesAction(input: unknown) {
  if (process.env.APPRAISE_ENGINE_NATIVE_REVIEW !== '1')
    return { ok: false as const, message: 'Native source review is not enabled.' }
  try {
    const value = inputSchema.parse(input)
    const project = await requireActiveProjectForMutation(value.projectId)
    await prisma.$transaction(tx =>
      saveNativeSessionConfiguration(tx, {
        ...value,
        projectId: project.id,
        expectedUpdatedAt: new Date(value.expectedUpdatedAt),
      }),
    )
    revalidatePath('/test-cases/' + value.caseId)
    return { ok: true as const }
  } catch (error) {
    return {
      ok: false as const,
      message: error instanceof Error ? error.message : 'Native session resource configuration failed.',
    }
  }
}
