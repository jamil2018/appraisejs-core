import type { Prisma } from '@prisma/client'

import prisma from '@/config/db-config'
import { journeyStartScope } from '@/services/environment/journey-browser-scope'
import { ServiceError } from '@/services/shared/errors'
import {
  effectiveDefaults,
  environmentFields,
  personalDefaultsSchema,
  nativePersonalDefaultsSchema,
  projectDefaultsSchema,
  type PersonalDefaults,
  type ProjectDefaults,
} from '@/lib/workspace-defaults/defaults'

type DefaultsReader = Pick<Prisma.TransactionClient, 'workspaceDefaults' | 'projectDefaults' | 'environment'>
const personalId = 'personal'

function parsed<T>(
  raw: string | undefined,
  schema: { safeParse(input: unknown): { success: true; data: T } | { success: false } },
): T | undefined {
  try {
    const result = schema.safeParse(raw ? JSON.parse(raw) : {})
    return result.success ? result.data : undefined
  } catch {
    return undefined
  }
}

export async function readPersonalDefaults(client: DefaultsReader = prisma): Promise<PersonalDefaults> {
  return (
    parsed(
      (await client.workspaceDefaults.findUnique({ where: { id: personalId } }))?.payload,
      nativePersonalDefaultsSchema,
    ) ?? {}
  )
}

async function unavailableEnvironments(
  client: Pick<Prisma.TransactionClient, 'environment'>,
  projectId: string,
  values: ProjectDefaults,
) {
  const ids = environmentFields.flatMap(key => (values[key] ? [values[key]] : []))
  if (!ids.length) return []
  const available = await client.environment.findMany({
    where: { targetProjectId: projectId, archivedAt: null, id: { in: ids } },
    select: { id: true, baseUrl: true, scopeVersion: true },
  })
  return environmentFields.filter(key => {
    if (!values[key]) return false
    const row = available.find(env => env.id === values[key])
    return !row || (key === 'journeyExplorationEnvironmentId' && !journeyStartScope(row))
  })
}

export async function readProjectDefaults(
  projectId: string,
  client: DefaultsReader = prisma,
): Promise<ProjectDefaults> {
  const row = await client.projectDefaults.findUnique({ where: { targetProjectId: projectId } })
  const values: ProjectDefaults = parsed(row?.payload, projectDefaultsSchema) ?? {}
  // Keep an explicit empty selection distinct from an inherited one until the user saves again.
  for (const key of await unavailableEnvironments(client, projectId, values)) values[key] = undefined
  return values
}

export async function readEffectiveDefaults(projectId: string, client: DefaultsReader = prisma) {
  const [personal, project] = await Promise.all([readPersonalDefaults(client), readProjectDefaults(projectId, client)])
  const merged = effectiveDefaults(personal, project)
  if (process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1') merged.autonomy = 'ASK'
  return merged
}

export async function savePersonalDefaults(input: unknown) {
  const schema =
    process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1' ? nativePersonalDefaultsSchema : personalDefaultsSchema
  const values = schema.parse(input)
  if (process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1' && values.autonomy === 'BALANCED')
    throw new ServiceError('Native Journeys require explicit approval and run permission.', 'VALIDATION')
  const payload = JSON.stringify(values)
  await prisma.workspaceDefaults.upsert({
    where: { id: personalId },
    create: { id: personalId, payload },
    update: { payload },
  })
}

export async function saveProjectDefaults(projectId: string, input: unknown) {
  const values = projectDefaultsSchema.parse(input)
  if (process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1' && values.autonomy === 'BALANCED')
    throw new ServiceError('Native Journeys require explicit approval and run permission.', 'VALIDATION')
  await prisma.$transaction(async tx => {
    const project = await tx.targetProject.findUnique({ where: { id: projectId }, select: { id: true } })
    if (!project) throw new ServiceError('Choose an existing project.', 'NOT_FOUND')
    const unavailable = await unavailableEnvironments(tx, projectId, values)
    if (unavailable.length)
      throw new ServiceError('Choose active, eligible environments belonging to this project.', 'VALIDATION')
    const payload = JSON.stringify(values)
    await tx.projectDefaults.upsert({
      where: { targetProjectId: projectId },
      create: { targetProjectId: projectId, payload },
      update: { payload },
    })
  })
}
