import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'

import prisma from '@/config/db-config'
import { exportPlaywrightProject } from '@/services/coordinator/playwright-project-export'

const [app, checkout, doubleUrl, evidence, referenceZip] = process.argv.slice(2)
assert.ok(app && checkout && doubleUrl && evidence && referenceZip)
assert.equal(new URL(app).hostname, '127.0.0.1')
assert.equal(new URL(doubleUrl).hostname, '127.0.0.1')
assert.ok(process.env.DATABASE_URL?.endsWith('/ci-review.db'), 'Use a disposable database copy.')

async function fixture(mode?: string) {
  const response = await fetch(doubleUrl + '/fixture' + (mode ? '?mode=' + mode : ''))
  assert.ok(response.ok)
  return response.json()
}

async function exercise() {
  const { targetProjectId } = await prisma.qualityJourney.findFirstOrThrow()
  const project = await prisma.targetProject.update({
    where: { id: targetProjectId },
    data: { kind: 'LOCAL_WORKSPACE', canonicalPath: checkout, canonicalIdentity: 'path:' + checkout },
  })
  const exported = await exportPlaywrightProject(project.id)
  const browser = await chromium.launch()
  const page = await browser.newPage({ acceptDownloads: true })
  try {
    await page.route('**/*', route =>
      new URL(route.request().url()).origin === new URL(app).origin ? route.continue() : route.abort(),
    )
    await page.goto(app + '/authoring?' + new URLSearchParams({ project: targetProjectId }), { timeout: 90_000 })
    await page.getByRole('link', { name: 'Export project to Playwright' }).click()
    await page.getByRole('link', { name: 'Set up CI', exact: true }).click()
    const confirm = page.getByRole('button', { name: 'Confirm draft setup PR' })
    await expect(confirm).toBeVisible({ timeout: 60_000 })
    await expect(page.getByText('fixture-org/receipt', { exact: true })).toBeVisible()
    const alert = page.locator('form').filter({ has: confirm }).getByRole('alert')
    const reviewUrl = page.url()
    assert.deepEqual((await fixture()).writes, [])

    const collision = join(checkout, '.github/workflows/appraise-playwright.yml')
    await writeFile(collision, 'name: added after review\n')
    await confirm.click()
    await expect(alert).toContainText('destination or export changed')
    assert.deepEqual((await fixture()).writes, [])
    await rm(collision)
    await page.goto(reviewUrl)

    for (const mode of ['wrong-repo', 'stale', 'collision', 'truncated', 'denied']) {
      await fixture(mode)
      await confirm.click()
      await expect(alert).toContainText(
        mode === 'truncated' || mode === 'denied'
          ? 'could not be verified'
          : 'repository, base, files, or setup branch changed',
      )
      assert.deepEqual((await fixture()).writes, [], mode)
      await page.goto(reviewUrl)
    }

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('link', { name: 'Download Playwright project' }).click(),
    ])
    const zip = join(evidence, 'fallback.zip')
    await download.saveAs(zip)
    assert.deepEqual(await readFile(zip), await readFile(referenceZip))

    await fixture('lose-ref-and-draft')
    await confirm.click()
    await expect(alert).toContainText('did not confirm the write')
    await expect(page.getByText('Draft #1 verified', { exact: false })).toHaveCount(0)
    const interrupted = await fixture()
    assert.deepEqual(interrupted.writes, ['/git/trees', '/git/commits', '/git/refs', '/pulls'])
    assert.equal(interrupted.drafts.length, 1)

    await page.reload()
    await confirm.click()
    await expect(page.getByText('Draft #1 verified', { exact: false })).toBeVisible()
    await expect(confirm).toHaveCount(0)
    await expect(page.getByText(/workflow has not been run by this setup/)).toBeVisible()
    const replay = await fixture()
    assert.deepEqual(replay, interrupted)
    assert.equal(replay.refs.length, 2)
    assert.equal(replay.refs[0][1], replay.base)
    const head = replay.drafts[0].head.sha
    await expect(page.getByText(head, { exact: true })).toBeHidden()
    await page.locator('summary').filter({ hasText: 'Exact draft revision' }).press('Enter')
    await expect(page.getByText(head, { exact: true })).toBeVisible()
    const commits = new Map(replay.commits)
    const trees = new Map(replay.trees)
    const generated = trees.get((commits.get(head) as { tree: { sha: string } }).tree.sha) as {
      path: string
      mode: string
      type: string
      sha: string
    }[]

    const reviewed = Array.from(exported, ([path, content]) => ({
      path,
      mode: '100644',
      type: 'blob',
      sha: createHash('sha1')
        .update('blob ' + Buffer.byteLength(content) + '\0')
        .update(content)
        .digest('hex'),
    }))
    assert.deepEqual(generated, [...replay.original, ...reviewed])
    assert.ok(!(await page.content()).includes('fixture-only'))
    await fixture('closed-draft')
    await page.reload()
    await confirm.click()
    await expect(alert).toContainText('repository, base, files, or setup branch changed')
    assert.deepEqual(await fixture(), replay)

    const receipt = {
      project: project.id,
      repo: replay.drafts[0].base.repo,
      base: replay.base,
      baseBranch: replay.baseBranch,
      head,
      branch: replay.drafts[0].head.ref,
      draft: replay.drafts[0].number,
      writes: replay.writes,
      files: reviewed,
      fallbackSha256: createHash('sha256')
        .update(await readFile(zip))
        .digest('hex'),
      zeroWritesFor: ['local-stale', 'wrong-repo', 'stale', 'collision', 'truncated', 'denied', 'closed-draft'],
      lostDraftRecoveredWithoutNewWrites: true,
    }
    await writeFile(join(evidence, 'github-ci-browser-receipt.json'), JSON.stringify(receipt, null, 2) + '\n')
    console.log(JSON.stringify(receipt))
  } finally {
    await browser.close()
  }
}

exercise()
  .catch(error => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(async () => prisma.$disconnect())
