import { execFileSync } from 'node:child_process'
import { expect, type Page } from '@playwright/test'

export async function proposeTests(page: Page, project: string, groups: object[]) {
  if (!/^\/conversations\/[0-9a-f-]+$/.test(new URL(page.url()).pathname)) {
    await page.goto('/conversations/new?project=' + project)
    const composer = page.getByRole('textbox', { name: 'Message the assistant' })
    await composer.fill('Show chat commands')
    await composer.press('Enter')
    await expect(page).toHaveURL(/\/conversations\/[0-9a-f-]+\?project=/)
  }
  const conversation = new URL(page.url()).pathname.split('/').at(-1)!
  // Playwright's transform strips import attributes on the server's JSON dependencies.
  execFileSync(
    process.execPath,
    ['--import', 'tsx', 'e2e/helpers/chat-test-proposal-fixture.ts', project, conversation, JSON.stringify(groups)],
    { timeout: 40_000 },
  )
  await page.reload()
}
