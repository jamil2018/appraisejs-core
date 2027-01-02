'use server'

import prisma from '@/config/db-config'
import { randomUUID } from 'node:crypto'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { registerTargetProjectAction, selectTargetProjectAction } from '@/actions/target-project/target-project-actions'
import { normalizedLoopbackOrigin } from '@/services/environment/environment-origin-reservation'
import { parseFirstTestAddress, readFirstTestPage } from '@/services/first-test/first-test-page'
import { createFirstTestRun, findFirstTestTarget, saveFirstTest } from '@/services/first-test/first-test-service'
import { ServiceError } from '@/services/shared/errors'
import { RuntimeCapsuleTestRunService } from '@/services/test-run/runtime-capsule-test-run-service'

const firstTestSchema = z
  .object({
    address: z.string().max(2048),
    targetProjectId: z.guid().optional(),
    automationFramework: z.enum(['PLAYWRIGHT', 'SELENIUM']).optional(),
  })
  .strict()

type FirstTestResult =
  | { success: true; projectId: string; testRunId: string; testCaseId?: never }
  | { success: true; projectId: string; testCaseId: string; testRunId?: never }
  | { success: false; error: string }

async function registerFirstTestTarget(origin: string, automationFramework: 'PLAYWRIGHT' | 'SELENIUM' = 'PLAYWRIGHT') {
  const local = normalizedLoopbackOrigin(origin) !== null
  const registered = await registerTargetProjectAction({
    automationFramework,
    displayName: new URL(origin).host,
    ...(local
      ? { managedWorkspaceId: randomUUID(), environment: { name: 'Local', baseUrl: origin } }
      : { url: origin }),
  })
  const target = registered.success && (await findFirstTestTarget(origin, registered.data?.targetProjectId))
  if (!target) throw new ServiceError(registered.message ?? 'Couldn’t register this site.', 'CONFLICT')
  return target
}

/** Turn a pasted address into a saved, running test. No AI provider is involved. */
export async function createFirstTestAction(input: unknown): Promise<FirstTestResult> {
  const parsed = firstTestSchema.safeParse(input)
  if (!parsed.success) return { success: false, error: 'Enter a web address, for example https://example.com.' }
  try {
    // Read the page first, so an address that doesn't open leaves nothing behind.
    const page = await readFirstTestPage(parseFirstTestAddress(parsed.data.address))
    const existing = await findFirstTestTarget(page.origin, parsed.data.targetProjectId)
    const native = process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1'
    if (existing && native && parsed.data.automationFramework) {
      const project = await prisma.targetProject.findUniqueOrThrow({
        where: { id: existing.projectId },
        select: { automationFramework: true },
      })
      if (project.automationFramework !== parsed.data.automationFramework)
        throw new ServiceError(
          'This site already belongs to a project with a different engine. Open that project to review its tests.',
          'CONFLICT',
          409,
        )
    }
    if (existing) await selectTargetProjectAction({ targetProjectId: existing.projectId })
    const target =
      existing ?? (await registerFirstTestTarget(page.origin, native ? parsed.data.automationFramework : 'PLAYWRIGHT'))
    const saved = await saveFirstTest(page, target.projectId)
    if (native) {
      // The first executable revision is reviewed on the saved test, with the
      // selected project engine. Do not start or prepare a legacy capsule.
      revalidatePath('/', 'layout')
      return { success: true, projectId: target.projectId, testCaseId: saved.testCaseId }
    }
    const run = await createFirstTestRun(target, saved)
    await new RuntimeCapsuleTestRunService().startIndependentAuthored({ testRunDbId: run.id })
    revalidatePath('/', 'layout')
    return { success: true, projectId: target.projectId, testRunId: run.id }
  } catch (error) {
    if (error instanceof ServiceError) return { success: false, error: error.message }
    console.error('Error creating the first test:', error)
    return { success: false, error: 'Couldn’t create the test. Try again.' }
  }
}
