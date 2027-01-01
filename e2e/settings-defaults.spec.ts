import { randomUUID } from 'node:crypto'
import { expect, test, type Locator, type Page } from '@playwright/test'

import prisma from '../src/config/db-config'
import type { JourneyProviderChoices } from '../src/lib/quality-journey/journey-provider-choices'
import { createTargetProjectFixture } from '../src/test/migrated-test-database'
import { fillTestCaseDetails } from './helpers/forms'
import { confirmDeleteDialog } from './helpers/table'
import { disconnectPrisma, resetGuardedAuthoringE2eData, seedCoreData, seededIds } from './helpers/test-data'

test.beforeEach(async ({ page }) => {
  await resetGuardedAuthoringE2eData(page)
  await seedCoreData(true)
})

test.afterEach(async () => {
  // The app lane shares a single database. Other specs must still open with factory defaults.
  await prisma.projectDefaults.deleteMany({ where: { targetProjectId: seededIds.targetProject } })
  await prisma.workspaceDefaults.deleteMany()
})
test.afterAll(disconnectPrisma)

function scoped(path: string, project = seededIds.targetProject) {
  return path + '?project=' + project
}

function personalForm(page: Page) {
  return page.getByRole('form', { name: 'Personal defaults' })
}

function projectForm(page: Page) {
  return page.getByRole('form', { name: 'Defaults for E2E AppraiseJS' })
}

async function openGroup(form: Locator, title: string) {
  await expect(form).toBeVisible()
  const collapsed = form.locator('details:not([open]) > summary').filter({ hasText: title })
  if (await collapsed.count()) await collapsed.click()
}

async function save(form: Locator) {
  await form.getByRole('button', { name: /^Save (personal|project) defaults$/ }).click()
  await expect(form.getByRole('status')).toHaveText('Defaults saved.')
}

async function environment(name: string, port: number, targetProjectId = seededIds.targetProject) {
  return prisma.environment.create({ data: { targetProjectId, name, baseUrl: 'http://127.0.0.1:' + port } })
}

async function choose(page: Page, trigger: Locator, option: string) {
  await trigger.click()
  await page.getByRole('option', { name: option, exact: true }).click()
  await expect(trigger).toHaveText(option)
}

async function expectNoOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
}

test('deleting the preferred environment leaves the next run unselected', async ({ page }) => {
  const staging = await environment('Temporary staging', 9108)
  await page.goto(scoped('/settings/project'))
  const project = projectForm(page)
  await openGroup(project, 'Project environments')
  const target = project.getByLabel('Default environment')
  await target.selectOption(staging.id)
  await save(project)
  await page.goto(scoped('/environments'))
  await page.getByRole('button', { name: 'Actions for ' + staging.name, exact: true }).click()
  await confirmDeleteDialog(page)
  await page.goto(scoped('/settings/project'))
  await openGroup(project, 'Project environments')
  await expect(target).toHaveValue('')
  await expect(target.locator('option')).not.toContainText([staging.name])
  await page.goto(scoped('/test-runs/create'))
  await expect(page.getByLabel('Environment', { exact: true })).toHaveText('Select an environment')
})

for (const width of [1280, 375]) {
  test.describe('Settings at ' + width + 'px', () => {
    test.use({ viewport: { width, height: 850 } })

    test('runs inherit editable defaults, discard one-off changes and clear foreign environments', async ({ page }) => {
      const projectB = randomUUID()
      const otherName = 'Second project ' + projectB.slice(0, 8)
      await createTargetProjectFixture(prisma, {
        id: projectB,
        kind: 'LOCAL_WORKSPACE',
        canonicalIdentity: 'e2e-defaults:' + projectB,
        fingerprint: projectB,
        displayName: otherName,
      })
      const staging = await environment('Staging', 9101)
      await environment('Second only', 9102, projectB)
      await page.goto(scoped('/settings'))
      const personal = personalForm(page)
      await openGroup(personal, 'Execution')
      await personal.getByLabel('Browser').selectOption('FIREFOX')
      await expect(personal.getByText(/This runner uses one test worker/)).toBeVisible()
      await expect(personal.getByLabel('Test workers')).toHaveCount(0)
      await personal.getByLabel('Run naming convention').fill('Check {project} {date} {time}')
      await save(personal)
      await page.goto(scoped('/settings/project'))
      const project = projectForm(page)
      await openGroup(project, 'Execution')
      await project.getByLabel('Browser').selectOption('WEBKIT')
      await project.getByLabel('Test selection').selectOption('testSuites')
      await openGroup(project, 'Project environments')
      const defaultEnv = project.getByLabel('Default environment')
      await expect(defaultEnv.locator('option')).not.toContainText(['Second only'])
      await defaultEnv.selectOption(staging.id)
      await expectNoOverflow(page)
      await save(project)
      await page.goto(scoped('/settings'))
      await openGroup(personal, 'Execution')
      await expect(personal.getByLabel('Browser')).toHaveValue('FIREFOX')
      await page.goto(scoped('/settings/project'))
      await openGroup(project, 'Project environments')
      await expect(defaultEnv).toHaveValue(staging.id)

      await page.goto(scoped('/test-runs/create'))
      const browser = page.getByLabel('Browser Engine')
      const workers = page.getByLabel('Worker count')
      const name = page.getByLabel('Name', { exact: true })
      const target = page.getByLabel('Environment', { exact: true })
      const suites = page.getByRole('radio', { name: 'By Test Suites' })
      const tags = page.getByRole('radio', { name: 'By Tags' })
      await expect(browser).toHaveText('WebKit')
      await expect(workers).toHaveValue('1')
      await expect(name).toHaveValue(/^Check E2E AppraiseJS \d{4}-\d\d-\d\d \d\d-\d\d-\d\d$/)
      await expect(target).toHaveText(staging.name)
      await expect(suites).toBeChecked()
      await choose(page, browser, 'Chromium')
      await choose(page, target, 'E2E Local')
      await expect(workers).not.toBeEditable()
      await name.fill('Just this run')
      await tags.click()
      await expect(tags).toBeChecked()
      await expect(name).toHaveValue('Just this run')
      await expect(workers).toHaveValue('1')
      await page.reload()
      await expect(browser).toHaveText('WebKit')
      await expect(workers).toHaveValue('1')
      await expect(target).toHaveText(staging.name)
      await expect(suites).toBeChecked()
      await expect(name).toHaveValue(/^Check E2E AppraiseJS /)

      await page.goto(scoped('/settings/project'))
      if (width < 768) await page.getByRole('button', { name: 'Open navigation menu' }).click()
      await page.getByRole('button', { name: /^Active project:/ }).click()
      await page.getByRole('menuitem', { name: otherName, exact: true }).click()
      const other = page.getByRole('form', { name: 'Defaults for ' + otherName })
      await openGroup(other, 'Project environments')
      const otherEnv = other.getByLabel('Default environment')
      await expect(otherEnv).toHaveValue('')
      await expect(otherEnv.locator('option')).toContainText(['Second only'])
      await expect(otherEnv.locator('option')).not.toContainText([staging.name])
      await page.goto(scoped('/test-runs/create', projectB))
      await expect(browser).toHaveText('Firefox')
      await expect(workers).toHaveValue('1')
      await expect(name).toHaveValue(new RegExp('^Check ' + otherName + ' '))
      await expect(target).toHaveText('Select an environment')
      await expect(tags).toBeChecked()
    })

    test('Chat and Journey have independent models, editable autonomy and no implicit start', async ({ page }) => {
      const exploration = await environment('Explore here', 9103)
      const execution = await environment('Execute here', 9104)
      await page.goto(scoped('/settings'))
      const personal = personalForm(page)
      await openGroup(personal, 'AI & agents')
      await personal.getByLabel('Chat provider').selectOption('CHATGPT')
      await personal.getByLabel('Chat model', { exact: true }).fill('gpt-6.2-sol')
      await personal.getByLabel('Chat reasoning effort').selectOption('low')
      await personal.getByLabel('Secondary Chat model').fill('gpt-6.1-sol')
      const route = personal.getByRole('checkbox', { name: /Automatically route/ })
      const delegate = personal.getByRole('checkbox', { name: /Delegate read-only/ })
      await expect(route).not.toBeChecked()
      await expect(delegate).not.toBeChecked()
      await route.click()
      await delegate.click()
      await personal.getByLabel('Maximum Chat workers').selectOption('2')
      await personal.getByLabel('Journey provider').selectOption('CHATGPT')
      await personal.getByLabel('Journey model', { exact: true }).fill('gpt-6.1-sol')
      await personal.getByLabel('Journey reasoning effort').selectOption('medium')
      await expect(personal.getByLabel('Journey autonomy').locator('option[value="FULL"]')).toHaveCount(0)
      await personal.getByLabel('Journey autonomy').selectOption('BALANCED')
      await openGroup(personal, 'Workspace & authoring')
      await personal.getByLabel('Workspace landing').selectOption('chat')
      await expectNoOverflow(page)
      await save(personal)
      await page.goto(scoped('/settings/project'))
      const project = projectForm(page)
      await openGroup(project, 'Project environments')
      await openGroup(project, 'AI & agents')
      await project.getByLabel('Journey provider').selectOption('CLAUDE_CODE')
      await project.getByLabel('Journey model', { exact: true }).fill('opus')
      await project.getByLabel('Journey reasoning effort').selectOption('high')
      await project.getByLabel('Journey exploration').selectOption(exploration.id)
      await project.getByLabel('Journey execution').selectOption(execution.id)
      await save(project)
      await page.goto(scoped('/settings'))
      await openGroup(personal, 'AI & agents')
      await expect(route).toBeChecked()
      await expect(delegate).toBeChecked()
      await expect(personal.getByLabel('Maximum Chat workers')).toHaveValue('2')
      await expect(personal.getByLabel('Secondary Chat model')).toHaveValue('gpt-6.1-sol')
      await page.goto(scoped('/'))
      await expect(page).toHaveURL(scoped('/conversations/new'))
      const model = page.getByRole('button', { name: /Model and effort settings/ })
      const autonomy = page.getByRole('button', { name: /^Autonomy:/ })
      const provider = page.getByRole('combobox', { name: 'Provider', exact: true })
      const effort = page.getByRole('combobox', { name: 'Effort' })
      await expect(autonomy).toHaveAccessibleName('Autonomy: Ask before changes')
      await expect(model).toHaveAccessibleName(/6\.2.*Sol.*Low/i)
      await model.click()
      await expect(provider).toHaveText('ChatGPT')
      await choose(page, effort, 'Medium')
      await page.keyboard.press('Escape')
      await expect(model).toHaveAccessibleName(/6\.2.*Sol.*Medium/i)
      await page.reload()
      await expect(model).toHaveAccessibleName(/6\.2.*Sol.*Low/i)

      // Only the model catalog is simulated. No provider is connected, and nothing is submitted.
      const choices: JourneyProviderChoices = {
        readiness: {},
        availableModels: {
          CLAUDE_CODE: [
            { value: 'opus', label: 'Claude Opus' },
            { value: 'haiku', label: 'Claude Haiku' },
          ],
        },
        refreshing: false,
      }
      await page.route('**/api/quality-journeys/provider-choices?*', request => request.fulfill({ json: choices }))
      await page.getByRole('navigation', { name: 'Composer mode' }).getByRole('link', { name: 'Journey' }).click()
      await expect(page).toHaveURL(scoped('/quality-journeys/new'))
      await expect(page.getByRole('textbox', { name: 'What do you want to validate?' })).toBeEditable()
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await expect(model).toHaveAccessibleName(/opus.*High/i)
      await model.click()
      await expect(provider).toHaveText('Claude Code')
      await choose(page, page.getByRole('combobox', { name: 'Model', exact: true }), 'Claude Haiku')
      await choose(page, effort, 'Low')
      await page.keyboard.press('Escape')
      await expect(model).toHaveAccessibleName(/haiku.*Low/i)
      await expect(page.getByRole('radio', { name: exploration.name })).toBeChecked()
      await page.getByRole('radio', { name: execution.name }).check()
      await expect(page.getByRole('radio', { name: execution.name })).toBeChecked()
      await autonomy.click()
      await expect(page.getByRole('radio', { name: 'Ask before changes' })).toBeChecked()
      const full = page.getByRole('radio', { name: 'Full autonomy' })
      await expect(full).not.toBeChecked()
      await full.click()
      await page.keyboard.press('Escape')
      await expect(autonomy).toHaveAccessibleName('Autonomy: Full autonomy')
      await page.reload()
      await expect(autonomy).toHaveAccessibleName('Autonomy: Ask before changes')
      await expect(page.getByRole('textbox', { name: 'What do you want to validate?' })).toBeEditable()
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await expect(model).toHaveAccessibleName(/opus.*High/i)
      await expect(page.getByRole('radio', { name: exploration.name })).toBeChecked()
      choices.availableModels.CLAUDE_CODE = []
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await expect(model).toHaveAccessibleName(/Choose a model, Default/)
      await expect(page.getByText(/The saved model is unavailable/)).toBeVisible()
      const where = { targetProjectId: seededIds.targetProject }
      expect(await prisma.projectConversation.count({ where })).toBe(0)
      expect(await prisma.qualityJourney.count({ where })).toBe(0)
      expect(await prisma.qualityJourneyExecutionConsent.count({ where })).toBe(0)
      expect(await prisma.qualityJourneyProviderDispatchIntent.count({ where: { run: where } })).toBe(0)
    })

    test('authoring, review, report and target preferences remain editable', async ({ page }) => {
      const trial = await environment('Trial site', 9105)
      const picker = await environment('Picker site', 9106)
      await environment('Another site', 9107)
      await page.goto(scoped('/settings'))
      const personal = personalForm(page)
      await openGroup(personal, 'Workspace & authoring')
      await personal.getByLabel('Scenario editor').selectOption('linear')
      await personal.getByLabel('Code review changes').selectOption('staged')
      await personal.getByLabel('Code review grouping').selectOption('file')
      await personal.getByLabel('Report opening').selectOption('detail')
      await save(personal)
      await page.goto(scoped('/settings/project'))
      const project = projectForm(page)
      await openGroup(project, 'Project environments')
      await project.getByLabel('Action trials').selectOption(trial.id)
      await project.getByLabel('Locator picker').selectOption(picker.id)
      await save(project)
      await page.goto(scoped('/test-cases/create'))
      await fillTestCaseDetails(page, 'New linear scenario')
      await expect(page.getByRole('tab', { name: 'Linear', selected: true })).toBeVisible()
      await page.getByRole('tab', { name: 'Graph' }).click()
      await expect(page.getByLabel('Graph step editor')).toBeVisible()
      await page.goto(scoped('/collaboration/changes'))
      const review = page.getByRole('region', { name: 'Local code review' })
      await expect(review.getByRole('link', { name: 'Staged', exact: true })).toHaveAttribute('aria-current', 'page')
      const working = review.getByRole('link', { name: 'Working tree' })
      await working.click()
      await expect(working).toHaveAttribute('aria-current', 'page')
      await page.goto(scoped('/reports/' + seededIds.report))
      const base = page.getByText('Environment Base URL', { exact: true })
      const views = page.getByRole('navigation', { name: 'Report view' })
      await expect(views.getByRole('link', { name: 'Detailed evidence' })).toHaveAttribute('aria-current', 'page')
      await expect(base).toBeVisible()
      await page
        .locator('summary')
        .filter({ hasText: /^Run configuration$/ })
        .click()
      await expect(base).toBeHidden()
      const overview = views.getByRole('link', { name: 'Report overview' })
      await overview.click()
      await expect(overview).toHaveAttribute('aria-current', 'page')
      await page.reload()
      await expect(overview).toHaveAttribute('aria-current', 'page')
      await expect(base).toBeHidden()
      await page.goto(scoped('/actions/create'))
      const action = page.getByRole('combobox', { name: 'Environment to try it on' })
      await expect(action).toHaveText(trial.name)
      await choose(page, action, 'Another site')
      await page.goto(scoped('/locators/create'))
      const locator = page.getByLabel('Environment', { exact: true })
      await expect(locator).toHaveText(picker.name)
      await choose(page, locator, 'Another site')
    })
  })
}
