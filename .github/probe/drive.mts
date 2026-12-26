import { mkdirSync, mkdtempSync, readdirSync, statSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { chromium, expect } from '@playwright/test'
import prisma from '../../src/config/db-config'
import { hashQualityJourneyExecutionValue as hash } from '../../src/lib/quality-journey'
import { createTargetProjectFixture } from '../../src/test/migrated-test-database'
const baseURL = process.env.APP_URL!, shots = '.github/probe/shots'
mkdirSync(shots, { recursive: true })
const targetProjectId = '00000000-0000-4000-8000-000000000444'
const site = createServer((request, response) => {
  if (request.url !== '/demo') return void response.writeHead(404).end()
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(`<!doctype html><title>Guest checkout</title><main><h1>Cart: one pen</h1><button type="button">Place order</button><script>document.querySelector('button').onclick = () => { document.querySelector('h1').textContent = 'Order confirmed for one pen' }</script></main>`)
})
await new Promise<void>(r => site.listen(0, '127.0.0.1', r))
const baseUrl = `http://127.0.0.1:${(site.address() as { port: number }).port}/demo`
execFileSync(process.execPath, ['--import', 'tsx', 'scripts/sync-step-definitions.ts'], { stdio: 'inherit' })
await createTargetProjectFixture(prisma, { id: targetProjectId, kind: 'LOCAL_WORKSPACE', canonicalIdentity: 'scoped-checkout:' + targetProjectId, canonicalPath: mkdtempSync(path.join(tmpdir(), 'appraise-win-')), displayName: 'Scoped checkout', fingerprint: hash(targetProjectId) })
await prisma.environment.create({ data: { targetProjectId, baseUrl, name: 'Local checkout' } })
const browser = await chromium.launch()
const context = await browser.newContext({ baseURL, viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 })
await context.addCookies([{ name: 'appraise-active-project', value: targetProjectId, url: baseURL }])
const page = await context.newPage()
page.setDefaultTimeout(90_000)
let n = 0
const shot = async (name: string) => { await page.screenshot({ path: `${shots}/${++n}-${name}.jpg`, type: 'jpeg', quality: 55 }); console.log('SHOT', name, page.url()) }
const dump = async () => console.log((await page.locator('main').innerText()).replace(/\n+/g, ' | ').slice(0, 2500))
const see = expect.configure({ timeout: 60_000 })
try {
  await page.goto('/collaboration/ai-providers?provider=claude-code&project=' + targetProjectId)
  await see(page.getByText(/Connected for project chat/)).toBeVisible()
  await shot('provider-connected')
  await page.goto('/conversations/new?project=' + targetProjectId)
  const composer = page.getByRole('textbox', { name: 'Message the assistant' })
  // The first page after a cold start is rendered before the provider check has finished.
  await expect(async () => { await page.reload(); await expect(page.getByText('opus').first()).toBeVisible({ timeout: 2000 }) }).toPass({ timeout: 60_000 })
  await composer.fill('Hello, are you there?')
  await shot('chat-before-send')
  await composer.press('Enter')
  await see(page.getByText('Simulated Claude reply on Windows.')).toBeVisible().catch(e => console.log('CHAT', String(e).slice(0, 300)))
  await composer.fill('Are you still there?')
  await composer.press('Enter')
  await see(page.getByText('Simulated Claude reply on Windows.')).toHaveCount(2)
  await shot('chat-reply'); await dump()
  await page.goto('/conversations/new?project=' + targetProjectId)
  await composer.fill('Test guest checkout'); await composer.press('Enter')
  const brief = page.getByRole('textbox', { name: 'What do you want to validate?' })
  await see(brief).toHaveValue('Test guest checkout')
  await brief.fill('Check guest checkout and its order confirmation. Click Place order. Use no personal data.')
  await shot('brief')
  await page.getByRole('button', { name: 'Start journey', exact: true }).click()
  await see(page).toHaveURL(/\/quality-journeys\/qjy_/)
  const permission = page.getByRole('region', { name: 'Page access' })
  await see(permission).toContainText(baseUrl)
  await permission.getByRole('button', { name: 'Allow exploration and sharing' }).click()
  const criteria = page.getByRole('region', { name: 'Acceptance criteria review' })
  await see(criteria).toContainText('Order confirmed for one pen')
  await shot('criteria')
  await page.getByRole('button', { name: 'Approve criteria' }).click()
  await permission.getByRole('button', { name: 'Allow this action' }).click()
  const review = page.getByRole('button', { name: 'Approve pending scenarios', exact: true })
  await see(review).toBeVisible()
  await shot('scenarios')
  await review.click()
  await see(page.getByText('Inspect prepared actions', { exact: true })).toBeVisible()
  const run = page.getByRole('article', { name: 'Run permission', exact: true })
  const latest = run.getByRole('button', { name: 'Load latest Journey' }), request = run.getByRole('button', { name: 'Review run permission' })
  await see(latest.or(request).first()).toBeVisible()
  if (await latest.isVisible()) await latest.click()
  await request.click()
  const allow = run.getByRole('button', { name: 'Allow and run these tests' })
  await see(latest.or(allow).first()).toBeVisible()
  if (await latest.isVisible()) await latest.click()
  await allow.click()
  await see(page.getByRole('article', { name: 'Result and evidence' })).toContainText('Passed')
  await see(page.getByRole('button', { name: 'Approve report and close journey' })).toBeVisible()
  await shot('results')
  await page.goto('/collaboration/ai-providers?provider=claude-code&project=' + targetProjectId)
  await page.getByRole('button', { name: /Clear local connection/ }).first().click()
  await page.waitForTimeout(6000)
  await shot('disconnected')
  console.log('E2E PASSED')
} catch (error) {
  console.log('E2E FAILED', String(error).slice(0, 600))
  await shot('failure')
  console.log((await page.locator('main').innerText()).slice(0, 3000))
  process.exitCode = 1
} finally {
  const j = await prisma.qualityJourney.findMany({ select: { id: true, managedWorkerProvider: true, status: true } as never }).catch(() => 'n/a')
  console.log(JSON.stringify(j))
  console.log('TMP', tmpdir(), 'CWD', process.cwd())
  console.log('ATTEMPTS', JSON.stringify(await prisma.runtimeCapsuleExecutionAttempt.findMany()).slice(0, 6000))
  console.log('RUNS', JSON.stringify(await prisma.testRun.findMany({ include: { logs: true } })).slice(0, 9000))
  const profile = path.join(homedir(), '.appraise-claude-code')
  console.log(readdirSync(profile).map(f => f + (statSync(path.join(profile, f)).isDirectory() ? '/' : '')))
  console.log(execFileSync('cmdkey', ['/list']).toString().match(/.*Claude.*/g))
  await browser.close(); process.exit()
}
