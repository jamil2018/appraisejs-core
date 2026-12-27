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
import { deleteTargetProject } from '../src/services/target-project/target-project-service'
import { ensureBuiltInStepDefinitionReadiness } from '../src/services/step-definition/built-in-readiness-service'

// Real page reads and managed runs against sites this spec serves. No AI provider is involved.
test.use({ storageState: { cookies: [], origins: [] } })

const sites: Server[] = []
let lateHeading = 'Your orders'
async function serveSite() {
  const site = createServer((request, response) => {
    response.setHeader('content-type', 'text/html; charset=utf-8')
    if (request.url === '/late')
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

/** Saves a test with a step that has no exported equivalent. */
async function saveHoverTest(targetProjectId: string) {
  const suite = await prisma.testSuite.findFirstOrThrow({ where: { targetProjectId } })
  const locator = await prisma.locator.findFirstOrThrow({ where: { targetProjectId } })
  const steps = [
    ['browser.navigation.goto', { url: '/late' }],
    ['browser.hover.hover', { elementName: locator.id }],
  ] as const
  await prisma.testCase.create({
    data: {
      title: 'Hover over the heading',
      description: '',
      targetProjectId,
      TestSuite: { connect: { id: suite.id } },
      steps: {
        create: steps.map(([id, inputs], index) => {
          const definition = builtInStepDefinitions.find(item => item.identity.id === id)!
          const step = { id, version: '1', definitionHash: computeStepReferenceHash(definition) }
          const label = definition.intent.title
          return {
            order: index + 1,
            label,
            gherkinStep: label,
            icon: 'MOUSE',
            invocationJson: JSON.stringify({ step, inputs }),
          }
        }),
      },
    },
  })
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
