import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect, type Page } from '@playwright/test'

import prisma from '@/config/db-config'
import { exportPlaywrightProject } from '@/services/coordinator/playwright-project-export'

const [app, checkout, double, evidence, referenceZip, mode] = process.argv.slice(2)
assert.ok(app && checkout && double && evidence && referenceZip)
assert.equal(new URL(app).hostname, '127.0.0.1')
assert.equal(new URL(double).hostname, '127.0.0.1')
assert.ok(process.env.DATABASE_URL?.endsWith('/ci-review.db'))
assert.ok(['race', 'move-base-after-ref', 'move-base-at-draft', 'lost-stale-draft'].includes(mode))

async function fixture(command?: string) {
  const response = await fetch(double + '/fixture' + (command ? '?mode=' + command : ''))
  assert.ok(response.ok)
  return response.json()
}

const confirm = (page: Page) => page.getByRole('button', { name: 'Confirm draft setup PR' })
const success = (page: Page) => page.getByText('Draft #1 verified', { exact: false })
const alert = (page: Page) =>
  page
    .locator('form')
    .filter({ has: confirm(page) })
    .getByRole('alert')

async function exercise() {
  const { targetProjectId } = await prisma.qualityJourney.findFirstOrThrow()
  await prisma.targetProject.update({
    where: { id: targetProjectId },
    data: { kind: 'LOCAL_WORKSPACE', canonicalPath: checkout, canonicalIdentity: 'path:' + checkout },
  })
  const exported = await exportPlaywrightProject(targetProjectId)
  const browser = await chromium.launch()
  try {
    await fixture(mode)
    const open = async () => {
      const page = await browser.newPage({ acceptDownloads: true })
      await page.route('**/*', route =>
        new URL(route.request().url()).origin === new URL(app).origin ? route.continue() : route.abort(),
      )
      await page.goto(app + '/authoring?' + new URLSearchParams({ project: targetProjectId }))
      await page.getByRole('link', { name: 'Export project to Playwright' }).click()
      await page.getByRole('link', { name: 'Set up CI', exact: true }).click()
      await expect(confirm(page)).toBeVisible()
      return page
    }

    const first = await open()
    const initial = await fixture()
    assert.deepEqual(initial.writes, [])
    let stranded
    let zipSha256
    if (mode === 'move-base-at-draft' || mode === 'lost-stale-draft') {
      const needsReview = first.getByRole('alert').filter({ hasText: 'Needs review: the GitHub base changed' })
      const link = first.getByRole('link', { name: 'Open draft #1 on GitHub' })
      // Deliberately move after all client rechecks to record the REST atomicity limit.
      await confirm(first).click()
      if (mode === 'lost-stale-draft') {
        await expect(alert(first)).toContainText('did not confirm the write')
        await expect(link).toHaveCount(0)
      } else {
        await expect(needsReview).toBeVisible()
      }
      await expect(success(first)).toHaveCount(0)
      const outcome = await fixture()
      assert.deepEqual(outcome.writes, ['/git/trees', '/git/commits', '/git/refs', '/pulls'])
      assert.equal(outcome.drafts.length, 1)
      const [draft] = outcome.drafts
      assert.notEqual(draft.base.sha, initial.base)
      assert.equal(new Map(outcome.refs).get('unrelated-fixture'), initial.base)
      assert.equal(new Map(outcome.refs).get(draft.head.ref), draft.head.sha)
      const setup = new Map<string, { message: string; parents: { sha: string }[]; tree: { sha: string } }>(
        outcome.commits,
      ).get(draft.head.sha)!
      assert.deepEqual(setup.parents, [{ sha: initial.base }])
      assert.ok(setup.message.endsWith(draft.body))

      async function assertNeedsReview() {
        await expect(needsReview).toContainText(draft.head.ref)
        await expect(needsReview).toContainText(draft.head.sha)
        await expect(link).toHaveAttribute('href', 'https://github.com/fixture-org/receipt/pull/1')
        await expect(success(first)).toHaveCount(0)
        await expect(confirm(first)).toHaveCount(0)
      }
      if (mode === 'move-base-at-draft') await assertNeedsReview()
      for (let reopen = 0; reopen < 2; reopen++) {
        await first.reload()
        await confirm(first).click()
        await assertNeedsReview()
        assert.deepEqual(await fixture(), outcome)
      }
      for (const foreign of ['foreign-draft', 'wrong-head-draft']) {
        await fixture(foreign)
        await first.reload()
        await confirm(first).click()
        await expect(alert(first)).toContainText('repository, base, files, or setup branch changed')
        await expect(link).toHaveCount(0)
        assert.deepEqual(await fixture(), outcome)
      }
      const [fallback] = await Promise.all([
        first.waitForEvent('download'),
        first.getByRole('link', { name: 'Download Playwright project' }).click(),
      ])
      assert.deepEqual(await readFile((await fallback.path())!), await readFile(referenceZip))
      const receipt = {
        mode,
        reviewedBase: initial.base,
        actualDraftBase: draft.base.sha,
        branch: draft.head.ref,
        commit: draft.head.sha,
        draft: draft.number,
        attempts: outcome.writes,
        verifiedSuccessShown: false,
        needsReviewLink: 'https://github.com/fixture-org/receipt/pull/1',
        replayWriteFree: true,
        unrelatedRefPreserved: true,
        foreignAndWrongHeadLinksWithheld: true,
        exactFallback: true,
      }
      await writeFile(join(evidence, 'boundary-receipt.json'), JSON.stringify(receipt, null, 2) + '\n')
      console.log(JSON.stringify(receipt))
      return
    }
    if (mode === 'race') {
      const second = await open()
      await Promise.all([confirm(first).click(), confirm(second).click()])
      await Promise.all([
        expect(success(first)).toBeVisible({ timeout: 35_000 }),
        expect(success(second)).toBeVisible({ timeout: 35_000 }),
      ])
      assert.equal(await success(first).innerText(), await success(second).innerText())
    } else {
      await confirm(first).click()
      await expect(alert(first)).toContainText('repository, base, files, or setup branch changed')
      await expect(success(first)).toHaveCount(0)
      stranded = await fixture()
      assert.deepEqual(stranded.writes, ['/git/trees', '/git/commits', '/git/refs'])
      assert.equal(stranded.drafts.length, 0)
      assert.equal(stranded.refs.filter(([name]: [string, string]) => name.startsWith('appraise/ci-')).length, 1)
      assert.notEqual(new Map(stranded.refs).get(stranded.baseBranch), stranded.base)
      assert.equal(new Map(stranded.refs).get('unrelated-fixture'), stranded.base)
      await first.reload()
      await confirm(first).click()
      await expect(alert(first)).toContainText('repository, base, files, or setup branch changed')
      assert.deepEqual(await fixture(), stranded)
      const [download] = await Promise.all([
        first.waitForEvent('download'),
        first.getByRole('link', { name: 'Download Playwright project' }).click(),
      ])
      const bytes = await readFile((await download.path())!)
      assert.deepEqual(bytes, await readFile(referenceZip))
      zipSha256 = createHash('sha256').update(bytes).digest('hex')
      // Restore the disposable provider fixture only. This is never an app recovery action.
      await fixture('restore-fixture-base')
      await first.reload()
      await confirm(first).click()
      await expect(success(first)).toBeVisible()
    }

    const result = await fixture()
    const [{ number, head, base }] = result.drafts
    assert.equal(result.drafts.length, 1)
    assert.equal(base.sha, initial.base)
    assert.equal(new Map(result.refs).get('unrelated-fixture'), initial.base)
    assert.deepEqual(result.refs, [...initial.refs, [head.ref, head.sha]])
    const commits = new Map<string, { parents: { sha: string }[]; tree: { sha: string } }>(result.commits)
    const setupCommit = commits.get(head.sha)!
    assert.deepEqual(setupCommit.parents, [{ sha: initial.base }])
    assert.equal(commits.size, mode === 'race' ? 2 : 3)
    const expectedFiles = Array.from(exported, ([path, content]) => ({
      path,
      mode: '100644',
      type: 'blob',
      sha: createHash('sha1')
        .update('blob ' + Buffer.byteLength(content) + '\0')
        .update(content)
        .digest('hex'),
    }))
    assert.deepEqual(new Map(result.trees).get(setupCommit.tree.sha), [...initial.original, ...expectedFiles])
    if (mode === 'race') {
      assert.deepEqual(result.raceArrivals, { branch: 2, draft: 2 })
      for (const endpoint of ['/git/trees', '/git/commits', '/git/refs', '/pulls']) {
        assert.equal(result.writes.filter((path: string) => path === endpoint).length, 2, endpoint)
      }
    } else {
      assert.deepEqual(result.writes, [...stranded.writes, '/pulls'])
    }
    await first.reload()
    await confirm(first).click()
    await expect(success(first)).toBeVisible()
    assert.deepEqual(await fixture(), result)

    const receipt = {
      mode,
      base: base.sha,
      branch: head.ref,
      commit: head.sha,
      draft: number,
      approvedFiles: expectedFiles.length,
      attempts: result.writes,
      raceArrivals: result.raceArrivals,
      unrelatedRefPreserved: true,
      replayWriteFree: true,
      drift: stranded && {
        movedBase: new Map(stranded.refs).get(stranded.baseBranch),
        writes: stranded.writes,
        draftCount: 0,
        zipSha256,
      },
    }
    await writeFile(join(evidence, 'boundary-receipt.json'), JSON.stringify(receipt, null, 2) + '\n')
    console.log(JSON.stringify(receipt))
  } finally {
    await browser.close()
  }
}

exercise()
  .finally(async () => prisma.$disconnect())
  .catch(error => {
    console.error(error)
    process.exitCode = 1
  })
