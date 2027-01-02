import { expect, test } from '@playwright/test'

import prisma from '../src/config/db-config'
import { disconnectPrisma, resetGuardedAuthoringE2eData, seedCoreData, seededIds } from './helpers/test-data'

const otherProjectId = '00000000-0000-4000-8000-000000000002'

test.describe('Chat-first project setup scope', () => {
  test.beforeEach(async ({ page }) => {
    await resetGuardedAuthoringE2eData(page)
    await seedCoreData(true)
    await prisma.targetProject.upsert({
      where: { id: otherProjectId },
      update: {},
      create: {
        id: otherProjectId,
        kind: 'LOCAL_WORKSPACE',
        canonicalIdentity: `workspace:/e2e/appraisejs/${otherProjectId}`,
        canonicalPath: `/e2e/appraisejs/${otherProjectId}`,
        displayName: 'Other project',
        fingerprint: `e2e-other-project-${otherProjectId}`,
      },
    })
  })
  test.afterAll(disconnectPrisma)

  test('a project A environment round trip survives project B selection in another tab', async ({ page, context }) => {
    const originalProjectId = seededIds.targetProject
    await page.goto(`/environments?project=${originalProjectId}`)
    await expect(page.getByRole('heading', { name: 'Environments' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'New environment' })).toHaveAttribute(
      'href',
      `/environments/create?project=${originalProjectId}`,
    )

    const otherTab = await context.newPage()
    await otherTab.goto('/projects')
    await otherTab.getByRole('button', { name: /^Active project:/ }).click()
    await otherTab.getByRole('option', { name: 'Other project', exact: true }).click()
    await expect
      .poll(async () => {
        const cookie = (await context.cookies()).find(item => item.name === 'appraise-active-project')
        return cookie?.value
      })
      .toBe(otherProjectId)

    await page.getByRole('link', { name: 'New environment' }).click()
    await expect(page).toHaveURL(`/environments/create?project=${originalProjectId}`)
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Staging A')
    await page.getByRole('textbox', { name: 'Base URL', exact: true }).fill('https://staging.example.test')
    await page.getByRole('button', { name: 'Save' }).click()
    await expect(page).toHaveURL(`/environments?project=${originalProjectId}`)

    const created = await prisma.environment.findFirstOrThrow({
      where: { name: 'Staging A', targetProjectId: originalProjectId },
    })
    expect(created.baseUrl).toBe('https://staging.example.test')

    await page.getByRole('button', { name: 'Actions for Staging A' }).click()
    const edit = page.getByRole('menuitem', { name: 'Edit environment' })
    await expect(edit).toHaveAttribute('href', `/environments/modify/${created.id}?project=${originalProjectId}`)
    await edit.click()
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Staging A revised')
    await page.getByRole('button', { name: 'Save' }).click()
    await expect(page).toHaveURL(`/environments?project=${originalProjectId}`)

    const revised = await prisma.environment.findUniqueOrThrow({ where: { id: created.id } })
    expect(revised).toMatchObject({ id: created.id, targetProjectId: originalProjectId, name: 'Staging A revised' })

    await otherTab.goto(`/environments?project=${otherProjectId}`)
    await expect(otherTab.getByRole('heading', { name: 'Staging A revised' })).toHaveCount(0)
    await otherTab.close()
  })

  test('opening a run form preserves the list project after a different project is selected in another tab', async ({
    page,
    context,
  }) => {
    const north = seededIds.targetProject
    await page.goto(`/test-runs?project=${north}`)
    const otherTab = await context.newPage()
    await otherTab.goto('/projects')
    await otherTab.getByRole('button', { name: /^Active project:/ }).click()
    await otherTab.getByRole('option', { name: 'Other project', exact: true }).click()
    await expect
      .poll(async () => {
        return (await context.cookies()).find(item => item.name === 'appraise-active-project')?.value
      })
      .toBe(otherProjectId)

    await page.getByRole('link', { name: 'Create run', exact: true }).press('Enter')
    await expect(page).toHaveURL(`/test-runs/create?project=${north}`)
    await expect(page.getByRole('heading', { name: 'Create run', exact: true })).toBeVisible()
    await page.reload()
    await expect(page).toHaveURL(`/test-runs/create?project=${north}`)
    await otherTab.close()
  })

  test('the selector carries a project across sections and reopens it on launch', async ({ page }) => {
    await page.goto('/conversations/new?project=' + seededIds.targetProject)
    const selector = page.getByRole('button', { name: /^Active project:/ })
    await selector.click()
    await page.getByRole('combobox', { name: 'Search projects' }).fill('Other')
    await page.getByRole('option', { name: 'Other project', exact: true }).click()
    const areas = page.getByRole('navigation', { name: 'App sections' })
    for (const [name, path] of [
      ['Workspace', '/dashboard'],
      ['Actions', '/actions'],
      ['Chats', '/conversations/new'],
    ]) {
      await expect(selector).toHaveAccessibleName('Active project: Other project')
      await areas.getByRole('link', { name, exact: true }).click()
      await expect(page).toHaveURL(path + '?project=' + otherProjectId)
    }
    await page.goto('/')
    await expect(page).toHaveURL('/quality-journeys/new?project=' + otherProjectId)
    await selector.click()
    await page.getByRole('button', { name: 'New project', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Register project', exact: true })
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(selector).toBeFocused()
  })

  test('provider setup stays in protected Settings and returns to the original saved chat', async ({
    page,
    context,
  }) => {
    const originalProjectId = seededIds.targetProject
    await page.goto(`/conversations/new?project=${originalProjectId}`)
    await page.getByRole('textbox', { name: 'Message' }).fill('connect Grok Build')
    await page.getByRole('textbox', { name: 'Message' }).press('Enter')
    await expect(page).toHaveURL(/\/conversations\/[0-9a-f-]+\?project=/)
    const chatUrl = new URL(page.url())
    const chatPath = `${chatUrl.pathname}${chatUrl.search}`
    const setupLink = page.getByRole('list', { name: 'Matching project records' }).getByRole('link', {
      name: 'AI providers Provider settings',
    })
    await expect(setupLink).toHaveAttribute(
      'href',
      `/settings/ai-providers?project=${originalProjectId}&returnTo=${encodeURIComponent(chatPath)}`,
    )

    const otherTab = await context.newPage()
    await otherTab.goto('/projects')
    await otherTab.getByRole('button', { name: /^Active project:/ }).click()
    await otherTab.getByRole('option', { name: 'Other project', exact: true }).click()
    await expect
      .poll(async () => {
        const cookie = (await context.cookies()).find(item => item.name === 'appraise-active-project')
        return cookie?.value
      })
      .toBe(otherProjectId)

    await setupLink.click()
    await expect(page.getByRole('heading', { name: 'AI providers' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Return to chat' })).toHaveAttribute('href', chatPath)
    await expect(page).toHaveURL(/\/settings\/ai-providers\?/)
    await page.getByRole('link', { name: 'Grok Build', exact: true }).click()
    await expect(page.getByRole('region', { name: 'Grok Build', exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Return to chat' })).toHaveAttribute('href', chatPath)
    await page.getByRole('link', { name: 'Return to chat' }).click()
    await expect(page).toHaveURL(chatUrl.toString())
    await expect(page.getByRole('list', { name: 'Messages' }).getByText('connect Grok Build')).toBeVisible()

    await page.goto(`/settings?project=${originalProjectId}&returnTo=${encodeURIComponent('//example.test/escape')}`)
    await expect(page.getByRole('link', { name: 'Return to chat' })).toHaveCount(0)
    await page.goto(
      `/settings?project=${originalProjectId}&returnTo=${encodeURIComponent(`/conversations/${chatUrl.pathname.split('/').at(-1)}?project=${otherProjectId}`)}`,
    )
    await expect(page.getByRole('link', { name: 'Return to chat' })).toHaveCount(0)
    await otherTab.close()
  })
})
