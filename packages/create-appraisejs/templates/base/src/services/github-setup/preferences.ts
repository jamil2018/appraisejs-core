import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { ActiveProjectContext } from '@/services/target-project/target-project-service'

import { githubSetupPreference, type GithubSetupPreference } from './github-setup'

export async function privateGithubDirectory(
  name:
    | 'automation-destinations'
    | 'github-setup'
    | 'github-branch-receipts'
    | 'land-proposal-reviews'
    | 'land-proposal-jobs',
  create: boolean,
) {
  const root = join(/* turbopackIgnore: true */ await realpath(process.cwd()), '.appraise')
  const directory = join(/* turbopackIgnore: true */ root, name)
  if (create) {
    await mkdir(root, { recursive: true, mode: 0o700 })
    if ((await realpath(root)) !== root) throw new Error('Unsafe preference root')
    await mkdir(directory, { recursive: true, mode: 0o700 })
  }
  const metadata = await lstat(directory)
  if (
    (await realpath(directory)) !== directory ||
    !metadata.isDirectory() ||
    (metadata.mode & 0o077) !== 0 ||
    (process.getuid && metadata.uid !== process.getuid())
  )
    throw new Error('Unsafe preference directory')
  return directory
}

async function preferencePath(project: ActiveProjectContext, create: boolean) {
  const directory = await privateGithubDirectory('github-setup', create)
  const name = createHash('sha256')
    .update(JSON.stringify([project.id, project.canonicalIdentity]))
    .digest('hex')
  return join(/* turbopackIgnore: true */ directory, name + '.json')
}

export async function readGithubSetupPreference(project: ActiveProjectContext) {
  try {
    const file = await open(
      await preferencePath(project, false),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    )
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.size > 4096 || (stat.mode & 0o077) !== 0) throw new Error('Invalid preference file')
      const bytes = Buffer.alloc(4097)
      const { bytesRead } = await file.read(bytes, 0, bytes.length, 0)
      if (bytesRead > 4096) throw new Error('Invalid preference size')
      return githubSetupPreference.parse(JSON.parse(bytes.toString('utf8', 0, bytesRead)))
    } finally {
      await file.close()
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

export async function saveGithubSetupPreference(project: ActiveProjectContext, preference: GithubSetupPreference) {
  const path = await preferencePath(project, true)
  const temp = path + '.' + randomUUID()
  try {
    await writeFile(temp, JSON.stringify(githubSetupPreference.parse(preference)), { mode: 0o600, flag: 'wx' })
    await rename(temp, path)
  } finally {
    await rm(temp, { force: true })
  }
}
