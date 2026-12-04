import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'

import prisma from '@/config/db-config'
import { createTargetProjectFixture } from '@/test/migrated-test-database'

const [app, checkout, evidence, referenceZip] = process.argv.slice(2)
assert.ok(app && checkout && evidence && referenceZip && new URL(app).hostname === '127.0.0.1')
assert.ok(process.env.DATABASE_URL?.endsWith('/ci-review.db'), 'Use a disposable database copy.')
const git = (...args: string[]) => execFileSync('git', args, { cwd: checkout, encoding: 'utf8' })
const existing = join(checkout, '.github/workflows/unrelated.yml')
const conflicting = join(checkout, '.github/workflows/appraise-playwright.yml')

async function exercise() {
  const { targetProjectId } = await prisma.qualityJourney.findFirstOrThrow()
  const plain = join(evidence, 'no-checkout')
  await mkdir(plain, { recursive: true })
  await prisma.targetProject.update({
    where: { id: targetProjectId },
    data: { kind: 'LOCAL_WORKSPACE', canonicalPath: plain, canonicalIdentity: 'path:' + plain },
  })
  const emptyProject = await createTargetProjectFixture(prisma, {
    id: randomUUID(),
    kind: 'LOCAL_WORKSPACE',
    canonicalIdentity: 'changes-empty-fixture:' + checkout,
    displayName: 'Empty Changes fixture',
    fingerprint: randomUUID(),
  })
  const originalWorkflow = await readFile(existing)
  const originalIndex = await readFile(join(checkout, '.git/index'))
  const commit = git('rev-parse', 'HEAD').trim()
  const browser = await chromium.launch()
  const page = await browser.newPage({ acceptDownloads: true })
  const withinApp = (route: string) => app + route
  try {
    await page.route('**/*', route =>
      new URL(route.request().url()).origin === new URL(app).origin ? route.continue() : route.abort(),
    )
    await page.goto(withinApp('/authoring?' + new URLSearchParams({ project: targetProjectId })), { timeout: 90_000 })
    await page.getByRole('link', { name: 'Export project to Playwright' }).click({ timeout: 60_000 })
    const setup = page.getByRole('link', { name: 'Set up CI', exact: true })
    await expect(setup).toBeVisible({ timeout: 60_000 })
    const changes = page.getByRole('complementary', { name: 'Changes', exact: true })
    await expect(changes.getByText('Verify the preseeded guest checkout receipt')).toBeVisible()
    await expect(changes.getByText(/Order number: LOCAL-123/)).toBeVisible()
    await expect(changes.getByText(/passed export checks/)).toBeVisible()
    await expect(changes.getByText('Not run as part of this review.')).toBeVisible()
    await expect(changes.getByRole('link')).toHaveCount(2) // source Journey and one contextual action
    await expect(page.getByRole('link', { name: 'Download Playwright project' })).toBeVisible()
    const setupHref = (await setup.getAttribute('href'))!
    assert.ok(setupHref.startsWith('/collaboration/setup-ci?'))
    const exportUrl = page.url()
    await page.screenshot({ path: join(evidence, 'changes-desktop.png'), animations: 'disabled' })
    await page.setViewportSize({ width: 320, height: 760 })
    await setup.press('Enter')
    await expect(page.getByRole('main').getByRole('alert')).toContainText('Use a registered local Git checkout')
    await expect(page.getByRole('link', { name: 'Download Playwright project' })).toBeVisible()
    await page.getByRole('link', { name: 'Back to Playwright export' }).press('Enter')
    await expect(changes.getByRole('heading', { name: 'Changes', exact: true })).toBeVisible()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
    await page.goto(exportUrl)
    await expect(changes.getByRole('heading', { name: 'Changes', exact: true })).toBeVisible()
    await page.screenshot({ path: join(evidence, 'changes-320.png'), animations: 'disabled', fullPage: true })

    const otherSetup = new URL(setupHref, app)
    otherSetup.searchParams.set('project', emptyProject.id)
    await page.goto(otherSetup.href)
    await expect(page.getByRole('main').getByRole('alert')).toContainText('export or destination changed')
    await expect(page.getByRole('link', { name: 'Download Playwright project' })).toHaveCount(0)
    await page.goto(withinApp('/authoring/playwright-export?' + new URLSearchParams({ project: emptyProject.id })))
    await expect(changes.getByText('No approved test changes are ready to export.')).toBeVisible()
    await expect(changes.getByText('Verify the preseeded guest checkout receipt')).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Download Playwright project' })).toHaveCount(0)

    await prisma.targetProject.update({
      where: { id: targetProjectId },
      data: { canonicalPath: checkout, canonicalIdentity: 'path:' + checkout },
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(exportUrl)
    await setup.click()
    await expect(page.getByRole('heading', { name: 'Set up CI' })).toBeVisible({ timeout: 60_000 })
    const writeAction = /create .*pull request|confirm .*draft/i
    await expect(page.getByRole('button', { name: writeAction })).toHaveCount(0)
    await expect(page.getByRole('link', { name: writeAction })).toHaveCount(0)
    await expect(page.getByText('No destination collisions found.')).toBeVisible()
    await expect(page.getByText(checkout, { exact: true })).toBeVisible()
    await expect(page.getByText(commit, { exact: true })).toBeHidden()
    await page.locator('summary').filter({ hasText: 'Exact base revision' }).press('Enter')
    await expect(page.getByText(commit, { exact: true })).toBeVisible()
    await page.locator('summary').filter({ hasText: 'Exact base revision' }).press('Enter')
    await expect(page.getByText('.github/workflows/unrelated.yml', { exact: true })).toBeVisible()
    await expect(page.getByText('APPRAISE_BASE_URL', { exact: true })).toBeVisible()
    await expect(page.getByText('Required secrets none.')).toBeVisible()
    await expect(page.getByText('m10-checkout-v1', { exact: true })).toBeVisible()
    await page.locator('summary').filter({ hasText: 'Proposed diff' }).press('Enter')
    const diff = await page.locator('pre').textContent()
    assert.ok(diff)
    assert.match(diff, /\+\+\+ b\/\.github\/workflows\/appraise-playwright.yml/)
    assert.ok(!diff.includes(originalWorkflow.toString().trim()))
    execFileSync('git', ['apply', '--check', '-'], { cwd: checkout, input: diff })
    await writeFile(join(evidence, 'proposed.diff'), diff)

    const start = page.url()
    const recheck = page.getByRole('link', { name: 'Recheck review' })
    const checkHref = await recheck.getAttribute('href')
    assert.ok(checkHref)
    const legacy = checkHref.replace('/collaboration/setup-ci', '/authoring/playwright-export/setup-ci')
    await page.goto(withinApp(legacy))
    assert.equal(new URL(page.url()).pathname, '/collaboration/setup-ci')
    await expect(page.getByText('Checkout and export still match the reviewed snapshot.')).toBeVisible()

    await writeFile(conflicting, 'name: conflicting fixture workflow\n')
    await page.goto(withinApp(checkHref))
    await expect(page.getByRole('alert').filter({ hasText: 'export or destination changed' })).toBeVisible()
    await expect(page.getByText('Proposed diff', { exact: true })).toHaveCount(0)
    await page.goto(start)
    await expect(page.getByText('Setup is blocked by destination collisions.')).toBeVisible()
    await expect(page.getByText('Proposed diff', { exact: true })).toHaveCount(0)
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('link', { name: 'Download Playwright project' }).click(),
    ])
    const zip = join(evidence, 'fallback.zip')
    await download.saveAs(zip)
    const bytes = await readFile(zip)
    assert.deepEqual(bytes, await readFile(referenceZip))
    await rm(conflicting)

    const materialized = await prisma.qualityJourneyAutomationMaterialization.findFirstOrThrow({
      where: { targetProjectId, testCaseId: { not: null } },
    })
    await prisma.testCase.update({ where: { id: materialized.testCaseId! }, data: { title: 'Edited fixture case' } })
    await page.goto(withinApp(checkHref))
    await expect(page.getByRole('alert').filter({ hasText: 'export or destination changed' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Download Playwright project' })).toHaveCount(0)
    await page.goto(exportUrl)
    await expect(changes.getByText(/Export blocked/)).toBeVisible()
    await expect(changes.getByText(/An export could not be validated/)).toBeVisible()
    await expect(page.getByRole('link', { name: 'Download Playwright project' })).toHaveCount(0)
    assert.deepEqual(await readFile(existing), originalWorkflow)
    assert.deepEqual(await readFile(join(checkout, '.git/index')), originalIndex)
    assert.equal(git('rev-parse', 'HEAD').trim(), commit)
    assert.equal(git('status', '--porcelain'), '')
    console.log(
      JSON.stringify({
        commit,
        unchangedCheckout: true,
        unchangedReview: true,
        destinationStale: true,
        exportStale: true,
        collisionBlocksDiff: true,
        changesDesktopAnd320: true,
        emptyProjectAndForeignFingerprint: true,
        noCheckoutKeepsDownload: true,
        approvedIntentAndNoExecution: true,
        fallbackSha256: createHash('sha256').update(bytes).digest('hex'),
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
