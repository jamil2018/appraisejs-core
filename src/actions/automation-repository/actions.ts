'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { ServiceError } from '@/services/shared/errors'
import type { ActiveProjectContext } from '@/services/target-project/target-project-service'
import { chooseLocalFolder } from '@/services/automation-repository/local'
import { disconnectGithub, listGithub } from '@/services/automation-repository/github'
import {
  connect,
  setWorkflow,
  discover,
  reviewPublication,
  commitPublication,
} from '@/services/automation-repository/publication'
import { destinationSchema } from '@/services/automation-repository/store'
import type { Destination } from '@/services/automation-repository/types'

type Result<T> = { success: true; status: 200; data: T } | { success: false; status: number; error: string }
async function scoped<T>(id: string, run: (project: ActiveProjectContext) => Promise<T>): Promise<Result<T>> {
  try {
    z.string().min(1).max(200).parse(id)
    const project = await requireActiveProjectForMutation()
    if (project.id !== id) throw new ServiceError('Switch back to the selected project before continuing.', 'CONFLICT')
    return { success: true, status: 200, data: await run(project) }
  } catch (error) {
    if (error instanceof ServiceError) {
      const issue = Array.isArray(error.details?.issues) ? error.details.issues[0]?.reason : null
      return { success: false, status: error.statusCode, error: issue ? error.message + ' ' + issue : error.message }
    }
    return {
      success: false,
      status: 400,
      error:
        error instanceof z.ZodError
          ? 'Check the repository details and try again.'
          : 'Could not complete the repository operation. Check access and refresh before retrying.',
    }
  }
}
const version = z.string().min(1).max(64)
function refresh() {
  for (const path of [
    '/settings/project',
    '/collaboration',
    '/collaboration/repository',
    '/collaboration/changes',
    '/collaboration/export-ci',
  ])
    revalidatePath(path)
}

export async function browseFolder(id: string) {
  return scoped(id, () => chooseLocalFolder())
}
export async function githubProjects(id: string) {
  return scoped(id, () => listGithub())
}
export async function forgetGithub(id: string) {
  return scoped(id, async () => {
    await disconnectGithub()
    return true
  })
}
export async function inspectDestination(id: string, kind: Destination['kind'], repository: string, branch = '') {
  return scoped(id, () =>
    discover(
      z.enum(['local', 'github']).parse(kind),
      z.string().trim().min(1).max(2048).parse(repository),
      z.string().max(255).parse(branch),
    ),
  )
}
export async function saveDestination(id: string, revision: string, target: Destination | null) {
  return scoped(id, async project => {
    const saved = await connect(project, version.parse(revision), destinationSchema.nullable().parse(target))
    refresh()
    return saved
  })
}
export async function previewAutomation(id: string, revision: string) {
  return scoped(id, project => reviewPublication(project, version.parse(revision)))
}
export async function publishAutomation(id: string, revision: string, fingerprint: string, message: string) {
  return scoped(id, async project => {
    const saved = await commitPublication(
      project,
      version.parse(revision),
      z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .parse(fingerprint),
      z
        .string()
        .trim()
        .min(1)
        .max(200)
        .regex(/^[^\x00-\x1f\x7f]+$/)
        .parse(message),
    )
    refresh()
    return saved
  })
}

export async function saveWorkflow(id: string, revision: string, workflow: boolean) {
  return scoped(id, async project => {
    const saved = await setWorkflow(project, version.parse(revision), z.boolean().parse(workflow))
    refresh()
    return saved
  })
}
