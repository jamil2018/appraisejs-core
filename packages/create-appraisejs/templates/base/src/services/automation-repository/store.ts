import { publicCollectionPath } from '@/lib/native-compiler/runtime-collection'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open, rename, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { z } from 'zod'
import { privateGithubDirectory } from '@/services/github-setup/preferences'
import { ServiceError } from '@/services/shared/errors'
import type { ActiveProjectContext } from '@/services/target-project/target-project-service'
import { digest } from './layout'
import type { Connection } from './types'

export const destinationSchema = z
  .object({
    kind: z.enum(['local', 'github']),
    repository: z.string().trim().min(1).max(2048),
    branch: z.string().min(1).max(255),
    directory: z.string().max(120),
  })
  .strict()
const receipt = z.object({
  reference: publicCollectionPath.optional(),
  liveChecks: z.record(z.string(), publicCollectionPath).optional(),
  commit: z.string().regex(/^[a-f0-9]{40}$/),
  files: z.record(z.string(), z.string().regex(/^[a-f0-9]{40}$/)),
})
const schema = z.object({
  workflow: z.boolean().optional(),
  revision: z.string(),
  destination: destinationSchema.nullable(),
  receipts: z.record(z.string(), receipt),
})
type State = z.infer<typeof schema>

export function checkReceiptCapacity(
  state: State,
  destinationKey: string,
  files: Record<string, string>,
  liveChecks?: Record<string, string>,
) {
  const draft = {
    ...state,
    revision: randomUUID(),
    receipts: { ...state.receipts, [destinationKey]: { files, liveChecks, commit: '0'.repeat(40) } },
  }
  if (Buffer.byteLength(JSON.stringify(schema.parse(draft))) > 8_000_000)
    throw new ServiceError('Repository history is too large. Check the destination before continuing.', 'CONFLICT')
}

async function location(project: ActiveProjectContext) {
  const dir = await privateGithubDirectory('automation-destinations', true)
  const name = digest([process.env.DATABASE_URL, project.id, project.canonicalIdentity])
  return join(/* turbopackIgnore: true */ dir, name + '.json')
}

async function read(path: string): Promise<State> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!file) return { revision: 'new', destination: null, receipts: {} }
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > 8_000_000 || (stat.mode & 0o077) !== 0)
      throw new Error('Invalid repository preferences')
    return schema.parse(JSON.parse(await file.readFile('utf8')))
  } finally {
    await file.close()
  }
}

function visible(state: State): Connection {
  const { revision, destination } = state
  const saved = destination ? state.receipts[digest(destination)] : undefined
  return { revision, destination, commit: saved?.commit, workflow: state.workflow ?? false }
}

export async function connection(project: ActiveProjectContext) {
  return visible(await read(await location(project)))
}

export async function currentState(project: ActiveProjectContext, revision: string) {
  const state = await read(await location(project))
  if (state.revision !== revision)
    throw new ServiceError('The repository selection changed. Refresh this page and review again.', 'CONFLICT')
  return state
}

export async function changeConnection(
  project: ActiveProjectContext,
  revision: string,
  mutate: (state: State) => Promise<void>,
) {
  const path = await location(project)
  const lock = path + '.lock'
  const handle = await open(lock, 'wx', 0o600).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error
    // A slow publication can still update the branch. Never reclaim a lock based on age.
    throw new ServiceError(
      `Repository update locked (${basename(lock)}). Wait for it to finish. If interrupted, see “Recover an interrupted repository update” in the guide.`,
      'CONFLICT',
    )
  })
  const temp = path + '.' + randomUUID()
  try {
    const state = await currentState(project, revision)
    await mutate(state)
    state.revision = randomUUID()
    const data = JSON.stringify(schema.parse(state))
    if (Buffer.byteLength(data) > 8_000_000)
      throw new ServiceError('Repository history is too large. Check the destination before continuing.', 'CONFLICT')
    try {
      await writeFile(temp, data, { mode: 0o600, flag: 'wx' })
      await rename(temp, path)
    } catch {
      throw new ServiceError(
        'Could not save repository state. Check the branch for a completed commit before retrying.',
        'CONFLICT',
      )
    }
    return visible(state)
  } finally {
    await handle.close()
    await rm(lock, { force: true })
    await rm(temp, { force: true })
  }
}
