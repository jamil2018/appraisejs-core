import { createServer } from 'node:http'
import { once } from 'node:events'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { expect, test, type BrowserContext } from '@playwright/test'
import prisma from '../src/config/db-config'
import { journeyStudioEnabled } from '../src/lib/journey-studio'
import { hashQualityJourneyExecutionValue } from '../src/lib/quality-journey'
import { createTargetProjectFixture } from '../src/test/migrated-test-database'

// Keep the server fixture out of Playwright's ESM transform, which strips JSON import attributes.
function stageFixture(...args: string[]): string {
  const output = execFileSync(process.execPath, ['--import', 'tsx', 'e2e/helpers/packaged-stage-fixture.ts', ...args], {
    encoding: 'utf8',
    timeout: 30_000,
  })
  const row = output.split('\n').find(line => line.startsWith('APPRAISE_STAGE_FIXTURE='))
  if (!row) throw new Error('Expected an exact stage fixture result.')
  return JSON.parse(row.slice('APPRAISE_STAGE_FIXTURE='.length))
}

const checkout = createServer((_request, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html' })
  response.end('<main><h1>Guest checkout</h1></main>')
})
test.beforeAll(async () => {
  checkout.listen(0, '127.0.0.1')
  await once(checkout, 'listening')
})
test.afterAll(() => {
  checkout.close()
})

async function openProject(context: BrowserContext, baseURL: string) {
  const id = randomUUID()
  await createTargetProjectFixture(prisma, {
    id,
    kind: 'LOCAL_WORKSPACE',
    canonicalIdentity: `e2e-chat-journey:${id}`,
    canonicalPath: `/tmp/${id}`,
    displayName: 'Disposable checkout project',
    fingerprint: hashQualityJourneyExecutionValue(id),
  })
  const address = checkout.address()
  if (!address || typeof address === 'string') throw new Error('Checkout fixture is unavailable')
  await prisma.environment.create({
    data: { targetProjectId: id, name: 'Checkout', baseUrl: 'http://127.0.0.1:' + address.port },
  })
  await context.addCookies([{ name: 'appraise-active-project', value: id, url: baseURL }])
  return id
}

test('a saved project chat offers an editable Journey, starts once and resumes with its artifacts', async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(120_000)
  const project = await openProject(context, baseURL!)
  await page.goto(`/quality-journeys/new?project=${project}`)
  await page.getByRole('link', { name: 'New chat in Disposable checkout project', exact: true }).click()

  const composer = page.getByRole('textbox', { name: 'Message the assistant', exact: true })
  const start = page.getByRole('button', { name: 'Start journey', exact: true })
  const brief = page.getByRole('textbox', { name: 'What do you want to validate?' })
  await composer.fill('How should I test checkout?')
  await composer.press('Enter')
  await expect(page).toHaveURL(/\/conversations\/[0-9a-f-]+\?project=/)
  const chatUrl = page.url()
  const transcript = page.getByRole('list', { name: 'Messages' })
  await expect(transcript).toContainText('How should I test checkout?')
  await expect(transcript).toContainText('What outcome matters most here?')
  await expect(start).toHaveCount(0)

  await composer.fill('Test guest checkout')
  await composer.press('Enter')
  await expect(brief).toHaveValue('Test guest checkout')
  await expect(page).toHaveURL(chatUrl)
  const objective = 'Check guest checkout and the displayed order number.'
  await brief.fill(objective)
  await expect(brief).toHaveValue(objective)
  await expect(page.getByRole('button', { name: 'Save draft' })).toHaveCount(0)
  expect(await prisma.qualityJourney.count({ where: { targetProjectId: project } })).toBe(0)
  await start.click()
  await expect(page).toHaveURL(/\/quality-journeys\/qjy_[^/?]+\?project=/)
  const artifacts = page.getByRole('complementary', { name: 'Journey artifacts' })
  await expect(artifacts.getByRole('link', { name: 'Original brief' })).toBeVisible()
  const draft = await prisma.qualityJourneyDraft.findFirstOrThrow({
    where: { targetProjectId: project, status: 'CONFIRMED' },
  })
  expect(JSON.parse(draft.requirementJson).objective).toBe(objective)
  const journeyPath = `/quality-journeys/${draft.confirmedJourneyId}?project=${project}`

  await expect(page).toHaveURL(journeyPath)
  // Reopening the original chat now redirects straight to its confirmed Journey.
  await page.goto(chatUrl)
  await expect(page).toHaveURL(journeyPath)
  await expect(start).toBeDisabled()
  await expect(start).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('list', { name: 'Conversation messages' })).toContainText('Test guest checkout')
  await artifacts.getByRole('link', { name: 'Original brief' }).click()
  const viewer = page.frameLocator('iframe[title="Original brief details"]')
  await expect(viewer.getByText(objective, { exact: true })).toBeVisible()
  expect(
    await prisma.qualityJourney.findMany({
      where: { targetProjectId: project },
      select: {
        id: true,
        _count: {
          select: {
            analysisDecisions: true,
            scenarioDecisionReceipts: true,
            executionConsents: true,
            executionCycles: true,
          },
        },
      },
    }),
  ).toEqual([
    {
      id: draft.confirmedJourneyId,
      _count: { analysisDecisions: 0, scenarioDecisionReceipts: 0, executionConsents: 0, executionCycles: 0 },
    },
  ])
})

test('the explicit Start Journey form still opens its own saved Journey', async ({ page, context, baseURL }) => {
  const project = await openProject(context, baseURL!)
  await page.goto(`/quality-journeys/new?project=${project}`)
  await page.getByRole('textbox', { name: 'What do you want to validate?' }).fill('Check the guest receipt.')
  await page.getByRole('button', { name: 'Start journey', exact: true }).click()
  await expect(page).toHaveURL(/\/quality-journeys\/qjy_[^/?]+\?project=/)
  await expect(page.getByRole('heading', { name: 'Guest receipt tests', exact: true })).toBeVisible()
  await expect(page.getByRole('list', { name: 'Conversation messages' })).toContainText('Check the guest receipt.')
  expect(await prisma.qualityJourney.count({ where: { targetProjectId: project } })).toBe(1)
})

test('a first-message brief reopens from the saved chats list before Start', async ({ page, context, baseURL }) => {
  const project = await openProject(context, baseURL!)
  await page.goto(`/conversations/new?project=${project}`)
  const composer = page.getByRole('textbox', { name: 'Message the assistant', exact: true })
  await composer.fill('Test guest checkout')
  await composer.press('Enter')
  const brief = page.getByRole('textbox', { name: 'What do you want to validate?' })
  await expect(brief).toHaveValue('Test guest checkout')
  const savedUrl = page.url()
  await page.getByRole('navigation', { name: 'App sections' }).getByRole('link', { name: 'Chats', exact: true }).click()
  await expect(page).toHaveURL(`/conversations/new?project=${project}`)
  const savedChat = page
    .getByRole('navigation', { name: 'Recent chats and Journeys by project' })
    .getByRole('link', { name: 'ChatGPT Guest checkout tests · Chat', exact: true })
  await expect(savedChat).toHaveAttribute('href', new URL(savedUrl).pathname + new URL(savedUrl).search)
  await savedChat.click()
  await expect(page).toHaveURL(savedUrl)
  await expect(brief).toHaveValue('Test guest checkout')
  await page.reload()
  await brief.fill('Test checkout receipt delivery.')
  await expect(brief).toHaveValue('Test checkout receipt delivery.')
  expect(await prisma.qualityJourney.count({ where: { targetProjectId: project } })).toBe(0)
})

test('unsubmitted chat brief edits stay local to each tab', async ({ page, context, baseURL }) => {
  test.setTimeout(120_000)
  const project = await openProject(context, baseURL!)
  await page.goto(`/conversations/new?project=${project}`)
  const composer = page.getByRole('textbox', { name: 'Message the assistant' })
  await composer.fill('Test guest checkout')
  await composer.press('Enter')
  const brief = page.getByRole('textbox', { name: 'What do you want to validate?' })
  await expect(brief).toHaveValue('Test guest checkout')
  const otherEditor = await context.newPage()
  await otherEditor.goto(page.url())
  const winningText = 'Test the German checkout receipt.'
  const localText = 'Test the French checkout receipt.'
  await otherEditor.getByRole('textbox', { name: 'What do you want to validate?' }).fill(winningText)
  await brief.fill(localText)
  await expect(otherEditor.getByRole('textbox', { name: 'What do you want to validate?' })).toHaveValue(winningText)
  await otherEditor.close()
  await page.reload()
  await expect(brief).toHaveValue('Test guest checkout')
  expect(await prisma.qualityJourney.count({ where: { targetProjectId: project } })).toBe(0)
})

test('Journey stage previews, published versions and pins keep their own scope and authority', async ({
  page,
  context,
  baseURL,
}) => {
  test.skip(!journeyStudioEnabled, 'Journey Studio is hidden in this release.')
  test.setTimeout(240_000)
  const project = await openProject(context, baseURL!)
  const where = { targetProjectId: project }
  const openNewJourney = async (brief: string) => {
    if (process.env.APPRAISE_PACKAGED_APP) {
      // Stage authoring qualifies the owning screen without a configured provider on the packaged build.
      const journeyId = stageFixture('create', project, brief, randomUUID())
      await page.goto(`/quality-journeys/${journeyId}?project=${project}`)
    } else {
      await page.goto(`/quality-journeys/new?project=${project}`)
      await page.getByRole('textbox', { name: 'What do you want to validate?' }).fill(brief)
      await page.getByRole('button', { name: 'Start journey', exact: true }).click()
    }
    await expect(page.getByRole('heading', { name: brief.slice(0, -1), exact: true })).toBeVisible()
    await expect(page.getByRole('list', { name: 'Conversation messages' })).toContainText(brief)
    const id = new URL(page.url()).pathname.split('/').at(-1)!
    await page.getByRole('link', { name: 'Journey stages', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Journey stages' })).toBeVisible()
    return id
  }
  const first = await openNewJourney('Review checkout release evidence.')
  const firstEditor = page.url()
  const stageName = page.getByRole('textbox', { name: 'Stage name' })
  const stageKey = page.getByRole('textbox', { name: 'Stage key' })
  const preview = page.getByRole('button', { name: 'Preview stage' })
  const publish = page.getByRole('button', { name: 'Publish version' })
  const choose = async (name: string, label: string) => {
    const field = page.getByRole('combobox', { name, exact: true })
    await field.click()
    await page.getByRole('option', { name: label, exact: true }).click()
    await expect(field).toHaveText(label)
  }
  const namedVersion = (heading: string) =>
    page.getByRole('article').filter({ has: page.getByRole('heading', { name: heading, exact: true }) })
  const pin = page.getByRole('button', { name: 'Use this version' })
  await expect(stageName).toBeEnabled()
  await expect(preview).toBeDisabled()
  await expect(publish).toBeDisabled()
  await stageKey.fill('checkout-review')
  await stageName.fill('Checkout review')
  await expect(preview).toBeEnabled()
  await choose('Layout', 'Checklist')
  await page.getByRole('textbox', { name: 'Agent instructions (optional)' }).fill('Summarize the recorded result.')
  await preview.click()
  const finding = page.getByRole('region', { name: 'Checkout review', exact: true })
  await expect(finding).toContainText('The recorded test failed.')
  await expect(finding.getByRole('listitem')).toHaveCount(2)
  await page.getByText('Review with an agent').press('Enter')
  const agentReply = page.getByRole('textbox', { name: 'Agent finding (JSON)' })
  const reviewFinding = page.getByRole('button', { name: 'Review finding' })
  await agentReply.fill(JSON.stringify({ status: 'READY', summary: 'Deploy', items: [], approve: true }))
  await reviewFinding.click()
  await expect(page.getByText(/Enter a JSON finding/)).toBeVisible()
  await agentReply.fill(
    JSON.stringify({ status: 'ATTENTION', summary: 'Inspect the checkout title.', items: ['Open report'] }),
  )
  await reviewFinding.click()
  await expect(page.getByRole('region', { name: 'Agent finding' })).toContainText('Inspect the checkout title.')
  await choose('Preview fixture', 'Missing evidence')
  await expect(publish).toBeDisabled()
  await preview.click()
  await expect(finding).toContainText('Run evidence is unavailable.')
  expect(await prisma.journeyStageVersion.count({ where })).toBe(0)
  await publish.click()
  const v1 = namedVersion('Checkout review v1')
  await expect(v1).toBeVisible()
  expect(await prisma.journeyStagePin.count({ where })).toBe(0)
  await v1.getByRole('button', { name: 'Use this version' }).click()
  await expect(v1).toContainText('Used by this Journey')
  const firstPin = await prisma.journeyStagePin.findFirstOrThrow({ where: { ...where, journeyId: first } })
  await v1.getByRole('button', { name: 'Edit next version' }).click()
  await stageName.fill('Checkout release review')
  await choose('Preview fixture', 'Passing test')
  await preview.click()
  await expect(page.getByRole('region', { name: 'Checkout release review' })).toContainText('The recorded test passed.')
  await publish.click()
  const v2 = namedVersion('Checkout release review v2')
  await expect(v2).toBeVisible()
  await expect(v2.getByRole('button', { name: 'Use this version' })).toHaveCount(0)
  await page.reload()
  await expect(v1).toContainText('Used by this Journey')
  const second = await openNewJourney('Review checkout after release.')
  await v2.getByRole('button', { name: 'Use this version' }).click()
  await expect(v2).toContainText('Used by this Journey')
  const secondPin = await prisma.journeyStagePin.findFirstOrThrow({ where: { ...where, journeyId: second } })
  expect(secondPin.stageVersionId).not.toBe(firstPin.stageVersionId)
  await page.goto(firstEditor)
  await expect(v1).toContainText('Used by this Journey')
  await expect(v2).not.toContainText('Used by this Journey')
  await choose('Insertion point', 'Before execution')
  await stageKey.fill('checkout-readiness')
  await stageName.fill('Checkout readiness')
  await choose('Stage requirement', 'Require approved preparation before execution')
  await preview.click()
  await expect(page.getByRole('region', { name: 'Checkout readiness' })).toContainText('Test preparation is pending.')
  await choose('Preview fixture', 'Prepared checks')
  await preview.click()
  await expect(page.getByRole('region', { name: 'Checkout readiness' })).toContainText(
    'Approved test preparation is available.',
  )
  await publish.click()
  await expect(namedVersion('Checkout readiness v1')).toBeVisible()
  await expect(pin).toHaveCount(1)
  await pin.click()
  await expect(namedVersion('Checkout readiness v1')).toContainText('Used by this Journey')
  // Even before stage evaluation, execution must reject an empty selection of approved checks.
  expect(stageFixture('blocked-stage', project, first)).toBe('Checkout readiness')
  expect(stageFixture('rejection', project, first)).toBe(
    'This preparation cannot be verified against the approved steps. Prepare it again from scenario review.',
  )
  expect(await prisma.journeyStageVersion.count({ where })).toBe(3)
  expect(await prisma.journeyStagePin.count({ where })).toBe(3)
  expect(await prisma.qualityJourneyExecutionConsent.count({ where })).toBe(0)
  expect(await prisma.qualityJourneyExecutionCycle.count({ where })).toBe(0)
  expect(await prisma.testRun.count({ where })).toBe(0)
  await test.info().attach('pinned-journey-stages', {
    contentType: 'application/json',
    body: JSON.stringify({ project, first, second, firstPin, secondPin }),
  })
})

test('closing the artifact panel during a read lets it settle without an abort', async ({ page, context, baseURL }) => {
  const project = await openProject(context, baseURL!)
  const journeyId = stageFixture('create', project, 'Inspect the public inventory.', randomUUID())
  const path = '/api/quality-journeys/' + journeyId + '/artifacts'
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const pending = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await page.route(
    '**' + path + '?*',
    async route => {
      pending.resolve()
      await release.promise
      await route.continue()
    },
    { times: 1 },
  )
  await page.setViewportSize({ width: 1440, height: 880 })
  try {
    await page.goto('/quality-journeys/' + journeyId + '?project=' + project)
    await pending.promise
    await page.setViewportSize({ width: 900, height: 880 })
    await expect(page.getByRole('button', { name: 'Journey artifacts' })).toBeVisible()
    const finished = page.waitForEvent('requestfinished', request => new URL(request.url()).pathname === path)
    release.resolve()
    await finished
    await page.setViewportSize({ width: 1440, height: 880 })
    const panel = page.getByRole('complementary', { name: 'Journey artifacts' })
    await expect(panel.getByRole('link', { name: 'Original brief' })).toBeVisible()
    expect(errors).toEqual([])
  } finally {
    release.resolve()
  }
})
