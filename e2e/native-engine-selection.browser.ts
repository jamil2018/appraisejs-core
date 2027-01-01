import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import prisma from '../src/config/db-config'
import { createTargetProjectFixture } from '../src/test/migrated-test-database'

for (const engine of ['PLAYWRIGHT', 'SELENIUM'] as const) {
  test(
    'choose previously unconfigured ' + engine + ' project engine from Projects',
    async ({ page, context, baseURL }) => {
      if (
        !process.env.APPRAISE_E2E_CHAT_JOURNEY_DB ||
        process.env.DATABASE_URL !== 'file:' + process.env.APPRAISE_E2E_CHAT_JOURNEY_DB
      )
        throw Error('Require owned disposable database.')
      const id = randomUUID()
      await createTargetProjectFixture(prisma, {
        id,
        kind: 'REMOTE_BLACK_BOX',
        canonicalIdentity: 'legacy:' + id,
        fingerprint: 'legacy:' + id,
        displayName: 'Legacy ' + engine,
        automationFramework: null,
      })
      await context.addCookies([{ name: 'appraise-active-project', value: id, url: baseURL! }])
      await page.goto('/projects?project=' + id)
      const row = page.getByRole('row').filter({ hasText: 'Legacy ' + engine })
      await expect(row.getByText('Native engine not selected')).toBeVisible()
      await row.getByRole('button', { name: 'Choose native engine', exact: true }).click()
      const dialog = page.getByRole('dialog')
      await dialog.getByLabel('Automation engine').selectOption(engine)
      await dialog.getByRole('button', { name: 'Set selected engine', exact: true }).click()
      await expect(
        row.getByText(engine === 'PLAYWRIGHT' ? 'Native Playwright' : 'Native Selenium WebDriver', { exact: true }),
      ).toBeVisible()
      expect((await prisma.targetProject.findUniqueOrThrow({ where: { id } })).automationFramework).toBe(engine)
      await expect(row.getByRole('button', { name: 'Choose native engine', exact: true })).toHaveCount(0)
      expect(await prisma.testRun.count({ where: { targetProjectId: id } })).toBe(0)
    },
  )
}
