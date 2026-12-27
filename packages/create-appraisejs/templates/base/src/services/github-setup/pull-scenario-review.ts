import { z } from 'zod'

import {
  playwrightExportDirectory,
  playwrightManifestPath,
  playwrightRunnerPath,
} from '@/lib/project-export/playwright-project'
import type { ReviewSnapshot } from '@/lib/repository-collaboration/review-text'
import { readScenarioReview } from './scenario-review'

const sha = z.string().regex(/^[a-f0-9]{40}$/)
const commit = z.object({ sha, tree: z.object({ sha }) })
const comparison = z.object({
  base_commit: z.object({ sha }),
  merge_base_commit: z.object({ commit: z.object({ tree: z.object({ sha }) }) }),
})
const tree = z.object({
  sha,
  truncated: z.literal(false),
  tree: z.array(z.object({ path: z.string(), mode: z.string(), type: z.string(), sha })),
})
type Read = <T>(url: string, schema: z.ZodType<T>) => Promise<T>
type Trees = Map<string, string>

function relevant(path: string) {
  return (
    path === playwrightRunnerPath ||
    path === playwrightManifestPath ||
    path.startsWith(playwrightExportDirectory + '/scenarios/')
  )
}

async function exportObjects(read: Read, repo: string, id: string) {
  const result = await read(repo + '/git/trees/' + id + '?recursive=1', tree)
  if (result.sha !== id) return null
  const objects: Trees = new Map()
  for (const entry of result.tree) {
    if (!relevant(entry.path) || entry.type !== 'blob' || !['100644', '100755'].includes(entry.mode)) continue
    if (objects.has(entry.path)) return null
    objects.set(entry.path, entry.sha)
  }
  return objects
}

async function headObjects(read: Read, repo: string, head: string) {
  const result = await read(repo + '/git/commits/' + head, commit)
  return result.sha === head ? exportObjects(read, repo, result.tree.sha) : null
}

// GitHub displays the diff from the common ancestor, which may predate the current base tip.
async function originalObjects(read: Read, repo: string, base: string, head: string) {
  const result = await read(repo + '/compare/' + base + '...' + head + '?per_page=1', comparison)
  return result.base_commit.sha === base ? exportObjects(read, repo, result.merge_base_commit.commit.tree.sha) : null
}

export async function pullExportObservation(read: Read, repo: string, base: string, snapshot: ReviewSnapshot) {
  const changed = snapshot.files.filter(file => relevant(file.path) && file.hunks.length)
  if (!changed.length) return null
  const [before, after] = await Promise.all([
    changed.some(file => file.state !== 'added')
      ? originalObjects(read, repo, base, snapshot.head).catch(() => null)
      : null,
    changed.some(file => file.state !== 'removed') ? headObjects(read, repo, snapshot.head).catch(() => null) : null,
  ])
  const pair = (path: string) => [before?.get(path), after?.get(path)]
  const paths = new Set([...(before?.keys() ?? []), ...(after?.keys() ?? [])])
  const objects = new Map([...paths].map(path => [path, pair(path)]))
  const sources = snapshot.files.map(file => {
    const [oldBlob, newBlob] = pair(file.path)
    // A rename can have a different path on the old side. Leave those lines in file view.
    return [
      file.state === 'renamed' || file.state === 'added' ? undefined : oldBlob,
      file.state === 'removed' ? undefined : newBlob,
    ]
  })
  return { objects, manifest: pair(playwrightManifestPath), sources }
}

export async function readPullScenarios(
  projectId: string,
  read: Read,
  repo: string,
  base: string,
  snapshot: ReviewSnapshot,
) {
  const observation = await pullExportObservation(read, repo, base, snapshot)
  return observation ? readScenarioReview(projectId, snapshot, observation) : null
}
