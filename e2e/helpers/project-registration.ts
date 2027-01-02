import { expect, type Page } from '@playwright/test'

export async function openProjectRegistration(page: Page) {
  await page.goto('/projects')
  // Setup redirects to the active project's Journey when a project already exists.
  const welcome = page.getByRole('heading', { name: 'Set up your first project' })
  const selector = page.getByRole('button', { name: /^Active project:/ })
  await expect(welcome.or(selector)).toBeVisible()
  if (await welcome.isVisible()) {
    await page.getByRole('button', { name: 'Register project', exact: true }).click()
  } else {
    await selector.click()
    await page.getByRole('button', { name: 'New project', exact: true }).click()
  }
  const dialog = page.getByRole('dialog', { name: 'Register project' })
  await expect(dialog).toBeVisible()
  return dialog
}
