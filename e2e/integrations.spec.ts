import { saveTest } from './helpers/save-test'
import { ensureBuiltInStepDefinitionReadiness } from '../src/services/step-definition/built-in-readiness-service'
import { readCollaborationSnapshot } from '../src/lib/repository-collaboration/reader'
import { expect, test } from '@playwright/test'
import type { TargetProjectKind } from '@prisma/client'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'

import prisma from '../src/config/db-config'
import { createTargetProjectFixture } from '../src/test/migrated-test-database'
import { disconnectPrisma } from './helpers/test-data'

const hub = '/collaboration'
const changes = hub + '/changes'

test.afterAll(disconnectPrisma)

async function createProject(
  displayName: string,
  { kind = 'LOCAL_WORKSPACE', canonicalPath }: { kind?: TargetProjectKind; canonicalPath?: string } = {},
) {
  const id = randomUUID()
  return createTargetProjectFixture(prisma, {
    id,
    kind,
    canonicalPath,
    canonicalIdentity: 'e2e-integrations:' + id,
    fingerprint: id,
    displayName,
  })
}

test('opens an older exact operation from saved and fragment links, without falling back to another record', async ({
  page,
  context,
  baseURL,
}) => {
  const a = await createProject('Same-name integrations project')
  const b = await createProject('Same-name integrations project')
  await context.addCookies([{ name: 'appraise-active-project', value: b.id, url: baseURL! }])
  const binding = await prisma.collaborationBinding.create({
    data: {
      targetProjectId: a.id,
      portableProjectId: 'integrations-a',
      repositoryRoot: '/tmp/fixture-a',
      trackedBranch: 'main',
    },
  })
  const foreign = await prisma.collaborationBinding.create({
    data: {
      targetProjectId: b.id,
      portableProjectId: 'integrations-b',
      repositoryRoot: '/tmp/fixture-b',
      trackedBranch: 'main',
    },
  })
  const operation = { intent: 'PUBLISH' as const, trigger: 'fixture', policyVersion: 1, state: 'COMPLETED' as const }
  const older = await prisma.collaborationOperation.create({
    data: { ...operation, bindingId: binding.id, idempotencyKey: 'older', createdAt: new Date(0) },
  })
  await prisma.collaborationOperation.createMany({
    data: Array.from({ length: 50 }, (_, index) => ({
      ...operation,
      bindingId: binding.id,
      idempotencyKey: 'newer-' + index,
    })),
  })
  await prisma.collaborationOperation.create({
    data: { ...operation, bindingId: foreign.id, idempotencyKey: 'foreign', state: 'BLOCKED' },
  })

  await page.goto(hub + '?' + new URLSearchParams({ project: a.id, operation: older.id }) + '#operation-history')
  const selected = page.getByRole('region', { name: 'Selected operation' })
  await expect(selected.getByText(older.id, { exact: true })).toBeVisible()
  await page.reload()
  await expect(selected.getByText(older.id, { exact: true })).toBeVisible()

  await page.goto(hub + '?project=' + a.id + '#operation-' + older.id)
  await expect(selected.getByText(older.id, { exact: true })).toBeVisible()
  await page.goto(hub + '?project=' + a.id + '#operation-history')
  await expect(page.getByText('Recent operations', { exact: true })).toBeVisible()
  await expect(page.locator('details#operation-history')).toHaveAttribute('open', '')

  for (const href of [
    changes + '?project=' + b.id + '&operation=' + older.id,
    changes + '?project=' + a.id + '&operation=missing',
    changes + '?project=' + a.id + '&operation=' + older.id + '&operation=missing',
  ]) {
    await page.goto(href)
    await expect(page.getByRole('status').filter({ hasText: 'This operation is unavailable' })).toBeVisible()
    await expect(selected).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Active operation' })).toHaveCount(0)
  }
  expect(await prisma.collaborationBinding.findUnique({ where: { id: binding.id } })).toMatchObject({
    updatedAt: binding.updatedAt,
    lastRemoteCheckAt: binding.lastRemoteCheckAt,
  })
})

test('reaches Git & CI by rail, mobile menu and keyboard, and manages providers without a selected project', async ({
  page,
  context,
}) => {
  await context.clearCookies()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/settings')
  await page.getByRole('link', { name: 'Integrations', exact: true }).click()
  const main = page.getByRole('main')
  await expect(main.getByRole('heading', { name: 'Integrations' })).toBeVisible()
  await expect(main.getByRole('link', { name: 'Select project' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'AI providers' })).toHaveCount(0)
  await page.goto('/settings')
  await page.getByRole('link', { name: 'AI providers', exact: true }).click()
  await expect(main.getByRole('heading', { name: 'AI providers' })).toBeVisible()
  const providers = main.getByRole('navigation', { name: 'AI providers' })
  await expect(providers.getByRole('link', { name: 'ChatGPT' })).toHaveAttribute('aria-current', 'page')
  await expect(main.getByRole('region', { name: 'ChatGPT' })).toBeVisible()
  const grok = providers.getByRole('link', { name: 'Grok Build' })
  await grok.click()
  await expect(grok).toHaveAttribute('aria-current', 'page')
  await page.reload()
  await expect(grok).toHaveAttribute('aria-current', 'page')
  await expect(main.getByRole('region', { name: 'Grok Build' })).toBeVisible()
  await expect(main.getByRole('region', { name: 'ChatGPT' })).toHaveCount(0)

  const project = await createProject('Scoped navigation fixture')
  await page.goto(hub + '?project=' + project.id)
  const search = page.getByRole('combobox')
  // The shortcut does nothing until the page has hydrated.
  await expect(async () => {
    if (!(await search.isVisible())) await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
    await expect(search).toBeVisible({ timeout: 2_000 })
  }).toPass({ timeout: 15_000 })
  await search.fill('Repository')
  const repositoryCommand = page.getByRole('option', { name: 'Repository', exact: true })
  await expect(repositoryCommand).toBeVisible()
  if ((await repositoryCommand.getAttribute('aria-selected')) !== 'true') await page.keyboard.press('ArrowDown')
  await expect(repositoryCommand).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Enter')
  await expect(main.getByRole('heading', { name: 'Repository', exact: true })).toBeVisible()
  // The closing palette hands focus back, which would take it from the menu button below.
  await expect(page.getByRole('dialog')).toHaveCount(0)

  await page.setViewportSize({ width: 320, height: 900 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const menu = page.getByRole('button', { name: 'Open navigation menu' })
  await menu.focus()
  await expect(menu).toBeFocused()
  await menu.press('Enter')
  const navigation = page.getByRole('dialog', { name: 'Navigation menu' })
  await expect(navigation.getByRole('link', { name: 'Repository', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  )
  await page.keyboard.press('Escape')
  await expect(menu).toBeFocused()
  await menu.press('Enter')
  await navigation.getByRole('link', { name: 'Export & CI', exact: true }).click()
  await expect(main.getByRole('heading', { name: 'Export & CI', exact: true })).toBeVisible()
  await expect(page.locator('[data-page-transition]')).toHaveCSS('opacity', '1')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
})

test('returns from guided setup to the exact saved Journey brief after a fixture readiness check', async ({
  page,
  context,
  baseURL,
}) => {
  const a = await createProject('Guided setup project')
  const b = await createProject('Guided setup project')
  await context.addCookies([{ name: 'appraise-active-project', value: b.id, url: baseURL! }])
  await page.setViewportSize({ width: 320, height: 900 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/quality-journeys/new?project=' + a.id + '&assistant=CODEX')
  const brief = page.getByRole('textbox', { name: 'What do you want to validate?' })
  await brief.fill('Keep this edited brief in its original project.')
  const setup = page.getByRole('link', { name: /^(Set up Codex|Sign in to Codex)$/ })
  const opened = context.waitForEvent('page')
  await setup.press('Enter')
  const setupPage = await opened
  await expect(setupPage.getByRole('heading', { name: 'Set up Codex', exact: true })).toBeVisible()
  await expect(brief).toHaveValue('Keep this edited brief in its original project.')
  expect(await prisma.qualityJourneyDraft.count({ where: { targetProjectId: a.id } })).toBe(0)
  const savedHref = '/quality-journeys/new?project=' + a.id
  await setupPage.getByRole('button', { name: 'Check again', exact: true }).click()
  const setupReturnLink = setupPage.getByRole('link', { name: 'Return to your brief', exact: true })
  await expect(setupReturnLink).toHaveAttribute('href', savedHref)
  await setupReturnLink.press('Enter')
  await expect(setupPage).toHaveURL(savedHref)
  await expect(setupPage.getByRole('textbox', { name: 'What do you want to validate?' })).toHaveValue('')
  await expect(setupPage.getByRole('button', { name: 'Start journey', exact: true })).toBeDisabled()
  await setupPage.close()
  await expect(brief).toHaveValue('Keep this edited brief in its original project.')

  const returnLink = page.getByRole('link', { name: 'Return to your brief', exact: true })
  const setupUrl = '/settings/agent-setup?' + new URLSearchParams({ project: b.id, provider: 'CODEX' })
  for (const returnTo of [savedHref, savedHref.replace(a.id, b.id), '//example.invalid/escape']) {
    await page.goto(setupUrl + '&' + new URLSearchParams({ returnTo }))
    await expect(returnLink).toHaveAttribute('href', '/quality-journeys/new?project=' + b.id)
  }
  await page.goto(
    setupUrl + '&returnTo=' + encodeURIComponent(savedHref) + '&returnTo=' + encodeURIComponent(savedHref),
  )
  await expect(returnLink).toHaveAttribute('href', '/quality-journeys/new?project=' + b.id)
  expect(await prisma.qualityJourneyDraft.count({ where: { targetProjectId: b.id } })).toBe(0)
})

test('keeps repository connection and repair visible while collapsing advanced settings', async ({
  page,
}, testInfo) => {
  const checkout = testInfo.outputPath('checkout')
  await mkdir(checkout, { recursive: true })
  execFileSync('git', ['init', '--initial-branch=main', checkout], { stdio: 'ignore' })
  const project = await createProject('Repository connection fixture', { canonicalPath: checkout })
  const repository = hub + '/repository?project='
  await page.goto(repository + project.id)
  await page.getByText('Source checkout and team sync').click()
  await expect(page.getByRole('button', { name: 'Connect', exact: true })).toBeVisible()
  await expect(page.getByLabel('Tracked branch', { exact: true })).toBeVisible()

  await prisma.collaborationBinding.create({
    data: {
      targetProjectId: project.id,
      portableProjectId: 'repository-connection-fixture',
      repositoryRoot: checkout,
      trackedBranch: 'main',
      remoteAuthRepairRequired: true,
      policyGrants: {
        create: {
          permission: 'OBSERVE',
          enabled: true,
          policyVersion: 1,
          scopeJson: '{}',
          trustedPrincipalId: 'fixture',
          provenance: 'fixture',
        },
      },
    },
  })
  await page.setViewportSize({ width: 320, height: 900 })
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Agent connection', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Retry remote check after repairing credentials' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  const grant = page.getByRole('checkbox', { name: 'observe', exact: true })
  await expect(grant).toBeHidden()
  await expect(page.getByText('Observed capabilities', { exact: true })).toBeHidden()
  await page.getByText('Advanced permissions and diagnostics', { exact: true }).click()
  await expect(grant).toBeVisible()

  const remote = await createProject('Remote-only repository fixture', { kind: 'REMOTE_BLACK_BOX' })
  await page.goto(repository + remote.id)
  await expect(page.getByRole('button', { name: /Connect GitHub/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /Local Git/ })).toBeVisible()
  await expect(page.getByText('Source checkout and team sync')).toHaveCount(0)
})

test('publishes portable definitions to a separate local Git folder for a URL project', async ({ page }, testInfo) => {
  const project = await createProject('Separate destination', { kind: 'REMOTE_BLACK_BOX' })
  await ensureBuiltInStepDefinitionReadiness(prisma)
  const targetProjectId = project.id
  await prisma.environment.create({ data: { name: 'Staging', baseUrl: 'https://example.test', targetProjectId } })
  const owner = await prisma.module.create({ data: { name: 'Shop', targetProjectId } })
  const suite = await prisma.testSuite.create({ data: { name: 'Smoke', moduleId: owner.id, targetProjectId } })
  const group = await prisma.locatorGroup.create({
    data: { name: 'Shop', route: '/shop', moduleId: owner.id, targetProjectId },
  })
  const heading = await prisma.locator.create({
    data: { name: 'Heading', value: 'h1', locatorGroupId: group.id, targetProjectId },
  })
  await saveTest(targetProjectId, 'Shop opens', suite.id, [
    ['browser.navigation.goto', { url: '/shop' }],
    ['browser.assertions.text', { target: heading.id, text: 'Shop' }],
  ])
  const checkout = testInfo.outputPath('destination')
  await mkdir(checkout, { recursive: true })
  const git = (...args: string[]) => execFileSync('git', ['-C', checkout, ...args], { encoding: 'utf8' }).trim()
  git('init', '--initial-branch=main')
  git('config', 'user.name', 'Automation fixture')
  git('config', 'user.email', 'test@example.org')
  await page.goto(hub + '/repository?project=' + project.id)
  await page.getByRole('button', { name: /Local Git/ }).click()
  await page.getByPlaceholder('Absolute path to your Git checkout').fill(checkout)
  await page.getByRole('button', { name: 'Check repository' }).click()
  await page.getByLabel('Subdirectory').check()
  await page.getByLabel('Automation directory').fill('packages/e2e')
  await page.getByRole('button', { name: 'Connect repository' }).click()
  await page.getByRole('link', { name: 'Review changes' }).click()
  await expect(page.getByRole('button', { name: 'Publish options' })).toHaveCount(0)
  await page.goto('/settings/project?project=' + project.id)
  const workflow = page.getByLabel('Include GitHub Actions workflow')
  await expect(workflow).not.toBeChecked()
  await workflow.click()
  await expect(workflow).toBeChecked()
  await page.goto(hub + '/changes?project=' + project.id)
  const manifest = 'packages/e2e/appraise/definitions/manifest.json'
  await expect(page.getByRole('button', { name: 'Shop opens', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Smoke', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Heading', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Shop opens', exact: true }).click()
  await expect(page.getByRole('group', { name: 'packages/e2e/scenarios/001.cjs' })).toBeVisible()
  expect(git('ls-files')).toBe('')
  await prisma.module.update({ where: { id: owner.id }, data: { name: 'Revised shop' } })
  await page.getByRole('button', { name: 'Commit to local Git' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'The tests or repository changed' })).toBeVisible()
  expect(git('ls-files')).toBe('')
  await page.getByRole('button', { name: 'Review files' }).click()
  await page.getByRole('button', { name: 'Commit to local Git' }).click()
  await expect(page.getByText(/Last automation commit/)).toBeVisible()
  expect(git('ls-files')).toContain(manifest)
  expect(git('ls-files')).toContain('packages/e2e/tests/project.spec.cjs')
  expect(git('show', 'HEAD:.github/workflows/appraise-playwright.yml')).toContain('working-directory: ./packages/e2e/')
  const decoded = await readCollaborationSnapshot(checkout + '/packages/e2e/appraise/definitions')
  expect(decoded.records.find(item => item.kind === 'test-case')?.payload.steps).toHaveLength(2)
  expect(git('status', '--porcelain')).toBe('')
  await page.reload()
  await expect(page.getByText('Up to date', { exact: true })).toBeVisible()
  await expect(page.getByText('Before', { exact: true })).toHaveCount(0)
  await expect(page.getByLabel('Commit message')).toHaveCount(0)
  await prisma.module.update({ where: { id: owner.id }, data: { name: 'Shop v2' } })
  await page.getByRole('button', { name: 'Refresh changes' }).click()
  await expect(page.getByText('1 artifact', { exact: true })).toBeVisible()
  await expect(page.getByText(/Revised shop/).first()).toBeVisible()
  await page.getByRole('button', { name: 'Shop v2', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Full file' }).last()).toBeVisible()
  await page.goto(hub + '/repository?project=' + project.id)
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click()
  await page.getByRole('button', { name: 'Confirm disconnect' }).click()
  await expect(page.getByRole('button', { name: /Local Git/ })).toBeVisible()
  expect(git('ls-files')).toContain(manifest)
  await page.getByRole('button', { name: /Local Git/ }).click()
  await page.getByPlaceholder('Absolute path to your Git checkout').fill(checkout)
  await page.getByRole('button', { name: 'Check repository' }).click()
  await page.getByLabel('Automation directory').fill('packages/e2e')
  await page.getByRole('button', { name: 'Connect repository' }).click()
  await expect(page.getByText(/Last automation commit/)).toBeVisible()
})

test('guides GitHub installation and reuse without a manual credential field', async ({ page }) => {
  const project = await createProject('GitHub setup', { kind: 'REMOTE_BLACK_BOX' })
  const repository = hub + '/repository?project=' + project.id
  const install = 'https://appraisejs-github-auth.hasnatjamil2018.workers.dev/github/start?state=test'
  let saved = false
  await page.route('**/api/automation-repository/github?*', route => {
    const params = new URL(route.request().url()).searchParams
    expect(params.get('project')).toBe(project.id)
    return route.fulfill({
      json:
        saved && params.get('manage') !== '1'
          ? { account: { login: 'tester', repositories: [{ name: 'team/allowed', branch: 'main' }] } }
          : { url: install },
    })
  })
  await page.route('https://appraisejs-github-auth.hasnatjamil2018.workers.dev/**', route =>
    route.fulfill({ contentType: 'text/html', body: '<h1>GitHub installation fixture</h1>' }),
  )
  await page.goto(repository)
  await page.getByRole('button', { name: /Connect GitHub/ }).click()
  await expect(page).toHaveURL(install)
  saved = true
  await page.goto(repository)
  await page.getByRole('button', { name: /Connect GitHub/ }).click()
  await expect(page.getByRole('button', { name: /team\/allowed/ })).toBeVisible()
  await expect(page.locator('input[type=password]')).toHaveCount(0)
  await page.getByRole('button', { name: 'Manage repository access' }).click()
  await expect(page).toHaveURL(install)
  await page.goto(repository + '&github=cancelled')
  await expect(page.getByRole('alert').filter({ hasText: 'cancelled' })).toBeVisible()
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(page.getByRole('button', { name: /Local Git/ })).toBeVisible()
})
