import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'

import { openDispatchFixture } from './fixtures/manual-ci-dispatch/contract.mjs'
import { serveDispatchFixture } from './fixtures/manual-ci-dispatch/http.mjs'

const home = await mkdtemp(join(tmpdir(), 'appraise-manual-ci-browser-'))
const north = 'fixture-north'
const south = 'fixture-south'
const fixture = openDispatchFixture(home)
let server
let browser
try {
  server = await serveDispatchFixture(fixture)
  const { origin } = server
  browser = await chromium.launch()
  const context = await browser.newContext({ viewport: { width: 320, height: 760 } })
  const blocked = []
  await context.route('**/*', route => {
    const value = route.request().url()
    if (new URL(value).origin === origin) return route.continue()
    blocked.push(value)
    return route.abort()
  })
  const page = await context.newPage()
  const heading = title => expect(page.getByRole('heading', { name: title })).toBeVisible()
  const exact = page.getByRole('link', { name: 'View exact fixture attempt' })
  const count = () => fixture.calls().filter(call => call.operation === 'dispatch').length
  const review = project => page.goto(origin + '/' + project)
  const approve = () => page.getByRole('checkbox', { name: 'I approve this exact synthetic dispatch' })
  const submit = () => page.getByRole('button', { name: 'Confirm dispatch' })

  await review(north)
  await heading('Review synthetic CI dispatch')
  for (const text of [
    'Receipt (fixture-north)',
    'north/receipt',
    'Appraise Playwright',
    'refs/heads/main',
    'a'.repeat(40),
    'disposable-loopback',
    'fixture-actor',
  ]) {
    await expect(page.getByText(text, { exact: true })).toBeVisible()
  }
  await expect(approve()).not.toBeChecked()
  await submit().click()
  await heading('Review synthetic CI dispatch')
  assert.equal(count(), 0)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
  await expect(approve()).toBeFocused()
  await page.keyboard.press('Space')
  await expect(approve()).toBeChecked()
  await page.keyboard.press('Tab')
  await expect(submit()).toBeFocused()
  // Save the exact reviewed form so a second client can repeat the same decision.
  const reviewId = await page.locator('input[name=review]').inputValue()
  fixture.simulate(north, { control: { conclusion: 'failure' } })
  const terminal = page.waitForURL('**/fixture-north/result?*')
  await page.keyboard.press('Enter')
  const duplicate = await context.request.post(origin + '/fixture-north/confirm', {
    form: { review: reviewId, confirmed: 'yes' },
    headers: { Origin: origin },
  })
  await terminal
  assert.equal(duplicate.status(), 200)
  // Either caller may lose the claim while the winner is still obtaining the receipt.
  await page.getByRole('link', { name: 'Check this review' }).click()
  await heading('Confirmed failed')
  assert.equal(count(), 1)
  await expect(exact).toHaveAttribute('href', /run=7301&attempt=1$/)
  const exactUrl = new URL(await exact.getAttribute('href'), origin)
  const exactPath = exactUrl.pathname + exactUrl.search
  await exact.click()
  await heading('Confirmed failed')
  await expect(page.getByText('Fixture run 7301 · Attempt 1', { exact: true })).toBeVisible()

  await review(south)
  await expect(page.getByText('south/receipt', { exact: true })).toBeVisible()
  const foreign = new URL(exactUrl)
  foreign.pathname = '/fixture-south/attempt'
  await page.goto(foreign.toString())
  await heading('Exact fixture attempt unavailable')
  await expect(exact).toHaveCount(0)

  for (const mismatch of [{ repositoryId: 419 }, { workflowId: 472 }, { revision: 'b'.repeat(40) }]) {
    fixture.simulate(north, { control: { mismatch } })
    await page.goto(origin + '/fixture-north/result?review=' + reviewId)
    await heading('Outcome unknown. This request will not dispatch again.')
    await expect(exact).toHaveCount(0)
  }
  fixture.simulate(north, { control: {} })
  await page.goto(origin + exactPath)
  await heading('Confirmed failed')

  await review(north)
  fixture.simulate(north, { scope: { accountId: 99 } })
  await approve().check()
  await submit().click()
  await heading('Dispatch refused: the reviewed scope changed or could not be verified.')
  assert.equal(count(), 1)
  fixture.simulate(north, { scope: { accountId: 42 } })

  await review(north)
  fixture.simulate(north, { control: { loseAcknowledgement: true } })
  await approve().check()
  await submit().click()
  await heading('Outcome unknown. This request will not dispatch again.')
  await expect(exact).toHaveCount(0)
  await page.getByRole('link', { name: 'Check this review' }).click()
  await heading('Outcome unknown. This request will not dispatch again.')
  assert.equal(count(), 2)

  fixture.simulate(south, { scope: { admission: 'mutable-ref-only' } })
  await review(south)
  await heading('Dispatch unavailable: the provider cannot protect the reviewed revision.')
  await expect(submit()).toHaveCount(0)
  assert.equal(count(), 2)
  assert.equal(fixture.storedAttempts().length, 2)
  assert.deepEqual(blocked, [])
  console.log(
    JSON.stringify(
      {
        viewport: 320,
        browser: await browser.version(),
        confirmedFailed: 7301,
        exactAttempt: 1,
        duplicateDispatches: 0,
        foreignLinkWithheld: true,
        mismatches: ['repo', 'workflow', 'sha'],
        staleAuthRefused: true,
        lostAcknowledgement: 'unknown',
        refOnlyDispatchUnavailable: true,
        syntheticDispatches: count(),
        externalBrowserRequests: blocked,
      },
      null,
      2,
    ),
  )
} finally {
  await browser?.close()
  await server?.close()
  fixture.close()
  await rm(home, { recursive: true, force: true })
}
