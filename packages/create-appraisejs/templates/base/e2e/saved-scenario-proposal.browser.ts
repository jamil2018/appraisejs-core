import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test, type BrowserContext, type Locator, type Page, type Route } from '@playwright/test'

import prisma from '../src/config/db-config'
import { scenarioThreadKey } from '../src/lib/repository-collaboration/scenario-thread'
import { saveScenarioProposalRequest } from '../src/lib/repository-collaboration/saved-scenario-proposal'

const previewEndpoint = '/api/collaboration/scenario-proposal-preview'
const saveEndpoint = '/api/collaboration/saved-scenario-proposals'
const addressed = 'Use Order Receipt as the page title'
const open = 'Prove the customer is still signed out after reaching this route.'
type Fixture = { project: string; foreign: string; workspace: string; scenario: string }
type Handoff = { href: string; id: string; unreviewedId: string; originalNote: string; openNote: string; queue: string }

async function fixture() {
  const root = process.env.APPRAISE_SAVED_PROPOSAL_FIXTURE!
  return { root, f: JSON.parse(await readFile(join(root, 'fixture.json'), 'utf8')) as Fixture }
}

async function guard(
  context: BrowserContext,
  origin: string,
  writes: string[],
  egress: string[],
  beforeSave?: (route: Route) => Promise<boolean>,
) {
  await context.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin) {
      egress.push(url.origin)
      return route.abort()
    }
    if (request.method() !== 'GET') writes.push(url.pathname)
    if (request.method() === 'POST' && url.pathname === saveEndpoint && (await beforeSave?.(route))) return
    return route.continue()
  })
}

async function queueNote(page: Page, step: string, source: string, text: string) {
  const steps = page.getByRole('region', { name: 'Test steps' })
  await steps.locator('summary').filter({ hasText: step }).press('Enter')
  await steps
    .getByRole('list', { name: 'Changed lines' })
    .locator('li')
    .filter({ hasText: source })
    .getByRole('button', { name: /Comment on Added line/ })
    .press('Enter')
  const panel = page.getByRole('complementary', { name: 'Conversation' })
  await panel.getByRole('textbox', { name: 'Line feedback' }).fill(text)
  await panel.getByRole('button', { name: 'Add note to review' }).click()
}

function holdNextSave() {
  const started = Promise.withResolvers<void>()
  const permit = Promise.withResolvers<void>()
  return {
    started: started.promise,
    release: () => permit.resolve(),
    wait: async () => {
      started.resolve()
      await permit.promise
      return false
    },
  }
}

async function expectPendingDialogCannotDismiss(page: Page, dialog: Locator) {
  await expect(dialog.getByRole('button', { name: 'Saving proposal…', exact: true })).toBeDisabled()
  await expect(dialog.getByRole('button', { name: 'Back to notes', exact: true })).toBeDisabled()
  await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled()
  await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeVisible()
  await page.mouse.click(2, 2)
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('region', { name: 'Proposed diff' })).toBeVisible()
}

test.afterAll(() => prisma.$disconnect())

test('creates one proposal only after explicit confirmation and preserves the draft', async ({
  page,
  context,
  baseURL,
}, info) => {
  const { root, f } = await fixture()
  const writes: string[] = []
  const egress: string[] = []
  let nextSave: ((route: Route) => Promise<boolean>) | undefined
  await guard(context, new URL(baseURL!).origin, writes, egress, async route => {
    const intercept = nextSave
    nextSave = undefined
    return intercept ? intercept(route) : false
  })
  await page.addInitScript(() => localStorage.setItem('theme', 'light'))
  await page.setViewportSize({ width: 1280, height: 900 })
  const total = () => prisma.savedScenarioProposal.count()
  expect(await total()).toBe(0)
  await page.goto('/collaboration/changes?' + new URLSearchParams({ project: f.project }))
  await expect(
    page.getByRole('status').filter({ hasText: 'If you already staged your changes, open Staged.' }),
  ).toBeVisible()
  await page.getByRole('link', { name: 'Staged', exact: true }).press('Enter')
  await page.getByRole('link', { name: 'By scenario', exact: true }).press('Enter')
  await expect(page.getByRole('region', { name: 'Scenario walkthrough' })).toBeVisible()
  await queueNote(page, 'Verify the page title', 'const expected = "Receipt"', addressed)
  await queueNote(page, 'Verify the route', 'const expected = "/checkout"', open)
  expect(writes).toEqual([])
  await page
    .getByRole('region', { name: 'Review notes bar' })
    .getByRole('button', { name: 'Review queued notes' })
    .click()
  const dialog = page.getByRole('dialog', { name: 'Review queued notes' })
  const expected = dialog.getByRole('textbox', { name: 'Expected title' })
  await expect(expected).toHaveValue('Order Receipt')
  await expect(dialog.getByText(/From your line comment/)).toBeVisible()
  await expect(dialog.getByRole('textbox', { name: 'Expected route text' })).toHaveValue('')
  expect(writes).toEqual([previewEndpoint])
  expect(await total()).toBe(0)
  await dialog.getByRole('button', { name: 'Preview revision for title' }).press('Enter')
  await expect(dialog.getByRole('region', { name: 'Proposed diff' })).toContainText('const expected = "Order Receipt"')
  expect(await total()).toBe(0)
  expect(writes).toEqual([previewEndpoint, previewEndpoint])
  await expect(dialog.getByRole('radio', { name: addressed })).toBeChecked()
  await expect(dialog.getByRole('radio', { name: 'Leave all feedback open' })).not.toBeChecked()
  await expect(dialog.getByRole('radio', { name: open })).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: 'Save notes only' })).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: 'Save proposal', exact: true })).toHaveCount(1)
  await dialog.getByRole('button', { name: 'Save proposal', exact: true }).scrollIntoViewIfNeeded()
  await dialog.screenshot({ path: info.outputPath('save-confirmation.png') })

  const matchesSave = (response: import('@playwright/test').Response) =>
    new URL(response.url()).pathname === saveEndpoint && response.request().method() === 'POST'
  const temporarilyMissing = f.workspace + '-offline'
  await rename(f.workspace, temporarilyMissing)
  let input
  const blockedWhileStale = holdNextSave()
  nextSave = blockedWhileStale.wait
  try {
    const attempt = page.waitForResponse(matchesSave)
    await dialog.getByRole('button', { name: 'Save proposal', exact: true }).press('Enter')
    await blockedWhileStale.started
    await expectPendingDialogCannotDismiss(page, dialog)
    await dialog.screenshot({ path: info.outputPath('pending-save-desktop.png') })
    blockedWhileStale.release()
    const rejected = await attempt
    input = saveScenarioProposalRequest.parse(rejected.request().postDataJSON())
    expect(await rejected.json()).toEqual({ status: 'stale' })
    await expect(dialog.getByRole('alert')).toContainText('Your notes are still queued.')
    await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled()
    await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeEnabled()
    expect(await total()).toBe(0)
  } finally {
    blockedWhileStale.release()
    await rename(temporarilyMissing, f.workspace)
  }
  if (!input) throw new Error('The stale submission was not captured.')
  expect(input.preview.scope.scenarioId).toBe(f.scenario)
  expect(input.notes.map(note => note.text)).toEqual([addressed, open])
  expect(input.addressed).toBe(input.notes[0].id)
  const key = scenarioThreadKey(input.preview.scope)
  const draft = await page.evaluate(key => localStorage.getItem(key), key)
  expect(draft).toContain(addressed)
  expect(draft).toContain(open)

  async function submit(body: unknown, project = f.project) {
    return page.evaluate(
      async ({ url, body }) =>
        fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }).then(response => response.json()),
      { url: saveEndpoint + '?' + new URLSearchParams({ project }), body },
    )
  }
  expect(await submit({ ...input, addressed: input.notes[1].id })).toEqual({ status: 'invalid' })
  expect(await submit(input, f.foreign)).toEqual({ status: 'invalid' })
  const forged = {
    ...input,
    proposal: {
      ...input.proposal,
      changes: input.proposal.changes.map(change =>
        change.kind === 'assertion' ? { ...change, after: '    const expected = "Forged"' } : change,
      ),
    },
  }
  expect(await submit(forged)).toEqual({ status: 'stale' })
  expect(await total()).toBe(0)

  // Force the single record insert to fail on this disposable database.
  await prisma.$executeRaw`CREATE TRIGGER "fixture_reject_proposal" BEFORE INSERT ON "SavedScenarioProposal"
    BEGIN SELECT RAISE(ABORT, 'fixture rejected proposal'); END`
  try {
    const failed = page.waitForResponse(matchesSave)
    await dialog.getByRole('button', { name: 'Save proposal', exact: true }).press('Enter')
    expect(await (await failed).json()).toEqual({ status: 'unavailable' })
    await expect(dialog.getByRole('alert')).toContainText('Save could not be confirmed.')
    await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled()
    expect(await total()).toBe(0)
    expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(draft)
  } finally {
    await prisma.$executeRaw`DROP TRIGGER "fixture_reject_proposal"`
  }

  await page.setViewportSize({ width: 320, height: 850 })
  const waiting = holdNextSave()
  nextSave = waiting.wait
  const sent = page.waitForResponse(matchesSave)
  const savesBefore = writes.filter(path => path === saveEndpoint).length
  try {
    await dialog.getByRole('button', { name: 'Save proposal', exact: true }).press('Enter')
    await waiting.started
    await expectPendingDialogCannotDismiss(page, dialog)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
    const saving = dialog.getByRole('button', { name: 'Saving proposal…', exact: true })
    await saving.scrollIntoViewIfNeeded()
    const bounds = await saving.boundingBox()
    if (!bounds) throw new Error('The visible saving button had no bounds.')
    await page.mouse.dblclick(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
    expect(await total()).toBe(0)
    await dialog.screenshot({ path: info.outputPath('pending-save-320.png') })
  } finally {
    waiting.release()
  }
  const receipt = await (await sent).json()
  expect(writes.filter(path => path === saveEndpoint)).toHaveLength(savesBefore + 1)
  expect(receipt).toMatchObject({ status: 'saved', id: expect.stringMatching(/^[a-f0-9-]{36}$/) })
  const savedLink = dialog.getByRole('link', { name: 'Open saved proposal' })
  await expect(savedLink).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeEnabled()
  const storedProposal = await prisma.savedScenarioProposal.findUniqueOrThrow({
    where: { id: receipt.id },
  })
  expect(JSON.parse(storedProposal.payloadJson).payload).toMatchObject({
    version: 2,
    field: 'title',
    expected: 'Order Receipt',
    portableRevisions: { profile: 'appraise-portable-playwright/v1' },
  })
  const href = await savedLink.getAttribute('href')
  expect(await total()).toBe(1)
  expect(await Promise.all([submit(input), submit(input)])).toEqual([receipt, receipt])
  await rename(f.workspace, temporarilyMissing)
  try {
    expect(await submit(input)).toEqual(receipt)
  } finally {
    await rename(temporarilyMissing, f.workspace)
  }
  expect(await total()).toBe(1)
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(draft)
  await page.setViewportSize({ width: 1280, height: 900 })
  await savedLink.click()
  const reviews = page.getByRole('list', { name: 'Saved reviews' })
  const titleLink = reviews.getByRole('link', {
    name: /Page title would be Order Receipt.*1 comment still open.*Open diff/,
  })
  await titleLink.focus()
  await expect(titleLink).toBeFocused()
  await titleLink.press('Enter')
  const saved = page.locator('[data-saved-proposal]')
  await expect(saved).toHaveAttribute('data-saved-proposal', receipt.id)
  await expect(page.getByRole('region', { name: 'Saved proposal' })).toBeHidden()
  await expect(page.getByRole('region', { name: 'Selected feedback source' })).toContainText('Order Receipt')
  await saved.screenshot({ path: info.outputPath('desktop-saved-review.png') })

  // Use the same saved queue to make an independent, real proposal with every comment left open.
  await page.goto('/collaboration/changes?' + new URLSearchParams({ project: f.project, view: 'staged' }))
  await page.getByRole('link', { name: 'By scenario', exact: true }).press('Enter')
  await page
    .getByRole('region', { name: 'Review notes bar' })
    .getByRole('button', { name: 'Review queued notes' })
    .press('Enter')
  const routeEditor = dialog.getByRole('textbox', { name: 'Expected route text' })
  await expect(routeEditor).toHaveValue('')
  await routeEditor.fill('/order-receipt')
  await dialog.getByRole('button', { name: 'Preview revision for route' }).press('Enter')
  await expect(dialog.getByRole('region', { name: 'Proposed diff' })).toContainText('/order-receipt')
  await expect(dialog.getByRole('radio', { name: 'Leave all feedback open' })).toBeChecked()
  // Commit the fixture request on the real server, then hold just its response past the client deadline.
  const serverReply = Promise.withResolvers<{ input: unknown; receipt: unknown }>()
  const releaseReply = Promise.withResolvers<void>()
  await page.clock.install()
  nextSave = async route => {
    try {
      const response = await route.fetch()
      serverReply.resolve({ input: route.request().postDataJSON(), receipt: await response.json() })
      await releaseReply.promise
    } catch (error) {
      serverReply.reject(error)
    }
    await route.abort().catch(() => undefined)
    return true
  }
  try {
    await dialog.getByRole('button', { name: 'Save proposal', exact: true }).press('Enter')
    const committed = await serverReply.promise
    expect(committed.receipt).toEqual({ status: 'saved', id: expect.any(String) })
    expect(await total()).toBe(2)
    await page.clock.fastForward(31_000)
    await expect(dialog.getByRole('alert')).toContainText('Save could not be confirmed.')
    await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeEnabled()
    await expect(dialog.getByRole('button', { name: 'Back to notes', exact: true })).toBeDisabled()
    await expect(dialog.getByRole('radio', { name: 'Leave all feedback open' })).toBeDisabled()
    await dialog.screenshot({ path: info.outputPath('save-response-unknown.png') })
    releaseReply.resolve()
    const retry = page.waitForResponse(matchesSave)
    await dialog.getByRole('button', { name: 'Save proposal', exact: true }).press('Enter')
    const reply = await retry
    expect(reply.request().postDataJSON()).toEqual(committed.input)
    expect(await reply.json()).toEqual(committed.receipt)
  } finally {
    releaseReply.resolve()
  }
  const route = await prisma.savedScenarioProposal.findFirstOrThrow({ where: { id: { not: receipt.id } } })
  expect(await total()).toBe(2)
  await dialog.getByRole('link', { name: 'Open saved proposal' }).press('Enter')
  const routeLink = reviews.getByRole('link', {
    name: /Route would be \/order-receipt.*2 comments still open.*Open diff/,
  })
  await expect(reviews.getByRole('listitem')).toHaveCount(2)
  await expect(routeLink).toBeVisible()
  await expect(titleLink).toBeVisible()
  await reviews.screenshot({ path: info.outputPath('desktop-resume-list.png') })
  await routeLink.press('Enter')
  await expect(saved).toHaveAttribute('data-saved-proposal', route.id)
  const unreviewed = page.getByRole('region', { name: 'Selected feedback source' })
  await expect(unreviewed).toContainText('No change was linked to this feedback.')
  await expect(unreviewed).toContainText('const expected = "/order-receipt"')
  expect(egress).toEqual([])
  expect(writes.every(path => path === saveEndpoint || path === previewEndpoint)).toBe(true)
  await writeFile(
    join(root, 'handoff.json'),
    JSON.stringify({
      href,
      id: receipt.id,
      unreviewedId: route.id,
      originalNote: input.notes[0].id,
      openNote: input.notes[1].id,
      queue: key,
    }),
  )
})

test('reopens history after restart with a fresh browser and no checkout', async ({ page, context, baseURL }, info) => {
  const { root, f } = await fixture()
  const handoff = JSON.parse(await readFile(join(root, 'handoff.json'), 'utf8')) as Handoff
  const writes: string[] = []
  const egress: string[] = []
  await guard(context, new URL(baseURL!).origin, writes, egress)
  await page.addInitScript(() => localStorage.setItem('theme', 'light'))
  await page.setViewportSize({ width: 320, height: 850 })
  await page.goto(handoff.href)
  const reviews = page.getByRole('list', { name: 'Saved reviews' })
  await expect(reviews.getByRole('listitem')).toHaveCount(2)
  await expect(
    reviews.getByRole('link', { name: /Route would be \/order-receipt.*2 comments still open/ }),
  ).toBeVisible()
  await expect(page.getByRole('region', { name: 'Feedback', exact: true })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Scenario history' })).toHaveCount(0)
  await expect(page.getByText('Snapshot and run evidence')).toHaveCount(0)
  expect(await page.evaluate(key => localStorage.getItem(key), handoff.queue)).toBeNull()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  await page.screenshot({ path: info.outputPath('reopened-320.png'), fullPage: true })
  await reviews.getByRole('link', { name: /Order Receipt.*Open diff/ }).press('Enter')
  const saved = page.locator('[data-saved-proposal]')
  await expect(saved).toHaveAttribute('data-saved-proposal', handoff.id)
  await expect(page.getByRole('region', { name: 'Saved proposal' })).toBeHidden()
  await page.getByText('Snapshot and run evidence').press('Enter')
  await expect(page.getByRole('region', { name: 'Saved proposal' })).toContainText(
    'No verified run is linked to this proposal.',
  )
  await expect(page.getByRole('region', { name: 'Approved snapshot' })).toContainText('No run linked')
  const portable = page.getByRole('region', { name: 'Portable revision evidence' })
  await expect(portable).toContainText(
    'Running from review requires an isolated local runner that can verify these exact scripts.',
  )
  await expect(portable.getByText('Script and plan fingerprints', { exact: true })).toBeVisible()
  await portable.getByText('Script and plan fingerprints', { exact: true }).press('Enter')
  const fingerprints = await portable.locator('dd code').allTextContents()
  expect(fingerprints).toHaveLength(4)
  expect(fingerprints.every(value => /^sha256:[0-9a-f]{64}$/.test(value))).toBe(true)
  expect(fingerprints[0]).not.toBe(fingerprints[2])
  expect(fingerprints[1]).not.toBe(fingerprints[3])
  const runControl = { name: /^(?:Run|Verify) (?:this|proposal|revision|locally)/i }
  await expect(saved.getByRole('button', runControl)).toHaveCount(0)
  await expect(saved.getByRole('link', runControl)).toHaveCount(0)
  await portable.screenshot({ path: info.outputPath('local-run-boundary-320.png') })
  await page.getByText('Snapshot and run evidence').press('Enter')
  const feedback = page.getByRole('region', { name: 'Feedback', exact: true })
  const source = page.getByRole('region', { name: 'Selected feedback source' })
  const originalNote = feedback.getByRole('listitem').filter({ hasText: addressed })
  await expect(originalNote).toContainText('Addressed in proposal')
  await originalNote.getByRole('link', { name: 'Open original line 130' }).press('Enter')
  await expect(page.getByRole('link', { name: 'By file', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(source).toContainText('const expected = "Receipt"')
  await expect(source).toContainText('const expected = "Order Receipt"')
  await expect(source).toContainText('Proposed replacement · line 130')
  await source.locator('summary').press('Enter')
  await expect(
    source.getByText('PASSED initializes the generated report. The proposal has no run result.'),
  ).toBeVisible()
  await source.screenshot({ path: info.outputPath('exact-file-diff-320.png') })
  const remaining = feedback.getByRole('listitem').filter({ hasText: open })
  await expect(remaining.getByText('Open', { exact: true })).toBeVisible()
  await remaining.getByRole('link', { name: 'Open original line 124' }).press('Enter')
  await expect(source).toContainText('const expected = "/checkout"')
  await expect(source).toContainText('No change was linked to this feedback.')
  await page.getByRole('link', { name: 'By scenario', exact: true }).press('Enter')
  await expect(remaining.getByRole('link', { name: open })).toHaveAttribute('aria-current', 'true')
  await expect(saved).toHaveAttribute('data-saved-proposal', handoff.id)
  await expect.poll(() => new URL(page.url()).searchParams.get('note')).toBe(handoff.openNote)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  const originalUrl = new URL(handoff.href, baseURL)
  for (const altered of [
    new URL(originalUrl.toString().replace(f.project, f.foreign)),
    new URL(originalUrl.toString().replace(handoff.id, '638355fe-6b52-44be-aa6d-363255a3db19')),
    new URL(originalUrl.toString() + '&note=638355fe-6b52-44be-aa6d-363255a3db19'),
    new URL(originalUrl.toString() + '&run=passed'),
    new URL(originalUrl.toString() + '&run=proposal&target=http://127.0.0.1:1'),
  ]) {
    await page.goto(altered.toString())
    await expect(page.getByRole('status').filter({ hasText: 'unavailable for this project' })).toBeVisible()
    await expect(saved).toHaveCount(0)
  }
  await page.goto(handoff.href)
  await page.getByRole('link', { name: 'Back to Changes' }).click()
  await page.getByRole('link', { name: 'Return to review' }).press('Enter')
  await expect(reviews.getByRole('listitem')).toHaveCount(2)
  const latest = reviews.getByRole('link').first()
  await expect(latest).toHaveAttribute('href', new RegExp(handoff.unreviewedId))
  await expect(latest).toContainText('2 comments still open')
  expect(writes).toEqual([])
  expect(egress).toEqual([])
  expect(await prisma.savedScenarioProposal.count()).toBe(2)
})
