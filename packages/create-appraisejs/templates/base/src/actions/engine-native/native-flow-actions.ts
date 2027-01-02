'use server'
import { z } from 'zod'
import { revalidatePath } from 'next/cache'
import prisma from '@/config/db-config'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { saveIndependentNativeFlow } from '@/services/engine-native/native-scenario-flow-service'

export async function saveNativeFlowAction(input: unknown) {
  if (
    process.env.APPRAISE_ENGINE_NATIVE_REVIEW !== '1' ||
    process.env.APPRAISE_ENGINE_NATIVE_INDEPENDENT_TARGETS !== '1'
  )
    return { ok: false as const, message: 'Independent native flow authoring is not enabled.' }
  try {
    const value = z
      .object({
        projectId: z.guid(),
        caseId: z.guid(),
        expectedUpdatedAt: z.iso.datetime(),
        flowText: z.string().max(65536).nullable(),
      })
      .strict()
      .parse(input)
    const project = await requireActiveProjectForMutation(value.projectId)
    if (!project.automationFramework) throw Error('Choose a native engine first.')
    const saved = await prisma.$transaction(tx =>
      saveIndependentNativeFlow(tx, {
        ...value,
        projectId: project.id,
        expectedUpdatedAt: new Date(value.expectedUpdatedAt),
      }),
    )
    revalidatePath('/test-cases/' + value.caseId)
    return { ok: true as const, ...saved }
  } catch (error) {
    return { ok: false as const, message: error instanceof Error ? error.message : 'Native flow authoring failed.' }
  }
}
