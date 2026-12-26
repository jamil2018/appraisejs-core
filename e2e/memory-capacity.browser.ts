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
        let predecessor = ''
        for (let i = 0; i <= 410; i++) {
          predecessor = await record(
            tx,
            scope,
            {
              binding: 'synthetic',
              route: '/settings',
              environmentId: '',
              kind: 'ASSERTION',
              confirm: true,
              sourceId: '',
              predecessor,
              subject: 'Retention',
              property: 'Days',
              value: 'Duration ' + i,
            },
            await snapshot(tx, scope),
          )
        }
        const view = await snapshot(tx, scope)
        expect(view.atCapacity).toBe(false)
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
      { timeout: 180000 },
    )
  } finally {
    await db.$disconnect()
  }
}

test('confirm and replace at capacity, then inspect and forget an older page', async ({ page, baseURL }, info) => {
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
  await expect(facts).toContainText('Memory is full')
  await facts.getByRole('button', { name: 'Confirm assertion' }).click()
  await expect(facts).toContainText('ESTABLISHED')
  await expect(facts).toContainText('Memory is full')
  await page.goto(fresh(id))
  await send(page, 'For /exports, scheduled reports expire after seven days.', 'Product details received.')
  await read()
  await expect(facts).toContainText('CAPACITY')
  await expect(facts).toContainText('DISPUTED')
  await facts.screenshot({ path: info.outputPath('full.png') })
  await page.reload()
  await read()
  await expect(facts).toContainText('DISPUTED')
  await facts.getByRole('button', { name: 'Confirm replacement' }).click()
  await expect(facts).toContainText('ESTABLISHED')
  await expect(facts).toContainText('expire after seven days')
  await facts.screenshot({ path: info.outputPath('restored.png') })

  const local = await inspect(page)
  await local.getByText(/^History \(/).click()
  const history = local.getByRole('list', { name: 'Project memory history' })
  await expect(history).toContainText('thirty days')
  await expect(history).toContainText('Duration 409')
  await local.getByRole('button', { name: 'Older claims' }).click()
  const old = history.locator('li[data-memory-id]').filter({ hasText: 'Duration 371' })
  await old.getByText('Provenance').click()
  await expect(old).toContainText('Retired into')
  await old.screenshot({ path: info.outputPath('history.png') })
  await old.getByRole('button', { name: 'Forget' }).click()
  await old.getByRole('button', { name: 'Confirm forget' }).click()
  await expect(local.getByRole('button', { name: 'Back to current memory' })).toHaveCount(0)
  await expect(local).toContainText('Memory is full')
  await local.getByText(/^History \(/).click()
  await local.getByRole('button', { name: 'Older claims' }).click()
  await expect(history).toContainText('Duration 370')
  await expect(old).toHaveCount(0)
  await local.getByRole('button', { name: 'Back to current memory' }).click()
  await expect(local.getByRole('list', { name: 'Current project memory' })).toContainText('Example 397')
})
