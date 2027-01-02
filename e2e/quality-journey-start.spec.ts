import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { PrismaClient } from '@prisma/client'
import { expect, test, type Locator, type Page } from '@playwright/test'
import prisma from '../src/config/db-config'
import type { JourneyProviderChoices } from '../src/lib/quality-journey/journey-provider-choices'
import { createTargetProjectFixture } from '../src/test/migrated-test-database'
import { hashQualityJourneyExecutionValue as hash, hashQualityJourneyRequirement } from '../src/lib/quality-journey'
import {
  confirmQualityJourneyDraft,
  createQualityJourneyDraft,
} from '../src/services/coordinator/quality-journey-draft-service'
import { createAppManagedJourney } from '../src/services/coordinator/quality-journey-service'

// A text attachment saves a local Journey note without requiring a connected provider.
async function attachCheckoutNote(page: Page) {
  await page.locator('input[type="file"]').setInputFiles({
    name: 'checkout.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('Review the saved checkout criteria.'),
  })
  await expect(page.getByRole('button', { name: 'Remove attachment' })).toBeVisible()
}

async function projectFixture(displayName = 'Disposable brief browser test') {
  const targetProjectId = randomUUID()
  await createTargetProjectFixture(prisma, {
    id: targetProjectId,
    kind: 'LOCAL_WORKSPACE',
    canonicalIdentity: `e2e-brief:${targetProjectId}`,
    canonicalPath: `/tmp/${targetProjectId}`,
    displayName,
    fingerprint: hash(targetProjectId),
  })
  return targetProjectId
}

async function addPublicEnvironment(targetProjectId: string) {
  const env = await prisma.environment.create({
    data: { targetProjectId, name: 'Local', baseUrl: 'http://127.0.0.1:44081' },
  })
  return [env.id]
}

test('the mode switch carries the current unsent text between Chat and Journey @smoke', async ({ page }) => {
  const targetProjectId = await projectFixture()
  const chatPath = `/conversations/new?project=${targetProjectId}`
  const journeyPath = `/quality-journeys/new?project=${targetProjectId}`
  await page.goto(chatPath)
  const modes = page.getByRole('navigation', { name: 'Composer mode' })
  const chat = page.getByRole('textbox', { name: 'Message the assistant' })
  const brief = page.getByRole('textbox', { name: 'What do you want to validate?' })
  const original = '  Check the café checkout.\nKeep the cart contents.  '
  await chat.fill(original)
  await modes.getByRole('link', { name: 'Journey' }).click()
  await expect(page).toHaveURL(journeyPath)
  await expect(brief).toHaveValue(original)
  const edited = original + 'Review the receipt.'
  await brief.fill(edited)
  await modes.getByRole('link', { name: 'Chat' }).press('Enter')
  await expect(page).toHaveURL(chatPath)
  await expect(chat).toHaveValue(edited)
  await chat.clear()
  await modes.getByRole('link', { name: 'Journey' }).click()
  await expect(brief).toHaveValue('')
  expect(await prisma.qualityJourneyDraft.count({ where: { targetProjectId } })).toBe(0)
  expect(await prisma.projectConversation.count({ where: { targetProjectId } })).toBe(0)
})

test('the mode switch carries provider, model, effort and autonomy even without text @smoke', async ({ page }) => {
  const project = await projectFixture()
  const choices: JourneyProviderChoices = {
    readiness: {},
    availableModels: { CLAUDE_CODE: [{ value: 'opus', label: 'Claude Opus' }] },
    refreshing: false,
  }
  await page.route('**/api/quality-journeys/provider-choices?*', route => route.fulfill({ json: choices }))
  await page.goto(`/quality-journeys/new?project=${project}&assistant=CLAUDE_CODE`)
  const modes = page.getByRole('navigation', { name: 'Composer mode' })
  const settings = page.getByRole('button', { name: /Model and effort settings/ })
  const autonomy = page.getByRole('button', { name: /^Autonomy:/ })
  const effort = page.getByRole('combobox', { name: 'Effort' })
  const provider = page.getByRole('combobox', { name: 'Provider' })
  await settings.click()
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await page.getByRole('combobox', { name: 'Model', exact: true }).click()
  await page.getByRole('option', { name: 'Claude Opus', exact: true }).click()
  await effort.click()
  await page.getByRole('option', { name: 'High', exact: true }).click()
  await page.keyboard.press('Escape')
  await autonomy.click()
  await expect(page.getByRole('radio', { name: 'Ask at each step' })).toBeChecked()
  await expect(page.getByText('Allow orders, payments and deletions without asking.')).toBeVisible()
  const details = page.getByText(/Some data changes cannot be undone/)
  await expect(details).toBeHidden()
  await page.getByText('Learn more', { exact: true }).click()
  await expect(details).toBeVisible()
  await page.getByRole('radio', { name: 'Ask before changes' }).click()
  await page.keyboard.press('Escape')
  await modes.getByRole('link', { name: 'Chat' }).click()
  await expect(page.getByRole('textbox', { name: 'Message the assistant' })).toHaveValue('')
  await expect(autonomy).toHaveAccessibleName('Autonomy: Ask before changes')
  await expect(settings).toHaveAccessibleName(/opus, High/i)
  await settings.click()
  await expect(provider).toHaveText('Claude Code')
  await effort.click()
  await page.getByRole('option', { name: 'Low', exact: true }).click()
  await page.keyboard.press('Escape')
  await autonomy.click()
  await expect(page.getByRole('radio', { name: 'Ask before changes' })).toBeChecked()
  await page.getByRole('radio', { name: 'Ask at each step' }).click()
  await page.keyboard.press('Escape')
  await modes.getByRole('link', { name: 'Journey' }).click()
  await expect(page.getByRole('textbox', { name: 'What do you want to validate?' })).toHaveValue('')
  await expect(autonomy).toHaveAccessibleName('Autonomy: Ask at each step')
  await expect(settings).toHaveAccessibleName(/opus.*Low/i)
  await settings.click()
  await expect(provider).toHaveText('Claude Code')
  await expect(effort).toHaveText('Low')
})

test('Journey-only Codex survives a visit to Chat without enabling it for replies', async ({ page }) => {
  const project = await projectFixture()
  await page.goto(`/quality-journeys/new?project=${project}&assistant=CODEX`)
  const modes = page.getByRole('navigation', { name: 'Composer mode' })
  await page.getByRole('button', { name: /Model and effort settings/ }).click()
  await page.getByRole('combobox', { name: 'Effort' }).click()
  await page.getByRole('option', { name: 'Medium', exact: true }).click()
  await page.keyboard.press('Escape')
  await modes.getByRole('link', { name: 'Chat' }).click()
  await expect(page.getByText(/The Journey model is unavailable in Chat/)).toBeVisible()
  await modes.getByRole('link', { name: 'Journey' }).click()
  await expect(page.getByText(/Codex is available for Journeys/)).toBeVisible()
  await page.getByRole('button', { name: /Model and effort settings/ }).click()
  await expect(page.getByRole('combobox', { name: 'Provider' })).toHaveText('Codex')
  await expect(page.getByRole('combobox', { name: 'Effort' })).toHaveText('Medium')
})

test('Journey keeps unsent edits separate when switching projects @smoke', async ({ page }) => {
  const source = await projectFixture('Source brief project')
  const destination = await projectFixture('Destination brief project')
  await page.goto(`/quality-journeys/new?project=${source}`)
  const brief = page.getByRole('textbox', { name: 'What do you want to validate?' })
  await brief.fill('Initial checkout brief.')
  await brief.fill('Verify the final checkout title.')
  await expect(page.getByText('Unsaved changes', { exact: true })).toHaveCount(0)
  expect(await prisma.qualityJourneyDraft.count({ where: { targetProjectId: source } })).toBe(0)

  await page.getByRole('button', { name: 'Active project: Source brief project', exact: true }).click()
  await page.getByRole('option', { name: 'Destination brief project', exact: true }).click()
  await expect(page).toHaveURL(`/quality-journeys/new?project=${destination}`)
  await expect(brief).toHaveValue('')
  expect(await prisma.qualityJourneyDraft.count({ where: { targetProjectId: source } })).toBe(0)
  expect(await prisma.qualityJourneyDraft.count({ where: { targetProjectId: destination } })).toBe(0)
  await page.getByRole('button', { name: 'Active project: Destination brief project' }).click()
  await page.getByRole('option', { name: 'Source brief project', exact: true }).click()
  await expect(brief).toHaveValue('Verify the final checkout title.')
})

test('Journey drops an unsent brief on reload @smoke', async ({ page }) => {
  const targetProjectId = await projectFixture()
  await page.goto(`/quality-journeys/new?project=${targetProjectId}`)
  const brief = page.getByRole('textbox', { name: 'What do you want to validate?' })
  await brief.click()
  await brief.fill('Persist this brief through a browser reload.')
  await expect(page.getByText('Unsaved changes', { exact: true })).toHaveCount(0)
  expect(await prisma.qualityJourneyDraft.count({ where: { targetProjectId } })).toBe(0)

  await page.reload()
  await expect(brief).toHaveValue('')
  expect(await prisma.qualityJourneyDraft.count({ where: { targetProjectId } })).toBe(0)
})

test('an open Journey brief keeps its edits when a provider disconnects and reconnects @smoke', async ({ page }) => {
  const targetProjectId = await projectFixture()
  await addPublicEnvironment(targetProjectId)
  const path = `/quality-journeys/new?project=${targetProjectId}&assistant=CURSOR`
  const modelOption = { value: 'cursor-e2e-model', label: 'Grok Build Fixture Model' }
  const readyCursor = {
    provider: 'CURSOR',
    ready: true,
    state: 'ready',
    reason: null,
    actionLabel: null,
    settingsHref: '',
  } as const
  let choices: JourneyProviderChoices = {
    readiness: { CURSOR: readyCursor },
    availableModels: { CURSOR: [modelOption] },
    refreshing: false,
  }
  await page.route('**/api/quality-journeys/provider-choices?*', route => route.fulfill({ json: choices }))
  await page.goto(path)

  const brief = page.getByRole('textbox', { name: 'What do you want to validate?' })
  await brief.fill('Check guest checkout.')
  await page.getByRole('button', { name: 'Provider and model settings' }).click()
  const model = page.getByRole('combobox', { name: 'Model', exact: true })
  await model.click()
  await page.getByRole('option', { name: modelOption.label, exact: true }).click()
  await page.keyboard.press('Escape')
  const documentStart = await page.evaluate(() => performance.timeOrigin)

  choices = {
    readiness: {
      CURSOR: {
        ...readyCursor,
        ready: false,
        state: 'sign_in',
        reason: 'Grok Build needs your sign-in.',
        actionLabel: 'Sign in to Grok Build',
        settingsHref: '/settings/agent-setup?provider=CURSOR',
      },
    },
    availableModels: {},
    refreshing: false,
  }
  const start = page.getByRole('button', { name: 'Start journey', exact: true })
  await expect(page.getByRole('link', { name: 'Sign in to Grok Build' })).toBeVisible()
  await expect(start).toBeDisabled()
  await brief.click()
  await brief.fill('Check guest checkout and its page title.')

  choices = {
    readiness: { CURSOR: readyCursor },
    availableModels: {
      CURSOR: [modelOption, { value: 'cursor-e2e-new-model', label: 'New Grok Build Fixture Model' }],
    },
    refreshing: false,
  }
  await expect(start).toBeEnabled()
  await expect(brief).toHaveValue('Check guest checkout and its page title.')
  await expect(page.getByRole('link', { name: 'Sign in to Grok Build' })).toHaveCount(0)
  const settings = page.getByRole('button', { name: 'Provider and model settings' })
  await expect(settings).toContainText(modelOption.label)
  await settings.click()
  await expect(page.getByRole('combobox', { name: 'Provider', exact: true })).toContainText('Grok Build')
  await model.click()
  await expect(page.getByRole('option', { name: 'New Grok Build Fixture Model', exact: true })).toBeVisible()
  await expect(page).toHaveURL(path)
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(documentStart)
  expect(await prisma.qualityJourneyDraft.count({ where: { targetProjectId } })).toBe(0)
})

async function expectWorkspaceAlignment(panel: Locator, width: 'compact' | 'full') {
  await expect(panel).toBeVisible()
  await expect
    .poll(() =>
      panel.evaluate(element => {
        const column = element.closest('[data-conversation-column]')
        const workspace = column ?? element.closest('#main-content')
        if (!workspace) throw new Error('The Journey is outside the app content area.')
        const style = getComputedStyle(workspace)
        const bounds = workspace.getBoundingClientRect()
        const panelBounds = element.getBoundingClientRect()
        const leadingSpace = panelBounds.left - (bounds.left + parseFloat(style.paddingLeft))
        const trailingSpace = bounds.right - parseFloat(style.paddingRight) - panelBounds.right
        return {
          centered: Math.abs(leadingSpace - trailingSpace) < 2,
          compact: Math.min(leadingSpace, trailingSpace) > (column ? 15 : 32) && (!column || panelBounds.width <= 800),
          full: Math.max(Math.abs(leadingSpace), Math.abs(trailingSpace)) < 2,
        }
      }),
    )
    .toMatchObject({ centered: true, [width]: true })
}

async function confirmFixtureDraft(draft: {
  id: string
  targetProjectId: string
  version: number
  draftHash: string
  requirementJson: string
}) {
  return confirmQualityJourneyDraft(
    {
      draftId: draft.id,
      targetProjectId: draft.targetProjectId,
      expectedVersion: draft.version,
      expectedDraftHash: draft.draftHash,
      requirementHash: hashQualityJourneyRequirement(JSON.parse(draft.requirementJson)),
      hostingMode: 'APP_SERVER_LOCAL_V1',
    },
    prisma,
  )
}

test('Journey returns without saving from guided setup by keyboard at a narrow viewport @smoke', async ({
  page,
  context,
  baseURL,
}) => {
  const targetProjectId = await projectFixture()
  await context.addCookies([{ name: 'appraise-active-project', value: targetProjectId, url: baseURL! }])
  const errors: string[] = []
  const failures: string[] = []
  function observePage(openPage: Page) {
    openPage.on('pageerror', error => errors.push(error.message))
    openPage.on('requestfailed', request => {
      if (request.failure()?.errorText !== 'net::ERR_ABORTED') failures.push(request.url())
    })
  }

  observePage(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/quality-journeys/new?project=${targetProjectId}&assistant=CODEX`)
  await expect(page.getByRole('textbox')).toHaveCount(1)
  const brief = page.getByRole('textbox', { name: 'What do you want to validate?' })
  const composer = page.locator('form').filter({ has: brief })
  await expectWorkspaceAlignment(composer, 'compact')
  await expect(composer).toBeInViewport({ ratio: 1 })
  await page.setViewportSize({ width: 320, height: 900 })
  await brief.fill('Check guest checkout.')
  await expect(page.getByText('Unsaved changes', { exact: true })).toHaveCount(0)
  await expect(composer).toBeInViewport({ ratio: 1 })
  expect(await prisma.qualityJourneyDraft.count({ where: { targetProjectId } })).toBe(0)
  expect(await prisma.qualityJourney.count({ where: { targetProjectId } })).toBe(0)
  const setup = page.getByRole('link', { name: /^(Set up Codex|Sign in to Codex)$/ })
  await expect(setup).toBeVisible()
  await brief.focus()
  await page.keyboard.press('Tab')
  await expect(setup).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Attach a text file' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: /^Autonomy:/ })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: /Journey template:/ })).toHaveCount(0)
  const settingsPicker = page.getByRole('button', { name: 'Model and effort settings' })
  await expect(settingsPicker).toBeFocused()
  await page.keyboard.press('Enter')
  for (const name of ['Provider', 'Model', 'Effort'])
    await expect(page.getByRole('combobox', { name, exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(settingsPicker).toBeFocused()
  await expect(page.getByRole('button', { name: 'Start journey', exact: true })).toBeDisabled()
  await setup.focus()
  await expect(setup).toBeFocused()
  const opened = context.waitForEvent('page')
  await page.keyboard.press('Enter')
  const setupPage = await opened
  await expect(setupPage.getByRole('heading', { name: 'Set up Codex' })).toBeVisible()
  await expect(brief).toHaveValue('Check guest checkout.')
  const activeDraft = { targetProjectId, status: 'ACTIVE' as const }
  expect(await prisma.qualityJourneyDraft.count({ where: activeDraft })).toBe(0)
  const draftPath = `/quality-journeys/new?project=${targetProjectId}`
  const returnLink = setupPage.getByRole('link', { name: 'Return to your brief' })
  await expect(returnLink).toHaveAttribute('href', draftPath)
  await returnLink.focus()
  await setupPage.keyboard.press('Enter')
  await expect(setupPage.getByRole('textbox', { name: 'What do you want to validate?' })).toHaveValue('')
  await setupPage.close()
  await expect(brief).toHaveValue('Check guest checkout.')
  expect(await prisma.qualityJourney.count({ where: { targetProjectId } })).toBe(0)
  // The canonical fixture keeps the existing Journey surface checks independent of native sign-in.
  await createQualityJourneyDraft({
    targetProjectId,
    idempotencyKey: randomUUID(),
    requirement: { objective: 'Check guest checkout.', environmentIds: await addPublicEnvironment(targetProjectId) },
    managedWorkerProvider: 'CODEX',
  })
  const saved = await prisma.qualityJourneyDraft.findFirstOrThrow({ where: activeDraft })
  const { journeyId } = await confirmFixtureDraft(saved)
  await page.goto(`/quality-journeys/${journeyId}?project=${targetProjectId}`)
  const journey = await prisma.qualityJourney.findFirstOrThrow({ where: { targetProjectId } })
  expect(journey).toMatchObject({ hostingMode: 'APP_SERVER_LOCAL_V1', stage: 'ANALYSIS' })
  await expect(page.getByRole('heading', { name: 'Guest checkout tests', level: 1 })).toBeVisible()
  await expect(page.getByRole('list', { name: 'Agent stages' }).locator('[aria-current="step"]')).toHaveText(
    'Requirements',
  )
  const currentFocus = page.getByRole('region', { name: 'Current journey focus' })
  await expect(currentFocus.locator('a[href^="/settings/agent-setup?"]')).toBeVisible()
  await expect(page.locator('#execution')).toHaveCount(0)
  await expect(page.locator('main header').first().getByRole('button', { name: 'Original brief' })).toHaveCount(0)
  const artifactsToggle = page.getByRole('button', { name: 'Journey artifacts' })
  await artifactsToggle.click()
  const artifactsSheet = page.getByRole('dialog', { name: 'Journey artifacts' })
  const savedBrief = artifactsSheet.getByRole('region', { name: 'Brief' }).getByRole('link', { name: 'Original brief' })
  await savedBrief.click()
  const briefViewer = page.getByRole('dialog', { name: 'Original brief' })
  const briefFrame = briefViewer.frameLocator('iframe[title="Original brief details"]')
  await expect(briefFrame.getByText('Check guest checkout.', { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(briefViewer).toBeHidden()
  await expect(savedBrief).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(artifactsSheet).toBeHidden()
  await expect(artifactsToggle).toBeFocused()
  // A fresh document checks persistence without canceling the first page's speculative requests during unload.
  const reopened = await context.newPage()
  observePage(reopened)
  await reopened.setViewportSize({ width: 320, height: 900 })
  await reopened.goto(page.url())
  await expect(reopened.getByRole('heading', { name: 'Guest checkout tests', level: 1 })).toBeVisible()
  expect(await prisma.qualityJourney.count({ where: { targetProjectId } })).toBe(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  expect(errors).toEqual([])
  expect(failures).toEqual([])

  const chat = reopened.getByRole('textbox', { name: 'Message the assistant' })
  await expect(reopened.getByRole('button', { name: 'Attach file' })).toBeVisible()
  await reopened.locator('input[type="file"]').setInputFiles({
    name: 'checkout-notes.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('Guest checkout fixture notes.'),
  })
  await expect(reopened.getByRole('button', { name: 'Remove attachment' })).toBeVisible()
  await chat.fill('Keep the guest checkout Journey in this chat.')
  await chat.press('Enter')
  await expect(reopened).toHaveURL(new RegExp(`/quality-journeys/${journey.id}\\?project=`))
  await expect(
    reopened
      .getByRole('list', { name: 'Journey discussion' })
      .getByText('Keep the guest checkout Journey in this chat.'),
  ).toBeVisible()
  await reopened.reload()
  const transcript = reopened.getByRole('region', { name: 'Journey conversation' })
  await transcript.getByText('checkout-notes.md', { exact: true }).click()
  await expect(transcript.getByText('Guest checkout fixture notes.')).toBeVisible()
  await expect(transcript.getByText('Check guest checkout.', { exact: true })).toHaveCount(1)
  expect(await prisma.projectConversation.count({ where: { targetProjectId } })).toBe(1)
  const journeyPath = `/quality-journeys/${journey.id}?project=${targetProjectId}`
  await reopened.setViewportSize({ width: 1440, height: 900 })
  const navigation = reopened.getByRole('navigation', { name: 'Recent chats and Journeys' })
  await expect(navigation.getByRole('link').and(reopened.locator(`a[href="${journeyPath}"]`))).toHaveCount(1)
  await reopened.getByRole('link', { name: 'New chat', exact: true }).click()
  await expect(reopened).toHaveURL(`/conversations/new?project=${targetProjectId}`)
  const savedChat = navigation.getByRole('link').and(reopened.locator(`a[href="${journeyPath}"]`))
  await expect(savedChat).toHaveAttribute('href', journeyPath)
  await savedChat.click()
  await expect(transcript.getByText('Keep the guest checkout Journey in this chat.')).toBeVisible()
  const otherProjectId = await projectFixture()
  expect((await reopened.request.get(`/quality-journeys/${journey.id}?project=${otherProjectId}`)).status()).toBe(404)
  const unchanged = await prisma.qualityJourney.findUniqueOrThrow({ where: { id: journey.id } })
  expect(unchanged.stateHash).toBe(journey.stateHash)
})

test('Claude stays selected after reopening the brief and cannot fall back to Codex', async ({
  page,
  context,
  baseURL,
}) => {
  test.skip(process.env.APPRAISE_LOCAL_CLAUDE_JOURNEY_ENABLED === 'true', 'This fixture uses unavailable Claude Code.')
  const targetProjectId = await projectFixture()
  await context.addCookies([{ name: 'appraise-active-project', value: targetProjectId, url: baseURL! }])
  await page.goto(`/quality-journeys/new?project=${targetProjectId}`)
  await page.getByRole('textbox', { name: 'What do you want to validate?' }).fill('Verify the disposable checkout.')
  await page.getByRole('button', { name: 'Model and effort settings' }).click()
  await page.getByRole('combobox', { name: 'Provider', exact: true }).click()
  await expect(page.getByRole('option', { name: 'Claude Code' })).toBeDisabled()
  await page.keyboard.press('Escape')
  expect(await prisma.qualityJourneyDraft.count({ where: { targetProjectId } })).toBe(0)
  await createQualityJourneyDraft({
    targetProjectId,
    idempotencyKey: randomUUID(),
    requirement: {
      objective: 'Verify the disposable checkout.',
      environmentIds: await addPublicEnvironment(targetProjectId),
    },
    managedWorkerProvider: 'CLAUDE_CODE',
  })
  const draft = await prisma.qualityJourneyDraft.findFirstOrThrow({ where: { targetProjectId, status: 'ACTIVE' } })
  await page.goto(`/quality-journeys/drafts/${draft.id}?project=${targetProjectId}`)
  await page.getByRole('button', { name: 'Model and effort settings' }).click()
  await expect(page.getByRole('combobox', { name: 'Provider', exact: true })).toContainText('Claude Code')
  await expect(page.getByRole('button', { name: 'Start journey', exact: true })).toBeDisabled()
  const { journeyId } = await confirmFixtureDraft(draft)
  await page.goto(`/quality-journeys/${journeyId}?project=${targetProjectId}`)
  const journey = await prisma.qualityJourney.findFirstOrThrow({ where: { targetProjectId } })
  expect(journey).toMatchObject({ managedWorkerProvider: 'CLAUDE_CODE', stage: 'ANALYSIS' })
  await page.reload()
  await expect(
    page
      .getByRole('list', { name: 'Conversation messages' })
      .getByText('Verify the disposable checkout.', { exact: true }),
  ).toBeVisible()
  const focus = page.getByRole('region', { name: 'Current journey focus' })
  const journeyPath = `/quality-journeys/${journey.id}?project=${targetProjectId}`
  const settings = focus.locator('a[href^="/settings/agent-setup?"]')
  const params = new URLSearchParams({
    provider: 'CLAUDE_CODE',
    project: targetProjectId,
    returnTo: journeyPath + '#current-work',
  })
  await expect(settings).toHaveAttribute('href', `/settings/agent-setup?${params.toString()}`)
  const otherProjectId = await projectFixture()
  await context.addCookies([{ name: 'appraise-active-project', value: otherProjectId, url: baseURL! }])
  await settings.click()
  await expect(page.getByText('Set up Claude Code', { exact: true })).toBeVisible()
  const goBack = page.getByRole('link', { name: 'Return to Journey', exact: true }).first()
  await expect(goBack).toHaveAttribute('href', journeyPath + '#current-work')
  await goBack.click()
  await expect(
    page
      .getByRole('list', { name: 'Conversation messages' })
      .getByText('Verify the disposable checkout.', { exact: true }),
  ).toBeVisible()
  expect(await prisma.qualityJourneyWorkAttempt.count({ where: { workItem: { journeyId: journey.id } } })).toBe(0)
})

test('Journey stage map remains readable for incomplete lifecycle snapshots @smoke', async ({
  page,
  context,
  baseURL,
}) => {
  const targetProjectId = await projectFixture()
  const { journey } = await createAppManagedJourney({
    targetProjectId,
    idempotencyKey: randomUUID(),
    requirement: {
      objective: 'Partial lifecycle display',
      environmentIds: await addPublicEnvironment(targetProjectId),
    },
  })
  await context.addCookies([{ name: 'appraise-active-project', value: targetProjectId, url: baseURL! }])
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  // These partial records exercise display at each stage without running the lifecycle transitions.
  for (const [stage, label, summary] of [
    ['INTAKE', 'Brief', null],
    ['ANALYSIS', 'Requirements', 'Requirements'],
    ['ANALYSIS_REVIEW', 'Requirements', 'Requirements'],
    ['DISCOVERY', 'Scenario design', 'Scenario design'],
    ['SCENARIO_DESIGN', 'Scenario design', 'Scenario design'],
    ['SCENARIO_REVIEW', 'Scenario review', 'Scenario review'],
    ['AUTOMATION', 'Test preparation', 'Test preparation'],
    ['EXECUTION', 'Test run', 'Run tests'],
    ['TRIAGE', 'Results', 'Results'],
    ['REPORT_REVIEW', 'Results', 'Results'],
    ['CLOSED', 'Results · Complete', 'Results'],
  ] as const) {
    await prisma.qualityJourney.update({
      where: { id: journey.journeyId },
      data: { stage, status: stage === 'CLOSED' ? 'CLOSED' : 'ACTIVE' },
    })
    await page.goto(`/quality-journeys/${journey.journeyId}?project=${targetProjectId}`)
    if (stage === 'CLOSED') {
      await expect(page.getByRole('heading', { name: 'Journey Report' })).toBeVisible()
      await page.getByRole('link', { name: 'View Journey timeline' }).click()
      await expect(page).toHaveURL(/view=timeline/)
    }
    // The timeline shows stages with activity. The brief is displayed separately above it.
    const header = page.getByRole('main').locator('header').first()
    await expect(header.getByRole('paragraph').first()).toHaveText(new RegExp(`^${label}(?: · .+)?$`))
    const stages = page.getByRole('list', { name: 'Agent stages' })
    const current = stages.locator('summary[aria-current="step"]')
    if (summary) {
      await expect(current).toHaveText(summary)
      await expect(stages.locator(':scope > li > details[open] > summary')).toHaveText([summary])
      if (stage === 'CLOSED') {
        await expect(stages.locator(':scope > li > details > summary')).toHaveText(['Scenario design', 'Results'])
        await expect(stages.locator(':scope > li:not([data-state="complete"])')).toHaveCount(0)
      }
    } else {
      await expect(stages.locator('li')).toHaveCount(0)
      await expect(page.getByRole('listitem', { name: 'Your original brief' })).toContainText(
        'Partial lifecycle display',
      )
    }
    await expect(page.getByRole('region', { name: 'Current journey focus' })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  }
  expect(errors).toEqual([])
})

// Canonical fixture authoring never invokes a native sender.
type FixtureQuestion = {
  questionId: string
  prompt: string
  rationale: string
  required: boolean
  suggestedAnswers?: string[]
}
function runAnalysisFixtureCommand<T>(input: unknown): T {
  // The tsx child loads canonical JSON-backed operation contracts that Playwright's TS loader cannot load.
  const output = execFileSync(
    process.execPath,
    ['--import', 'tsx', 'e2e/helpers/quality-journey-analysis-fixture.ts', JSON.stringify(input)],
    { cwd: process.cwd(), env: process.env, encoding: 'utf8' },
  )
  const line = output.split('\n').find(value => value.startsWith('APPRAISE_E2E_FIXTURE='))
  if (!line) throw new Error('Canonical Analysis fixture did not return its durable identity.')
  return JSON.parse(line.slice('APPRAISE_E2E_FIXTURE='.length)) as T
}

function runAnalysisFixture(input: {
  targetProjectId: string
  questions: FixtureQuestion[]
  orderNumberPilot?: { journeyId: string; predecessorRevisionId: string } | true
  successor?: { journeyId: string; predecessorRevisionId: string }
}) {
  return runAnalysisFixtureCommand<{
    targetProjectId: string
    journey: { journeyId: string }
    revisionId: string
  }>(input)
}

async function analysisFixture(questions: FixtureQuestion[] = []) {
  return runAnalysisFixture({ targetProjectId: await projectFixture(), questions })
}

test('a saved checkout chat renders the published checks once and restores them on reload', async ({
  page,
  context,
  baseURL,
}) => {
  const { targetProjectId, journey, revisionId } = await analysisFixture()
  await context.addCookies([{ name: 'appraise-active-project', value: targetProjectId, url: baseURL! }])
  const where = { id: journey.journeyId }
  const before = await prisma.qualityJourney.findUniqueOrThrow({ where })
  const revision = await prisma.qualityJourneyAnalysisRevision.findUniqueOrThrow({ where: { id: revisionId } })
  expect(JSON.parse(before.activeRevisionIdsJson).analysis).toBe(revision.artifactRevisionId)
  expect(before.analysisReviewHash).toMatch(/^sha256:[0-9a-f]{64}$/)

  const errors: string[] = []
  const externalRequests: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => {
    const url = new URL(request.url())
    if (/^https?:$/.test(url.protocol) && url.origin !== new URL(baseURL!).origin) externalRequests.push(url.origin)
  })
  await page.goto(`/quality-journeys/${journey.journeyId}?project=${targetProjectId}`)
  const composer = page.getByRole('textbox', { name: 'Message the assistant' })
  await attachCheckoutNote(page)
  await composer.fill('Keep these checkout checks in this chat.')
  await composer.press('Enter')
  await expect(
    page.getByRole('list', { name: 'Journey discussion' }).getByText('Keep these checkout checks in this chat.'),
  ).toBeVisible()
  const savedPath = new URL(page.url())
  const saved = await prisma.projectConversation.findFirstOrThrow({
    where: { targetProjectId },
    orderBy: { createdAt: 'desc' },
    include: { messages: true },
  })
  const savedId = saved.id
  expect(saved.targetProjectId).toBe(targetProjectId)
  expect(JSON.parse(saved.messages[0].contextJson!)).toMatchObject({ kind: 'QUALITY_JOURNEY', id: journey.journeyId })

  const checks = page.getByRole('region', { name: 'Acceptance criteria review' })
  await expect(checks).toHaveCount(1)
  await expect(checks.getByText('An order ID is shown', { exact: true })).toHaveCount(1)
  await expect(page.getByRole('article', { name: 'Proposed checks' })).toHaveCount(0)

  await page.reload()
  await expect(page).toHaveURL(savedPath.href)
  await expect(checks).toHaveCount(1)
  await expect(checks.getByText('An order ID is shown', { exact: true })).toHaveCount(1)
  await expect(
    page.getByRole('list', { name: 'Journey discussion' }).getByText('Keep these checkout checks in this chat.'),
  ).toBeVisible()
  expect(await prisma.qualityJourney.findUniqueOrThrow({ where })).toMatchObject({
    stateHash: before.stateHash,
    version: before.version,
  })
  expect(await prisma.projectConversationMessage.count({ where: { conversationId: savedId } })).toBe(
    saved.messages.length,
  )
  expect(errors).toEqual([])
  expect(externalRequests).toEqual([])
})

test('checkout chat recovers the changed criterion after a missed update and fences the old review', async ({
  page,
  context,
  baseURL,
}) => {
  const targetProjectId = await projectFixture()
  const { journey, revisionId } = runAnalysisFixture({ targetProjectId, questions: [], orderNumberPilot: true })
  await context.addCookies([{ name: 'appraise-active-project', value: targetProjectId, url: baseURL! }])
  const journeyPath = `/quality-journeys/${journey.journeyId}?project=${targetProjectId}`
  const request = 'Also check that I get an order number.'
  const requestEvents = { journeyId: journey.journeyId, eventType: 'COMMAND_REQUEST_ANALYSIS_REVISION' }
  await page.goto(journeyPath)
  const composer = page.getByRole('textbox', { name: 'Message the assistant' })
  await attachCheckoutNote(page)
  await composer.fill('Keep the checkout review in this chat.')
  await composer.press('Enter')
  await expect(
    page.getByRole('list', { name: 'Journey discussion' }).getByText('Keep the checkout review in this chat.'),
  ).toBeVisible()
  const conversationId = (
    await prisma.projectConversation.findFirstOrThrow({ where: { targetProjectId }, orderBy: { createdAt: 'desc' } })
  ).id
  // The saved chat retains its provider controls and compact criteria-change card.
  await page.goto(
    `/conversations/${conversationId}?project=${targetProjectId}&kind=quality-journey&record=${journey.journeyId}`,
  )
  const initial = page.getByRole('article', { name: 'Proposed checks' })
  await expect(initial).toContainText('The confirmation page is shown')
  await expect(initial).toContainText('Only the selected item is purchased')
  await composer.fill(request)
  await composer.press('Enter')
  const transcript = page.getByRole('list', { name: 'Messages' })
  await expect(transcript.getByText('Revision requested.', { exact: false })).toBeVisible()
  await expect(initial).toHaveCount(0)
  const feedback = await prisma.qualityJourneyArtifact.findFirstOrThrow({
    where: { journeyId: journey.journeyId, kind: 'ANALYSIS_REVISION_FEEDBACK' },
  })
  expect(JSON.parse(feedback.artifactJson)).toMatchObject({ reviewedRevisionId: revisionId, feedback: request })
  expect(await prisma.qualityJourneyEvent.count({ where: requestEvents })).toBe(1)

  // Disconnect a settled chat, after the server action's navigation has completed.
  await page.reload()
  await expect(transcript.getByText('Revision requested.', { exact: false })).toBeVisible()
  await expect(composer).toBeEditable()
  await context.setOffline(true)
  const successor = runAnalysisFixture({
    targetProjectId,
    questions: [],
    orderNumberPilot: { journeyId: journey.journeyId, predecessorRevisionId: revisionId },
  })
  const changes = page.getByRole('article', { name: 'Review changes' })
  await expect(changes).toHaveCount(0)
  await context.setOffline(false)
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(changes).toHaveCount(1)
  await expect(changes).toContainText('Test approach revision 2.')
  await expect(changes).toContainText('The order confirmation includes an order number.')
  await expect(changes).toContainText('An order ID is shown')
  await expect(changes).not.toContainText(/selected item/)
  await page.reload()
  await expect(changes).toContainText('Test approach revision 2.')
  await expect(transcript.getByText(request, { exact: true })).toHaveCount(1)

  await composer.fill('Find test cases for checkout')
  await composer.press('Enter')
  await expect(transcript.getByText('Find test cases for checkout', { exact: true })).toBeVisible()
  const lookup = await prisma.projectConversationMessage.findFirstOrThrow({
    where: { conversationId, role: 'USER', content: 'Find test cases for checkout' },
  })
  await page.getByText('Lookup settings', { exact: true }).click()
  const providers = page.getByRole('region', { name: 'Lookup provider' })
  await providers.getByRole('button', { name: 'Use ChatGPT for lookups' }).click()
  await expect(providers.getByText('Lookup provider · ChatGPT')).toBeVisible()
  const original = await prisma.projectConversationRead.create({
    data: {
      conversationId,
      messageId: lookup.id,
      provider: 'CHATGPT',
      state: 'RUNNING',
      blockedConversationId: conversationId,
      expiresAt: new Date(0),
    },
  })
  await page.reload()
  await expect(changes).toHaveCount(1)
  await page.getByText('Lookup settings', { exact: true }).click()
  await expect(providers.getByRole('button', { name: 'Use local lookups' })).toBeDisabled()
  await providers.getByRole('button', { name: 'Acknowledge unresolved lookup' }).click()
  await providers.getByRole('button', { name: 'Use local lookups' }).click()
  await expect(providers.getByText('Lookup provider · Local')).toBeVisible()
  await expect(transcript.getByText('ChatGPT lookup outcome unknown · Acknowledged')).toBeVisible()
  await expect(changes).toContainText('Test approach revision 2.')
  expect(await prisma.projectConversationRead.findUniqueOrThrow({ where: { id: original.id } })).toMatchObject({
    state: 'UNKNOWN',
    blockedConversationId: null,
  })
  expect(await prisma.projectConversationRead.count({ where: { conversationId } })).toBe(1)

  const manual = await context.newPage()
  await manual.goto(journeyPath)
  await manual.getByText('Review criteria (2)', { exact: true }).click()
  await manual.getByRole('button', { name: 'Request change: The order confirmation includes an order number.' }).click()
  await manual.getByRole('textbox', { name: 'Your requested change' }).fill('Show where the order number is visible.')
  await manual.getByRole('button', { name: 'Send change', exact: true }).click()
  await expect.poll(() => prisma.qualityJourneyEvent.count({ where: requestEvents })).toBe(2)
  await manual.close()
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(changes).toHaveCount(0)
  await expect(transcript.getByText(request, { exact: true })).toHaveCount(1)
  expect(
    await prisma.qualityJourneyAnalysisRevision.count({
      where: { journeyId: journey.journeyId, id: successor.revisionId },
    }),
  ).toBe(1)
})

for (const approvalMethod of ['typed reply', 'button'] as const) {
  test(`checkout chat approves the exact Analysis revision by ${approvalMethod}`, async ({
    page,
    context,
    baseURL,
  }) => {
    const targetProjectId = await projectFixture()
    const question = {
      questionId: 'CHECKOUT-TARGET',
      prompt: 'Which environment should guest checkout use?',
      rationale: 'The target determines where the checks will be prepared.',
      required: true,
      suggestedAnswers: ['Staging checkout', 'Test sandbox'],
    }
    const fixture = runAnalysisFixture({
      targetProjectId,
      questions: approvalMethod === 'typed reply' ? [question] : [],
    })
    const { journeyId } = fixture.journey
    await context.addCookies([{ name: 'appraise-active-project', value: targetProjectId, url: baseURL! }])
    const path = `/quality-journeys/${journeyId}?project=${targetProjectId}`
    await page.goto(path)
    const composer = page.getByRole('textbox', { name: 'Message the assistant' })
    await attachCheckoutNote(page)
    await composer.fill('Keep the scoped checkout review here.')
    await composer.press('Enter')
    await expect(
      page.getByRole('list', { name: 'Journey discussion' }).getByText('Keep the scoped checkout review here.'),
    ).toBeVisible()
    const conversationId = (
      await prisma.projectConversation.findFirstOrThrow({ where: { targetProjectId }, orderBy: { createdAt: 'desc' } })
    ).id
    await page.goto(
      `/conversations/${conversationId}?project=${targetProjectId}&kind=quality-journey&record=${journeyId}`,
    )
    const transcript = page.getByRole('list', { name: 'Messages' })

    let revisionId = fixture.revisionId
    if (approvalMethod === 'typed reply') {
      const card = page.getByRole('article', { name: 'Question' })
      await expect(card).toContainText(question.prompt)
      const answers = card.getByRole('group', { name: `Suggested answers for ${question.prompt}` })
      await expect(answers.getByRole('button', { name: 'Staging checkout, recommended' })).toBeVisible()
      await expect(answers.getByRole('button', { name: 'Test sandbox' })).toBeVisible()
      await composer.fill('Answer: Staging checkout')
      await composer.press('Enter')
      await expect(transcript.getByText('Answer recorded for this Journey.')).toBeVisible()
      await expect(card).toHaveCount(0)
      const answer = await prisma.qualityJourneyAnalysisAnswer.findFirstOrThrow({
        where: { journeyId },
        include: { question: true, artifact: true },
      })
      expect(answer.question).toMatchObject({ analysisRevisionId: revisionId, questionId: question.questionId })
      expect(JSON.parse(answer.artifact.artifactJson)).toMatchObject({ targetProjectId, answer: 'Staging checkout' })
      revisionId = runAnalysisFixture({
        targetProjectId,
        questions: [],
        successor: { journeyId, predecessorRevisionId: revisionId },
      }).revisionId
      await page.reload()
    }
    const review = page.getByRole('article', { name: 'Proposed checks' })
    await expect(review).toBeVisible()
    await expect(review.getByRole('button', { name: 'Approve criteria' })).toHaveCount(0)
    if (approvalMethod === 'typed reply') {
      await composer.fill('Approve criteria')
      await composer.press('Enter')
      await expect(page.locator('#conversation-composer').getByRole('alert')).toHaveText(
        'Which page should this Journey check? Enter its URL before approving.',
      )
      await expect(transcript.getByText('Approve criteria', { exact: true })).toHaveCount(0)
      await composer.fill('')
    }
    await prisma.environment.create({
      data: { name: 'Staging checkout', baseUrl: 'https://checkout.example.test', targetProjectId },
    })
    const checkoutModule = await prisma.module.create({ data: { name: 'Checkout', targetProjectId } })
    await prisma.locatorGroup.create({
      data: { name: 'Checkout', route: '/checkout', moduleId: checkoutModule.id, targetProjectId },
    })
    await page.reload()
    const approve = review.getByRole('button', { name: 'Approve criteria' })
    await expect(approve).toBeVisible()
    const current = await prisma.qualityJourney.findUniqueOrThrow({ where: { id: journeyId } })
    const analysis = await prisma.qualityJourneyAnalysisRevision.findUniqueOrThrow({ where: { id: revisionId } })
    const analysisReview = {
      journeyId,
      revisionId: analysis.artifactRevisionId,
      reviewHash: current.analysisReviewHash,
      stateHash: current.stateHash,
      discoveryTargetUrl: 'https://checkout.example.test/checkout',
    }
    const idempotencyKey: string = randomUUID()
    const request = {
      targetProjectId,
      conversationId,
      idempotencyKey,
      content: 'Approve criteria',
      analysisReview,
    }
    const probe = (...approvalProbes: (typeof request)[]) =>
      runAnalysisFixtureCommand<{ outcome: string; replayed?: boolean }[]>({ approvalProbes })
    const staleRevisionId = approvalMethod === 'typed reply' ? fixture.revisionId : 'unreviewed'
    expect(
      probe(
        { ...request, targetProjectId: await projectFixture() },
        { ...request, analysisReview: { ...analysisReview, revisionId: staleRevisionId } },
      ),
    ).toEqual([{ outcome: 'NOT_FOUND' }, { outcome: 'CONFLICT' }])
    expect(await prisma.qualityJourneyAnalysisDecision.count({ where: { journeyId } })).toBe(0)

    if (approvalMethod === 'typed reply') {
      await composer.fill(request.content)
      await composer.press('Enter')
    } else {
      await composer.fill('Keep this unsent draft')
      await approve.click()
      await expect(composer).toHaveValue('Keep this unsent draft')
    }
    const label = `Test approach revision ${analysis.revision} approved.`
    await expect(transcript.getByText(label)).toBeVisible()
    await expect(review).toHaveCount(0)
    const saved = await prisma.projectConversationMessage.findFirstOrThrow({
      where: { conversationId, role: 'USER', content: request.content },
    })
    // The approval button keeps the attached Journey. A typed answer already cleared it.
    const replay = {
      ...request,
      idempotencyKey: saved.idempotencyKey!,
      context: saved.contextJson ? JSON.parse(saved.contextJson) : undefined,
    }
    expect(probe(replay, request)).toEqual([{ outcome: 'COMMITTED', replayed: true }, { outcome: 'CONFLICT' }])
    const decisions = await prisma.qualityJourneyAnalysisDecision.findMany({ where: { journeyId } })
    expect(decisions).toHaveLength(1)
    expect(decisions[0]).toMatchObject({
      analysisRevisionId: revisionId,
      reviewHash: analysisReview.reviewHash,
      decision: 'APPROVED',
    })
    expect(
      await prisma.qualityJourneyEvent.count({
        where: { journeyId, eventType: 'COMMAND_DECIDE_ANALYSIS' },
      }),
    ).toBe(1)
    await page.reload()
    await expect(transcript.getByText(label)).toHaveCount(1)
    const reopened = await page.goto(path, { waitUntil: 'domcontentloaded' })
    expect(reopened?.status()).toBe(200)
    const owningReceipt = page.getByText(label, { exact: true })
    await expect(owningReceipt).toHaveCount(1)
    await expect(owningReceipt).toBeVisible()
    expect(await prisma.qualityJourneyAnalysisDecision.count({ where: { journeyId } })).toBe(1)
  })
}

test('typed approval reopens on the owning Journey with one saved receipt', async ({ page, context, baseURL }) => {
  const targetProjectId = await projectFixture()
  await prisma.environment.create({
    data: { name: 'Staging checkout', baseUrl: 'https://checkout.example.test', targetProjectId },
  })
  const checkoutModule = await prisma.module.create({ data: { name: 'Checkout', targetProjectId } })
  await prisma.locatorGroup.create({
    data: { name: 'Checkout', route: '/checkout', moduleId: checkoutModule.id, targetProjectId },
  })
  const { journey, revisionId } = runAnalysisFixture({ targetProjectId, questions: [] })
  const { journeyId } = journey
  const path = `/quality-journeys/${journeyId}?project=${targetProjectId}`
  await context.addCookies([{ name: 'appraise-active-project', value: targetProjectId, url: baseURL! }])
  const revision = await prisma.qualityJourneyAnalysisRevision.findUniqueOrThrow({ where: { id: revisionId } })
  await page.goto(path)
  const composer = page.getByRole('textbox', { name: 'Message the assistant' })
  await attachCheckoutNote(page)
  await composer.fill('Keep the scoped checkout review here.')
  await composer.press('Enter')
  await expect(
    page
      .getByRole('list', { name: 'Journey discussion' })
      .getByText('Keep the scoped checkout review here.', { exact: true }),
  ).toBeVisible()
  const conversation = await prisma.projectConversation.findFirstOrThrow({ where: { targetProjectId } })
  await page.goto(
    `/conversations/${conversation.id}?project=${targetProjectId}&kind=quality-journey&record=${journeyId}`,
  )
  await expect(
    page.getByRole('article', { name: 'Proposed checks' }).getByRole('button', { name: 'Approve criteria' }),
  ).toBeVisible()
  await composer.fill('Approve criteria')
  await composer.press('Enter')
  const receipt = page.getByText(`Test approach revision ${revision.revision} approved.`, { exact: true })
  await expect(receipt).toHaveCount(1)
  const reopened = await context.newPage()
  const response = await reopened.goto(path, { waitUntil: 'domcontentloaded' })
  expect(response?.status()).toBe(200)
  const owningReceipt = reopened.getByText(`Test approach revision ${revision.revision} approved.`, { exact: true })
  await expect(owningReceipt).toHaveCount(1)
  await expect(owningReceipt).toBeVisible()
  const decisions = await prisma.qualityJourneyAnalysisDecision.findMany({
    where: { journeyId, journey: { targetProjectId } },
  })
  expect(decisions).toHaveLength(1)
  expect(decisions[0]).toMatchObject({ analysisRevisionId: revisionId, decision: 'APPROVED' })
})

test('Journey acceptance criteria show item feedback and retain drafts through reload @smoke', async ({
  page,
  context,
  baseURL,
}) => {
  const { targetProjectId, journey, revisionId } = await analysisFixture()
  await context.addCookies([{ name: 'appraise-active-project', value: targetProjectId, url: baseURL! }])
  await page.setViewportSize({ width: 320, height: 900 })
  await page.goto(`/quality-journeys/${journey.journeyId}?project=${targetProjectId}`)
  await expect(page.getByRole('region', { name: 'Acceptance criteria review' })).toContainText(
    'An order confirmation appears.',
  )
  const criteria = page.getByRole('region', { name: 'Acceptance criteria review' })
  await expect(criteria.getByRole('textbox')).toHaveCount(0)
  const requestCriterionChange = page.getByRole('button', { name: 'Request change: An order confirmation appears.' })
  await requestCriterionChange.click()
  await expect(criteria.getByRole('textbox')).toHaveCount(1)
  const criterionFeedback = page.getByRole('textbox', { name: 'Your requested change' })
  await criterionFeedback.fill('Also cover a declined payment.')
  await expect(page.getByRole('button', { name: 'Send change', exact: true })).toBeEnabled()
  await expect(page.getByRole('button', { name: 'Done', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Request changes', exact: true })).toHaveCount(0)
  await page.reload()
  await requestCriterionChange.click()
  await expect(criterionFeedback).toHaveValue('Also cover a declined payment.')
  await page.getByRole('button', { name: 'Send change', exact: true }).click()
  await expect
    .poll(() =>
      prisma.qualityJourneyEvent.count({
        where: { journeyId: journey.journeyId, eventType: 'COMMAND_REQUEST_ANALYSIS_REVISION' },
      }),
    )
    .toBe(1)
  const feedbackArtifact = await prisma.qualityJourneyArtifact.findFirstOrThrow({
    where: { journeyId: journey.journeyId, kind: 'ANALYSIS_REVISION_FEEDBACK' },
  })
  expect(JSON.parse(feedbackArtifact.artifactJson)).toMatchObject({
    reviewedRevisionId: revisionId,
    feedback:
      'Appraise item feedback v1:\n' +
      JSON.stringify({
        general: '',
        items: [{ kind: 'obligation', id: 'AC-CONFIRM', feedback: 'Also cover a declined payment.' }],
      }),
  })
  await page.reload()
  expect(
    await prisma.qualityJourneyEvent.count({
      where: { journeyId: journey.journeyId, eventType: 'COMMAND_REQUEST_ANALYSIS_REVISION' },
    }),
  ).toBe(1)
  await page.getByText('History', { exact: true }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('link', { name: 'Browse files and evidence' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('Journey accepts typed and keyboard-selected answers and resumes at 320px @smoke', async ({
  page,
  context,
  baseURL,
}) => {
  const payment = {
    questionId: 'PAYMENT-METHOD',
    prompt: 'Which payment method should checkout cover?',
    rationale: 'Payment method changes the required coverage.',
    required: true,
    suggestedAnswers: ['Cards only', 'Cards and wallets'],
  }
  const environment = {
    questionId: 'CHECKOUT-ENVIRONMENT',
    prompt: 'Which checkout environment should be used?',
    rationale: 'Choose an environment before running checkout tests.',
    required: true,
    suggestedAnswers: ['Staging checkout', 'Test sandbox'],
  }
  const { targetProjectId, journey, revisionId } = await analysisFixture([payment, environment])
  await context.addCookies([{ name: 'appraise-active-project', value: targetProjectId, url: baseURL! }])
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/quality-journeys/${journey.journeyId}?project=${targetProjectId}`)
  await expectWorkspaceAlignment(page.getByRole('region', { name: 'Current journey focus' }), 'compact')
  await page.setViewportSize({ width: 320, height: 900 })
  const currentQuestion = page.getByRole('region', { name: 'Current essential question' })
  await expect(currentQuestion).toBeVisible()
  // Both questions can share a creation timestamp. Follow the order rendered by the Journey.
  const paymentFirst = await page.getByRole('heading', { name: payment.prompt }).isVisible()
  const [first, second] = paymentFirst ? [payment, environment] : [environment, payment]
  const firstAnswer = first.suggestedAnswers[0]
  const secondAnswer = second.suggestedAnswers[0]
  await expect(page.getByRole('heading', { name: first.prompt })).toBeVisible()
  await expect(page.locator('a[href^="/settings/agent-setup?"]')).toHaveCount(0)
  const composer = page.getByRole('textbox', { name: 'Message the assistant' })
  await composer.fill(firstAnswer)
  const form = page.locator('#conversation-composer')
  const attach = form.getByRole('button', { name: 'Attach file' })
  const send = form.getByRole('button', { name: 'Send message' })
  await form.locator('input[type="file"]').setInputFiles({
    name: `${'checkout'.repeat(14)}.txt`,
    mimeType: 'text/plain',
    buffer: Buffer.from('A disposable checkout brief.'),
  })
  const remove = form.getByRole('button', { name: 'Remove attachment' })
  await expect(remove).toBeVisible()
  await expect(send).toBeEnabled()
  const bounds = (await form.boundingBox())!
  expect(bounds.x).toBeGreaterThanOrEqual(0)
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(320)
  for (const control of [composer, attach, send, remove]) {
    await expect(control).toBeInViewport({ ratio: 1 })
    const box = (await control.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(bounds.x)
    expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width)
  }
  await remove.click()
  await composer.press('Enter')
  const messages = page.getByRole('list', { name: 'Journey discussion' })
  await expect(messages.getByText('Answer recorded for this Journey.')).toBeVisible()
  await expect(page.getByRole('heading', { name: second.prompt })).toBeVisible()
  await currentQuestion.getByRole('button', { name: 'Other', exact: true }).click()
  const answer = currentQuestion.getByRole('textbox', { name: /^Your answer\s*:/ })
  await answer.fill('Considering a different option')
  await page.reload()
  await expect(answer).toHaveValue('Considering a different option')
  expect(await prisma.qualityJourneyAnalysisAnswer.count({ where: { journeyId: journey.journeyId } })).toBe(1)
  const recommendation = page.getByRole('button', { name: `${secondAnswer}, recommended`, exact: true })
  await recommendation.focus()
  await page.keyboard.press('Space')
  await expect
    .poll(() => prisma.qualityJourneyAnalysisAnswer.count({ where: { journeyId: journey.journeyId } }))
    .toBe(2)
  const recorded = await prisma.qualityJourneyAnalysisAnswer.findFirstOrThrow({
    where: { journeyId: journey.journeyId, question: { questionId: first.questionId } },
    include: { artifact: true, question: true },
  })
  expect(recorded.question.questionId).toBe(first.questionId)
  expect(JSON.parse(recorded.artifact.artifactJson).answer).toBe(firstAnswer)
  const suggested = await prisma.qualityJourneyAnalysisAnswer.findFirstOrThrow({
    where: { journeyId: journey.journeyId, question: { questionId: second.questionId } },
    include: { artifact: true },
  })
  expect(JSON.parse(suggested.artifact.artifactJson).answer).toBe(secondAnswer)
  const focus = page.getByRole('region', { name: 'Current journey focus' })
  await expect(focus.getByText('Saved answers (2)', { exact: true })).toBeVisible()
  await expect(focus.getByRole('button', { name: 'Approve criteria' })).toHaveCount(0)
  // The controlled runner publishes a successor bound to both recorded answers.
  runAnalysisFixture({
    targetProjectId,
    questions: [],
    successor: { journeyId: journey.journeyId, predecessorRevisionId: revisionId },
  })
  await expect(page.getByRole('heading', { name: 'Acceptance criteria', exact: true })).toBeFocused()
  await page.reload()
  // Editing is only available once this revision and its local drafts have hydrated.
  await focus.getByText('Review criteria (1)', { exact: true }).click()
  await expect(focus.getByRole('button', { name: 'Request change: An order confirmation appears.' })).toBeEnabled()
  const summary = focus.getByText('Previous versions and answers (1)', { exact: true })
  const history = summary.locator('..')
  await summary.press('Enter')
  await expect(history).toHaveAttribute('open', '')
  for (const [prompt, value] of [
    [first.prompt, firstAnswer],
    [second.prompt, secondAnswer],
  ]) {
    const saved = history.getByText(prompt, { exact: true }).locator('..')
    await expect(saved.getByRole('paragraph').filter({ hasText: value })).toHaveText(value)
  }
  expect(await prisma.qualityJourneyAnalysisAnswer.count({ where: { journeyId: journey.journeyId } })).toBe(2)
  const viewport = page.getByRole('region', { name: 'Journey conversation' })
  await viewport.evaluate(element => {
    element.scrollTop = 0
  })
  const jump = page.getByRole('button', { name: 'Jump to latest' })
  await expect(jump).toBeVisible()
  await jump.click()
  await expect
    .poll(() => viewport.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop))
    .toBeLessThanOrEqual(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  expect(errors).toEqual([])
})

test('starting a Journey opens its view at once, and a failed start explains itself there', async ({ page }) => {
  const targetProjectId = await projectFixture()
  await addPublicEnvironment(targetProjectId)
  // The form believes the provider is ready, but the server finds that it isn't connected.
  const choices: JourneyProviderChoices = {
    readiness: {
      CURSOR: {
        provider: 'CURSOR',
        ready: true,
        state: 'ready',
        reason: null,
        actionLabel: null,
        settingsHref: '',
      },
    },
    availableModels: {},
    refreshing: false,
  }
  await page.route('**/api/quality-journeys/provider-choices?*', route => route.fulfill({ json: choices }))
  // Hold the start, as a slow provider check does.
  let release: () => void = () => undefined
  const held = new Promise<void>(resolve => (release = resolve))
  await page.route('**/quality-journeys/drafts/*/start?*', async route => {
    if (route.request().method() === 'POST') await held
    await route.continue()
  })
  await page.goto(`/quality-journeys/new?project=${targetProjectId}&assistant=CURSOR`)
  await page.getByRole('textbox', { name: 'What do you want to validate?' }).fill('Check guest checkout.')
  await page.getByRole('button', { name: 'Start journey', exact: true }).click()

  await expect(page).toHaveURL(/\/quality-journeys\/drafts\/[^/]+\/start\?project=/)
  const view = page.getByRole('region', { name: 'Journey conversation' })
  await expect(view.getByRole('listitem', { name: 'Your original brief' })).toHaveText('Check guest checkout.')
  await expect(view.getByRole('status')).toHaveText('Preparing your Journey')

  release()
  await expect(view.getByRole('alert')).toContainText('The Journey couldn’t start')
  expect(await prisma.qualityJourney.count({ where: { targetProjectId } })).toBe(0)
  const retry = view.getByRole('button', { name: 'Try again' })
  await retry.press('Enter')
  await expect(view.getByRole('group', { name: 'Journey start' })).toBeFocused()
  await expect(view.getByRole('alert')).toContainText('The Journey couldn’t start')
  // The next Tab reaches the retry again.
  await page.keyboard.press('Tab')
  await expect(retry).toBeFocused()

  await view.getByRole('link', { name: 'Edit brief' }).click()
  await expect(page.getByRole('textbox', { name: 'What do you want to validate?' })).toHaveValue(
    'Check guest checkout.',
  )
})

// A review only needs the saved scenarios. The discovery and agent records behind them are left out.
async function scenarioReviewFixture(targetProjectId: string) {
  const { journey } = await createAppManagedJourney({
    targetProjectId,
    idempotencyKey: randomUUID(),
    requirement: { objective: 'Check guest checkout.', environmentIds: await addPublicEnvironment(targetProjectId) },
  })
  const { journeyId } = journey
  const { activeCycleId } = await prisma.qualityJourney.findUniqueOrThrow({ where: { id: journeyId } })
  const id = randomUUID()
  const value = hash(id)
  const client = new PrismaClient({ datasources: { db: { url: `${process.env.DATABASE_URL}?connection_limit=1` } } })
  try {
    await client.$executeRawUnsafe('PRAGMA foreign_keys=OFF')
    await client.qualityJourneyScenarioPortfolioRevision.create({
      data: {
        id,
        journeyId,
        targetProjectId,
        cycleId: activeCycleId!,
        discoveryRevisionId: id,
        discoveryCompletionHash: value,
        artifactRecordId: id,
        artifactId: id,
        artifactRevisionId: id,
        revision: 1,
        contentHash: value,
        behavioralIntentHash: value,
        enrichmentHash: value,
        layoutHash: value,
        coverageRationale: 'Checkout is covered.',
        graphJson: '{}',
        submissionIdempotencyKey: id,
        submissionHash: value,
        submittedWorkItemId: id,
        submittedAttemptId: id,
        reviewHash: value,
      },
    })
    // Scenarios of different lengths change the height of the review.
    for (const [index, steps] of [2, 14, 1].entries())
      await client.qualityJourneyScenarioRevision.create({
        data: {
          id: `${id}-${index}`,
          portfolioRevisionId: id,
          stableScenarioId: `scenario-${index}`,
          scenarioRevisionId: `${id}-${index}`,
          behavioralIntentJson: JSON.stringify({
            title: `Checkout scenario ${index + 1}`,
            steps: Array.from({ length: steps }, (_, step) => ({
              stepId: `step-${step}`,
              action: `Open checkout page ${step + 1}`,
              expected: `Page ${step + 1} is shown`,
            })),
          }),
          behavioralIntentHash: value,
          enrichmentJson: '{}',
          enrichmentHash: value,
          layoutJson: JSON.stringify({ sequence: index }),
          layoutHash: value,
          contentHash: value,
        },
      })
    await client.qualityJourney.update({
      where: { id: journeyId },
      data: { stage: 'SCENARIO_REVIEW', activeScenarioPortfolioRevisionId: id },
    })
  } finally {
    await client.$disconnect()
  }
  return journeyId
}

test('moving between scenarios keeps the reader at the scenario, by mouse and by keyboard', async ({
  page,
  context,
  baseURL,
}) => {
  const targetProjectId = await projectFixture()
  const journeyId = await scenarioReviewFixture(targetProjectId)
  await context.addCookies([{ name: 'appraise-active-project', value: targetProjectId, url: baseURL! }])
  await page.goto(`/quality-journeys/${journeyId}?project=${targetProjectId}`)

  const thread = page.getByRole('region', { name: 'Journey conversation' })
  const title = page.getByRole('heading', { name: /^Checkout scenario/ })
  const next = page.getByRole('button', { name: 'Next scenario' })
  // The review opens at its start instead of at the approval below it.
  await expect(page.getByText('Test scenarios', { exact: true })).toBeInViewport()

  // The artifacts load in the browser, so the page responds to clicks once they show.
  await expect(page.getByRole('region', { name: 'Brief' }).getByText('Original brief')).toBeVisible()
  await next.evaluate(element => element.scrollIntoView({ block: 'start' }))
  for (const scenario of [2, 3, 1, 2]) {
    // A locator click can scroll the page itself when it retries. The plain mouse never does.
    const button = (await next.boundingBox())!
    await page.mouse.click(button.x + button.width / 2, button.y + button.height / 2)
    await expect(title).toHaveText(`Checkout scenario ${scenario}`)
    // Wait out the update that used to move the thread after the new height was measured.
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
    await expect(next).toBeFocused()
    await expect(next).toBeInViewport()
    await expect(title).toBeInViewport()
  }

  // The longest scenario is open. Read to its end, come back, then use the keyboard.
  await thread.evaluate(element => (element.scrollTop = element.scrollHeight))
  await next.scrollIntoViewIfNeeded()
  await next.focus()
  for (const key of ['ArrowLeft', 'ArrowRight', 'Enter', 'ArrowLeft']) {
    await page.keyboard.press(key)
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
    await expect(next).toBeFocused()
    await expect(next).toBeInViewport()
  }
  await expect(title).toHaveText('Checkout scenario 2')

  // Opening the diagram makes the review taller. The place the reader opened it from stays in view.
  await page.getByText('Scenario details', { exact: true }).click()
  const diagram = page.getByText('Step diagram', { exact: true })
  await diagram.click()
  await expect(page.getByRole('region', { name: 'Step inspector' })).toBeVisible()
  await expect(diagram).toBeInViewport()
})
