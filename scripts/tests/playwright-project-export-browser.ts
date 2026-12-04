import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { chromium, expect } from '@playwright/test'

import prisma from '@/config/db-config'

const [app, zip] = process.argv.slice(2)
assert.ok(app && zip && new URL(app).hostname === '127.0.0.1')
assert.ok(process.env.DATABASE_URL?.endsWith('/browser.db'), 'Use a copied disposable browser fixture.')

async function exercise() {
  const { targetProjectId } = await prisma.qualityJourney.findFirstOrThrow()
  const browser = await chromium.launch()
  const page = await browser.newPage({ acceptDownloads: true })
  try {
    const authoring = '/authoring?' + new URLSearchParams({ project: targetProjectId })
    await page.route('**/*', route =>
      new URL(route.request().url()).origin === new URL(app).origin ? route.continue() : route.abort(),
    )
    await page.goto(app + authoring, { timeout: 60_000 })
    await page.getByRole('link', { name: 'Export project to Playwright' }).click({ timeout: 60_000 })
    await expect(page.getByRole('heading', { name: 'Export project to Playwright' })).toBeVisible({ timeout: 60_000 })
    await expect(page.getByText(/1 approved scenario\./)).toBeVisible()
    const link = page.getByRole('link', { name: 'Download Playwright project' })
    const reviewHref = await link.getAttribute('href')
    assert.ok(reviewHref)
    const [download] = await Promise.all([page.waitForEvent('download'), link.click()])
    assert.equal(download.suggestedFilename(), 'appraise-playwright-project.zip')
    await download.saveAs(zip)
    const second = await page.request.get(app + reviewHref)
    assert.equal(second.status(), 200)
    assert.deepEqual(await second.body(), await readFile(zip))
    const changedReview = new URL(reviewHref, app)
    changedReview.searchParams.set('review', '0'.repeat(64))
    assert.equal((await page.request.get(changedReview.href)).status(), 409)

    await prisma.testCase.create({
      data: { targetProjectId, title: 'Uncovered fixture case', description: '' },
    })
    await page.reload({ timeout: 60_000 })
    await expect(page.getByText(/Export blocked/)).toBeVisible()
    await expect(page.getByText(/This published case has no verified active Journey approval/)).toBeVisible()
    await expect(page.getByRole('link', { name: 'Download Playwright project' })).toHaveCount(0)
    const refused = await page.request.get(app + reviewHref)
    assert.equal(refused.status(), 409)
    assert.match(await refused.text(), /no verified active Journey approval/)
    assert.ok(!refused.headers()['content-type'].includes('application/zip'))
    console.log(
      JSON.stringify({
        projectId: targetProjectId,
        archiveSha256: createHash('sha256')
          .update(await readFile(zip))
          .digest('hex'),
        repeatedDownloadMatches: true,
        staleReviewStatus: 409,
        uncoveredCaseStatus: refused.status(),
      }),
    )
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
