import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, test } from '@playwright/test'

import prisma from '../src/config/db-config'
import { ensureBuiltInStepDefinitionReadiness } from '../src/services/step-definition/built-in-readiness-service'

// Real page reads and managed runs against sites this spec serves. No AI provider is involved.
test.use({ storageState: { cookies: [], origins: [] } })

const sites: Server[] = []
async function serveSite() {
  const site = createServer((request, response) => {
    response.setHeader('content-type', 'text/html; charset=utf-8')
    if (request.url === '/late')
      response.end(
        '<main><h1>Loading…</h1></main><script>setTimeout(() => (document.querySelector("main").innerHTML = "<h1>Your orders</h1>"), 500)</script>',
      )
    else if (request.url === '/') response.end('<h1><span>Welcome</span> to "Acme" &amp;&nbsp;Co</h1>')
    else response.writeHead(404).end('<h1>Not found</h1>')
  })
  sites.push(site)
  await new Promise<void>(resolve => site.listen(0, '127.0.0.1', resolve))
  return `127.0.0.1:${(site.address() as AddressInfo).port}`
}

test.beforeAll(async () => {
  await ensureBuiltInStepDefinitionReadiness(prisma)
})
test.afterAll(async () => {
  for (const site of sites) site.close()
  await prisma.$disconnect()
})

test('a pasted address becomes a saved, passing test before any setup', async ({ page }) => {
  const host = await serveSite()
  await page.goto('/projects')
  const address = page.getByRole('textbox', { name: 'Web address' })
  const create = page.getByRole('button', { name: 'Create and run test' })

  await address.fill(`${host}/missing`)
  await create.click()
  await expect(page.getByRole('main').getByRole('alert')).toContainText('error 404')
  expect(await prisma.targetProject.count()).toBe(0)

  await address.fill(host)
  await create.click()
  await expect(page.getByRole('heading', { name: 'Run passed' })).toBeVisible({ timeout: 45_000 })
  await expect(page.getByRole('link', { name: 'Connect an AI provider' })).toBeVisible()

  await page.getByRole('link', { name: 'Edit this test' }).click()
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('/ shows “Welcome to "Acme" & Co”')
})

test('a registered project gets its first test from the dashboard, after a slow page settles', async ({ page }) => {
  const host = await serveSite()
  await page.goto('/projects')
  await page.getByRole('button', { name: 'Register project', exact: true }).click()
  const register = page.getByRole('dialog', { name: 'Register project' })
  await register.getByLabel('Project name', { exact: true }).fill('Orders app')
  await register.getByLabel('Local app URL (optional)').fill(`http://${host}`)
  await register.getByRole('button', { name: 'Register project', exact: true }).click()
  await expect(register).toBeHidden()
  const project = await prisma.targetProject.findFirstOrThrow({ where: { displayName: 'Orders app' } })

  await page.goto(`/dashboard?project=${project.id}`)
  const address = page.getByRole('textbox', { name: 'Web address' })
  await expect(address).toHaveValue(new RegExp(host))
  await address.fill(`${host}/late`)
  await page.getByRole('button', { name: 'Create and run test' }).click()
  await expect(page.getByRole('heading', { name: 'Run passed' })).toBeVisible({ timeout: 45_000 })
  await expect(page.getByText('/late shows “Your orders”').first()).toBeVisible()
  expect(await prisma.testCase.count({ where: { targetProjectId: project.id } })).toBe(1)
})
