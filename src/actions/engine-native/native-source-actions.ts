'use server'
import { z } from 'zod'
import prisma from '@/config/db-config'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { isOutsideJourneys } from '@/services/coordinator/quality-journey-shared-resource-guard-service'
import { prepareSavedNativeScenarioInTransaction } from '@/services/engine-native/saved-scenario-source'

const selection = z.object({ projectId: z.guid(), caseId: z.guid(), expectedUpdatedAt: z.iso.datetime() }).strict()
export async function prepareNativeSourceAction(input: unknown) {
  if (process.env.APPRAISE_ENGINE_NATIVE_REVIEW !== '1')
    return { ok: false as const, message: 'Native source review is not enabled.' }
  try {
    const value = selection.parse(input)
    const project = await requireActiveProjectForMutation(value.projectId)
    const prepared = await prisma.$transaction(async tx => {
      if (!(await isOutsideJourneys(tx, project.id, { kind: 'TEST_CASE', resourceId: value.caseId })))
        throw new Error(
          'Prepare Journey-owned tests using their reviewed Journey scope. This preview is for independent saved cases.',
        )
      return prepareSavedNativeScenarioInTransaction(tx, {
        projectId: project.id,
        caseId: value.caseId,
        expectedUpdatedAt: new Date(value.expectedUpdatedAt),
      })
    })
    return {
      ok: true as const,
      artifactHash: prepared.artifactHash,
      engine: prepared.artifact.engine,
      executableHash: prepared.artifact.executableHash,
      files: prepared.artifact.files.map(({ path, source }) => ({ path, source })),
    }
  } catch (error) {
    return { ok: false as const, message: error instanceof Error ? error.message : 'Native source preparation failed.' }
  }
}
