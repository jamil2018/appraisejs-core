import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { link, lstat, mkdir, open, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'

import { collaborationHash } from '@/lib/repository-collaboration/canonical'

import { contextualFeedback, landDigest, landSelection } from './land-agent-contract'
import { privateGithubDirectory } from './preferences'

const projection = z
  .object({
    revision: landDigest,
    previous: landDigest.nullable(),
    selected: landSelection,
    kind: z.enum(['test-case', 'locator']),
    label: z.string().max(500),
    featureLabel: z.string().max(500),
    baseLabel: z.string().max(500),
    validation: z
      .object({
        snapshot: landDigest,
        intent: landDigest,
        changedPaths: z.array(z.string().max(320)).max(2),
        tests: z.literal('not-run'),
      })
      .strict(),
    evidence: z
      .object({
        pull: z.number().int().positive(),
        head: z.string().regex(/^[a-f0-9]{40}$/),
        base: z.string().regex(/^[a-f0-9]{40}$/),
        mergeBase: z.string().regex(/^[a-f0-9]{40}$/),
      })
      .strict(),
  })
  .strict()
export const storedLandRevision = z
  .object({
    scope: landDigest,
    feedback: contextualFeedback.nullable(),
    proposal: projection,
    integrity: landDigest,
  })
  .strict()
export type LandProjection = z.infer<typeof projection>
export type StoredLandRevision = z.infer<typeof storedLandRevision>
const maxBytes = 8192
export const maxLandRevisions = 12

async function directory(scope: string, create: boolean) {
  const path = join(await privateGithubDirectory('land-proposal-reviews', create), landDigest.parse(scope))
  if (create) await mkdir(path, { recursive: true, mode: 0o700 })
  const stat = await lstat(path)
  if (
    !stat.isDirectory() ||
    (stat.mode & 0o077) !== 0 ||
    (await realpath(path)) !== path ||
    (process.getuid && stat.uid !== process.getuid())
  )
    throw new Error('The proposal directory could not be verified.')
  return path
}
function nextName(previous: string | null) {
  return previous === null ? 'initial.json' : landDigest.parse(previous) + '.json'
}

export async function readLandRevisions(scope: string): Promise<StoredLandRevision[]> {
  try {
    const path = await directory(scope, false)
    const results: StoredLandRevision[] = []
    let previous: string | null = null
    for (let i = 0; i <= maxLandRevisions; i++) {
      const handle = await open(
        join(path, nextName(previous)),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      ).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null
        throw error
      })
      if (!handle) return results
      try {
        const stat = await handle.stat()
        if (!stat.isFile() || stat.size > maxBytes || (stat.mode & 0o077) !== 0 || i === maxLandRevisions)
          throw new Error('Invalid proposal history.')
        const data = Buffer.alloc(maxBytes + 1)
        const { bytesRead } = await handle.read(data, 0, data.length, 0)
        if (bytesRead > maxBytes) throw new Error('Oversized proposal.')
        const { integrity, ...payload } = storedLandRevision.parse(JSON.parse(data.toString('utf8', 0, bytesRead)))
        if (
          integrity !== collaborationHash(payload) ||
          payload.scope !== scope ||
          payload.proposal.previous !== previous
        )
          throw new Error('Stale or changed proposal history.')
        results.push({ ...payload, integrity })
        previous = payload.proposal.revision
      } finally {
        await handle.close()
      }
    }
    throw new Error('Invalid proposal history.')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

export async function appendLandRevision(scope: string, proposal: LandProjection, feedback: string | null) {
  const payload = { scope, proposal, feedback }
  const entry = storedLandRevision.parse({ ...payload, integrity: collaborationHash(payload) })
  const path = await directory(scope, true)
  const temporary = join(path, randomUUID() + '.pending')
  const destination = join(path, nextName(proposal.previous))
  try {
    await writeFile(temporary, JSON.stringify(entry), { mode: 0o600, flag: 'wx' })
    // Atomic and exclusive. A predecessor can have only one accepted child.
    await link(temporary, destination)
  } finally {
    await rm(temporary, { force: true })
  }
  return entry
}
