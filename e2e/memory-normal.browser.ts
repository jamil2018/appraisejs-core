import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import { workspace, send, plan, fresh } from './helpers/project-memory'

const brief =
  'Atlas supports email and password, OAuth and SSO for organization-approved users only. Invitations may expire.'
const expected = ['email and password', 'OAuth', 'organization-approved users only', 'Invitations may expire']
async function selectClaim(page: Page) {
  await page.getByRole('button', { name: 'Use project evidence' }).click()
  const panel = page.getByRole('region', { name: 'Plan with project evidence' })
  const claim = panel.locator('li[data-memory-id]').filter({ hasText: expected[2] })
  await expect(claim).toContainText('PROVISIONAL')
  await claim.getByRole('checkbox').click()
  await panel.getByRole('button', { name: 'Authorize once' }).click()
  await expect(panel.getByRole('button', { name: 'Revoke' })).toBeVisible()
  return { panel, id: await claim.getAttribute('data-memory-id') }
}
test('ordinary Chat captures provisional facts and a fresh Journey asks before use', async ({
  page,
  baseURL,
}, info) => {
  test.setTimeout(720000)
  const origin = 'http://127.0.0.1:43817'
  const id = await workspace('Atlas ' + randomUUID().slice(0, 8), origin, 'Authentication')
  console.log('Atlas project', id)
  await page.context().addCookies([{ name: 'appraise-active-project', value: id, url: baseURL! }])
  await page.goto(fresh(id))
  await send(page, brief, 'Atlas sign-in details received.')
  await page.reload()
  const source = page.url()
  await page.getByRole('button', { name: 'Review captured facts' }).click()
  const rows = page.getByRole('region', { name: 'Captured facts' })
  await expect(rows.getByRole('button', { name: 'Confirm assertion' })).toHaveCount(3)
  await expect(rows.getByRole('button', { name: 'Forget' })).toHaveCount(4)
  for (const value of expected) await expect(rows).toContainText(value)
  await expect(rows).toContainText('INFERENCE')
  await expect(rows).not.toContainText('ESTABLISHED')
  console.log('Captured', await rows.innerText())
  await rows.screenshot({ path: info.outputPath('captured.png') })
  await page.goto(fresh(id))
  await page.getByRole('textbox', { name: 'Message the assistant' }).fill('How should we check authentication?')
  const chat = await selectClaim(page)
  await chat.panel.getByRole('button', { name: 'Revoke' }).click()
  await expect(chat.panel.getByRole('button', { name: 'Send', exact: true })).toHaveCount(0)
  await send(page, 'Give me a general testing tip.', 'Message received.')
  await page.goto(plan(id))
  await page
    .getByRole('textbox', { name: 'What do you want to validate?' })
    .fill('How should we check authentication at ' + origin + '/login')
  const journey = await selectClaim(page)
  expect(journey.id).toEqual(chat.id)
  await journey.panel.getByRole('button', { name: 'Send', exact: true }).click()
  const advice = journey.panel.getByRole('region', { name: 'Planning advice' })
  await expect(advice).toContainText(journey.id!)
  await expect(advice).toContainText('Clarify')
  await expect(advice).not.toContainText('Suggested checks')
  await expect(journey.panel.getByRole('button', { name: 'Add checks to brief' })).toHaveCount(0)
  console.log('Provisional lookup', await advice.innerText())
  await advice.screenshot({ path: info.outputPath('provisional.png') })
  // Re-authorize and change the source from a second tab before dispatch.
  await journey.panel.getByRole('button', { name: 'Authorize once' }).click()
  await expect(journey.panel.getByRole('button', { name: 'Revoke' })).toBeVisible()
  const editor = await page.context().newPage()
  await editor.goto(source)
  await editor.getByRole('button', { name: 'Review captured facts' }).click()
  const captured = editor.getByRole('region', { name: 'Captured facts' })
  await captured
    .getByText(/SSO eligibility/)
    .locator('..')
    .getByRole('button', { name: 'Forget' })
    .click()
  await expect(captured).not.toContainText(expected[2])
  await editor.close()
  await journey.panel.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(journey.panel.getByRole('alert')).toContainText('Request unavailable')
  console.log('Dispatch after Forget', await journey.panel.getByRole('alert').innerText())
})
