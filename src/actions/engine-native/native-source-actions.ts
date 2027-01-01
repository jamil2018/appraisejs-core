'use server'
import { z } from 'zod'
import prisma from '@/config/db-config'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { isIndependentNativePreview } from '@/services/coordinator/quality-journey-shared-resource-guard-service'
import { prepareSavedNativeScenarioInTransaction } from '@/services/engine-native/saved-scenario-source'
import { defaultNativeQualificationRoot, runSavedNativeQualification } from '@/services/engine-native/run-qualification'

const selection = z.object({ projectId: z.guid(), caseId: z.guid(), expectedUpdatedAt: z.iso.datetime() }).strict()
export async function prepareNativeSourceAction(input: unknown) {
  if (process.env.APPRAISE_ENGINE_NATIVE_REVIEW !== '1')
    return { ok: false as const, message: 'Native source review is not enabled.' }
  try {
    const value = selection.parse(input)
    const project = await requireActiveProjectForMutation(value.projectId)
    const prepared = await prisma.$transaction(async tx => {
      if (!(await isIndependentNativePreview(tx, project.id, value.caseId)))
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
      needsCredentialReview: prepared.artifact.stepMappings.some(
        m => m.action.id === 'browser.forms.fill.configured.credential',
      ),
      artifactHash: prepared.artifactHash,
      engine: prepared.artifact.engine,
      executableHash: prepared.artifact.executableHash,
      files: prepared.artifact.files.map(({ path, source }) => ({ path, source })),
    }
  } catch (error) {
    return { ok: false as const, message: error instanceof Error ? error.message : 'Native source preparation failed.' }
  }
}

export async function runNativeSourceQualificationAction(input: unknown) {
  try {
    const value = selection
      .extend({ artifactHash: z.string().regex(/^sha256:[a-f0-9]{64}$/), requestId: z.guid() })
      .parse(input)
    const project = await requireActiveProjectForMutation(value.projectId)
    const run = await runSavedNativeQualification({
      client: prisma,
      projectId: project.id,
      caseId: value.caseId,
      expectedUpdatedAt: new Date(value.expectedUpdatedAt),
      artifactHash: value.artifactHash,
      requestId: value.requestId,
      managedRoot: defaultNativeQualificationRoot(),
      createQualificationTestRun: true,
      requireCredentialTargetReview: true,
    })
    return { ok: true as const, ...run }
  } catch (error) {
    return { ok: false as const, message: error instanceof Error ? error.message : 'Native qualification failed.' }
  }
}
