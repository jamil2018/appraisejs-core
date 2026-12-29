import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { ActiveProjectContext } from '@/services/target-project/target-project-service'

import { classifyGitTips, confirmBranchChange } from './branch-changes'

let location: string
const git = (...args: string[]) => execFileSync('/usr/bin/git', args, { cwd: location, encoding: 'utf8' }).trim()
function commit(label: string) {
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    label,
    '--allow-empty',
  )
  return git('rev-parse', 'HEAD')
}
beforeEach(async () => {
  location = await mkdtemp(join(tmpdir(), 'appraise-branch-graph-'))
  git('init', '-qb', 'main')
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(location, { recursive: true, force: true })
})

it('classifies actual Git graph tips and keeps missing objects unknown', async () => {
  const shared = commit('Base')
  const one = commit('Feature revision')
  git('switch', '-qc', 'other', shared)
  const two = commit('Other revision')
  await expect(classifyGitTips(location, one, one)).resolves.toBe('equal')
  await expect(classifyGitTips(location, one, shared)).resolves.toBe('ahead')
  await expect(classifyGitTips(location, shared, one)).resolves.toBe('behind')
  await expect(classifyGitTips(location, one, two)).resolves.toBe('diverged')
  await expect(classifyGitTips(location, one, 'f'.repeat(40))).resolves.toBe('unknown')
  await expect(classifyGitTips(location, one, '--help')).resolves.toBe('unknown')
})

it('rejects malformed confirmation before inspecting any checkout, provider, or project callback', async () => {
  vi.stubEnv('APPRAISE_BRANCH_FIXTURE_WRITES', '1')
  vi.stubEnv('APPRAISE_GITHUB_CLI_ENABLED', '1')
  vi.stubEnv('APPRAISE_GITHUB_CLI_PATH', '/invalid/gh')
  const project: ActiveProjectContext = {
    id: 'stock-branch',
    kind: 'LOCAL_WORKSPACE',
    displayName: 'Branch fixture',
    canonicalPath: location,
    canonicalIdentity: 'path:' + location,
    normalizedRemoteOrigin: null,
    source: 'url',
  }
  await expect(
    confirmBranchChange(project, 'invalid-review', 'push', async () => {
      throw new Error('Stock guard must return before project or provider access')
    }),
  ).resolves.toEqual({ status: 'stale' })
})
