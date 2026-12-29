import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'

import {
  matchesRegistrationMarker,
  readRegistrationMarker,
  serializeTargetProjectMarker,
} from '@/lib/target-project-marker'
import { landRehearsalCheckout } from '../../../scripts/tests/fixtures/land-rehearsal-checkout'
import { prepareLandResolution, proposeLandReview } from './land-review'
import { createLocalLandResolution } from './land-resolution-git'

let home: string
beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), 'appraise-land-test-')))
})
afterEach(async () => {
  await rm(home, { recursive: true, force: true })
})

it.each(['clean', 'locator'] as const)(
  'validates both choices with exact revision lineage and does not touch Git for %s',
  async mode => {
    const f = await landRehearsalCheckout(home, mode)
    const index = await readFile(join(f.checkout, '.git', 'index'))
    const refs = f.git('show-ref')
    const initial = await proposeLandReview(f.checkout, f.observation)
    const revised = await proposeLandReview(f.checkout, f.observation, {
      previous: initial.revision,
      choice: 'feature',
    })
    expect(initial).toMatchObject({
      selected: 'base',
      label: 'Base receipt label',
      previous: null,
      evidence: { head: f.head, base: f.base, mergeBase: f.ancestor, pull: 33 },
      validation: { tests: 'not-run' },
    })
    expect(revised).toMatchObject({ previous: initial.revision, selected: 'feature', label: 'Feature receipt label' })
    expect(revised.revision).not.toBe(initial.revision)
    expect(revised.validation.snapshot).not.toBe(initial.validation.snapshot)
    expect(revised.validation.intent).toBe(initial.validation.intent)
    expect(revised.validation.changedPaths).toEqual(initial.validation.changedPaths)
    expect(initial.validation.changedPaths).toHaveLength(2)
    await expect(readFile(join(f.checkout, '.git', 'index'))).resolves.toEqual(index)
    await expect(readFile(f.sentinel)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(f.git('show-ref')).toBe(refs)
    expect(f.git('status', '--porcelain')).toBe('')
    expect(await readdir(home)).not.toContain('proposal')
  },
)

it.each([
  ['mask', /disagree on test intent/],
  ['foreign', /outside the scenario/],
] as const)('blocks %s despite well-formed collaboration data', async (mode, message) => {
  const f = await landRehearsalCheckout(home, mode)
  await expect(proposeLandReview(f.checkout, f.observation)).rejects.toThrow(message)
})

it('refuses ignored, staged, and symlinked data before proposing', async () => {
  const f = await landRehearsalCheckout(home)
  await writeFile(join(f.checkout, 'ignored-fixture.txt'), 'fixture\n')
  await expect(proposeLandReview(f.checkout, f.observation)).rejects.toThrow(/ignored/)
  await rm(join(f.checkout, 'ignored-fixture.txt'))
  await writeFile(join(f.checkout, 'README.md'), 'dirty\n')
  f.git('add', 'README.md')
  await expect(proposeLandReview(f.checkout, f.observation)).rejects.toThrow(/index/)
  f.git('restore', '--staged', '--worktree', 'README.md')
  await symlink('README.md', join(f.checkout, 'linked'))
  await expect(proposeLandReview(f.checkout, f.observation)).rejects.toThrow(/linked/)
})

it('binds ownership, head and the exact predecessor when base changes', async () => {
  const f = await landRehearsalCheckout(home)
  const initial = await proposeLandReview(f.checkout, f.observation)
  await expect(
    proposeLandReview(f.checkout, { ...f.observation, portableProjectId: 'different-owner' }),
  ).rejects.toThrow(/belong/)
  await expect(proposeLandReview(f.checkout, { ...f.observation, head: f.base })).rejects.toThrow(/feature revision/)
  await expect(
    proposeLandReview(
      f.checkout,
      { ...f.observation, base: f.movedBase },
      {
        previous: initial.revision,
        choice: 'feature',
      },
    ),
  ).rejects.toThrow(/stale/)
})

it.each(['clean', 'locator'] as const)('creates a separate replay-safe two-parent resolution for %s', async mode => {
  const f = await landRehearsalCheckout(home, mode)
  const originalIndex = await readFile(join(f.checkout, '.git', 'index'))
  const originalRefs = f.git('show-ref')
  const initial = await proposeLandReview(f.checkout, f.observation)
  const choice = await proposeLandReview(f.checkout, f.observation, { previous: initial.revision, choice: 'feature' })
  const prepared = await prepareLandResolution(f.checkout, f.observation, 'feature', choice)
  const scope = 'd'.repeat(64)
  const create = () =>
    createLocalLandResolution(f.checkout, scope, choice.revision, prepared.proposal, prepared.files, async () => {
      await proposeLandReview(f.checkout, f.observation)
    })
  const result = await create()
  expect(result.created).toBe(true)
  expect(result.branch).toContain(choice.revision)
  expect(f.git('show', '-s', '--format=%P', result.commit)).toBe(`${f.base} ${f.head}`)
  const changed = f.git('diff-tree', '--no-commit-id', '--name-only', '-r', f.base, result.commit).split('\n')
  expect(changed).toEqual(choice.validation.changedPaths.map(path => `appraise/collaboration/${path}`))
  for (const [path, content] of prepared.files)
    expect(f.git('show', `${result.commit}:appraise/collaboration/${path}`)).toBe(content.trim())
  expect(await create()).toMatchObject({ branch: result.branch, commit: result.commit, created: false })
  await expect(readFile(join(f.checkout, '.git', 'index'))).resolves.toEqual(originalIndex)
  expect(f.git('status', '--porcelain')).toBe('')
  expect(f.git('rev-parse', 'HEAD')).toBe(f.head)
  expect(f.git('show-ref')).toContain(originalRefs)
  await expect(readFile(f.sentinel)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('does not create a local branch when the final review changes', async () => {
  const f = await landRehearsalCheckout(home)
  const initial = await proposeLandReview(f.checkout, f.observation)
  const prepared = await prepareLandResolution(f.checkout, f.observation, 'base', initial)
  const refs = f.git('show-ref')
  await expect(
    createLocalLandResolution(
      f.checkout,
      'e'.repeat(64),
      initial.revision,
      prepared.proposal,
      prepared.files,
      async () => {
        throw new Error('review changed')
      },
    ),
  ).rejects.toThrow(/review changed/)
  expect(f.git('show-ref')).toBe(refs)
})

it('preserves the registered project marker through review and local resolution', async () => {
  const f = await landRehearsalCheckout(home, 'locator')
  const folder = join(f.checkout, '.appraisejs')
  await mkdir(folder)
  const owner = {
    id: f.observation.projectId,
    fingerprint: 'sha256:' + '2'.repeat(64),
    displayName: 'Receipt',
    automationFramework: null,
  }
  const hub = 'sha256:' + '3'.repeat(64)
  const text = serializeTargetProjectMarker(owner, hub, new Date().toISOString())
  await writeFile(join(folder, 'project.json'), text)
  const marker = await readRegistrationMarker(f.checkout)
  expect(marker?.text).toBe(text)
  expect(matchesRegistrationMarker(text, owner, hub)).toBe(true)
  expect(matchesRegistrationMarker(text, { ...owner, id: 'other' }, hub)).toBe(false)
  const observation = { ...f.observation, markerDigest: marker!.digest }
  const proposal = await proposeLandReview(f.checkout, observation)
  const prepared = await prepareLandResolution(f.checkout, observation, 'base', proposal)
  expect(prepared.proposal.validation.snapshot).toBe(proposal.validation.snapshot)
  expect(await readFile(join(folder, 'project.json'), 'utf8')).toBe(text)
  await writeFile(join(folder, 'note.txt'), 'Local note')
  await expect(prepareLandResolution(f.checkout, observation, 'base', proposal)).rejects.toThrow(/registration changed/)
})
