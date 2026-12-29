import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'

import { playwrightProjectFiles, playwrightProjectFingerprint } from '@/lib/project-export/playwright-project'
import { reviewCiSetup } from './ci-setup-review'

async function fixture() {
  const path = await mkdtemp(join(await realpath(tmpdir()), 'ci-checkout-review-'))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: path, encoding: 'utf8' })
  git('init', '-q', '-b', 'main')
  await mkdir(join(path, '.github/workflows'), { recursive: true })
  const existing = join(path, '.github/workflows/unrelated.yml')
  const text = 'name: unrelated fixture sentinel\n'
  await writeFile(existing, text)
  git('add', '--', '.github/workflows/unrelated.yml')
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'base')
  const project = { id: 'project', kind: 'LOCAL_WORKSPACE' as const, canonicalPath: path }
  const files = playwrightProjectFiles(project.id, [
    {
      journeyId: 'journey',
      stableScenarioId: 'test',
      scenarioRevisionId: 'approved-v1',
      brief: 'Brief',
      title: 'Test',
      gherkinSteps: ['Given a step'],
      reviewSteps: [{ firstLine: 1 }],
      testCaseId: 'case',
      approvedStepIds: ['step'],
      planHash: 'plan',
      sourceHash: 'source',
      source: '// Standalone fixture\n',
    },
  ])
  const review = (expected?: string, bundle = files) =>
    reviewCiSetup(project, playwrightProjectFingerprint(files), expected, async () => bundle)
  return { path, git, files, existing, text, review }
}

it('previews exact additions, reports existing workflow names only and preserves checkout bytes', async () => {
  const { path, git, files, existing, text, review } = await fixture()
  try {
    const index = await readFile(join(path, '.git/index'))
    const result = await review()
    expect(result.status).toBe('ready')
    if (result.status !== 'ready') throw Error('Expected a ready checkout')
    expect(result.checkout).toEqual({
      repository: path.split('/').at(-1),
      path,
      branch: 'main',
      commit: git('rev-parse', 'HEAD').trim(),
    })
    expect(result.workflows).toEqual(['.github/workflows/unrelated.yml'])
    expect(result.diff).toContain('+++ b/.github/workflows/appraise-playwright.yml')
    expect(result.diff).toContain('+  push:')
    expect(result.diff).toContain("+  schedule:\n+    - cron: '17 3 * * *'")
    expect(result.diff).toContain('+  workflow_dispatch:')
    expect(result.diff).not.toContain(text.trim())
    expect(result.proposedPaths).toEqual([...files.keys()].sort())
    execFileSync('git', ['apply', '--check', '-'], { cwd: path, input: result.diff! })
    expect(await review(result.reviewFingerprint)).toEqual(result)
    expect(await readFile(existing, 'utf8')).toBe(text)
    expect((await readFile(join(path, '.git/index'))).equals(index)).toBe(true)
    expect(git('status', '--porcelain')).toBe('')
  } finally {
    await rm(path, { recursive: true, force: true })
  }
})

it('rejects changed export bytes, changed branches and changed existing workflow metadata', async () => {
  const { path, git, files, existing, review } = await fixture()
  try {
    const first = await review()
    if (first.status !== 'ready') throw Error('Expected a ready checkout')
    const changed = new Map(files)
    changed.set('appraise-playwright/package.json', '{}\n')
    expect(await review(first.reviewFingerprint, changed)).toEqual({ status: 'stale' })
    git('switch', '-qc', 'other')
    expect(await review(first.reviewFingerprint)).toEqual({ status: 'stale' })
    const second = await review()
    if (second.status !== 'ready') throw Error('Expected a ready checkout')
    await writeFile(existing, 'name: changed unrelated workflow\n')
    expect(await review(second.reviewFingerprint)).toEqual({ status: 'stale' })
    const third = await review()
    if (third.status !== 'ready') throw Error('Expected a ready checkout')
    git(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      'commit',
      '--allow-empty',
      '-qm',
      'new base',
    )
    expect(await review(third.reviewFingerprint)).toEqual({ status: 'stale' })
  } finally {
    await rm(path, { recursive: true, force: true })
  }
})

it('blocks staged, working-tree and symlink collisions without showing a replacement diff', async () => {
  const { path, git, review } = await fixture()
  try {
    const workflow = '.github/workflows/appraise-playwright.yml'
    await writeFile(join(path, workflow), 'name: collision fixture\n')
    git('add', '--', workflow)
    await rm(join(path, workflow))
    await symlink('.github', join(path, 'appraise-playwright'))
    const result = await review()
    expect(result).toMatchObject({ status: 'collision', collisions: [workflow, 'appraise-playwright'], diff: null })
  } finally {
    await rm(path, { recursive: true, force: true })
  }
})

it('refuses a destination changed while the export is being regenerated', async () => {
  const { path, files } = await fixture()
  try {
    const result = await reviewCiSetup(
      { id: 'project', kind: 'LOCAL_WORKSPACE', canonicalPath: path },
      playwrightProjectFingerprint(files),
      undefined,
      async () => {
        await writeFile(join(path, '.github/workflows/appraise-playwright.yml'), 'name: appeared during review\n')
        return files
      },
    )
    expect(result).toEqual({ status: 'stale' })
  } finally {
    await rm(path, { recursive: true, force: true })
  }
})

it('permits the portable fallback when no local checkout is registered', async () => {
  const { path, files } = await fixture()
  try {
    const fingerprint = playwrightProjectFingerprint(files)
    const project = { id: 'project', kind: 'REMOTE_BLACK_BOX' as const, canonicalPath: null }
    expect(await reviewCiSetup(project, fingerprint, undefined, async () => files)).toMatchObject({
      status: 'unavailable',
      exportFingerprint: fingerprint,
    })
    expect(await reviewCiSetup(project, fingerprint, 'old-review', async () => files)).toEqual({ status: 'stale' })
  } finally {
    await rm(path, { recursive: true, force: true })
  }
})
