import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import type { TargetProject } from '@prisma/client'

export type MarkerProject = Pick<TargetProject, 'id' | 'fingerprint' | 'displayName' | 'automationFramework'>

export function serializeTargetProjectMarker(
  targetProject: MarkerProject,
  hubFingerprint: string,
  registeredAt: string,
) {
  return `${JSON.stringify(
    {
      schema: 'appraise.target-project/v1',
      hubFingerprint,
      targetProjectId: targetProject.id,
      targetProjectFingerprint: targetProject.fingerprint,
      displayName: targetProject.displayName,
      ...(targetProject.automationFramework ? { automationFramework: targetProject.automationFramework } : {}),
      registeredAt,
      guidance:
        'Future AppraiseJS plans for this workspace should go through the registered Appraise hub. This marker only records routing metadata; it does not make the target workspace an Appraise hub.',
    },
    null,
    2,
  )}\n`
}

// Only a single app-written routing file may sit outside the reviewed Git tree.
export async function readRegistrationMarker(root: string) {
  const directory = join(root, '.appraisejs')
  const info = await lstat(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!info) return undefined
  if (!info.isDirectory() || (await realpath(directory)) !== directory) return null
  const entries = await readdir(directory, { withFileTypes: true })
  if (entries.length !== 1 || entries[0].name !== 'project.json' || !entries[0].isFile()) return null
  const file = await open(
    join(directory, 'project.json'),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 16384) return null
    const bytes = await file.readFile()
    return { text: bytes.toString('utf8'), digest: createHash('sha256').update(bytes).digest('hex') }
  } finally {
    await file.close()
  }
}

export function matchesRegistrationMarker(text: string, project: MarkerProject, hubFingerprint: string) {
  try {
    const { registeredAt } = JSON.parse(text)
    return (
      typeof registeredAt === 'string' &&
      new Date(registeredAt).toISOString() === registeredAt &&
      text === serializeTargetProjectMarker(project, hubFingerprint, registeredAt)
    )
  } catch {
    return false
  }
}
