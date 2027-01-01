import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, symlink } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test } from '@playwright/test'

import {
  builtInStepDefinitions,
  computeStepReferenceHash,
} from '../packages/cucumber-runtime/src/step-definitions/index.ts'
import prisma from '../src/config/db-config'
import { proposeTests } from './helpers/chat-test-proposal'
import { deleteTargetProject } from '../src/services/target-project/target-project-service'
import { ensureBuiltInStepDefinitionReadiness } from '../src/services/step-definition/built-in-readiness-service'

// Real page reads and managed runs against sites this spec serves. No AI provider is involved.
test.use({ storageState: { cookies: [], origins: [] } })

const sites: Server[] = []
let lateHeading = 'Your orders'
let placedOrders = 0
const asyncShop =
  '<h1>Shop</h1><button>Order</button><p></p><script>document.querySelector("button").onclick = async () => { await fetch("/orders", { method: "POST" }); document.querySelector("p").textContent = "Thank you" }</script>'

async function serveSite(shop = asyncShop) {
  const site = createServer((request, response) => {
    response.setHeader('content-type', 'text/html; charset=utf-8')
    if (request.url === '/orders') {
      placedOrders += 1
      if (request.method === 'POST') response.end('<p>Thank you</p>')
      else response.writeHead(405).end()
    } else if (request.url === '/shop') response.end(shop)
    else if (request.url === '/late')
      response.end(
        `<main><h1>Loading…</h1></main><script>setTimeout(() => (document.querySelector("main").innerHTML = "<h1>${lateHeading}</h1>"), 500)</script>`,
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

// Runs a program the way someone outside AppraiseJS would, without this process's module settings.
function runOutside(file: string, args: string[], cwd: string, env: Record<string, string> = {}) {
  return new Promise<number>(done =>
    execFile(
      file,
      args,
      { cwd, timeout: 60_000, env: { ...process.env, NODE_PATH: '', NODE_OPTIONS: '', ...env } },
      error => done(error ? Number(error.code ?? 1) : 0),
    ),
  )
}

type StepInputs = Record<string, unknown>

async function saveTest(targetProjectId: string, title: string, suiteId: string, steps: [string, StepInputs][]) {
  await prisma.testCase.create({
    data: {
      title,
      description: '',
      targetProjectId,
      TestSuite: { connect: { id: suiteId } },
      steps: {
        create: steps.map(([id, inputs], index) => {
          const definition = builtInStepDefinitions.find(item => item.identity.id === id)!
          const step = { id, version: '1', definitionHash: computeStepReferenceHash(definition) }
          const label = `${definition.intent.title} ${Object.values(inputs).at(-1)}`
          return {
            order: index + 1,
            label,
            gherkinStep: `${index ? 'Then' : 'Given'} ${label}`,
            icon: 'MOUSE' as const,
            invocationJson: JSON.stringify({ step, inputs }),
          }
        }),
      },
    },
  })
}

/** Saves a test with a step that has no exported equivalent. */
async function saveHoverTest(targetProjectId: string) {
  const suite = await prisma.testSuite.findFirstOrThrow({ where: { targetProjectId } })
  const locator = await prisma.locator.findFirstOrThrow({ where: { targetProjectId } })
  await saveTest(targetProjectId, 'Hover over the heading', suite.id, [
    ['browser.navigation.goto', { url: '/late' }],
    ['browser.hover.hover', { elementName: locator.id }],
  ])
}

test('a first visit leads to connecting a provider and then to a new Journey', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Start your first Journey' })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Web address' })).toBeHidden()
  await page.getByRole('link', { name: 'Connect a provider' }).click()
  await expect(page.getByRole('button', { name: 'Connect ChatGPT' })).toBeVisible()
  await page.getByRole('link', { name: 'Return to Projects' }).click()

  await page.getByRole('button', { name: 'Register project', exact: true }).click()
  const register = page.getByRole('dialog', { name: 'Register project' })
  await register.getByLabel('Project name', { exact: true }).fill('First visit')
  await register.getByRole('button', { name: 'Register project', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'What do you want to validate?' })).toBeVisible()
  await expect(page).toHaveURL(/\/quality-journeys\/new\?project=/)

  // Leaves the app without projects for the next test.
  const { id } = await prisma.targetProject.findFirstOrThrow({ where: { displayName: 'First visit' } })
  await deleteTargetProject(id)
})

test('a pasted address becomes a saved, passing test before any setup', async ({ page }) => {
  const host = await serveSite()
  await page.goto('/projects')
  await page.getByText('Or test one page without AI').click()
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

test('a registered project gets its first test from the dashboard, after a slow page settles, and it runs in CI', async ({
  page,
}) => {
  test.setTimeout(120_000)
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

  // The first test runs outside AppraiseJS, and a test that can't be exported doesn't hold it back.
  await saveHoverTest(project.id)
  await page.goto(`/collaboration/export-ci?project=${project.id}`)
  await page.getByText('1 test in this export').click()
  await expect(page.getByRole('link', { name: '/late shows “Your orders”' })).toBeVisible()
  const leftOut = page.getByRole('region', { name: '1 saved test is not in this export' })
  await expect(leftOut).toContainText('Hover over the heading')
  await expect(leftOut).toContainText('Step 2 is a kind of step that can’t be exported yet.')
  const workspace = await mkdtemp(join(tmpdir(), 'first-test-export-'))
  try {
    const downloading = page.waitForEvent('download')
    await page.getByRole('link', { name: 'Download tests' }).click()
    await (await downloading).saveAs(join(workspace, 'export.zip'))
    expect(await runOutside('unzip', ['-q', 'export.zip'], workspace)).toBe(0)
    const directory = join(workspace, 'appraise-playwright')
    await symlink(resolve('node_modules'), join(directory, 'node_modules'), 'dir')
    const run = () =>
      runOutside(
        process.execPath,
        ['node_modules/@playwright/test/cli.js', 'test', '--config=playwright.config.cjs'],
        directory,
        { APPRAISE_BASE_URL: `http://${host}` },
      )
    expect(await run()).toBe(0)
    lateHeading = 'Nothing here'
    expect(await run()).toBe(1)
    const [feature] = JSON.parse(await readFile(join(directory, 'test-results/cucumber-report.json'), 'utf8'))
    expect(feature).toMatchObject({ name: 'First tests', elements: [{ name: '/late shows “Your orders”' }] })
    expect(feature.elements[0].steps[1].result).toMatchObject({
      status: 'failed',
      error_message: expect.stringContaining('Text containing: Your orders'),
    })
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('Chat runs and exports tests that are already saved, without a provider', async ({ page }) => {
  test.setTimeout(150_000)
  // Saved text assertions read once. Navigate on submit so the server must acknowledge
  // the order before the receipt is read. Drafted tests below still exercise async updates.
  const host = await serveSite('<h1>Shop</h1><form method="post" action="/orders"><button>Order</button></form>')
  await page.goto('/projects')
  await page.getByRole('button', { name: 'Register project', exact: true }).click()
  const register = page.getByRole('dialog', { name: 'Register project' })
  await register.getByLabel('Project name', { exact: true }).fill('Shop')
  await register.getByLabel('Local app URL (optional)').fill(`http://${host}`)
  await register.getByRole('button', { name: 'Register project', exact: true }).click()
  await expect(register).toBeHidden()
  const project = await prisma.targetProject.findFirstOrThrow({ where: { displayName: 'Shop' } })
  await prisma.environment.updateMany({ where: { targetProjectId: project.id }, data: { name: 'Staging' } })
  const targetProjectId = project.id
  const owner = await prisma.module.create({ data: { name: 'Shop', targetProjectId } })
  const suite = (name: string) => prisma.testSuite.create({ data: { name, targetProjectId, moduleId: owner.id } })
  const group = await prisma.locatorGroup.create({
    data: { name: 'Shop page', route: '/shop', moduleId: owner.id, targetProjectId },
  })
  const locate = async (name: string, value: string) =>
    (await prisma.locator.create({ data: { name, value, locatorGroupId: group.id, targetProjectId } })).id
  const heading = await locate('Heading', 'h1')
  const reading = await suite('Browsing')
  await saveTest(targetProjectId, 'The shop opens', reading.id, [
    ['browser.navigation.goto', { url: '/shop' }],
    ['browser.assertions.text', { target: heading, text: 'Shop' }],
  ])
  await saveTest(targetProjectId, 'The shop is on sale', reading.id, [
    ['browser.navigation.goto', { url: '/shop' }],
    ['browser.assertions.text', { target: heading, text: 'Sale' }],
  ])
  await saveTest(targetProjectId, 'An order goes through', (await suite('Checkout smoke')).id, [
    ['browser.navigation.goto', { url: '/shop' }],
    ['browser.mouse.click', { target: await locate('Order', 'button') }],
    ['browser.assertions.text', { target: await locate('Receipt', 'p'), text: 'Thank you' }],
  ])

  await page.goto(`/conversations/new?project=${targetProjectId}`)
  const composer = page.getByRole('textbox', { name: 'Message the assistant' })
  const reply = page.getByRole('list', { name: 'Messages' }).locator('li[data-role="APPRAISE"]').last()
  const send = async (text: string) => {
    await composer.fill(text)
    await composer.press('Enter')
    await expect(page.getByRole('list', { name: 'Messages' }).locator('li[data-role="USER"]').last()).toContainText(
      text,
    )
  }

  // Tests that only open and read pages start from the message alone. The chat follows them and says what failed.
  await send('Run the browsing suite')
  await expect(reply.getByRole('status')).toHaveText('1 passed, 1 failed on Staging', { timeout: 60_000 })
  await expect(reply.getByRole('group', { name: 'What went wrong' })).toContainText('Sale')

  // “It” is the run that just failed, and the answer names the test instead of its ID.
  await send('Why did it fail?')
  await expect(reply).toContainText('The shop is on sale')
  await expect(reply).toContainText('Sale')
  await expect(reply).not.toContainText(/[0-9a-f]{8}-[0-9a-f]{4}-/)

  // A test that clicks waits for the person, and nothing reaches the site before that.
  await send('Run “Checkout smoke” on Staging')
  await expect(reply).toContainText('May change data')
  await page.waitForTimeout(2_000)
  expect(await prisma.testRun.count({ where: { targetProjectId } })).toBe(1)
  expect(placedOrders).toBe(0)
  await reply.getByRole('button', { name: 'Run test' }).click()
  await expect(reply.getByRole('status')).toHaveText('1 passed on Staging', { timeout: 60_000 })
  expect(placedOrders).toBe(1)
  await page.reload()
  await expect(reply.getByRole('status')).toHaveText('1 passed on Staging')

  await send('Export my tests')
  await expect(reply).toContainText('3 tests ready to download')
  await expect(reply).toContainText('1 test may change data on your site')
  const downloading = page.waitForEvent('download')
  await reply.getByRole('button', { name: 'Download tests' }).click()
  expect((await downloading).suggestedFilename()).toBe('appraise-playwright-project.zip')

  // The download is the export this reply described, never a different one.
  await prisma.testCase.updateMany({
    where: { targetProjectId, title: 'The shop opens' },
    data: { title: 'Shop opens' },
  })
  await reply.getByRole('button', { name: 'Download tests' }).click()
  await expect(reply.getByRole('alert')).toContainText('Your tests changed')
})

test('tests that Chat drafts find their controls and wait for the page', async ({ page }) => {
  test.setTimeout(90_000)
  const host = await serveSite()
  await page.goto('/projects')
  await page.getByRole('button', { name: 'Register project', exact: true }).click()
  const register = page.getByRole('dialog', { name: 'Register project' })
  await register.getByLabel('Project name', { exact: true }).fill('Drafts')
  await register.getByLabel('Local app URL (optional)').fill(`http://${host}`)
  await register.getByRole('button', { name: 'Register project', exact: true }).click()
  await expect(register).toBeHidden()
  const { id } = await prisma.targetProject.findFirstOrThrow({ where: { displayName: 'Drafts' } })
  const none = { element: 'none', name: '', value: '' } as const
  await proposeTests(page, id, [
    {
      module: 'Shopping',
      suite: 'Drafted',
      tests: [
        {
          title: 'An order is confirmed',
          steps: [
            { ...none, do: 'open', value: '/shop' },
            { ...none, do: 'not_see_text', value: 'Thank you' },
            { do: 'click', element: 'button', name: 'Order', value: '' },
            { ...none, do: 'see_text', value: 'Thank you' },
            { ...none, do: 'path_is', value: '/shop' },
          ],
        },
        {
          title: 'A slow page shows its heading',
          steps: [
            { ...none, do: 'open', value: '/late' },
            { do: 'see', element: 'heading', name: lateHeading, value: '' },
          ],
        },
      ],
    },
  ])
  const review = page.getByRole('region', { name: 'Review drafted tests' })
  const click = page
    .getByRole('region', { name: 'Action function' })
    .filter({ hasText: 'browser.mouse.click(target: locator)' })
  await expect(review.locator(click).locator('dd')).toHaveText('“Order” button')
  await review.getByRole('button', { name: 'Save tests' }).click()
  const previews = page.getByRole('region', { name: 'Test preview' })
  await expect(previews).toHaveCount(2)
  await expect(previews.locator(click).locator('dd')).toHaveText('“Order” button')
  await page.goto(`/conversations/new?project=${id}`)
  const composer = page.getByRole('textbox', { name: 'Message the assistant' })
  await composer.fill('Run the drafted suite')
  await composer.press('Enter')
  const reply = page.getByRole('list', { name: 'Messages' }).locator('li[data-role="APPRAISE"]').last()
  await reply.getByRole('button', { name: 'Run 2 tests' }).click()
  await expect(reply.getByRole('status')).toContainText('2 passed', { timeout: 60_000 })
})
