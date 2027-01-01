import { test, expect } from '@playwright/test'
import prisma from '../src/config/db-config'

import {
  disconnectPrisma,
  resetE2eData,
  resetGuardedAuthoringE2eData,
  seedCoreData,
  seedEmptyProject,
  seededIds,
} from './helpers/test-data'
import { buildModifyPath, visitRoutes, type RouteExpectation } from './helpers/navigation'
import { expectPageHeading } from './helpers/ui'

test.describe('Navigation @navigation', () => {
  test.beforeEach(async ({ page }) => {
    await resetGuardedAuthoringE2eData(page)
    await seedCoreData(true)
  })

  test.afterAll(async () => {
    await disconnectPrisma()
  })

  const listRoutes: RouteExpectation[] = [
    { path: '/', heading: 'What would you like to check?' },
    { path: '/dashboard', heading: 'Dashboard' },
    { path: '/quality-journeys', heading: 'Search chats and Journeys' },
    { path: '/collaboration', heading: 'Git & CI' },
    { path: '/settings', heading: 'Personal defaults' },
    { path: '/modules', heading: 'Modules' },
    { path: '/environments', heading: 'Environments' },
    { path: '/settings/appearance', heading: 'Appearance' },
    { path: '/settings/project', heading: 'Project defaults' },
    { path: '/settings/workspace', heading: 'Workspace links' },
    { path: '/tags', heading: 'Tags' },
    { path: '/locator-groups', heading: 'Locator Groups' },
    { path: '/locators', heading: 'Locators' },
    { path: '/actions', heading: 'Actions' },
    { path: '/template-test-cases', heading: 'Scenario Templates' },
    { path: '/test-suites', heading: 'Test Suites' },
    { path: '/test-cases', heading: 'Test scenarios' },
    { path: '/test-runs', heading: 'Test Runs' },
    { path: '/reports', heading: 'Reports' },
    { path: '/reports/test-cases', heading: 'Failing Test Scenarios Report' },
    { path: '/reports/test-suites', heading: 'Test Suites Report' },
  ]

  const createRoutes: RouteExpectation[] = [
    { path: '/environments/create', heading: 'Create Environment' },
    { path: '/tags/create', heading: 'Create Tag' },
    { path: '/locator-groups/create', heading: 'Create Locator Group' },
    { path: '/locators/create', heading: 'Create Locator' },
    { path: '/actions/create', heading: 'What should your action do?' },
    { path: '/template-test-cases/create', heading: 'Create Scenario Template' },
    { path: '/test-suites/create', heading: 'Create Test Suite' },
    { path: '/test-cases/create', heading: 'Create scenario manually' },
    { path: '/test-cases/create-from-template', heading: 'Create Test Scenario From Template' },
    { path: '/test-runs/create', heading: 'Create run' },
  ]

  test('primary list and create routes render expected headings', async ({ page }) => {
    await visitRoutes(page, [...listRoutes, ...createRoutes])
  })

  test('Actions opens from the rail and from old Step Definitions links', async ({ page }) => {
    const project = seededIds.targetProject
    await page.goto(`/dashboard?project=${project}`)
    const rail = page.getByRole('navigation', { name: 'App sections' })
    await rail.getByRole('link', { name: 'Actions', exact: true }).click()
    await expectPageHeading(page, 'Actions')
    await expect(rail.getByRole('link', { name: 'Actions', exact: true })).toHaveAttribute('aria-current', 'true')
    await expect(
      page.getByRole('navigation', { name: 'Section navigation' }).getByRole('link', { name: 'Create action' }),
    ).toHaveCount(0)
    await page.getByRole('main').getByRole('link', { name: 'Create action' }).click()
    await expectPageHeading(page, 'What should your action do?')

    await page.goto(`/step-definitions?project=${project}&step=missing`)
    expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(`/actions?project=${project}&step=missing`)
    await page.goto(`/step-definitions/create?project=${project}`)
    await expectPageHeading(page, 'What should your action do?')
  })

  test('home opens the project brief and Workspace opens the metrics dashboard', async ({ page }) => {
    await prisma.projectConversation.createMany({
      data: [
        { targetProjectId: seededIds.targetProject, title: 'Older checkout chat', updatedAt: new Date('2025-01-01') },
        ...Array.from({ length: 35 }, (_, index) => ({
          targetProjectId: seededIds.targetProject,
          title: 'Recent chat ' + index,
          updatedAt: new Date('2026-04-01'),
        })),
      ],
    })
    await page.goto(`/?project=${seededIds.targetProject}`)
    await expectPageHeading(page, 'What would you like to check?')
    await expect(page).toHaveURL(/\/quality-journeys\/new\?project=/)

    const areas = page.getByRole('navigation', { name: 'App sections' })
    await expect(areas.getByRole('link', { name: 'Chats' })).toHaveAttribute('aria-current', 'true')
    for (const name of ['New chat', 'New journey']) {
      await expect(page.getByRole('link', { name, exact: true })).not.toHaveAttribute('aria-current', 'page')
    }
    const objective = page.locator('#quality-journey-objective')
    await objective.fill('Unsent objective  ')
    const search = page.getByRole('button', { name: 'Search chats and Journeys' })
    await search.click()
    const input = page.getByRole('searchbox', { name: 'Search titles' })
    await expect(input).toBeFocused()
    await input.fill('Older checkout')
    await expect(page.getByRole('link', { name: /Older checkout chat/ })).toBeVisible()
    await expect(page).toHaveURL(/\/quality-journeys\/new\?project=/)
    await input.press('Escape')
    await expect(search).toBeFocused()
    await expect(objective).toHaveValue('Unsent objective  ')
    await objective.fill('')
    await search.press('Enter')
    await input.fill('Older checkout')
    await expect(page.getByRole('searchbox', { name: 'Search titles' })).toHaveValue('Older checkout')
    await expect(page.getByRole('link', { name: /Older checkout chat/ })).toHaveAttribute(
      'href',
      new RegExp('project=' + seededIds.targetProject),
    )

    await input.press('Escape')
    await areas.getByRole('link', { name: 'Workspace' }).click()
    await expectPageHeading(page, 'Dashboard')
    await expect(areas.getByRole('link', { name: 'Workspace' })).toHaveAttribute('aria-current', 'true')
    await expect(page.getByRole('link', { name: 'Test scenarios 2', exact: true })).toBeVisible()
  })

  test('test cases keep creation, search, and selection actions together', async ({ page }) => {
    await page.goto('/test-cases')

    const create = page.getByRole('button', { name: 'New scenario', exact: true })
    await expect(create).toHaveCount(1)
    await create.press('ArrowDown')
    await expect(page.getByRole('menuitem', { name: 'Guided scenario draft' })).toHaveAttribute(
      'href',
      `/authoring/drafts/new?project=${seededIds.targetProject}`,
    )
    await expect(page.getByRole('menuitem', { name: 'Create manually' })).toHaveAttribute(
      'href',
      `/test-cases/create?project=${seededIds.targetProject}`,
    )
    await page.keyboard.press('Escape')
    await expect(create).toBeFocused()

    const search = page.getByRole('textbox', { name: 'Search test scenarios' })
    const region = page.getByRole('region', { name: 'Test scenarios' })
    const description = region.getByRole('columnheader', { name: 'Description' })
    await expect(description).toBeHidden()
    await page.getByRole('button', { name: 'Columns', exact: true }).click()
    await page.getByRole('menuitemcheckbox', { name: 'description' }).click()
    await expect(description).toBeVisible()
    await page.keyboard.press('Escape')
    await search.fill('missing')
    await expect(region.getByText('No results.')).toBeVisible()
    await page.getByRole('button', { name: 'Clear search' }).click()
    await expect(search).toBeFocused()
    await expect(search).toHaveValue('')

    const remove = page.getByRole('button', { name: 'Delete selected item(s)' })
    await expect(remove).toBeHidden()
    await region.getByRole('checkbox', { name: 'Select E2E seeded login works' }).check()
    await expect(remove).toBeVisible()
    await expect(page.getByRole('link', { name: 'Edit selected item' })).toHaveAttribute(
      'href',
      `/test-cases/modify/${seededIds.testCase}?project=${seededIds.targetProject}`,
    )
  })

  test('a case opens a scoped Journey brief and returning restores the collection view', async ({ page }) => {
    await page.goto('/test-cases')
    const search = page.getByRole('textbox', { name: 'Search test scenarios' })
    const rowName = 'E2E seeded login works'
    const selection = page.getByRole('checkbox', { name: `Select ${rowName}` })
    await search.fill('seeded login')
    await selection.check()
    await page.getByRole('button', { name: `Actions for ${rowName}`, exact: true }).click()
    await page.getByRole('menuitem', { name: 'Use in a Journey' }).click()
    await expectPageHeading(page, 'What would you like to check?')
    await expect(page).toHaveURL(new RegExp(`quality-journeys/new\\?.*record=${seededIds.testCase}`))
    await expect(page.locator('form').getByText(rowName, { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Start journey' })).toBeDisabled()

    await page.goBack()
    await expect(search).toHaveValue('seeded login')
    await expect(selection).toBeChecked()
  })

  test('the desktop rail can collapse and reopen the project context pane', async ({ page }) => {
    await page.goto('/quality-journeys/new')
    await expectPageHeading(page, 'What would you like to check?')
    const rail = page.getByRole('navigation', { name: 'App sections' })
    const context = page.getByRole('navigation', { name: 'Recent chats and Journeys by project' })
    await expect(context).toBeVisible()
    await expect(rail.getByRole('button', { name: /Switch to .* theme/ })).toBeEnabled()
    const collapse = page.getByRole('button', { name: 'Collapse sidebar', exact: true })
    const pane = page.locator('#workspace-navigation-pane')
    await expect(collapse).toHaveAttribute('aria-controls', 'workspace-navigation-pane')
    await expect(collapse).toBeInViewport({ ratio: 1 })
    await collapse.press('Enter')
    await expect(pane).toHaveAttribute('inert', '')
    await expect(pane).toHaveCSS('width', '0px')
    await expect(rail.getByRole('link', { name: 'Integrations' })).toBeVisible()
    const expand = page.getByRole('button', { name: 'Expand sidebar', exact: true })
    await expect(expand).toBeFocused()
    const newChat = rail.getByRole('link', { name: 'New chat', exact: true })
    const chatPath = `/conversations/new?project=${seededIds.targetProject}`
    await expect(newChat).not.toHaveAttribute('aria-current', /.+/)
    await expect(newChat).toHaveAttribute('href', chatPath)
    await expect(rail.getByRole('link', { name: 'New journey', exact: true })).toHaveAttribute(
      'href',
      `/quality-journeys/new?project=${seededIds.targetProject}`,
    )
    await expect(rail.getByRole('button', { name: 'Search chats and Journeys' })).toBeEnabled()
    await newChat.click()
    await expect(page).toHaveURL(chatPath)
    await expectPageHeading(page, 'What are we testing?')
    await expect(newChat).not.toHaveAttribute('aria-current', /.+/)
    const command = rail.getByRole('button', { name: 'Open Command Palette' })
    const palette = page.getByRole('dialog', { name: 'Command Palette' })
    await command.click()
    await expect(palette).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(palette).toBeHidden()
    await expect(command).toBeFocused()
    await expand.press('Enter')
    await expect(pane).not.toHaveAttribute('inert')
    await expect(collapse).toBeInViewport({ ratio: 1 })
    await expect(context).toBeVisible()
    const chats = rail.getByRole('link', { name: 'Chats', exact: true })
    await expect(chats).toHaveAttribute('aria-current', 'true')
    await expect(chats).toHaveAttribute('href', chatPath)
  })

  test('appearance follows the saved theme across routes and reloads', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto('/settings/appearance')
    const root = page.locator('html')
    await expect(root).toHaveClass(/\bdark\b/)
    await page.getByRole('button', { name: 'Light', exact: true }).click()
    await expect(root).toHaveClass(/\blight\b/)
    await page.goto('/test-cases')
    await expect(root).toHaveClass(/\blight\b/)
    await expectPageHeading(page, 'Test scenarios')
    await expect(page.getByRole('button', { name: 'Switch to dark theme' })).toBeEnabled()
    await page.goto('/settings/appearance')
    await expect(page.getByRole('button', { name: 'Light', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect(root).toHaveClass(/\blight\b/)
    const system = page.getByRole('button', { name: 'System', exact: true })
    await system.click()
    await expect(system).toHaveAttribute('aria-pressed', 'true')
    await expect(root).toHaveClass(/\bdark\b/)
    await page.emulateMedia({ colorScheme: 'light' })
    await expect(root).toHaveClass(/\blight\b/)
    await page.getByRole('button', { name: 'Dark', exact: true }).click()
    await expect(root).toHaveClass(/\bdark\b/)
    expect(errors).toEqual([])
  })

  test('workspace screens fill wide displays and contain overflow on narrow screens', async ({ page }) => {
    const screens = [
      { path: '/dashboard', heading: 'Dashboard' },
      { path: '/test-cases', heading: 'Test scenarios' },
      { path: '/test-suites/create', heading: 'Create Test Suite' },
      { path: '/environments/create', heading: 'Create Environment' },
      { path: `/reports/${seededIds.report}`, heading: /Test Run Report:/ },
      { path: '/projects', heading: 'Projects' },
      { path: '/settings', heading: 'Personal defaults' },
      { path: '/help', heading: 'Help' },
    ]
    await page.setViewportSize({ width: 1440, height: 900 })
    for (const { path, heading } of screens) {
      await page.goto(path)
      await expect(page.getByRole('heading', { name: heading, exact: typeof heading === 'string' })).toBeVisible()
      const space = await page
        .locator('#main-content > div')
        .first()
        .evaluate(element => {
          const shell = element.parentElement!
          const style = getComputedStyle(shell)
          return {
            available: shell.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
            used: element.getBoundingClientRect().width,
          }
        })
      expect(space.used, path).toBeCloseTo(space.available, 0)
      await page.setViewportSize({ width: 390, height: 844 })
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), { message: path })
        .toBe(true)
      if (path === '/projects') {
        const row = page
          .getByRole('table')
          .getByRole('row')
          .filter({
            has: page.getByRole('button', { name: /^Rename / }),
          })
          .first()
        for (const name of [/^Rename /, /^Select /, /^Remove /]) {
          const button = row.getByRole('button', { name })
          await expect(button).toBeVisible()
          const bounds = await button.boundingBox()
          expect(bounds?.x).toBeGreaterThanOrEqual(0)
          expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(390)
        }
      }
      if (path === '/test-cases') {
        const columns = page.getByRole('button', { name: 'Columns', exact: true })
        await columns.click()
        await expect(page.getByRole('menuitemcheckbox', { name: 'title', exact: true })).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(columns).toBeFocused()
      }
      await page.setViewportSize({ width: 1440, height: 900 })
    }
  })

  test('command palette dismisses back to its trigger in desktop and mobile navigation', async ({ page }) => {
    await page.goto('/dashboard')
    const command = page.getByRole('dialog', { name: 'Command Palette' })
    const commandInput = command.getByRole('combobox')
    const desktopSearch = page.getByRole('button', { name: 'Open Command Palette' })

    await page.getByRole('link', { name: 'AppraiseJS home', exact: true }).focus()
    await page.keyboard.press('Tab')
    await expect(desktopSearch).toBeFocused()
    await expect(desktopSearch).toHaveCSS('outline-style', 'solid')
    await expect(desktopSearch).toHaveCSS('outline-width', '2px')
    await desktopSearch.press('ControlOrMeta+k')
    await expect(commandInput).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(command).toBeHidden()
    await expect(desktopSearch).toBeFocused()

    await page.setViewportSize({ width: 390, height: 844 })
    const navigationButton = page.getByRole('button', { name: 'Open navigation menu' })
    const navigation = page.getByRole('dialog', { name: 'Navigation menu' })
    await navigationButton.click()
    const mobileSearch = navigation.getByRole('button', { name: 'Open Command Palette' })
    await mobileSearch.focus()
    await mobileSearch.press('ControlOrMeta+k')
    await expect(command).toHaveCount(1)
    await expect(commandInput).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(command).toBeHidden()
    await expect(navigation).toBeVisible()
    await expect(mobileSearch).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(navigation).toBeHidden()
    await expect(navigationButton).toBeFocused()
  })

  test('mobile command selection reveals the destination and keeps project scope', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 })
    await page.goto('/conversations/new')
    await page.getByRole('button', { name: 'Open navigation menu' }).click()
    await page.getByRole('button', { name: 'Open Command Palette' }).click()
    const command = page.getByRole('dialog', { name: 'Command Palette' })
    await command.getByRole('combobox').fill('dashboard')
    await command.getByRole('combobox').press('Enter')
    await expect(page.getByRole('dialog', { name: 'Navigation menu' })).toBeHidden()
    await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible()
    await expect(page).toHaveURL(/dashboard\?project=/)
  })

  test('removed Quality Plan, Assessment, and compatibility routes return ordinary not-found pages', async ({
    page,
  }) => {
    for (const path of ['/quality-plans', '/assessments', '/quality-journeys/compatibility']) {
      const response = await page.goto(path)
      expect(response?.status()).toBe(404)
    }
  })

  test('test case picker keeps its actions visible when the list scrolls on a short screen', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 480 })
    await page.goto('/test-suites/create')
    const browse = page.getByRole('button', { name: /Select test scenario\(s\) Browse/i })
    await browse.click()

    const picker = page.getByRole('dialog', { name: 'Select Test Scenarios' })
    await expect(picker.getByRole('region', { name: 'Available test scenarios' })).toBeVisible()
    const loginCase = picker.getByRole('checkbox', { name: 'Select E2E seeded login works', exact: true })
    await loginCase.press('Space')
    await expect(loginCase).toBeChecked()
    await expect(picker.getByRole('checkbox', { name: 'Select E2E secondary case', exact: true })).not.toBeChecked()
    await expect(picker.getByRole('button', { name: 'Save' })).toBeInViewport()
    const pageSize = picker.getByRole('combobox', { name: 'Rows per page' })
    await pageSize.scrollIntoViewIfNeeded()
    await expect(pageSize).toBeInViewport()
    await expect(picker.getByRole('button', { name: 'Cancel' })).toBeInViewport()
    await expect(picker.getByRole('button', { name: 'Save' })).toBeInViewport()

    await page.keyboard.press('Escape')
    await expect(picker).toBeHidden()
    await expect(browse).toBeFocused()
  })

  test('modify and detail routes render for seeded records', async ({ page }) => {
    const detailRoutes: RouteExpectation[] = [
      { path: buildModifyPath('/modules', seededIds.module), heading: 'Name' },
      { path: buildModifyPath('/environments', seededIds.environment), heading: 'Modify Environment' },
      { path: buildModifyPath('/tags', seededIds.tag), heading: 'Modify Tag' },
      { path: buildModifyPath('/locator-groups', seededIds.locatorGroup), heading: 'Name' },
      { path: buildModifyPath('/locators', seededIds.locator), heading: 'Update Locator' },
      {
        path: buildModifyPath('/template-test-cases', seededIds.templateTestCase),
        heading: 'Modify Scenario Template',
      },
      { path: buildModifyPath('/test-cases', seededIds.testCase), heading: 'Modify Test Scenario' },
      { path: buildModifyPath('/test-suites', seededIds.testSuite), heading: 'Name' },
      { path: `/test-runs/${seededIds.testRun}`, heading: 'Test Run Details' },
      { path: `/reports/${seededIds.report}`, heading: /Test Run Report:/ },
    ]

    await visitRoutes(page, detailRoutes)
  })

  test('dashboard attention needed links navigate to filtered report pages', async ({ page }) => {
    await page.goto('/dashboard')
    await expectPageHeading(page, 'Dashboard')

    await page.getByRole('button', { name: 'Failed Runs' }).click()
    await expect(page).toHaveURL(/\/test-runs\?filter=recentFailed/)
    await expectPageHeading(page, 'Test Runs')
    await expect(page.getByText('E2E Failed Run', { exact: true }).first()).toBeVisible()

    await page.goto('/dashboard')
    await page.getByRole('button', { name: 'Failing Tests' }).click()
    await expect(page).toHaveURL(/\/reports\/test-cases\?filter=repeatedlyFailing/)
    await expectPageHeading(page, 'Failing Test Scenarios Report')

    await page.goto('/dashboard')
    await page.getByRole('button', { name: 'Flaky Tests' }).click()
    await expect(page).toHaveURL(/\/reports\/test-cases\?filter=flaky/)
    await expectPageHeading(page, 'Flaky Test Scenarios Report')
    await page.getByRole('link', { name: 'Back to dashboard' }).click()
    await expectPageHeading(page, 'Dashboard')

    await page.goto('/dashboard')
    await page.getByRole('button', { name: 'Unexecuted Suites' }).click()
    await expect(page).toHaveURL(/\/reports\/test-suites\?filter=notExecutedRecently/)
    await expectPageHeading(page, 'Test Suites Report')
  })

  test('client navigation remounts route content while preserving navigation', async ({ page }) => {
    await page.goto('/dashboard')
    await expectPageHeading(page, 'Dashboard')
    await expect(page.locator('[data-page-transition]')).toHaveAttribute('data-page-transition-variant', 'fade')

    const initialTransition = await page.locator('[data-page-transition]').evaluate(element => {
      element.setAttribute('data-transition-instance', 'initial')
      return element.getAttribute('data-transition-instance')
    })
    const navigation = page.locator('[data-persistent-navigation]')
    await navigation.evaluate(element => element.setAttribute('data-navigation-instance', 'persistent'))

    expect(initialTransition).toBe('initial')
    await page.getByRole('link', { name: 'Settings', exact: true }).click()

    await expectPageHeading(page, 'Personal defaults')
    await expect(page.locator('[data-page-transition]')).not.toHaveAttribute('data-transition-instance', 'initial')
    await expect(page.locator('[data-page-transition]')).toHaveAttribute('data-page-transition-variant', 'fade')
    await expect(navigation).toHaveAttribute('data-navigation-instance', 'persistent')
  })

  test('creation and modification routes use slide transitions', async ({ page }) => {
    await page.goto('/tags/create')
    await expectPageHeading(page, 'Create Tag')
    await expect(page.locator('[data-page-transition]')).toHaveAttribute('data-page-transition-variant', 'slide')

    await page.goto(buildModifyPath('/tags', seededIds.tag))
    await expectPageHeading(page, 'Modify Tag')
    await expect(page.locator('[data-page-transition]')).toHaveAttribute('data-page-transition-variant', 'slide')

    await page.goto(buildModifyPath('/modules', seededIds.module))
    await expect(page.getByRole('dialog', { name: 'Edit module' })).toBeVisible()
    await expect(page.locator('[data-page-transition]')).toHaveAttribute('data-page-transition-variant', 'fade')
  })

  test('reduced motion navigation completes without an active entrance animation', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto('/')

    await page.getByRole('link', { name: 'Settings', exact: true }).click()
    await expectPageHeading(page, 'Personal defaults')

    const transition = page.locator('[data-page-transition]')
    await expect(transition).toHaveCSS('opacity', '1')
    await expect(transition).toHaveCSS('transform', 'none')
  })
})

test('empty libraries keep their heading and next action together on a narrow screen', async ({ page }) => {
  await resetE2eData()
  await seedEmptyProject()
  await page.setViewportSize({ width: 320, height: 740 })

  await page.goto('/test-cases')
  await expect(page.getByRole('heading', { name: 'Test scenarios', level: 1 })).toBeInViewport()
  await expect(page.getByRole('heading', { name: 'No test scenarios yet' })).toBeInViewport()
  const create = page.getByRole('button', { name: 'New scenario' })
  await expect(create).toBeInViewport()
  await create.click()
  await expect(page.getByRole('menuitem', { name: 'Create manually' })).toBeVisible()
  await page.keyboard.press('Escape')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

  for (const [path, title, action] of [
    ['/test-runs', 'Test Runs', 'Create run'],
    ['/reports', 'Reports', 'Prepare an independent run'],
  ]) {
    await page.goto(path)
    await expect(page.getByRole('heading', { name: title, level: 1, exact: true })).toBeInViewport()
    await expect(page.getByRole('link', { name: action, exact: true })).toBeInViewport()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
})
