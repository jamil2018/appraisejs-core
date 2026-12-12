import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'

import prisma from '../src/config/db-config'

const preflight = '/api/collaboration/scenario-proposal-preview'

type Fixture = {
  projectId: string
  foreignProjectId: string
  scenarioId: string
  workspace: string
  head: string
  databasePath: string
  archive: string
}

function conversation(page: Page) {
  return page.getByRole('complementary', { name: 'Conversation' })
}

function panelToggle(page: Page) {
  return page.getByRole('group', { name: 'Scenario panes' }).getByRole('button', { name: 'Conversation' })
}

async function activateScenario(page: Page) {
  await page.getByRole('link', { name: 'By scenario', exact: true }).press('Enter')
  await expect(page.getByRole('region', { name: 'Scenario walkthrough' })).toBeVisible()
}

test.afterAll(() => prisma.$disconnect())

test('compiles local assertion proposals and keeps feedback scoped across both views and layouts', async ({
  page,
  context,
  baseURL,
}, testInfo) => {
  const root = process.env.APPRAISE_SCENARIO_REVIEW_FIXTURE!
  const f = JSON.parse(await readFile(join(root, 'fixture.json'), 'utf8')) as Fixture
  expect(process.env.DATABASE_URL).toBe('file:' + f.databasePath)
  const git = (...args: string[]) => execFileSync('git', args, { cwd: f.workspace, encoding: 'utf8' }).trim()
  const original = git('ls-files', '--stage')
  const runCount = await prisma.testRun.count()
  const egress: string[] = []
  const writeRequests: string[] = []
  let preflightBody: string | null = null
  await context.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== new URL(baseURL!).origin) {
      egress.push(url.origin)
      return route.abort()
    }
    if (request.method() !== 'GET') writeRequests.push(url.pathname)
    if (url.pathname === preflight) preflightBody = request.postData()
    return route.continue()
  })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.addInitScript(() => localStorage.setItem('theme', 'light'))
  const staged = '/collaboration/changes?' + new URLSearchParams({ project: f.projectId, view: 'staged' })
  await page.goto(staged)
  await expect(page.getByRole('link', { name: 'By file' })).toHaveAttribute('aria-current', 'page')
  await activateScenario(page)
  const opened = new URL(page.url())
  await expect(panelToggle(page)).toHaveAttribute('aria-expanded', 'false')
  await expect(conversation(page)).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Verify the receipt page' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Test steps' }).locator('details[open]')).toHaveCount(1)
  await expect(page.getByText('Navigate to the configured test URL.')).toBeVisible()
  const steps = page.getByRole('region', { name: 'Test steps' })
  await steps.locator('summary').filter({ hasText: 'Verify the page title' }).press('Enter')
  const line = steps
    .getByRole('list', { name: 'Changed lines' })
    .locator('li')
    .filter({ hasText: 'const expected = "Receipt"' })
    .filter({ has: page.locator('code') })
    .getByRole('button', { name: /Comment on Added line/ })
  await expect(line).toBeVisible()
  await line.press('Shift+ArrowDown')
  const keyboard = page.getByRole('form', { name: 'Note on selected code' })
  await expect(keyboard.getByRole('textbox')).toBeFocused()
  await expect(conversation(page)).toHaveCount(0)
  await keyboard.getByRole('textbox').press('Escape')
  await expect(line).toBeFocused()
  await line.click({ modifiers: ['Shift'] })
  const popover = page.getByRole('form', { name: 'Note on selected code' })
  await expect(popover).toContainText(/Added lines \d+–\d+/)
  await popover.getByRole('textbox').fill('Check the expected value and title read together.')
  await popover.screenshot({ path: testInfo.outputPath('range-popover.png') })
  await popover.getByRole('button', { name: 'Add note', exact: true }).click()
  const panel = conversation(page)
  await expect(panel.getByRole('textbox', { name: 'Line feedback' })).toBeFocused()
  await expect(line).toHaveAttribute('aria-pressed', 'true')
  await panel.getByRole('textbox', { name: 'Line feedback' }).fill('Retain this independent range draft.')
  await page.getByRole('button', { name: 'Add scenario feedback' }).press('Enter')
  const general = panel.getByRole('textbox', { name: 'Scenario feedback' })
  await expect(general).toBeFocused()
  await general.fill('Please clarify the checkout intent.')
  await panel.getByRole('button', { name: 'Add note to review' }).click()
  await steps.locator('summary').filter({ hasText: 'Verify the route' }).press('Enter')
  const routeLine = steps
    .getByRole('list', { name: 'Changed lines' })
    .locator('li')
    .filter({ hasText: 'const expected = "/checkout"' })
    .getByRole('button', { name: /Comment on Added line/ })
  await routeLine.press('Enter')
  await panel.getByRole('textbox', { name: 'Line feedback' }).fill('Review the expected checkout route.')
  await panel.getByRole('button', { name: 'Add note to review' }).click()
  await steps.locator('summary').filter({ hasText: 'Verify the page title' }).press('Enter')
  const queue = panel.getByRole('list', { name: 'Queued notes' })
  await expect(queue.getByRole('listitem')).toHaveCount(3)
  await queue.getByRole('listitem').first().getByRole('button', { name: 'Edit' }).click()
  await queue.getByRole('textbox', { name: 'Edit queued note' }).fill('Review both parts of the title assertion.')
  await queue.getByRole('button', { name: 'Save edit' }).click()
  const bar = page.getByRole('region', { name: 'Review notes bar' })
  await expect(bar).toContainText('3 queued notes')
  await page
    .locator('[data-scenario-conversation=true]')
    .screenshot({ path: testInfo.outputPath('desktop-review.png') })
  expect(writeRequests).toEqual([])
  await bar.getByRole('button', { name: 'Review queued notes' }).click()
  const preview = page.getByRole('dialog', { name: 'Review queued notes' })
  await expect(preview.getByText('Review both parts of the title assertion.')).toBeVisible()
  const titleEditor = preview.getByRole('textbox', { name: 'Expected title' })
  await expect(titleEditor).toHaveValue('')
  const preflightPayload = JSON.parse(preflightBody!)
  expect(preflightPayload).toMatchObject({
    scope: { projectId: f.projectId, view: 'staged', scenarioId: f.scenarioId },
    references: [
      { path: 'appraise-playwright/scenarios/001.cjs', anchor: { side: 'new' } },
      { path: 'appraise-playwright/scenarios/001.cjs', anchor: { side: 'new' } },
    ],
  })
  expect(preflightPayload).not.toHaveProperty('notes')
  await expect(preview.getByRole('textbox')).toHaveCount(2)
  await expect(preview.getByRole('textbox', { name: 'Expected route text' })).toBeVisible()
  await expect(preview.getByRole('button', { name: /add.*text assertion/i })).toHaveCount(0)
  await expect(preview.getByRole('button', { name: /^Send/ })).toHaveCount(0)
  await titleEditor.fill('Order Receipt')
  expect(writeRequests).toHaveLength(1)
  await preview.getByRole('button', { name: 'Preview revision for title' }).press('Enter')
  const proposed = preview.getByRole('region', { name: 'Proposed diff' })
  await expect(proposed.getByText(/const expected = "Receipt"/)).toBeVisible()
  await expect(proposed.getByText(/const expected = "Order Receipt"/)).toBeVisible()
  await expect(proposed).toBeFocused()
  await expect(proposed.getByText(/const expected = "\/checkout"/)).toHaveCount(0)
  const submittedTitle = JSON.parse(preflightBody!)
  expect(submittedTitle.edit).toEqual({ expected: 'Order Receipt', step: expect.stringMatching(/^[a-f0-9]{64}$/) })
  await proposed.screenshot({ path: testInfo.outputPath('title-proposal.png') })
  await preview.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(queue.getByRole('listitem')).toHaveCount(3)

  await page.setViewportSize({ width: 320, height: 850 })
  await expect(page.getByRole('region', { name: 'Scenario walkthrough' })).toBeHidden()
  const back = page.getByRole('group', { name: 'Scenario panes' }).getByRole('button', { name: 'Changes' })
  await back.click()
  await expect(page.getByRole('region', { name: 'Scenario walkthrough' })).toBeVisible()
  await line.scrollIntoViewIfNeeded()
  const scroll = await page.evaluate(() => window.scrollY)
  await line.press('Enter')
  await expect(panel.getByRole('textbox', { name: 'Line feedback' })).toBeFocused()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  const [notesBox, barBox] = await Promise.all([panel.boundingBox(), bar.boundingBox()])
  expect(notesBox && barBox && barBox.y >= notesBox.y + notesBox.height).toBe(true)
  await page
    .locator('[data-scenario-conversation=true]')
    .screenshot({ path: testInfo.outputPath('conversation-320.png') })
  await back.click()
  await expect(line).toBeFocused()
  await expect.poll(async () => Math.abs((await page.evaluate(() => window.scrollY)) - scroll)).toBeLessThan(45)
  await page
    .getByRole('region', { name: 'Scenario walkthrough' })
    .screenshot({ path: testInfo.outputPath('return-320.png') })
  await line.press('Shift+ArrowDown')
  await page.getByRole('button', { name: 'Open in Conversation' }).click()
  await expect(panel.getByRole('textbox', { name: 'Line feedback' })).toHaveValue(
    'Retain this independent range draft.',
  )
  await expect(queue.getByRole('listitem')).toHaveCount(3)
  await panel.getByRole('button', { name: 'Review queued notes' }).click()
  await expect(preview.getByText('Please clarify the checkout intent.')).toBeVisible()
  const routeEditor = preview.getByRole('textbox', { name: 'Expected route text' })
  await expect(routeEditor).toHaveValue('')
  await routeEditor.fill('/order-receipt')
  expect(writeRequests).toHaveLength(3)
  await preview.getByRole('button', { name: 'Preview revision for route' }).click()
  await expect(proposed.getByText(/const expected = "\/checkout"/)).toBeVisible()
  await expect(proposed.getByText(/const expected = "\/order-receipt"/)).toBeVisible()
  await expect(proposed.getByText(/const expected = "Receipt"/)).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  await proposed.screenshot({ path: testInfo.outputPath('route-proposal-320.png') })
  expect(writeRequests).toEqual([preflight, preflight, preflight, preflight])
  await expect(preview.getByRole('button', { name: 'Save notes only' })).toHaveCount(0)
  await preview.getByRole('button', { name: 'Back to notes' }).press('Enter')
  await expect(routeEditor).toHaveValue('/order-receipt')
  await preview.getByRole('button', { name: 'Save notes only' }).dblclick()
  const saved = panel.getByRole('list', { name: 'Saved local messages' })
  await expect(saved.getByRole('listitem')).toHaveCount(3)
  await expect(bar).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)

  await page.reload()
  await expect(panelToggle(page)).toHaveAttribute('aria-expanded', 'false')
  await panelToggle(page).click()
  await expect(saved.getByRole('listitem')).toHaveCount(3)
  await saved.getByRole('link', { name: /Added lines \d+–\d+/ }).click()
  await expect(page.getByRole('link', { name: 'By file' })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('textbox', { name: /Line feedback for Added line/ })).toBeVisible()
  await activateScenario(page)
  await expect(panelToggle(page)).toHaveAttribute('aria-expanded', 'false')
  expect(git('rev-parse', 'HEAD')).toBe(f.head)
  expect(git('ls-files', '--stage')).toBe(original)

  const statusFor = (project: string, payload: unknown = submittedTitle) =>
    page.evaluate(
      async ({ url, body }) => {
        const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })
        return response.json() as Promise<{ status: string }>
      },
      { url: preflight + '?' + new URLSearchParams({ project }), body: JSON.stringify(payload) },
    )
  const foreign = new URL(opened)
  foreign.searchParams.set('project', f.foreignProjectId)
  await page.goto(foreign.toString())
  await expect(page.getByRole('status').filter({ hasText: 'could not be verified' })).toBeVisible()
  await expect(conversation(page)).toHaveCount(0)

  expect(await statusFor(f.foreignProjectId)).toEqual({ status: 'invalid' })
  expect(
    await statusFor(f.projectId, { ...submittedTitle, edit: { step: '0'.repeat(64), expected: 'Receipt' } }),
  ).toEqual({ status: 'unsupported', reason: 'edit' })
  expect(
    await statusFor(f.projectId, { ...submittedTitle, edit: { operation: 'add-text-assertion', expected: 'Receipt' } }),
  ).toEqual({ status: 'invalid' })
  const notes = join(f.workspace, 'notes.ts')
  const value = await readFile(notes, 'utf8')
  try {
    await writeFile(notes, value + '// Later staged revision\n')
    git('add', '--', 'notes.ts')
    await page.goto(opened.toString())
    await expect(page.getByRole('status').filter({ hasText: 'could not be verified' })).toBeVisible()
    expect(await statusFor(f.projectId)).toEqual({ status: 'stale' })
    await activateScenario(page)
    await panelToggle(page).click()
    await expect(saved).toHaveCount(0)
  } finally {
    await writeFile(notes, value)
    git('add', '--', 'notes.ts')
  }
  await page.goto(opened.toString())
  await expect(panelToggle(page)).toHaveAttribute('aria-expanded', 'false')
  await panelToggle(page).click()
  await expect(saved.getByRole('listitem')).toHaveCount(3)
  await back.click()
  const registration = page.locator('summary').filter({ hasText: 'Create the Playwright test' })
  await registration.press('Enter')
  await registration
    .locator('..')
    .getByRole('button', { name: /Comment on Added line/ })
    .press('Enter')
  await panel.getByRole('textbox', { name: 'Line feedback' }).fill('Keep the shared declaration under review.')
  await panel.getByRole('button', { name: 'Add note to review' }).click()
  await bar.getByRole('button', { name: 'Review queued notes' }).click()
  await expect(preview.getByText(/This batch includes a shared helper/)).toBeVisible()
  await expect(preview.getByRole('button', { name: /Preview revision for/ })).toHaveCount(0)
  await preview.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(queue.getByRole('listitem')).toHaveCount(1)
  expect(git('ls-files', '--stage')).toBe(original)
  expect(await prisma.testRun.count()).toBe(runCount)
  expect(writeRequests).toEqual(Array<string>(9).fill(preflight))
  expect(egress).toEqual([])
})
