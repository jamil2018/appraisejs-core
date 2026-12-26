import type { Page } from '@playwright/test'

/** Opens one prepared test's export controls and selects the project's only environment. */
export async function openSourceExport(page: Page) {
  await page.getByText('Inspect prepared actions', { exact: true }).click()
  const panel = page.getByRole('region', { name: 'Prepared source export' })
  await panel.getByRole('combobox', { name: 'Export environment' }).selectOption({ index: 1 })
  return panel
}
