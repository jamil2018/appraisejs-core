import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'

import { collaborationHash } from '@/lib/repository-collaboration/canonical'

import { contextualFeedback, landAttempt, landDigest } from './land-agent-contract'
import { maxLandRevisions, storedLandRevision, type LandProjection } from './land-agent-store'
import { privateGithubDirectory } from './preferences'

type SqlValue = string | number | null
type Sqlite = {
  exec(sql: string): void
  prepare(sql: string): {
    run(...args: SqlValue[]): { changes: number | bigint }
    get(...args: SqlValue[]): Record<string, unknown> | undefined
    all(...args: SqlValue[]): Record<string, unknown>[]
  }
  close(): void
}
const state = z.enum(['queued', 'preparing', 'ready', 'cancelled', 'stale', 'clarify', 'retry', 'expired'])
export type LandJobState = z.infer<typeof state>
const landJobKey = z.object({ project: landDigest, scope: landDigest, attempt: landAttempt }).strict()
const landJobRequest = landJobKey
  .extend({ previous: landDigest.nullable(), feedback: contextualFeedback.nullable() })
  .strict()
export type LandJobKey = z.infer<typeof landJobKey>
export type LandJobRequest = z.infer<typeof landJobRequest>
const rowSchema = landJobRequest
  .extend({
    digest: landDigest.nullable(),
    fence: landAttempt.nullable(),
    state,
    deadline: z.number().int(),
    dispatched: z.union([z.literal(0), z.literal(1)]),
  })
  .strict()
export type LandJob = z.infer<typeof rowSchema>
export const proposalDeadlineMs = 45_000

const schema = `
CREATE TABLE IF NOT EXISTS proposal_jobs_v1 (
  project TEXT NOT NULL, scope TEXT NOT NULL, attempt TEXT NOT NULL,
  previous TEXT, feedback TEXT, digest TEXT, fence TEXT, state TEXT NOT NULL,
  deadline INTEGER NOT NULL, dispatched INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (project, scope, attempt)
);
CREATE UNIQUE INDEX IF NOT EXISTS proposal_active_v1 ON proposal_jobs_v1(project, scope)
  WHERE state IN ('queued', 'preparing');
CREATE TABLE IF NOT EXISTS proposal_revisions_v1 (
  project TEXT NOT NULL, scope TEXT NOT NULL, position INTEGER NOT NULL, revision TEXT NOT NULL, entry TEXT NOT NULL,
  PRIMARY KEY(project, scope, position), UNIQUE(project, scope, revision)
);
`

export async function landProposalJobsPath() {
  const directory = await privateGithubDirectory('land-proposal-jobs', true)
  const filename = join(directory, 'v1.sqlite')
  try {
    const file = await open(
      filename,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    )
    await file.close()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  const stat = await lstat(filename)
  if (
    !stat.isFile() ||
    (stat.mode & 0o077) !== 0 ||
    (await realpath(filename)) !== filename ||
    (process.getuid && stat.uid !== process.getuid())
  )
    throw new Error('The proposal queue is not a private file.')
  return filename
}

// The sidecar is only opened by the gated fixture. It cannot claim a Journey or reconciliation operation.
export function openLandProposalJobs(filename: string, clock: () => number = Date.now) {
  // Use the runtime builtin directly. Bundling createRequire can make this
  // Node-only dependency disappear from the app's server runtime.
  const native = (process as typeof process & { getBuiltinModule?: (name: string) => unknown }).getBuiltinModule?.(
    'node:sqlite',
  ) as { DatabaseSync: new (file: string) => Sqlite } | undefined
  if (!native) throw new Error('The proposal queue requires Node SQLite.')
  const db = new native.DatabaseSync(filename)
  try {
    db.exec('PRAGMA busy_timeout = 500; PRAGMA synchronous = FULL; ' + schema)
  } catch (error) {
    db.close()
    throw error
  }
  function transact<T>(task: () => T) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = task()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  const where = 'project = ? AND scope = ? AND attempt = ?'
  const args = (key: LandJobKey) => [key.project, key.scope, key.attempt]
  const find = (key: LandJobKey) => {
    const value = db.prepare('SELECT * FROM proposal_jobs_v1 WHERE ' + where).get(...args(key))
    if (!value) return null
    const job = rowSchema.parse(value)
    if (job.digest !== null) {
      const immutable = {
        project: job.project,
        scope: job.scope,
        attempt: job.attempt,
        previous: job.previous,
        feedback: job.feedback,
      }
      if (collaborationHash(immutable) !== job.digest) throw new Error('The proposal request changed after enqueue.')
    } else if (job.state !== 'cancelled') throw new Error('A proposal request has no immutable digest.')
    return job
  }
  const expire = (key: Pick<LandJobKey, 'project' | 'scope'>, now: number) =>
    db
      .prepare(
        "UPDATE proposal_jobs_v1 SET state = 'expired' WHERE project = ? AND scope = ? AND state IN ('queued','preparing') AND deadline <= ?",
      )
      .run(key.project, key.scope, now)
  const running = (key: Pick<LandJobKey, 'project' | 'scope'>) => {
    const value = db
      .prepare("SELECT * FROM proposal_jobs_v1 WHERE project = ? AND scope = ? AND state IN ('queued','preparing')")
      .get(key.project, key.scope)
    return value ? rowSchema.parse(value) : null
  }
  function history(key: Pick<LandJobKey, 'project' | 'scope'>) {
    let previous: string | null = null
    return db
      .prepare('SELECT revision, entry FROM proposal_revisions_v1 WHERE project = ? AND scope = ? ORDER BY position')
      .all(key.project, key.scope)
      .map(row => {
        const entry = storedLandRevision.parse(JSON.parse(String(row.entry)))
        const { integrity, ...payload } = entry
        if (
          payload.scope !== key.scope ||
          payload.proposal.previous !== previous ||
          payload.proposal.revision !== row.revision ||
          collaborationHash(payload) !== integrity
        )
          throw new Error('Proposal history failed validation.')
        previous = payload.proposal.revision
        return entry
      })
  }
  const view = (key: Pick<LandJobKey, 'project' | 'scope'>) =>
    transact(() => {
      expire(key, clock())
      return { history: history(key), active: running(key) }
    })
  return {
    close: () => db.close(),
    view,
    read(key: LandJobKey) {
      landJobKey.parse(key)
      return transact(() => {
        expire(key, clock())
        return find(key)
      })
    },
    enqueue(raw: LandJobRequest) {
      const input = landJobRequest.parse(raw)
      const digest = collaborationHash(input)
      return transact(() => {
        const now = clock()
        expire(input, now)
        const existing = find(input)
        if (existing)
          return existing.digest === digest || (existing.state === 'cancelled' && existing.digest === null)
            ? existing
            : null
        if (running(input)) return null
        const records = history(input)
        if (records.length >= maxLandRevisions || (records.at(-1)?.proposal.revision ?? null) !== input.previous)
          return null
        db.prepare("INSERT INTO proposal_jobs_v1 VALUES (?, ?, ?, ?, ?, ?, NULL, 'queued', ?, 0)").run(
          ...args(input),
          input.previous,
          input.feedback,
          digest,
          now + proposalDeadlineMs,
        )
        return find(input)
      })
    },
    claim(key: LandJobKey) {
      landJobKey.parse(key)
      return transact(() => {
        expire(key, clock())
        const job = find(key)
        if (!job || job.state !== 'queued') return { claimed: false as const, job }
        // An expired or previously claimed job is never dispatched again, even after process loss.
        const fence = randomUUID()
        db.prepare("UPDATE proposal_jobs_v1 SET state = 'preparing', fence = ? WHERE " + where).run(fence, ...args(key))
        return { claimed: true as const, job: { ...job, state: 'preparing' as const, fence } }
      })
    },
    beginDispatch(key: LandJobKey, fence: string) {
      landJobKey.parse(key)
      return transact(() => {
        expire(key, clock())
        const job = find(key)
        if (!job || job.state !== 'preparing' || job.fence !== fence || job.dispatched) return false
        db.prepare('UPDATE proposal_jobs_v1 SET dispatched = 1 WHERE ' + where).run(...args(key))
        return true
      })
    },
    cancel(key: LandJobKey) {
      landJobKey.parse(key)
      return transact(() => {
        const now = clock()
        expire(key, now)
        const job = find(key)
        if (!job) {
          // A tombstone also fences cancellation which arrives before enqueue.
          db.prepare("INSERT INTO proposal_jobs_v1 VALUES (?, ?, ?, NULL, NULL, NULL, NULL, 'cancelled', ?, 0)").run(
            ...args(key),
            now,
          )
        } else if (job.state === 'queued' || job.state === 'preparing') {
          db.prepare("UPDATE proposal_jobs_v1 SET state = 'cancelled' WHERE " + where).run(...args(key))
        }
        return find(key)!
      })
    },
    finish(
      key: LandJobKey,
      fence: string,
      result: { state: 'stale' | 'retry' | 'clarify' } | { state: 'ready'; proposal: LandProjection },
    ) {
      landJobKey.parse(key)
      return transact(() => {
        expire(key, clock())
        const job = find(key)
        if (!job || job.state !== 'preparing' || job.fence !== fence) return job
        let next: LandJobState = result.state
        if (result.state === 'ready') {
          if (!job.dispatched) return job
          const records = history(key)
          if (
            records.length >= maxLandRevisions ||
            (records.at(-1)?.proposal.revision ?? null) !== job.previous ||
            result.proposal.previous !== job.previous
          ) {
            next = 'stale'
          } else {
            const payload = { scope: key.scope, proposal: result.proposal, feedback: job.feedback }
            const entry = storedLandRevision.parse({ ...payload, integrity: collaborationHash(payload) })
            db.prepare('INSERT INTO proposal_revisions_v1 VALUES (?, ?, ?, ?, ?)').run(
              key.project,
              key.scope,
              records.length,
              entry.proposal.revision,
              JSON.stringify(entry),
            )
          }
        }
        // Cancellation, the validated append, and the result receipt serialize against one another.
        db.prepare('UPDATE proposal_jobs_v1 SET state = ? WHERE ' + where).run(next, ...args(key))
        return find(key)
      })
    },
  }
}
