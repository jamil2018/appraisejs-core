import prisma from '@/config/db-config'
import {
  effectiveDefaults,
  environmentFields,
  personalDefaultsSchema,
  projectDefaultsSchema,
  type PersonalDefaults,
  type ProjectDefaults,
} from '@/lib/workspace-defaults/defaults'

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

export async function readPersonalDefaults(): Promise<PersonalDefaults> {
  return (
    parsed(
      (await prisma.workspaceDefaults.findUnique({ where: { id: personalId } }))?.payload,
      personalDefaultsSchema,
    ) ?? {}
  )
}

export async function readProjectDefaults(projectId: string): Promise<ProjectDefaults> {
  return (
    parsed(
      (await prisma.projectDefaults.findUnique({ where: { targetProjectId: projectId } }))?.payload,
      projectDefaultsSchema,
    ) ?? {}
  )
}

export async function readEffectiveDefaults(projectId: string) {
  const [personal, project] = await Promise.all([readPersonalDefaults(), readProjectDefaults(projectId)])
  return effectiveDefaults(personal, project)
}

export async function savePersonalDefaults(input: unknown) {
  const values = personalDefaultsSchema.parse(input)
  const payload = JSON.stringify(values)
  await prisma.workspaceDefaults.upsert({
    where: { id: personalId },
    create: { id: personalId, payload },
    update: { payload },
  })
}

export async function saveProjectDefaults(projectId: string, input: unknown) {
  const values = projectDefaultsSchema.parse(input)
  await prisma.$transaction(async tx => {
    const project = await tx.targetProject.findUnique({ where: { id: projectId }, select: { id: true } })
    if (!project) throw new Error('Choose an existing project.')
    const ids = [...new Set(environmentFields.flatMap(key => (values[key] ? [values[key]] : [])))]
    const available = await tx.environment.findMany({
      where: { targetProjectId: projectId, archivedAt: null, id: { in: ids } },
      select: { id: true },
    })
    if (available.length !== ids.length) throw new Error('Choose active environments belonging to this project.')
    const payload = JSON.stringify(values)
    await tx.projectDefaults.upsert({
      where: { targetProjectId: projectId },
      create: { targetProjectId: projectId, payload },
      update: { payload },
    })
  })
}
