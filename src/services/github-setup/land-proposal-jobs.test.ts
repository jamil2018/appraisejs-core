import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'

import type { LandProjection } from './land-agent-store'
import { openLandProposalJobs, proposalDeadlineMs, type LandJobKey, type LandJobRequest } from './land-proposal-jobs'

let home: string
let path: string
const scope = 'b'.repeat(64)
const project = 'a'.repeat(64)
const request = (previous: string | null = null): LandJobRequest => ({
  project,
  scope,
  attempt: randomUUID(),
  previous,
  feedback: previous ? 'Use the feature label.' : null,
})
const key = ({ project, scope, attempt }: LandJobRequest): LandJobKey => ({ project, scope, attempt })
const candidate = (revision: string, previous: string | null): LandProjection => ({
  revision,
  previous,
  selected: previous ? 'feature' : 'base',
  kind: 'test-case',
  label: 'Receipt',
  featureLabel: 'Feature receipt',
  baseLabel: 'Base receipt',
  validation: { snapshot: 'c'.repeat(64), intent: 'd'.repeat(64), changedPaths: ['manifest.json'], tests: 'not-run' },
  evidence: { pull: 33, head: 'a'.repeat(40), base: 'b'.repeat(40), mergeBase: 'c'.repeat(40) },
})
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'appraise-land-job-unit-'))
  path = join(home, 'jobs.sqlite')
})
afterEach(async () => {
  await rm(home, { recursive: true, force: true })
})

it('fences cancellation before enqueue and elects one active attempt for a predecessor', () => {
  const db = openLandProposalJobs(path)
  try {
    const noStart = request()
    expect(db.cancel(key(noStart))).toMatchObject({ state: 'cancelled', fence: null })
    expect(db.enqueue(noStart)).toMatchObject({ state: 'cancelled' })
    const first = request()
    const second = request()
    expect(db.enqueue(first)).toMatchObject({ state: 'queued' })
    expect(db.enqueue(first)?.digest).toEqual(db.read(key(first))?.digest)
    expect(db.enqueue({ ...first, feedback: 'Keep the base label.' })).toBeNull()
    expect(db.enqueue(second)).toBeNull()
    expect(db.claim(key(noStart)).claimed).toBe(false)
    expect(db.read({ ...key(first), project: 'e'.repeat(64) })).toBeNull()
    expect(db.read({ ...key(first), scope: 'e'.repeat(64) })).toBeNull()
  } finally {
    db.close()
  }
})

it('reopens queued work before claim and protects cancellation from an old fence', () => {
  const first = request()
  let db = openLandProposalJobs(path)
  db.enqueue(first)
  db.close()
  db = openLandProposalJobs(path)
  try {
    expect(db.read(key(first))?.state).toBe('queued')
    const claimed = db.claim(key(first))
    expect(claimed.claimed).toBe(true)
    if (!claimed.claimed) throw new Error('Expected a claim')
    expect(db.claim(key(first)).claimed).toBe(false)
    expect(db.beginDispatch(key(first), claimed.job.fence)).toBe(true)
    expect(db.beginDispatch(key(first), claimed.job.fence)).toBe(false)
    db.cancel(key(first))
    const newer = request()
    db.enqueue(newer)
    const claim = db.claim(key(newer))
    if (!claim.claimed) throw new Error('Expected a new claim')
    expect(db.beginDispatch(key(newer), claim.job.fence)).toBe(true)
    const winner = db.finish(key(newer), claim.job.fence, { state: 'ready', proposal: candidate('e'.repeat(64), null) })
    expect(winner?.state).toBe('ready')
    expect(
      db.finish(key(first), claimed.job.fence, { state: 'ready', proposal: candidate('f'.repeat(64), null) })?.state,
    ).toBe('cancelled')
    expect(db.view(key(newer)).history.map(entry => entry.proposal.revision)).toEqual(['e'.repeat(64)])
  } finally {
    db.close()
  }
})

it('atomically commits a validated child and retains the receipt after a lost acknowledgement', () => {
  const first = request()
  let db = openLandProposalJobs(path)
  db.enqueue(first)
  const claimed = db.claim(key(first))
  if (!claimed.claimed) throw new Error('Expected a claim')
  db.beginDispatch(key(first), claimed.job.fence)
  db.finish(key(first), claimed.job.fence, { state: 'ready', proposal: candidate('e'.repeat(64), null) })
  db.close() // The client did not see the response.
  db = openLandProposalJobs(path)
  try {
    expect(db.cancel(key(first)).state).toBe('ready')
    expect(db.claim(key(first)).claimed).toBe(false)
    expect(db.enqueue(request())).toBeNull()
    const child = request('e'.repeat(64))
    db.enqueue(child)
    const next = db.claim(key(child))
    if (!next.claimed) throw new Error('Expected a child claim')
    db.beginDispatch(key(child), next.job.fence)
    expect(
      db.finish(key(child), next.job.fence, { state: 'ready', proposal: candidate('f'.repeat(64), null) })?.state,
    ).toBe('stale')
    expect(db.view(key(child)).history).toHaveLength(1)
  } finally {
    db.close()
  }
})

it('excludes expired work from dispatch and append even with the original fence', () => {
  let now = 1000
  const db = openLandProposalJobs(path, () => now)
  const first = request()
  try {
    db.enqueue(first)
    const claimed = db.claim(key(first))
    if (!claimed.claimed) throw new Error('Expected a claim')
    db.beginDispatch(key(first), claimed.job.fence)
    now += proposalDeadlineMs
    expect(db.claim(key(first)).claimed).toBe(false)
    expect(
      db.finish(key(first), claimed.job.fence, { state: 'ready', proposal: candidate('f'.repeat(64), null) })?.state,
    ).toBe('expired')
    expect(db.view(key(first)).history).toEqual([])
  } finally {
    db.close()
  }
})

it('does not redispatch after killing the claiming process at its dispatch fence', async () => {
  const first = request()
  const db = openLandProposalJobs(path)
  db.enqueue(first)
  db.close()
  const code = `
    import { openLandProposalJobs } from './src/services/github-setup/land-proposal-jobs.ts';
    const db = openLandProposalJobs(process.argv[1]); const key = JSON.parse(process.argv[2]);
    const claim = db.claim(key);
    if (!claim.claimed || !db.beginDispatch(key, claim.job.fence)) process.exit(2);
    db.close(); process.stdout.write('fenced\\n'); setInterval(() => {}, 1000);
  `
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '-e', code, path, JSON.stringify(key(first))],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  const exited = once(child, 'exit')
  try {
    const observed = await Promise.race([
      once(child.stdout!, 'data').then(([bytes]) => String(bytes).trim()),
      exited.then(() => 'exited'),
    ])
    expect(observed).toBe('fenced')
  } finally {
    child.kill('SIGKILL')
    await exited
  }
  const recovered = openLandProposalJobs(path)
  try {
    expect(recovered.read(key(first))).toMatchObject({ state: 'preparing', dispatched: 1 })
    expect(recovered.claim(key(first)).claimed).toBe(false)
    expect(recovered.cancel(key(first)).state).toBe('cancelled')
    expect(recovered.view(key(first)).history).toEqual([])
  } finally {
    recovered.close()
  }
})

it('serializes two simultaneous workers for the same immutable predecessor', async () => {
  openLandProposalJobs(path).close()
  const code = `
    import { once } from 'node:events';
    import { openLandProposalJobs } from './src/services/github-setup/land-proposal-jobs.ts';
    const store = openLandProposalJobs(process.argv[1]);
    process.stdout.write('ready\\n');
    await once(process.stdin, 'data');
    const result = store.enqueue(JSON.parse(process.argv[2]));
    process.stdout.write((result?.state ?? 'refused') + '\\n');
    store.close();
  `
  function contender(input: LandJobRequest) {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '-e', code, path, JSON.stringify(input)],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    )
    let output = ''
    child.stdout!.on('data', bytes => {
      output += String(bytes)
    })
    return {
      child,
      ready: Promise.race([
        once(child.stdout!, 'data').then(([bytes]) => String(bytes).trim()),
        once(child, 'exit').then(() => 'exited'),
      ]),
      result: once(child, 'exit').then(([status]) => ({ status, output: output.trim().split('\n').at(-1) })),
    }
  }
  const contenders = [contender(request()), contender(request())]
  try {
    expect(await Promise.all(contenders.map(item => item.ready))).toEqual(['ready', 'ready'])
    for (const contender of contenders) contender.child.stdin!.end('go')
    const results = await Promise.all(contenders.map(item => item.result))
    expect(results.map(item => item.status)).toEqual([0, 0])
    expect(results.map(item => item.output).sort()).toEqual(['queued', 'refused'])
  } finally {
    for (const contender of contenders) if (contender.child.exitCode === null) contender.child.kill('SIGKILL')
    await Promise.all(contenders.map(item => item.result))
  }
})
