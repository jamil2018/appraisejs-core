'use server'

import { cookies } from 'next/headers'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { ACTIVE_PROJECT_COOKIE, requireActiveProjectForMutation } from '@/lib/active-project'
import { deriveCoordinatorProjectIdentity } from '@/lib/coordinator-api/project-identity'
import { selectUnconfiguredProjectEngine } from '@/services/engine-native/project-engine-selection'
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
      automationFramework: z.enum(['PLAYWRIGHT', 'SELENIUM']).optional(),
      environment: localEnvironmentSchema,
    })
    .strict(),
  z
    .object({
      url: z.string().trim().url(),
      displayName: z.string().trim().min(1).optional(),
      description: z.string().trim().max(1000).optional(),
      automationFramework: z.enum(['PLAYWRIGHT', 'SELENIUM']).optional(),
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
  const detail = /attempt to write a readonly database/i.test(message)
    ? 'The Appraise database is read-only. Check that the database file and its folder are writable, then try again.'
    : message
  return { status, success: false, message: `${prefix}: ${detail}` }
}

export async function registerTargetProjectAction(
  input: unknown,
): Promise<ActionResponse & { data?: { targetProjectId: string } & Record<string, unknown> }> {
  try {
    const value = registrationSchema.parse(input)
    if (value.automationFramework === 'SELENIUM' && process.env.APPRAISE_ENGINE_NATIVE_REVIEW !== '1')
      return { status: 400, success: false, message: 'Playwright is the supported project automation framework.' }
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
          ? process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1'
            ? 'Choose Playwright or Selenium and check the project details.'
            : 'Playwright is the supported project automation framework.'
          : 'Enter a project name for a local app or a valid remote app URL.',
      }
    }
    return errorResponse(error, 'Project registration failed')
  }
}

export async function selectNativeProjectEngineAction(input: unknown): Promise<ActionResponse> {
  try {
    if (process.env.APPRAISE_ENGINE_NATIVE_REVIEW !== '1')
      throw new ServiceError('Native engine selection is not enabled.', 'CONFLICT', 409)
    const value = z
      .object({ targetProjectId: z.guid(), automationFramework: z.enum(['PLAYWRIGHT', 'SELENIUM']) })
      .strict()
      .parse(input)
    await requireActiveProjectForMutation(value.targetProjectId)
    const targetProject = await selectUnconfiguredProjectEngine(value.targetProjectId, value.automationFramework)
    revalidatePath('/', 'layout')
    return { status: 200, success: true, data: { targetProject } }
  } catch (error) {
    return errorResponse(error, 'Engine selection failed')
  }
}

export async function renameTargetProjectAction(input: unknown): Promise<ActionResponse> {
  try {
    const value = renameSchema.parse(input)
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

/** Edits only project metadata from the global selector, including a project that is not active. */
export async function renameProjectMetadataFromSelectorAction(input: unknown): Promise<ActionResponse> {
  try {
    const value = renameSchema.parse(input)
    const targetProject = await renameTargetProject(value)
    revalidatePath('/', 'layout')
    return { status: 200, success: true, data: { targetProject } }
  } catch (error) {
    return errorResponse(error, 'Project rename failed')
  }
}

export async function selectTargetProjectAction(input: unknown): Promise<ActionResponse> {
  try {
    const value = selectionSchema.parse(input)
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
    const value = deletionSchema.parse(input)
    const targetProject = await deleteTargetProject(value.targetProjectId)
    const cookieStore = await cookies()
    if (cookieStore.get(ACTIVE_PROJECT_COOKIE)?.value === targetProject.id) {
      cookieStore.delete(ACTIVE_PROJECT_COOKIE)
    }
    revalidatePath('/', 'layout')
    revalidatePath('/projects')
    return { status: 200, success: true, data: { targetProjectId: targetProject.id } }
  } catch (error) {
    return errorResponse(error, 'Project removal failed')
  }
}
