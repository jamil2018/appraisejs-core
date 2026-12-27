import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { expect, it } from 'vitest'

import {
  playwrightProjectFiles,
  playwrightProjectFingerprint,
  playwrightWorkflowPath,
} from '@/lib/project-export/playwright-project'
import { localFixtureDraftTransport } from '../../../scripts/tests/fixtures/ci-setup-draft-transport'
import { confirmCiSetupPr, type CiSetupDraftTransport } from './ci-setup-pr'
import { reviewCiSetup } from './ci-setup-review'
import { exportPlaywrightProject } from './playwright-project-export'

async function checkoutFixture(projectId = 'fixture-project', exportBundle?: () => Promise<Map<string, string>>) {
  const path = await mkdtemp(join(tmpdir(), 'ci-draft-transaction-'))
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: path,
      encoding: 'utf8',
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    })
  const commit = (message: string, ...args: string[]) =>
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', message, ...args)
  git('init', '-q', '-b', 'main')
  await mkdir(join(path, '.github/workflows'), { recursive: true })
  const unrelatedPath = '.github/workflows/unrelated.yml'
  await writeFile(join(path, unrelatedPath), 'name: unrelated test workflow\n')
  await writeFile(join(path, 'README.md'), 'existing user file\n')
  git('add', '--', unrelatedPath, 'README.md')
  commit('fixture base')

  const project = { id: projectId, kind: 'LOCAL_WORKSPACE' as const, canonicalPath: path }
  const files = exportBundle
    ? await exportBundle()
    : playwrightProjectFiles(projectId, [
        {
          journeyId: 'journey',
          stableScenarioId: 'test',
          scenarioRevisionId: 'revision',
          brief: 'Brief',
          title: 'Test',
          gherkinSteps: ['Given a step'],
          reviewSteps: [{ firstLine: 1 }],
          testCaseId: 'scenario',
          approvedStepIds: ['step'],
          planHash: 'plan',
          sourceHash: 'source',
          source: '// Disposable scenario\n',
        },
      ])
  const review = (selected: Parameters<typeof reviewCiSetup>[0], exportHash: string, expected?: string) =>
    reviewCiSetup(selected, exportHash, expected, exportBundle ?? (async () => files))
  const reviewed = await review(project, playwrightProjectFingerprint(files))
  if (reviewed.status !== 'ready' || !('checkout' in reviewed)) throw Error('Fixture review was not ready')
  const request = {
    action: 'CREATE_DRAFT_SETUP_PR',
    exportFingerprint: reviewed.exportFingerprint,
    reviewFingerprint: reviewed.reviewFingerprint,
  }
  const setupRefs = () =>
    git('for-each-ref', '--format=%(refname)', 'refs/heads/appraise', 'refs/appraise-test').split('\n').filter(Boolean)
  const confirm = (transport?: CiSetupDraftTransport, value: unknown = request) =>
    confirmCiSetupPr(project, value, transport, review)
  return { path, git, commit, setupRefs, confirm, request, project, files, reviewed, unrelatedPath }
}

it('refuses missing or forged confirmation and keeps stock operation unavailable', async () => {
  const f = await checkoutFixture()
  try {
    const transport = await localFixtureDraftTransport(f.path)
    await expect(f.confirm(transport, { ...f.request, action: 'PREVIEW' })).rejects.toMatchObject({
      code: 'VALIDATION',
    })
    await expect(f.confirm(transport, { ...f.request, merge: true })).rejects.toMatchObject({ code: 'VALIDATION' })
    await expect(f.confirm()).rejects.toMatchObject({ details: { reason: 'SETUP_PR_TRANSPORT_UNAVAILABLE' } })
    expect(f.setupRefs()).toEqual([])
  } finally {
    await rm(f.path, { recursive: true, force: true })
  }
})

it('recovers a lost acknowledgement and publishes exactly the reviewed added files', async () => {
  const f = await checkoutFixture()
  try {
    const beforeIndex = await readFile(join(f.path, '.git/index'))
    let original: unknown
    await expect(
      f.confirm(
        await localFixtureDraftTransport(f.path, {
          afterPublish: receipt => {
            original = receipt
            throw new Error('Fixture acknowledgement lost')
          },
        }),
      ),
    ).rejects.toThrow('Fixture acknowledgement lost')
    const retry = await f.confirm(await localFixtureDraftTransport(f.path))
    expect(retry).toEqual(original)
    expect(retry.status).toBe('draft')
    expect(f.setupRefs()).toEqual(['refs/appraise-test/draft-prs/' + retry.operationId, 'refs/heads/' + retry.branch])
    expect(f.git('rev-parse', retry.commit + '^').trim()).toBe(f.reviewed.checkout.commit)
    expect(f.git('rev-parse', 'HEAD').trim()).toBe(f.reviewed.checkout.commit)
    expect(
      f.git('diff-tree', '-r', '--no-commit-id', '--name-status', retry.baseCommit, retry.commit).trim().split('\n'),
    ).toEqual([...f.files.keys()].sort().map(path => 'A\t' + path))
    for (const [path, contents] of f.files) expect(f.git('show', retry.commit + ':' + path)).toBe(contents)
    expect(f.git('show', retry.commit + ':' + f.unrelatedPath)).toBe('name: unrelated test workflow\n')
    expect(f.git('show', retry.commit + ':README.md')).toBe('existing user file\n')
    expect((await readFile(join(f.path, '.git/index'))).equals(beforeIndex)).toBe(true)
    expect(f.git('status', '--porcelain')).toBe('')
  } finally {
    await rm(f.path, { recursive: true, force: true })
  }
})

it('deduplicates concurrent confirmations against one atomic branch and draft receipt', async () => {
  const f = await checkoutFixture()
  try {
    const first = await localFixtureDraftTransport(f.path)
    const second = await localFixtureDraftTransport(f.path)
    const receipts = await Promise.all([f.confirm(first), f.confirm(second)])
    expect(receipts[1]).toEqual(receipts[0])
    expect(f.setupRefs()).toHaveLength(2)
  } finally {
    await rm(f.path, { recursive: true, force: true })
  }
})

it('refuses stale checkout and export fingerprints and new destination collisions before transport', async () => {
  const f = await checkoutFixture()
  try {
    const transport = await localFixtureDraftTransport(f.path)
    await expect(f.confirm(transport, { ...f.request, exportFingerprint: '0'.repeat(64) })).rejects.toMatchObject({
      details: { reason: 'SETUP_PR_REVIEW_STALE' },
    })
    const collision = join(f.path, playwrightWorkflowPath)
    await writeFile(collision, 'name: do not replace\n')
    await expect(f.confirm(transport)).rejects.toMatchObject({ details: { reason: 'SETUP_PR_REVIEW_STALE' } })
    expect(await readFile(collision, 'utf8')).toBe('name: do not replace\n')
    await rm(collision)
    f.commit('changed base', '--allow-empty')
    await expect(f.confirm(transport)).rejects.toMatchObject({ details: { reason: 'SETUP_PR_REVIEW_STALE' } })
    expect(f.setupRefs()).toEqual([])
  } finally {
    await rm(f.path, { recursive: true, force: true })
  }
})

it('refuses a racing base move at the atomic Git compare-and-set', async () => {
  const f = await checkoutFixture()
  try {
    await expect(
      f.confirm(
        await localFixtureDraftTransport(f.path, {
          beforePublish: () => f.commit('racing base', '--allow-empty'),
        }),
      ),
    ).rejects.toMatchObject({ details: { reason: 'FIXTURE_STALE_BASE' } })
    expect(f.setupRefs()).toEqual([])
  } finally {
    await rm(f.path, { recursive: true, force: true })
  }
})

it('preserves a conflicting draft branch and creates no receipt', async () => {
  const f = await checkoutFixture()
  try {
    const local = await localFixtureDraftTransport(f.path)
    const transport: CiSetupDraftTransport = {
      createDraft(intent, recheck) {
        f.git('branch', 'appraise/ci-setup/' + intent.operationId, intent.baseCommit)
        return local.createDraft(intent, recheck)
      },
    }
    await expect(f.confirm(transport)).rejects.toMatchObject({ details: { reason: 'FIXTURE_SETUP_BRANCH_CONFLICT' } })
    expect(f.setupRefs()).toHaveLength(1)
    expect(f.setupRefs()[0]).toMatch(/^refs\/heads\/appraise\/ci-setup\//)
    expect(f.git('rev-parse', f.setupRefs()[0]).trim()).toBe(f.reviewed.checkout.commit)
  } finally {
    await rm(f.path, { recursive: true, force: true })
  }
})

it.runIf(process.env.APPRAISE_PREPARED_EXPORT_FIXTURE)(
  'commits the exact existing approved Playwright project in a disposable Git repository',
  async () => {
    const storage = await mkdtemp(join(tmpdir(), 'ci-draft-evidence-'))
    const file = join(storage, 'copy.db')
    await copyFile(process.env.APPRAISE_PREPARED_EXPORT_FIXTURE!, file)
    const client = new PrismaClient({ datasources: { db: { url: 'file:' + file } } })
    let f: Awaited<ReturnType<typeof checkoutFixture>> | undefined
    try {
      const before = await readFile(file)
      const { targetProjectId } = await client.qualityJourney.findFirstOrThrow()
      f = await checkoutFixture(targetProjectId, () => exportPlaywrightProject(targetProjectId, client))
      const receipt = await f.confirm(await localFixtureDraftTransport(f.path))
      expect((await readFile(file)).equals(before)).toBe(true)
      for (const [path, contents] of f.files) expect(f.git('show', receipt.commit + ':' + path)).toBe(contents)
      const manifest = JSON.parse(f.files.get('appraise-playwright/appraise-project.json')!)
      expect(manifest.scenarios.length).toBeGreaterThan(0)
      const expected = [
        playwrightWorkflowPath,
        'appraise-playwright/.gitignore',
        'appraise-playwright/README.md',
        'appraise-playwright/appraise-project.json',
        'appraise-playwright/cucumber-reporter.cjs',
        'appraise-playwright/package-lock.json',
        'appraise-playwright/package.json',
        'appraise-playwright/playwright.config.cjs',
        'appraise-playwright/tests/project.spec.cjs',
        ...manifest.scenarios.map(({ source }: { source: string }) => 'appraise-playwright/' + source),
      ].sort()
      expect([...f.files.keys()].sort()).toEqual(expected)
      expect(
        f
          .git('diff-tree', '-r', '--no-commit-id', '--name-status', receipt.baseCommit, receipt.commit)
          .trim()
          .split('\n'),
      ).toEqual(expected.map(path => 'A\t' + path))
      expect(f.setupRefs()).toHaveLength(2)
      expect(f.git('status', '--porcelain')).toBe('')
      console.log(
        'CI_SETUP_FIXTURE ' +
          JSON.stringify({
            exportFingerprint: f.request.exportFingerprint,
            ...receipt,
          }),
      )
    } finally {
      await client.$disconnect()
      if (f) await rm(f.path, { recursive: true, force: true })
      await rm(storage, { recursive: true, force: true })
    }
  },
)

it('does not transfer a confirmation to a different checkout with the same export bytes', async () => {
  const first = await checkoutFixture()
  const second = await checkoutFixture()
  try {
    expect(first.request.exportFingerprint).toBe(second.request.exportFingerprint)
    await expect(second.confirm(await localFixtureDraftTransport(second.path), first.request)).rejects.toMatchObject({
      details: { reason: 'SETUP_PR_REVIEW_STALE' },
    })
    expect(second.setupRefs()).toEqual([])
  } finally {
    await rm(first.path, { recursive: true, force: true })
    await rm(second.path, { recursive: true, force: true })
  }
})
