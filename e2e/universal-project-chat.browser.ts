import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import prisma from '../src/config/db-config'
import { ROOT_MODULE_UUID } from '../src/constants/form-opts/module-form-opts'
import { createModule } from '../src/services/module/module-service'
import { createTargetProjectFixture } from '../src/test/migrated-test-database'

async function project(name: string) {
  const id = randomUUID()
  await createTargetProjectFixture(prisma, {
    id,
    kind: 'LOCAL_WORKSPACE',
    canonicalIdentity: `e2e-universal:${id}`,
    canonicalPath: `/tmp/${id}`,
    displayName: name,
    fingerprint: id,
  })
  const environment = await prisma.environment.create({
    data: { targetProjectId: id, name: 'Local fixture', baseUrl: 'http://127.0.0.1' },
  })
  return { targetProjectId: id, environmentId: environment.id }
}

async function expectMissingEnvironment(page: Page) {
  const alert = page.getByRole('alert').filter({ hasText: 'Environment unavailable' })
  await alert.getByText('Error details', { exact: true }).click()
  await expect(alert.getByText('Environment not found', { exact: true })).toBeVisible()
}

function projectChat(page: Page) {
  const composer = page.getByRole('textbox', { name: 'Message the assistant' })
  const transcript = page.getByRole('list', { name: 'Messages' })
  const answers = transcript.locator('li[data-role="APPRAISE"]')
  return async (content: string) => {
    const next = (await answers.count()) + 1
    await composer.fill(content)
    await composer.press('Enter')
    await expect(answers).toHaveCount(next)
    return answers.nth(next - 1)
  }
}

test('project chat reports scoped seven-day outcomes and saves the reviewed suite', async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(180_000)
  const local = await project('Checkout workspace')
  const other = await project('Other workspace')
  const ownedModule = await createModule({ name: 'Storefront', parentId: ROOT_MODULE_UUID }, local.targetProjectId)
  const day = 24 * 60 * 60 * 1000
  const recent = new Date(Date.now() - day)
  const old = new Date(Date.now() - 8 * day)
  await prisma.testRun.createMany({
    data: [
      {
        ...local,
        name: 'Recent passing checkout',
        startedAt: recent,
        completedAt: recent,
        status: 'COMPLETED',
        result: 'PASSED',
      },
      {
        ...local,
        name: 'Recent failing checkout',
        startedAt: recent,
        completedAt: recent,
        status: 'COMPLETED',
        result: 'FAILED',
      },
      {
        ...local,
        name: 'Previous week checkout',
        startedAt: old,
        completedAt: old,
        status: 'COMPLETED',
        result: 'FAILED',
      },
      { ...local, name: 'Checkout still running', status: 'RUNNING', result: 'PENDING' },
      {
        ...other,
        name: 'Foreign checkout',
        startedAt: recent,
        completedAt: recent,
        status: 'COMPLETED',
        result: 'FAILED',
      },
    ],
  })
  await context.addCookies([{ name: 'appraise-active-project', value: local.targetProjectId, url: baseURL! }])
  await page.goto(`/conversations/new?project=${local.targetProjectId}`)
  const composer = page.getByRole('textbox', { name: 'Message the assistant' })
  await composer.fill('Show run stats for the last 7 days')
  await composer.press('Enter')
  const transcript = page.getByRole('list', { name: 'Messages' })
  await expect(transcript).toContainText('2 runs completed in the past 7 days')
  await expect(transcript).toContainText('1 passed')
  await expect(transcript).toContainText('1 failed')
  const savedChat = page.url()
  const recentRuns = await prisma.testRun.findMany({ where: { ...local, completedAt: recent } })
  for (const run of recentRuns) {
    await expect(transcript.getByRole('link', { name: `Test run ${run.name}`, exact: true })).toHaveAttribute(
      'href',
      `/test-runs/${run.id}?project=${local.targetProjectId}`,
    )
  }
  for (const text of ['Previous week checkout', 'Foreign checkout', 'Checkout still running'])
    await expect(transcript).not.toContainText(text)
  const failedRun = recentRuns.find(run => run.result === 'FAILED')!
  await transcript.getByRole('link', { name: `Test run ${failedRun.name}`, exact: true }).press('Enter')
  await expect(page).toHaveURL(`/test-runs/${failedRun.id}?project=${local.targetProjectId}`)
  await expect(page.getByText(failedRun.name, { exact: true }).first()).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Run failed', exact: true })).toBeVisible()
  await page.goto(savedChat)
  const suite = { targetProjectId: local.targetProjectId, name: 'Checkout smoke' }
  await composer.fill('Create a test suite named "Checkout smoke"')
  await composer.press('Enter')
  const review = transcript.getByText('Would you like to review this new test suite?', { exact: true })
  await expect(review).toBeVisible()
  expect(await prisma.testSuite.count({ where: suite })).toBe(0)
  await review.press('Enter')
  await expect(transcript.getByText('Test Suite Details', { exact: true })).toBeVisible()
  await expect(page).toHaveURL(savedChat)
  const name = page.getByRole('textbox', { name: 'Name', exact: true })
  await expect(name).toHaveValue(suite.name)
  expect(new URL(page.url()).searchParams.get('project')).toBe(local.targetProjectId)
  expect(await prisma.testSuite.count({ where: suite })).toBe(0)
  await page.getByLabel('Module', { exact: true }).click()
  await page.getByRole('option', { name: 'Storefront' }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page).toHaveURL(savedChat)
  await expect(transcript.getByText('This suite was saved.', { exact: true })).toBeVisible()
  const created = await prisma.testSuite.findFirstOrThrow({ where: suite })
  expect(created.moduleId).toBe(ownedModule.id)
  expect(await prisma.testSuite.count({ where: suite })).toBe(1)
  const savedSuite = transcript.getByRole('link', { name: 'Test suite Checkout smoke', exact: true })
  await expect(savedSuite).toHaveAttribute('href', `/test-suites/modify/${created.id}?project=${local.targetProjectId}`)
  await savedSuite.click()
  await expect(page.getByRole('heading', { name: 'Modify Test Suite' })).toBeVisible()
  await expect(name).toHaveValue(suite.name)
  await expect(page.getByLabel('Module', { exact: true })).toContainText('Storefront')
  expect(await prisma.testSuite.count({ where: { targetProjectId: other.targetProjectId } })).toBe(0)
  expect(await prisma.qualityJourney.count({ where: { targetProjectId: local.targetProjectId } })).toBe(0)
  expect(await prisma.testRun.count({ where: local })).toBe(4)
})

test('project chat distinguishes queued, claimed and finished runs without creating effects', async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(180_000)
  const local = await project('Status workspace')
  const other = await project('Outside status workspace')
  const queued = await prisma.testRun.create({ data: { ...local, name: 'Awaiting checkout', status: 'QUEUED' } })
  const starting = await prisma.testRun.create({ data: { ...local, name: 'Starting checkout', status: 'RUNNING' } })
  const capsule = await prisma.runtimeCapsule.create({
    data: {
      targetProjectId: local.targetProjectId,
      testRunId: starting.id,
      manifestJson: '{}',
      manifestHash: 'fixture-manifest',
      validationHash: 'fixture-validation',
      capsuleHash: 'fixture-capsule',
      storagePath: 'fixture-capsule',
    },
  })
  await prisma.runtimeCapsuleExecutionAttempt.create({
    data: {
      testRunId: starting.id,
      capsuleId: capsule.id,
      state: 'STARTING',
      ownerToken: 'fixture-owner',
      receiptHash: 'fixture-receipt',
      preflightResultJson: '{}',
      preflightResultHash: 'fixture-preflight',
      preflightCheckedAt: new Date(),
    },
  })
  const missing = await prisma.testRun.create({
    data: { ...local, name: 'Receipt unavailable', status: 'COMPLETED', result: 'FAILED', completedAt: new Date() },
  })
  const twins = await prisma.testRun.createManyAndReturn({
    data: [
      { ...local, name: 'Shared label' },
      { ...local, name: 'Shared label' },
    ],
  })
  const outside = await prisma.testRun.create({ data: { ...other, name: 'Private foreign run' } })
  const lifecycle = async () => ({
    runs: await prisma.testRun.findMany({ where: local, orderBy: { id: 'asc' } }),
    attempts: await prisma.runtimeCapsuleExecutionAttempt.findMany({
      where: { testRun: { targetProjectId: local.targetProjectId } },
    }),
    journeys: await prisma.qualityJourney.count({ where: { targetProjectId: local.targetProjectId } }),
    permissions: await prisma.qualityJourneyExecutionConsent.count({
      where: { targetProjectId: local.targetProjectId },
    }),
    proposals: await prisma.qualityJourneyExecutionRerunProposal.count({
      where: { targetProjectId: local.targetProjectId },
    }),
    cycles: await prisma.qualityJourneyExecutionCycle.count({ where: { targetProjectId: local.targetProjectId } }),
  })
  const before = await lifecycle()
  await context.addCookies([{ name: 'appraise-active-project', value: local.targetProjectId, url: baseURL! }])
  await page.goto(`/conversations/new?project=${local.targetProjectId}`)
  const ask = projectChat(page)
  const href = (id: string) => `/test-runs/${id}?project=${local.targetProjectId}`
  const queuedAnswer = await ask('What happened to run named “Awaiting checkout”?')
  await expect(queuedAnswer).toContainText('Run status: queued. Recorded result: pending. Evidence is pending.')
  await expect(queuedAnswer).toContainText('Runner start is unconfirmed.')
  await expect(queuedAnswer).toContainText(/no execution attempt/i)
  await expect(queuedAnswer.getByRole('link', { name: /^Test run /i })).toHaveAttribute('href', href(queued.id))
  const startingAnswer = await ask(`What happened to run ${starting.runId}?`)
  await expect(startingAnswer).toContainText('Run status: running. Recorded result: pending. Evidence is pending.')
  await expect(startingAnswer).toContainText('The execution attempt was recorded as starting.')
  await expect(startingAnswer).toContainText(/browser start has not been observed/i)
  await expect(startingAnswer.getByRole('link', { name: /^Test run /i })).toHaveAttribute('href', href(starting.id))
  const missingAnswer = await ask(`What happened to run ${missing.id}?`)
  await expect(missingAnswer).toContainText('Run status: completed. Recorded result: failed.')
  await expect(missingAnswer.getByRole('link', { name: /^Report /i })).toHaveCount(0)
  await expect(missingAnswer).toContainText('Report evidence is unavailable')
  await expect(missingAnswer.getByRole('link', { name: /^Test run /i })).toHaveAttribute('href', href(missing.id))
  const missingWhy = await ask('Why did it fail?')
  await expect(missingWhy).toContainText('report evidence is missing')
  await expect(missingWhy.locator(`a[href="${href(missing.id)}"]`)).toBeVisible()
  const beforeRerun = await ask(`What happened to the rerun of run ${missing.id}?`)
  await expect(beforeRerun).toContainText('no recorded rerun')
  const stillPending = await ask('What happened to the rerun?')
  await expect(stillPending).toContainText('no recorded rerun')
  await expect(stillPending.locator(`a[href="${href(missing.id)}"]`)).toBeVisible()
  const foreignWhy = await ask(`Why did run ${outside.id} fail?`)
  await expect(foreignWhy).not.toContainText(outside.name)
  await expect(foreignWhy.getByRole('link')).toHaveCount(0)
  const unresolvedRerun = await ask('Rerun that check')
  await expect(unresolvedRerun).toContainText('Which run')
  await expect(unresolvedRerun.getByRole('button')).toHaveCount(0)
  const unknown = await ask(`What happened to run ${outside.id}?`)
  await expect(unknown).not.toContainText(outside.name)
  await expect(unknown.getByRole('link')).toHaveCount(0)
  const choices = await ask('What happened to run named “Shared label”?')
  await expect(choices).toContainText(/several runs match/i)
  await expect(choices.getByRole('link', { name: /^Test run /i })).toHaveCount(twins.length)
  for (const row of twins) await expect(choices.locator(`a[href="${href(row.id)}"]`)).toBeVisible()
  const choice = choices.getByRole('listitem').filter({ has: page.locator(`a[href="${href(twins[0].id)}"]`) })
  await choice.getByRole('link', { name: /^Attach/ }).click()
  await expect(page.getByRole('button', { name: 'Remove attachment' })).toBeVisible()
  const selected = await ask('What happened to this run?')
  await expect(selected).toContainText(/no execution attempt/i)
  await expect(selected.getByRole('link', { name: /^Test run /i })).toHaveAttribute('href', href(twins[0].id))
  expect(await lifecycle()).toEqual(before)
})

test('project chat opens scoped entity collections, disambiguates locators and hands environment changes to native controls', async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(240_000)
  const { targetProjectId: projectId } = await project('Entity workspace')
  const other = await project('Another entity workspace')
  const environmentName = 'Checkout staging'
  const foreign = await prisma.environment.create({
    data: { targetProjectId: other.targetProjectId, name: environmentName, baseUrl: 'http://127.0.0.1:34487' },
  })
  const locatorName = 'Checkout button'
  const locatorIds = [randomUUID(), randomUUID(), randomUUID()]
  await prisma.locator.createMany({
    data: locatorIds.map((id, index) => ({
      id,
      name: locatorName,
      value: `#checkout-${index}`,
      targetProjectId: index === 2 ? other.targetProjectId : projectId,
    })),
  })
  await context.addCookies([{ name: 'appraise-active-project', value: projectId, url: baseURL! }])
  await page.goto(`/conversations/new?project=${projectId}`)
  const ask = projectChat(page)
  const help = await ask('Show chat commands')
  await expect(help).toContainText(/environment|locator|module/i)
  const savedChat = page.url()
  const href = (path: string) => `${path}${path.includes('?') ? '&' : '?'}project=${projectId}`
  for (const [plural, path] of [
    ['test scenarios', '/test-cases'],
    ['test suites', '/test-suites'],
    ['scenario templates', '/template-test-cases'],
    ['modules', '/modules'],
    ['tags', '/tags'],
    ['environments', '/environments'],
    ['locators', '/locators'],
    ['locator groups', '/locator-groups'],
    ['Quality Journeys', '/conversations/new?history=journeys'],
    ['actions', '/actions'],
    ['step definitions', '/actions'],
    ['test runs', '/test-runs'],
    ['reports', '/reports'],
    ['projects', '/projects'],
    ['dashboard', '/dashboard'],
    ['help', '/help'],
    ['knowledge', '/knowledge'],
    ['collaboration', '/collaboration'],
  ]) {
    const answer = await ask(`Open ${plural}`)
    await expect(answer.getByRole('link')).toHaveAttribute('href', href(path))
  }
  const choices = await ask(`Edit locator named ${locatorName}`)
  const localChoices = choices.getByRole('link')
  await expect(localChoices).toHaveCount(2)
  for (const id of locatorIds.slice(0, 2)) {
    await expect(choices.locator(`a[href="${href(`/locators/modify/${id}`)}"]`)).toContainText(id)
  }
  await expect(choices).not.toContainText(locatorIds[2])
  const exact = await ask(`Edit locator id ${locatorIds[0]}`)
  await expect(exact.getByRole('link')).toHaveAttribute('href', href(`/locators/modify/${locatorIds[0]}`))
  const unavailable = await ask(`Edit locator id ${locatorIds[2]}`)
  await expect(unavailable.getByRole('link')).toHaveCount(0)
  await expect(unavailable).not.toContainText(locatorName)

  const create = await ask('Create an environment')
  const createLink = create.locator(`a[href="${href('/environments/create')}"]`)
  await expect(createLink).toBeVisible()
  const where = { targetProjectId: projectId, name: environmentName }
  expect(await prisma.environment.count({ where })).toBe(0)
  await createLink.press('Enter')
  const name = page.getByRole('textbox', { name: 'Name', exact: true })
  await expect(name).toBeVisible()
  await name.fill(environmentName)
  await page.getByRole('textbox', { name: 'Base URL', exact: true }).fill('http://127.0.0.1:34486/checkout')
  const save = page.getByRole('button', { name: 'Save', exact: true })
  await save.click()
  await expect(page).toHaveURL(`/settings/environments?project=${projectId}`)
  const created = await prisma.environment.findFirstOrThrow({ where })
  const editor = href(`/environments/modify/${created.id}`)
  await page.goto(savedChat)
  const found = await ask(`Find environments named ${environmentName}`)
  await expect(found.getByRole('link')).toHaveAttribute('href', editor)
  const edit = await ask(`Edit environment named ${environmentName}`)
  const editLink = edit.getByRole('link')
  await expect(editLink).toHaveAttribute('href', editor)
  await page.reload()
  await editLink.press('Enter')
  await expect(name).toHaveValue(environmentName)
  const expectedTitle = 'Checkout ready'
  await page.getByRole('textbox', { name: 'Expected page title (Optional)' }).fill(expectedTitle)
  expect((await prisma.environment.findUniqueOrThrow({ where: { id: created.id } })).expectedPageTitle).toBeNull()
  await save.click()
  await expect(page).toHaveURL(`/settings/environments?project=${projectId}`)
  expect(await prisma.environment.findUniqueOrThrow({ where: { id: created.id } })).toMatchObject({
    targetProjectId: projectId,
    expectedPageTitle: expectedTitle,
  })
  await page.getByRole('checkbox', { name: `Select ${environmentName}`, exact: true }).check()
  const deleteSelection = page.getByRole('button', { name: 'Delete selected environments' })
  await deleteSelection.press('Enter')
  const prompt = page.getByRole('dialog', { name: 'Delete environments' })
  await expect(prompt).toContainText('Delete 1 selected environment?')
  await page.keyboard.press('Escape')
  await expect(prompt).toBeHidden()
  await expect(deleteSelection).toBeFocused()
  expect(await prisma.environment.count({ where })).toBe(1)
  await page.getByRole('button', { name: 'Delete selected environments' }).click()
  await prompt.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(prompt).toBeHidden()
  await expect(page.getByRole('heading', { name: environmentName, exact: true })).toHaveCount(0)
  expect(await prisma.environment.count({ where })).toBe(0)
  await page.goto(savedChat)
  await editLink.press('Enter')
  await expectMissingEnvironment(page)
  expect(await prisma.environment.findUniqueOrThrow({ where: { id: foreign.id } })).toEqual(foreign)
  expect(await prisma.testRun.count({ where: { targetProjectId: projectId } })).toBe(0)
  await test.info().attach('entity-chat', {
    contentType: 'application/json',
    body: JSON.stringify({
      savedChat,
      projectId,
      createdEnvironmentId: created.id,
      foreignEnvironmentId: foreign.id,
      locatorIds,
    }),
  })
})

test('direct Chat environment writes and the native editor use the same scoped record', async ({
  page,
  context,
  baseURL,
}) => {
  const { targetProjectId } = await project('Environment parity')
  const other = await project('Environment parity control')
  const name = 'Receipt staging'
  const nextName = 'Receipt review'
  const baseUrl = 'http://127.0.0.1:34771/receipt'
  const foreignUrl = 'http://127.0.0.1:34772/receipt'
  const foreign = await prisma.environment.create({
    data: { targetProjectId: other.targetProjectId, name, baseUrl: foreignUrl },
  })
  await context.addCookies([{ name: 'appraise-active-project', value: targetProjectId, url: baseURL! }])
  await page.goto(`/conversations/new?project=${targetProjectId}`)
  const ask = projectChat(page)
  await expect(await ask('Show chat commands')).toContainText(/environment/i)
  await expect(page).toHaveURL(/\/conversations\/[0-9a-f-]+\?project=/)
  const savedChat = page.url()
  const conversationId = new URL(savedChat).pathname.split('/').at(-1)!
  const create = `Create an environment named "${name}" with base URL ${baseUrl}`
  const sendUrl = new URL('/api/conversations/send?project=' + targetProjectId, savedChat).href
  const posted = page.waitForRequest(
    request => request.method() === 'POST' && request.url() === sendUrl && request.postDataJSON().content === create,
  )
  const created = await ask(create)
  const request = await posted
  const record = await prisma.environment.findFirstOrThrow({ where: { targetProjectId, name } })
  const editor = `/environments/modify/${record.id}?project=${targetProjectId}`
  const recordLink = created.locator(`a[href="${editor}"]`)
  await expect(recordLink).toBeVisible()
  expect(record).toMatchObject({ targetProjectId, name, baseUrl })

  const actionHeaders = Object.fromEntries(
    Object.entries(await request.allHeaders()).filter(([key]) => ['content-type', 'origin'].includes(key)),
  )
  expect(actionHeaders.origin).toBe(new URL(savedChat).origin)
  const body = request.postDataBuffer()
  expect(body).toBeTruthy()
  expect(request.postDataJSON()).toMatchObject({ conversationId, projectId: targetProjectId, content: create })
  const replay = await page.request.post(request.url(), { headers: actionHeaders, data: body! })
  expect(replay.ok()).toBe(true)
  expect(JSON.parse((await replay.text()).trim().split('\n').at(-1)!)).toMatchObject({
    kind: 'result',
    result: { success: true, conversationId },
  })
  expect(await prisma.environment.findMany({ where: { targetProjectId, name } })).toEqual([record])
  const turns = await prisma.projectConversationMessage.findMany({ where: { conversationId, content: create } })
  expect(turns).toHaveLength(1)
  expect(turns[0]?.idempotencyKey).toBeTruthy()

  await recordLink.press('Enter')
  const nameInput = page.getByRole('textbox', { name: 'Name', exact: true })
  const urlInput = page.getByRole('textbox', { name: 'Base URL', exact: true })
  const save = page.getByRole('button', { name: 'Save', exact: true })
  await expect(nameInput).toHaveValue(name)
  await expect(urlInput).toHaveValue(baseUrl)
  const expectedPageTitle = 'Receipt saved'
  await page.getByRole('textbox', { name: 'Expected page title (Optional)' }).fill(expectedPageTitle)
  await save.click()
  await expect(page).toHaveURL(`/settings/environments?project=${targetProjectId}`)
  const edited = await prisma.environment.findUniqueOrThrow({ where: { id: record.id } })
  expect(edited.expectedPageTitle).toBe(expectedPageTitle)

  await page.goto(`/environments/create?project=${targetProjectId}`)
  await nameInput.fill(name)
  await urlInput.fill(baseUrl)
  await save.click()
  await expect(page.getByText(/an environment with this name already exists/i).first()).toBeVisible()

  await page.goto(savedChat)
  const composer = page.getByRole('textbox', { name: 'Message the assistant' })
  await composer.fill(create)
  await composer.press('Enter')
  await expect(page.getByText(/an environment with this name already exists/i).first()).toBeVisible()
  expect(await prisma.environment.count({ where: { targetProjectId, name } })).toBe(1)

  const renamed = await ask(`Rename environment "${name}" at "${baseUrl}" to "${nextName}"`)
  await expect(renamed.locator(`a[href="${editor}"]`)).toBeVisible()
  const readRecord = () => prisma.environment.findUniqueOrThrow({ where: { id: record.id } })
  const updated = await readRecord()
  expect(updated).toMatchObject({
    id: record.id,
    targetProjectId,
    name: nextName,
    baseUrl,
    expectedPageTitle,
    scopeVersion: edited.scopeVersion + 1,
  })
  // A rejected turn does not append a transcript message. Stale and foreign requests must also leave the
  // canonical row byte-for-byte unchanged.
  for (const content of [
    `Rename environment "${name}" at "${foreignUrl}" to "Wrong scope"`,
    `Rename environment "${name}" at "${baseUrl}" to "Stale name"`,
  ]) {
    await page.reload()
    await composer.fill(content)
    await composer.press('Enter')
    await expect(
      page
        .getByRole('alert')
        .filter({ hasText: 'The named environment and URL must identify one active environment in this project.' }),
    ).toBeVisible()
    expect(await prisma.projectConversationMessage.count({ where: { conversationId, content } })).toBe(0)
  }
  expect(await readRecord()).toEqual(updated)

  const found = await ask(`Find environments named ${nextName}`)
  await found.locator(`a[href="${editor}"]`).press('Enter')
  await expect(nameInput).toHaveValue(nextName)
  await expect(page.getByRole('textbox', { name: 'Expected page title (Optional)' })).toHaveValue(expectedPageTitle)

  await page.goto(`/environments/modify/${foreign.id}?project=${targetProjectId}`)
  await expectMissingEnvironment(page)
  expect(await prisma.environment.findUniqueOrThrow({ where: { id: foreign.id } })).toEqual(foreign)
  expect(await prisma.testRun.count({ where: { targetProjectId } })).toBe(0)
})
