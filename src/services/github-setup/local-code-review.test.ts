import { execFileSync } from 'node:child_process'
import { link, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'

import type { ActiveProjectContext } from '@/services/target-project/target-project-service'
import { selectLocalReviewHunk } from '@/lib/repository-collaboration/review-text'

import { inspectLocalCheckout, localCheckout } from './github-setup'
import { readConflictedPaths, readLocalCodeReview } from './local-code-review'

let directory: string
let project: ActiveProjectContext

const git = (...args: string[]) =>
  execFileSync('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: directory,
    env: { NODE_ENV: 'test', PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    encoding: 'utf8',
  }).trim()
const write = (path: string, text: string) => writeFile(join(directory, path), text)

beforeEach(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), 'appraise-local-review-')))
  git('init', '-qb', 'main')
  await write('sample.txt', 'first\n')
  for (const path of ['linked.txt', 'hardlink.txt', 'token.txt', '.env']) await write(path, 'fixture baseline\n')
  git('add', '--', '.')
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'Fixture baseline',
  )
  project = {
    id: 'fixture-a',
    source: 'url',
    displayName: 'Native review fixture',
    kind: 'LOCAL_WORKSPACE',
    canonicalPath: directory,
    canonicalIdentity: 'path:' + directory,
    normalizedRemoteOrigin: null,
  }
})
afterEach(async () => rm(directory, { recursive: true, force: true }))

it('detects the local and upstream branch when a tag has the same name', async () => {
  git('branch', '-m', 'feature/review')
  git('tag', 'feature/review')
  git('remote', 'add', 'origin', 'git@github.com:Fixture/Project.git')
  git('config', 'branch.feature/review.remote', 'origin')
  git('config', 'branch.feature/review.merge', 'refs/heads/main')
  const checked = await inspectLocalCheckout(directory)
  expect(checked).toMatchObject({ ok: true, branch: 'feature/review', tracked: 'main', repository: 'fixture/project' })
  if (!checked.ok) throw new Error('Fixture checkout must resolve.')
  await expect(localCheckout(directory, 'fixture/project', checked.stamp)).resolves.toMatchObject({ ok: true })
  await expect(localCheckout(directory, 'fixture/project', 'a'.repeat(64))).resolves.toMatchObject({ ok: false })
  git('config', '--add', 'remote.origin.url', 'https://github.com/fixture/other.git')
  await expect(inspectLocalCheckout(directory)).resolves.toMatchObject({ ok: true, repository: null })
})

it('shows new files with their contents and names what it leaves out, except sensitive names', async () => {
  await write('.gitignore', 'ignored.txt\n')
  await write('ignored.txt', 'ignored\n')
  await write('case-1.playwright.cjs', 'exported\n')
  await write('marked.txt', 'intent only\n')
  git('add', '--intent-to-add', '--', 'marked.txt')
  await write('large.txt', 'line\n'.repeat(401))
  await write('.env.local', 'private\n')
  const working = await readLocalCodeReview(project, 'working')
  expect(working?.files).toEqual([
    { path: 'case-1.playwright.cjs', state: 'New, untracked', hunks: ['@@ -0,0 +1,1 @@\n+exported'] },
    { path: 'marked.txt', state: 'New, untracked', hunks: ['@@ -0,0 +1,1 @@\n+intent only'] },
  ])
  // .gitignore, .env.local and large.txt. The unchanged .env is not a change that was left out.
  expect(working).toMatchObject({ omitted: 3, omittedPaths: ['large.txt'] })
  expect(git('status', '--porcelain', '--', 'case-1.playwright.cjs')).toBe('?? case-1.playwright.cjs')
})

it('names files in an unresolved Git conflict', async () => {
  await write('case-1.playwright.cjs', 'exported\n')
  git('add', '--', 'case-1.playwright.cjs')
  const commit = ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qam']
  git(...commit, 'Export')
  git('checkout', '-qb', 'teammate')
  await write('sample.txt', 'theirs\n')
  git(...commit, 'Theirs')
  git('checkout', '-q', 'main')
  await write('sample.txt', 'mine\n')
  git(...commit, 'Mine')
  expect(() => git(...commit.slice(0, 4), 'merge', 'teammate')).toThrow()
  expect(await readConflictedPaths(project)).toEqual(['sample.txt'])
})

it('keeps local diffs bounded and refuses foreign or stale hunk references', async () => {
  await write('sample.txt', 'second\n')
  git('add', '--', 'sample.txt')
  await write('sample.txt', 'third\n')
  await write('untracked.txt', 'ignored fixture bytes\n')
  await write('intent.txt', 'intent-only fixture bytes\n')
  git('add', '--intent-to-add', '--', 'intent.txt')
  await write('.env', 'protected fixture bytes\n')
  await write('token.txt', 'password=examplefixtureonly\n')
  await rm(join(directory, 'linked.txt'))
  await symlink('untracked.txt', join(directory, 'linked.txt'))
  await rm(join(directory, 'hardlink.txt'))
  await link(join(directory, 'untracked.txt'), join(directory, 'hardlink.txt'))

  const staged = await readLocalCodeReview(project, 'staged')
  const working = await readLocalCodeReview(project, 'working')
  expect(staged?.files).toEqual([
    { path: 'sample.txt', state: 'Modified', hunks: ['@@ -1,1 +1,1 @@\n-first\n+second'] },
  ])
  expect(working?.files).toEqual([
    { path: 'sample.txt', state: 'Modified', hunks: ['@@ -1,1 +1,1 @@\n-second\n+third'] },
    { path: 'intent.txt', state: 'New, untracked', hunks: ['@@ -0,0 +1,1 @@\n+intent-only fixture bytes'] },
  ])
  expect(working?.omitted).toBe(5)
  if (!working) throw new Error('Fixture review must resolve.')
  const selection = { mode: 'working' as const, revision: working.revision, file: 0, hunk: 0 }
  expect(selectLocalReviewHunk(working, selection)?.path).toBe('sample.txt')
  const foreign = await readLocalCodeReview({ ...project, id: 'fixture-b' }, 'working')
  expect(selectLocalReviewHunk(foreign, selection)).toBeNull()
  await write('sample.txt', 'fourth\n')
  expect(selectLocalReviewHunk(await readLocalCodeReview(project, 'working'), selection)).toBeNull()
})
