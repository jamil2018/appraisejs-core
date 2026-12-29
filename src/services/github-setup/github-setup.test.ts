import { execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { ActiveProjectContext } from '@/services/target-project/target-project-service'
import { checkGithubSetup, type GithubSetupPreference } from './github-setup'

describe('GitHub setup is a bounded, host-account read', () => {
  let dir: string
  let project: ActiveProjectContext
  let bin: string
  const input = { repositoryUrl: 'https://github.com/fixture-org/receipt', account: 'octocat', branch: '' }
  const setMode = (value: unknown) => writeFile(join(dir, 'gh-state.json'), JSON.stringify(value))
  const readRequests = async () =>
    (await readFile(join(dir, 'gh-requests.jsonl'), 'utf8').catch(() => ''))
      .trim()
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line))
  const check = (value: unknown = input, saved: GithubSetupPreference | null = null, executable = bin) =>
    checkGithubSetup(project, value, saved, { APPRAISE_GITHUB_CLI_ENABLED: '1', APPRAISE_GITHUB_CLI_PATH: executable })
  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'appraise-gh-check-')))
    bin = join(dir, 'gh')
    const checkout = join(dir, 'checkout')
    await mkdir(checkout)
    const fixture = await readFile(resolve('scripts/tests/fixtures/github-setup-fake-gh.mjs'), 'utf8')
    await writeFile(bin, fixture.replace(/^#!.*$/m, '#!' + process.execPath))
    await chmod(bin, 0o700)
    const git = (...args: string[]) => execFileSync('/usr/bin/git', args, { cwd: checkout })
    git('init', '-q', '--initial-branch=main')
    git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '--allow-empty',
      '-qm',
      'Test base',
    )
    git('config', 'remote.origin.url', 'https://github.com/fixture-org/receipt.git')
    project = {
      id: 'setup-fixture',
      source: 'url',
      kind: 'LOCAL_WORKSPACE',
      canonicalPath: checkout,
      canonicalIdentity: 'path:' + checkout,
      displayName: 'Setup fixture',
      normalizedRemoteOrigin: null,
    }
    await setMode({})
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('requires host opt-in and rejects embedded or foreign URLs and checkout mismatch before running gh', async () => {
    await expect(checkGithubSetup(project, input, null, {})).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining('off on this host'),
    })
    for (const repositoryUrl of [
      'https://example.invalid/a/b',
      'https://person@github.com/a/b',
      'https://github.com/a/b?x=1',
      'https://github.com/fixture-org/receipt/../other',
      'https://github.com/a/b',
    ]) {
      await expect(check({ ...input, repositoryUrl })).resolves.toMatchObject({ ok: false })
    }
    expect(await readRequests()).toEqual([])
  })

  it('checks default and selected branch with exactly the expected CLI account and benign environment', async () => {
    await setMode({ mode: 'public' })
    const result = await check({ ...input, branch: 'release/nightly' })
    expect(result).toMatchObject({
      ok: true,
      defaultBranch: 'main',
      visibility: 'Public',
      access: 'push-reported',
      preference: { repositoryId: 418, accountId: 42, branch: 'release/nightly' },
    })
    const requests = await readRequests()
    expect(requests.map(request => request.args[1])).toEqual([
      'user',
      'repos/fixture-org/receipt',
      'repos/fixture-org/receipt/branches/main',
      'repos/fixture-org/receipt/branches/release%2Fnightly',
      'user',
    ])
    expect(
      requests.every(request => request.args[5] === 'GET' && !request.overrideSeen && request.promptsDisabled),
    ).toBe(true)
  })

  it.each([
    [{ mode: 'expired' }, 'signed out, expired, or revoked'],
    [{ mode: 'no-access' }, 'private repository access'],
    [{ mode: 'denied' }, 'denied or rate-limited'],
    [{ mode: 'empty-base' }, 'no usable base'],
    [{ account: 'another-account' }, 'using another-account'],
    [{ returnedRepository: 'other-org/other' }, 'different repository identity'],
  ] as const)('qualifies failures without returning the raw CLI diagnostic', async (mode, expected) => {
    await setMode(mode)
    const result = await check()
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining(expected) })
    expect(JSON.stringify(result)).not.toContain('fixture-only-diagnostic')
  })

  it('shows read-only private access and refuses to reuse saved account or repository identity', async () => {
    await setMode({ mode: 'read-only' })
    const result = await check()
    expect(result).toMatchObject({ ok: true, visibility: 'Private', access: 'read-only' })
    if (!result.ok) throw new Error('Expected a read-only preview.')
    await setMode({ accountId: 55 })
    await expect(check(input, result.preference)).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining('different GitHub identity'),
    })
    await setMode({ repositoryId: 999 })
    await expect(check(input, result.preference)).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining('different repository identity'),
    })
  })

  it('reports a missing executable independently of GitHub account state', async () => {
    await expect(check(input, null, join(dir, 'missing-gh'))).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining('Install GitHub CLI'),
    })
  })
})
