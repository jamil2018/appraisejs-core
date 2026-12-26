import { randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { expect, test } from '@playwright/test'
import { record, snapshot } from '../src/services/project-memory/ledger'
import { fresh, inspect, send, workspace } from './helpers/project-memory'

// Establish only the high-volume background through the local recording
// service. The actual assertion, change and recovery all use normal controls.
async function background(projectId: string) {
  const db = new PrismaClient()
  try {
    await db.$transaction(
      async tx => {
        const scope = { projectId }
        const view = await snapshot(tx, scope)
        for (let i = 0; i < 398; i++) {
          await record(
            tx,
            scope,
            {
              binding: 'synthetic',
              route: '/settings',
              environmentId: '',
              kind: 'ASSERTION',
              confirm: false,
              sourceId: '',
              predecessor: '',
              subject: 'Setting',
              property: 'Field ' + i,
              value: 'Example ' + i,
            },
            view,
          )
        }
      },
      { timeout: 60000 },
    )
  } finally {
    await db.$disconnect()
  }
}

test('recover after making room without trusting the old rule', async ({ page, baseURL }, info) => {
  test.setTimeout(480000)
  const id = await workspace('Capacity ' + randomUUID().slice(0, 8), 'http://127.0.0.1:43817', 'Reports')
  await background(id)
  await page.context().addCookies([{ name: 'appraise-active-project', value: id, url: baseURL! }])
  const facts = page.getByRole('region', { name: 'Captured facts' })
  const read = async () => {
    await page.getByRole('button', { name: 'Review captured facts' }).click()
    await expect(facts).toBeVisible()
  }
  await page.goto(fresh(id))
  await send(page, 'On /exports, Scheduled reports expire after thirty days.', 'Product details received.')
  await read()
  await facts.getByRole('button', { name: 'Confirm assertion' }).click()
  await expect(facts).toContainText('Memory is full')
  await page.goto(fresh(id))
  await send(page, 'For /exports, scheduled reports expire after seven days.', 'Product details received.')
  await read()
  await expect(facts).toContainText('CAPACITY')
  await expect(facts).toContainText('DISPUTED')
  await expect(facts.getByRole('button', { name: 'Confirm replacement' })).toHaveCount(0)
  await facts.screenshot({ path: info.outputPath('full.png') })
  const local = await inspect(page)
  await local.getByRole('searchbox', { name: 'Filter memory' }).fill('Example 397')
  const old = local
    .getByRole('list', { name: 'Current project memory' })
    .locator('li[data-memory-id]')
    .filter({ hasText: 'Example 397' })
  await old.getByText('Provenance').click()
  await old.getByRole('button', { name: 'Forget' }).click()
  await old.getByRole('button', { name: 'Confirm forget' }).click()
  await expect(old).toHaveCount(0)
  await page.reload()
  await read()
  await expect(facts).toContainText('DISPUTED')
  await facts.getByRole('button', { name: 'Confirm replacement' }).click()
  await expect(facts).toContainText('ESTABLISHED')
  await expect(facts).toContainText('expire after seven days')
  await facts.screenshot({ path: info.outputPath('restored.png') })
})
