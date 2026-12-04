import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'

import { landRehearsalCheckout } from '../../../scripts/tests/fixtures/land-rehearsal-checkout'
import { proposeLandReview } from './land-review'

let home: string
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'appraise-land-test-'))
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
