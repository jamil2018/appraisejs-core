'use server'

import { cookies } from 'next/headers'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { ACTIVE_PROJECT_COOKIE, requireActiveProjectForMutation } from '@/lib/active-project'
import { deriveCoordinatorProjectIdentity } from '@/lib/coordinator-api/project-identity'
import { ServiceError } from '@/services/shared/errors'
import {
  registerTargetProject,
  deleteTargetProject,
  renameTargetProject,
  resolveTargetProject,
  writeTargetProjectMarker,
} from '@/services/target-project/target-project-service'
import type { ActionResponse } from '@/types/form/actionHandler'

const localEnvironmentSchema = z
  .object({ name: z.string().trim().min(1).max(60), baseUrl: z.string().trim().max(2048) })
  .strict()
  .optional()

const registrationSchema = z.union([
  z
    .object({
      managedWorkspaceId: z.guid(),
      displayName: z.string().trim().min(1),
      description: z.string().trim().max(1000).optional(),
      automationFramework: z.literal('PLAYWRIGHT').optional(),
      environment: localEnvironmentSchema,
    })
    .strict(),
  z
    .object({
      url: z.string().trim().url(),
      displayName: z.string().trim().min(1).optional(),
      description: z.string().trim().max(1000).optional(),
      automationFramework: z.literal('PLAYWRIGHT').optional(),
    })
    .strict(),
])
const renameSchema = z.object({
  targetProjectId: z.guid(),
  displayName: z.string().trim().min(1),
  description: z.string().trim().max(1000).optional(),
})
const selectionSchema = z.object({ targetProjectId: z.guid() })
const deletionSchema = z.object({ targetProjectId: z.guid() })

function errorResponse(error: unknown, prefix: string): Pick<ActionResponse, 'status' | 'success' | 'message'> {
  const message = error instanceof Error ? error.message : String(error)
  const status = error instanceof ServiceError ? error.statusCode : 500
  return { status, success: false, message: `${prefix}: ${message}` }
}

export async function registerTargetProjectAction(
  input: unknown,
): Promise<ActionResponse & { data?: { targetProjectId: string } & Record<string, unknown> }> {
  try {
    const value = registrationSchema.parse(input)
    const targetProject = await registerTargetProject(value)
    const marker =
      targetProject.kind === 'LOCAL_WORKSPACE'
        ? await deriveCoordinatorProjectIdentity(process.cwd()).then(identity =>
            targetProject.canonicalPath === identity.canonicalProjectPath
              ? { status: 'skipped' as const }
              : writeTargetProjectMarker(targetProject, identity.projectFingerprint),
          )
        : { status: 'skipped' as const }

    const cookieStore = await cookies()
    cookieStore.set(ACTIVE_PROJECT_COOKIE, targetProject.id, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 24 * 365,
    })
    revalidatePath('/', 'layout')
    return { status: 200, success: true, data: { targetProjectId: targetProject.id, targetProject, marker } }
  } catch (error) {
    if (error instanceof z.ZodError) {
      const unsupported =
        typeof input === 'object' &&
        input !== null &&
        'automationFramework' in input &&
        input.automationFramework !== undefined &&
        input.automationFramework !== 'PLAYWRIGHT'
      return {
        status: 400,
        success: false,
        message: unsupported
          ? 'Playwright is the supported project automation framework.'
          : 'Enter a project name for a local app or a valid remote app URL.',
      }
    }
    return errorResponse(error, 'Project registration failed')
  }
}

export async function renameTargetProjectAction(input: unknown): Promise<ActionResponse> {
  try {
    const parsed = renameSchema.safeParse(input)
    if (!parsed.success)
      return { status: 400, success: false, message: 'Choose a project and enter a valid name and description.' }
    const value = parsed.data
    await requireActiveProjectForMutation(value.targetProjectId)
    const targetProject = await renameTargetProject(value)
    const marker =
      targetProject.kind === 'LOCAL_WORKSPACE'
        ? await deriveCoordinatorProjectIdentity(process.cwd()).then(identity =>
            targetProject.canonicalPath === identity.canonicalProjectPath
              ? { status: 'skipped' as const }
              : writeTargetProjectMarker(targetProject, identity.projectFingerprint),
          )
        : { status: 'skipped' as const }
    revalidatePath('/projects')
    return { status: 200, success: true, data: { targetProject, marker } }
  } catch (error) {
    return errorResponse(error, 'Project rename failed')
  }
}

export async function selectTargetProjectAction(input: unknown): Promise<ActionResponse> {
  try {
    const parsed = selectionSchema.safeParse(input)
    if (!parsed.success) return { status: 400, success: false, message: 'Choose a valid project.' }
    const value = parsed.data
    const project = await resolveTargetProject(value.targetProjectId)
    const cookieStore = await cookies()
    cookieStore.set(ACTIVE_PROJECT_COOKIE, project.id, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 24 * 365,
    })
    return { status: 200, success: true, data: { targetProjectId: project.id } }
  } catch (error) {
    return errorResponse(error, 'Project selection failed')
  }
}

export async function deleteTargetProjectAction(input: unknown): Promise<ActionResponse> {
  try {
    const parsed = deletionSchema.safeParse(input)
    if (!parsed.success) return { status: 400, success: false, message: 'Choose a valid project to remove.' }
    const value = parsed.data
    const targetProject = await deleteTargetProject(value.targetProjectId)
    const cookieStore = await cookies()
    if (cookieStore.get(ACTIVE_PROJECT_COOKIE)?.value === targetProject.id) {
      cookieStore.delete(ACTIVE_PROJECT_COOKIE)
    }
    revalidatePath('/', 'layout')
    revalidatePath('/projects')
    return { status: 200, success: true, data: { targetProjectId: targetProject.id } }
  } catch (error) {
    if (
      error instanceof ServiceError &&
      error.details?.protocol === 'M06_TARGET_DELETION_EFFECTS_V1' &&
      ['TAG_RUNTIME_HISTORY', 'RUN_CASE_HISTORY', 'TARGET_RUNTIME_HISTORY'].includes(String(error.details.reason))
    )
      return {
        ...errorResponse(error, 'Project removal failed'),
        message:
          'Project removal is blocked because this project has test-run history or links that Appraise preserves. Open Runs to check any active run. Finishing or cancelling a run does not clear its history; keep this project and register a new one for future work.',
      }
    return errorResponse(error, 'Project removal failed')
  }
}
