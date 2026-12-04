import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { isAbsolute } from 'node:path'

const [appUrl, targetPath, flavor] = process.argv.slice(2)
const origin = new URL(appUrl)
assert.equal(origin.protocol, 'http:')
assert.equal(origin.hostname, '127.0.0.1')
assert.ok(isAbsolute(targetPath))
assert.ok(['blank', 'starter'].includes(flavor))
await mkdir(targetPath)

const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  chromiumSandbox: process.env.APPRAISE_QA_NO_SANDBOX === '1' ? false : undefined,
})
try {
  const context = await browser.newContext()
  const blockedRequests = []
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin.origin) return route.continue()
    blockedRequests.push(route.request().url())
    return route.abort()
  })
  const page = await context.newPage()
  const displayName = `Scaffold ${flavor} smoke`
  const projects = await page.goto(new URL('/projects', origin).href, { waitUntil: 'networkidle' })
  assert.ok(projects?.ok())
  await page.getByRole('button', { name: 'Register project', exact: true }).click()
  const register = page.getByRole('dialog', { name: 'Register target' })
  await register.getByLabel('Absolute workspace path', { exact: true }).fill(targetPath)
  await register.getByLabel('Display name', { exact: true }).fill(displayName)
  await register.getByRole('button', { name: 'Register project', exact: true }).press('Enter')
  await register.waitFor({ state: 'hidden' })
  const selected = await context.cookies()
  const projectId = selected.find(cookie => cookie.name === 'appraise-active-project')?.value
  assert.ok(projectId, 'Registration must select its new project')
  await page.goto(new URL(`/authoring?project=${projectId}`, origin).href, { waitUntil: 'domcontentloaded' })
  await page.getByRole('heading', { name: 'All scenarios', exact: true }).waitFor()
  await page.goto(new URL(`/conversations/new?project=${projectId}`, origin).href, { waitUntil: 'domcontentloaded' })
  const composer = page.getByRole('textbox', { name: 'Message the assistant' })
  await composer.fill('Open environments')
  await composer.press('Enter')
  const link = page.getByRole('list', { name: 'Messages' }).locator(`a[href="/environments?project=${projectId}"]`)
  await link.press('Enter')
  await page.waitForURL(url => url.pathname === '/environments' && url.searchParams.get('project') === projectId)
  await page.getByRole('heading', { name: 'Environments', exact: true }).waitFor()
  assert.deepEqual(blockedRequests, [])
  console.log(JSON.stringify({ flavor, projectId, checks: ['register', 'authoring', 'chat', 'environments'] }))
} finally {
  await browser.close()
}
