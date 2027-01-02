import { execFileSync } from 'node:child_process'
import { chmod, mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'

import { inspectLocal, publishLocal } from './local'

const roots: string[] = []
const git = (root: string, ...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim()

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'appraise-publication-test-'))
  roots.push(root)
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'config', 'user.name', 'Appraise Test')
  git(root, 'config', 'user.email', 'test@example.invalid')
  return root
}

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

it('publishes dedicated automation on an unborn branch and repeats without a new commit', async () => {
  const root = await fixture()
  const first = await inspectLocal(root)
  expect(first).toMatchObject({ root: await realpath(root), branch: 'main', head: '', entries: {} })
  const files = new Map([['appraise-playwright/package.json', '{"name":"test"}\n']])
  const commit = await publishLocal(root, 'main', '', files, 'Publish test automation')
  expect(git(root, 'rev-parse', 'HEAD')).toBe(commit)
  expect(git(root, 'status', '--porcelain')).toBe('')
  expect(git(root, 'show', '--format=', '--name-only', 'HEAD')).toBe('appraise-playwright/package.json')
  const repeated = await publishLocal(root, 'main', commit, files, 'Publish test automation')
  expect(repeated).toBe(commit)
})

it('publishes to a subdirectory while preserving unrelated source and preventing hooks', async () => {
  const root = await fixture()
  await writeFile(path.join(root, 'app.js'), 'original\n')
  git(root, 'add', 'app.js')
  git(root, 'commit', '-qm', 'Application')
  const before = await inspectLocal(root)
  const hook = path.join(root, '.git/hooks/post-commit')
  await writeFile(hook, '#!/bin/sh\necho ran > ../hook-ran\n')
  await chmod(hook, 0o755)
  const next = await publishLocal(
    root,
    'main',
    before.head,
    new Map([['qa/automation/appraise-playwright/package.json', '{"name":"test"}\n']]),
    'Publish test automation',
  )
  expect(next).not.toBe(before.head)
  expect(await readFile(path.join(root, 'app.js'), 'utf8')).toBe('original\n')
  expect(git(root, 'show', '--format=', '--name-only', 'HEAD')).toBe('qa/automation/appraise-playwright/package.json')
  expect(git(root, 'status', '--porcelain')).toBe('')
  await expect(readFile(path.join(root, 'hook-ran'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('rejects stale branches, dirty checkouts and existing untracked or ignored output', async () => {
  const root = await fixture()
  await writeFile(path.join(root, 'app.js'), 'original\n')
  git(root, 'add', 'app.js')
  git(root, 'commit', '-qm', 'Application')
  const { head } = await inspectLocal(root)
  const files = new Map([['qa/test.txt', 'generated']])
  await expect(publishLocal(root, 'main', '0'.repeat(40), files, 'Publish')).rejects.toThrow('branch changed')
  await writeFile(path.join(root, 'app.js'), 'user edit\n')
  await expect(publishLocal(root, 'main', head, files, 'Publish')).rejects.toThrow('Commit or stash')
  await writeFile(path.join(root, 'app.js'), 'original\n')
  await mkdir(path.join(root, 'qa'))
  await writeFile(path.join(root, 'qa/test.txt'), 'user file')
  await expect(publishLocal(root, 'main', head, files, 'Publish')).rejects.toThrow('Commit or stash')
  await writeFile(path.join(root, '.gitignore'), 'qa/\n')
  git(root, 'add', '.gitignore')
  git(root, 'commit', '-qm', 'Ignore output')
  const next = (await inspectLocal(root)).head
  await expect(publishLocal(root, 'main', next, files, 'Publish')).rejects.toThrow('untracked, linked or oversized')
  expect(await readFile(path.join(root, 'qa/test.txt'), 'utf8')).toBe('user file')
})

it('rejects symlinked parent directories without writing outside the repository', async () => {
  const root = await fixture()
  const outside = await mkdtemp(path.join(tmpdir(), 'appraise-outside-test-'))
  roots.push(outside)
  await symlink(outside, path.join(root, 'qa'))
  git(root, 'add', 'qa')
  git(root, 'commit', '-qm', 'Linked folder')
  const { head } = await inspectLocal(root)
  await expect(publishLocal(root, 'main', head, new Map([['qa/test.txt', 'generated']]), 'Publish')).rejects.toThrow()
  await expect(readFile(path.join(outside, 'test.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(git(root, 'rev-parse', 'HEAD')).toBe(head)
})

it('restores generated files when Git refuses the commit after staging', async () => {
  const root = await fixture()
  await writeFile(path.join(root, 'existing.txt'), 'before\n')
  git(root, 'add', 'existing.txt')
  git(root, 'commit', '-qm', 'Initial')
  const { head } = await inspectLocal(root)
  git(root, 'config', 'user.name', '')
  git(root, 'config', 'user.email', '')
  await expect(
    publishLocal(
      root,
      'main',
      head,
      new Map([
        ['existing.txt', 'after\n'],
        ['automation/tests/a.spec.ts', 'test\n'],
      ]),
      'Publish',
    ),
  ).rejects.toThrow('Could not publish automation')
  expect(await readFile(path.join(root, 'existing.txt'), 'utf8')).toBe('before\n')
  await expect(readFile(path.join(root, 'automation/tests/a.spec.ts'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(git(root, 'rev-parse', 'HEAD')).toBe(head)
  await expect(readFile(path.join(root, '.git/index.lock'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('leaves another Git writer’s index lock intact', async () => {
  const root = await fixture()
  const lock = path.join(root, '.git/index.lock')
  await writeFile(lock, 'another writer')
  await expect(publishLocal(root, 'main', '', new Map([['qa/test.txt', 'output']]), 'Publish')).rejects.toThrow()
  expect(await readFile(lock, 'utf8')).toBe('another writer')
})

it('rejects SHA-256 before connection and publication', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'appraise-object-format-'))
  roots.push(root)
  git(root, 'init', '-q', '--object-format=sha256', '-b', 'main')
  await expect(inspectLocal(root)).rejects.toThrow('SHA-1')
  await expect(publishLocal(root, 'main', '', new Map([['output.txt', 'data']]), 'Publish')).rejects.toThrow('SHA-1')
  expect(git(root, 'ls-files')).toBe('')
})

it('stops before committing in a checkout with required commit hooks', async () => {
  const root = await fixture()
  git(root, 'config', 'core.hooksPath', '.checks')
  await mkdir(path.join(root, '.checks'))
  await writeFile(path.join(root, '.checks/pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  await expect(publishLocal(root, 'main', '', new Map([['qa/test.txt', 'output']]), 'Publish')).rejects.toThrow(
    'commit hooks',
  )
  expect(git(root, 'ls-files')).toBe('')
})

it.each([
  ['--assume-unchanged', 'replacement'],
  ['--assume-unchanged', null],
  ['--skip-worktree', 'replacement'],
  ['--skip-worktree', null],
] as const)('protects hidden edits under %s when publishing %s', async (flag, content) => {
  const root = await fixture()
  const name = 'automation/APPRAISE.md'
  const head = await publishLocal(root, 'main', '', new Map([[name, 'original']]), 'Initial')
  git(root, 'update-index', flag, name)
  await writeFile(path.join(root, name), 'private edit')
  expect(git(root, 'status', '--porcelain')).toBe('')
  const flags = git(root, 'ls-files', '-v')
  await expect(publishLocal(root, 'main', head, new Map([[name, content]]), 'Publish')).rejects.toMatchObject({
    code: 'CONFLICT',
  })
  expect(await readFile(path.join(root, name), 'utf8')).toBe('private edit')
  expect(git(root, 'rev-parse', 'HEAD')).toBe(head)
  expect(git(root, 'ls-files', '-v')).toBe(flags)
  await expect(readFile(path.join(root, '.git/index.lock'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('leaves unrelated index flags intact when publication would replace the index', async () => {
  const root = await fixture()
  const head = await publishLocal(root, 'main', '', new Map([['app.js', 'original']]), 'Initial')
  git(root, 'update-index', '--assume-unchanged', 'app.js')
  const files = new Map([['automation/APPRAISE.md', 'generated']])
  await expect(publishLocal(root, 'main', head, files, 'Publish')).rejects.toThrow('assume-unchanged')
  expect(git(root, 'ls-files', '-v')).toBe('h app.js')
  expect(git(root, 'rev-parse', 'HEAD')).toBe(head)
  await expect(readFile(path.join(root, 'automation/APPRAISE.md'))).rejects.toMatchObject({ code: 'ENOENT' })
})
