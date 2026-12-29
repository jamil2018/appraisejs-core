import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { ActiveProjectContext } from '@/services/target-project/target-project-service'

const fixture = vi.hoisted(() => ({
  local: 'b'.repeat(40),
  base: 'a'.repeat(40),
  advanced: false,
  detailNumber: 7,
  commonBase: true,
  mergeable: false as boolean | null,
  remote: null as string | null,
  pull: null as number | null,
  directory: '',
  pushes: 0,
  posts: 0,
  postUncertain: false,
  dirty: false,
  pushFailsAfterWrite: false,
  pushFailsWithoutWrite: false,
  permission: true,
  pushUrl: 'https://github.com/fixture/repo',
}))

vi.mock('./github-setup', () => ({
  githubCliExecutable: vi.fn(async () => '/bin/echo'),
  localCheckout: vi.fn(async () => ({ ok: true, branch: 'feature/demo', head: fixture.local, stamp: 'c'.repeat(64) })),
}))
vi.mock('./preferences', () => ({
  privateGithubDirectory: vi.fn(async (_: string, create: boolean) => {
    if (create) return fixture.directory
    return fixture.directory
  }),
  readGithubSetupPreference: vi.fn(async () => ({
    repository: 'fixture/repo',
    repositoryId: 2,
    account: 'fixture',
    accountId: 1,
    branch: 'main',
    checkout: 'c'.repeat(64),
  })),
}))
vi.mock('@/lib/repository-collaboration/git-runner', () => ({
  runGit: vi.fn(async (_path: string, input: { kind: string }) => {
    if (input.kind === 'remote-push-urls') return { stdout: fixture.pushUrl + '\n', exitCode: 0 }
    if (input.kind === 'ci-review-worktree-status') return { stdout: fixture.dirty ? 'dirty' : '', exitCode: 0 }
    if (input.kind === 'push-commit') {
      fixture.pushes++
      if (fixture.pushFailsWithoutWrite) throw Error('push outcome unavailable')
      fixture.remote = fixture.local
      if (fixture.pushFailsAfterWrite) throw Error('response lost')
      return { stdout: '', exitCode: 0 }
    }
    throw Error('Unexpected Git command ' + input.kind)
  }),
  runGitAllowFailure: vi.fn(async (_path: string, input: { older: string; newer: string }) => ({
    exitCode:
      fixture.commonBase &&
      input.older === fixture.base &&
      (input.newer === fixture.local || input.newer === 'c'.repeat(40))
        ? 0
        : 1,
  })),
}))
function fakePull() {
  return {
    number: 7,
    state: 'open',
    draft: true,
    body: '',
    head: { ref: 'feature/demo', sha: fixture.local, repo: { id: 2 } },
    base: { ref: 'main', sha: fixture.base, repo: { id: 2 } },
  }
}

function fakeGithubRead(endpoint: string) {
  const fixed: Record<string, unknown> = {
    '/user': { id: 1, login: 'fixture' },
    '/repos/fixture/repo': {
      id: 2,
      full_name: 'fixture/repo',
      default_branch: 'main',
      archived: false,
      disabled: false,
      permissions: { push: fixture.permission },
    },
    '/repos/fixture/repo/branches/main': {
      name: 'main',
      protected: false,
      commit: { sha: fixture.advanced ? 'c'.repeat(40) : fixture.base },
    },
  }
  if (endpoint === '/repos/fixture/repo/pulls/7')
    return { ...fakePull(), number: fixture.detailNumber, mergeable: fixture.mergeable }
  if (Object.hasOwn(fixed, endpoint)) return fixed[endpoint]
  if (endpoint === '/repos/fixture/repo/branches/feature%2Fdemo')
    return fixture.remote ? { name: 'feature/demo', protected: false, commit: { sha: fixture.remote } } : null
  if (endpoint.startsWith('/repos/fixture/repo/pulls?')) return fixture.pull ? [fakePull()] : []
  throw Error('Unexpected endpoint ' + endpoint)
}

vi.mock('./gh-draft', () => ({
  cliReply: vi.fn(async (_bin: string, endpoint: string, payload?: Record<string, unknown>) => {
    if (payload && fixture.postUncertain) {
      fixture.posts++
      throw Error('No response from GitHub')
    }
    const body = payload ? (fixture.posts++, (fixture.pull = 7), fakePull()) : fakeGithubRead(endpoint)
    return { status: body === null ? 404 : payload ? 201 : 200, body: JSON.stringify(body), scopes: 'repo' }
  }),
}))

import { confirmBranchChange, observeLandPull, reviewBranchChanges } from './branch-changes'

const project: ActiveProjectContext = {
  id: 'fixture-project',
  kind: 'LOCAL_WORKSPACE',
  displayName: 'Fixture',
  canonicalPath: '/tmp/fixture-checkout',
  canonicalIdentity: 'path:/tmp/fixture-checkout',
  normalizedRemoteOrigin: null,
  source: 'url',
}

beforeEach(async () => {
  fixture.directory = await mkdtemp(join(tmpdir(), 'appraise-branch-claims-'))
  fixture.detailNumber = 7
  fixture.commonBase = true
  fixture.advanced = false
  fixture.mergeable = false
  fixture.remote = null
  fixture.pull = null
  fixture.pushes = 0
  fixture.posts = 0
  fixture.postUncertain = false
  fixture.dirty = false
  fixture.pushFailsAfterWrite = false
  fixture.pushFailsWithoutWrite = false
  fixture.permission = true
  fixture.pushUrl = 'https://github.com/fixture/repo'
  vi.stubEnv('APPRAISE_GITHUB_CLI_ENABLED', '1')
  vi.stubEnv('APPRAISE_GITHUB_BRANCH_WRITE_ENABLED', '1')
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(fixture.directory, { recursive: true, force: true })
})

it('pushes the reviewed local tip once, then shows Open PR after reload', async () => {
  const before = await reviewBranchChanges(project)
  expect(before.card).toMatchObject({
    state: 'unpublished',
    next: 'push',
    repository: 'fixture/repo',
    tips: { local: fixture.local, base: fixture.base },
  })
  await expect(confirmBranchChange(project, before.fingerprint, 'push', async () => project)).resolves.toMatchObject({
    status: 'pushed',
    branch: 'feature/demo',
  })
  expect(fixture.pushes).toBe(1)
  expect((await reviewBranchChanges(project)).card).toMatchObject({ state: 'equal', next: 'open-pr' })
  await expect(confirmBranchChange(project, before.fingerprint, 'push', async () => project)).resolves.toEqual({
    status: 'stale',
  })
  expect(fixture.pushes).toBe(1)
})

it('opens a verified draft once and shows the PR after reload', async () => {
  fixture.remote = fixture.local
  const before = await reviewBranchChanges(project)
  expect(before.card.next).toBe('open-pr')
  await expect(confirmBranchChange(project, before.fingerprint, 'open-pr', async () => project)).resolves.toMatchObject(
    { status: 'opened', pull: 7 },
  )
  expect(fixture.posts).toBe(1)
  expect((await reviewBranchChanges(project)).card).toMatchObject({ state: 'equal', pull: 7 })
  await expect(confirmBranchChange(project, before.fingerprint, 'open-pr', async () => project)).resolves.toEqual({
    status: 'stale',
  })
  expect(fixture.posts).toBe(1)
})

it('requires a separate host write opt-in before any branch action', async () => {
  vi.stubEnv('APPRAISE_GITHUB_BRANCH_WRITE_ENABLED', '0')
  const review = await reviewBranchChanges(project)
  expect(review.card).toMatchObject({ state: 'unpublished', held: true })
  expect(review.card.next).toBeUndefined()
  await expect(confirmBranchChange(project, review.fingerprint, 'push', async () => project)).resolves.toEqual({
    status: 'stale',
  })
  expect(fixture.pushes).toBe(0)
})

it('refuses a changed project or missing push permission before any write', async () => {
  const before = await reviewBranchChanges(project)
  await expect(
    confirmBranchChange(project, before.fingerprint, 'push', async () => ({ ...project, id: 'other' })),
  ).resolves.toEqual({ status: 'stale' })
  fixture.permission = false
  expect((await reviewBranchChanges(project)).card.next).toBeUndefined()
  await expect(confirmBranchChange(project, before.fingerprint, 'push', async () => project)).resolves.toEqual({
    status: 'stale',
  })
  expect(fixture.pushes).toBe(0)
})

it('rejects a redirected effective push destination and releases the unused claim', async () => {
  const before = await reviewBranchChanges(project)
  fixture.pushUrl = 'file:///tmp/other-repository.git'
  await expect(confirmBranchChange(project, before.fingerprint, 'push', async () => project)).resolves.toEqual({
    status: 'stale',
  })
  expect(fixture.pushes).toBe(0)
  expect((await reviewBranchChanges(project)).card.next).toBe('push')
  fixture.pushUrl = 'git@github.com:fixture/repo.git'
  await expect(confirmBranchChange(project, before.fingerprint, 'push', async () => project)).resolves.toMatchObject({
    status: 'pushed',
  })
  expect(fixture.pushes).toBe(1)
})

it('verifies a push that completed before the command response was lost', async () => {
  fixture.pushFailsAfterWrite = true
  const before = await reviewBranchChanges(project)
  await expect(confirmBranchChange(project, before.fingerprint, 'push', async () => project)).resolves.toMatchObject({
    status: 'pushed',
  })
  expect(fixture.pushes).toBe(1)
})

it('keeps an uncertain dispatched push one-use until the remote is manually rechecked', async () => {
  fixture.pushFailsWithoutWrite = true
  const before = await reviewBranchChanges(project)
  await expect(confirmBranchChange(project, before.fingerprint, 'push', async () => project)).resolves.toEqual({
    status: 'unknown',
  })
  expect((await reviewBranchChanges(project)).card).toMatchObject({ claimed: true })
  expect((await reviewBranchChanges(project)).card.next).toBeUndefined()
  await expect(confirmBranchChange(project, before.fingerprint, 'push', async () => project)).resolves.toEqual({
    status: 'stale',
  })
  expect(fixture.pushes).toBe(1)
})

it('releases an unused confirmation when the active project changes after claiming', async () => {
  const before = await reviewBranchChanges(project)
  const active = vi
    .fn()
    .mockResolvedValueOnce(project)
    .mockResolvedValue({ ...project, id: 'other' })
  expect(await confirmBranchChange(project, before.fingerprint, 'push', active)).toEqual({ status: 'stale' })
  expect(active).toHaveBeenCalledTimes(2)
  expect(fixture.pushes).toBe(0)
  const after = await reviewBranchChanges(project)
  expect(after.card.next).toBe('push')
  expect(after.fingerprint).toBe(before.fingerprint)
  expect(await confirmBranchChange(project, after.fingerprint, 'push', async () => project)).toMatchObject({
    status: 'pushed',
  })
  expect(fixture.pushes).toBe(1)
})

it('retains a draft PR claim on a lost response and shows the PR once observed', async () => {
  fixture.remote = fixture.local
  fixture.postUncertain = true
  const before = await reviewBranchChanges(project)
  const open = () => confirmBranchChange(project, before.fingerprint, 'open-pr', async () => project)
  expect(await open()).toEqual({ status: 'unknown' })
  expect((await reviewBranchChanges(project)).card).toMatchObject({ claimed: true })
  expect(await open()).toEqual({ status: 'stale' })
  fixture.pull = 7
  expect((await reviewBranchChanges(project)).card.pull).toBe(7)
  expect(fixture.posts).toBe(1)
})

it('uses the current base tip for a confirmed conflict when GitHub still reports the common ancestor', async () => {
  fixture.pull = 7
  fixture.advanced = true
  fixture.remote = fixture.local
  const review = await reviewBranchChanges(project)
  expect(review.card.pull).toBe(7)
  expect(review.card.next).toBeUndefined()
  await expect(observeLandPull(project)).resolves.toMatchObject({ pull: 7, head: fixture.local, base: 'c'.repeat(40) })
  fixture.mergeable = null
  expect((await reviewBranchChanges(project)).card.state).toBe('unavailable')
})

it('keeps conflicting PRs unavailable if the detail changed or the prior base is unrelated', async () => {
  fixture.pull = 7
  fixture.advanced = true
  fixture.remote = fixture.local
  fixture.detailNumber = 8
  expect((await reviewBranchChanges(project)).card.state).toBe('unavailable')
  fixture.detailNumber = 7
  fixture.commonBase = false
  expect((await reviewBranchChanges(project)).card.state).toBe('unavailable')
})
