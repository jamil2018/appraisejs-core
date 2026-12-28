import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { authorScenario, fresh, inspect, plan, send, workspace } from './helpers/project-memory'

const moduleName = 'Authentication'
const property = 'SSO eligibility'
const initial = 'Organization-approved users only'
const revised = 'Organization administrators only'
const personal = 'SSO unavailable for personal accounts'
const firstTitle = 'Check organization SSO access'
const updatedTitle = 'Check SSO after organization approval'

// Public, inert controls. This browser check only verifies the fixture.
// The Journey engine gets no evidence or permissions from it.
function signInFixture() {
  return createServer((req, res) => {
    if (req.method !== 'GET' || !['/organizations', '/personal'].includes(req.url ?? ''))
      return res.writeHead(404).end()
    const organization = req.url === '/organizations'
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end(`<title>Topology</title>
      <main><h1>${organization ? 'Organization' : 'Personal'} sign in</h1>
      <button>Email and password</button><button>OAuth</button>
      <button ${organization ? '' : 'disabled'}>Sign in with SSO</button></main>`)
  })
}

async function editScenario(page: Page) {
  await page.getByRole('button', { name: 'Actions for ' + firstTitle, exact: true }).click()
  await page.getByRole('menuitem', { name: 'Edit', exact: true }).click()
  await page.getByRole('textbox', { name: 'Title' }).fill(updatedTitle)
  await page.getByRole('button', { name: /Continue/ }).click()
  await page.getByRole('button', { name: 'Save test case' }).click()
  await expect(page).toHaveURL(/\/test-cases\?project=/)
  await expect(page.getByText(updatedTitle, { exact: true }).filter({ visible: true }).first()).toBeVisible()
}

const button = (panel: Locator, name: string) => panel.getByRole('button', { name, exact: true })
const field = (panel: Locator, name: string) => panel.getByRole('textbox', { name, exact: true })
const entry = (panel: Locator, id: string) => panel.locator(`[data-memory-id="${id}"]`)
const current = (panel: Locator) => panel.getByRole('list', { name: 'Current project memory' })
const claims = (panel: Locator) => current(panel).locator('[data-memory-kind="ASSERTION"]')
const organization = (panel: Locator) => claims(panel).filter({ hasText: '/organizations' })

async function memoryId(row: Locator) {
  await expect(row).toHaveCount(1)
  const id = await row.getAttribute('data-memory-id')
  if (!id) throw new Error('Missing memory reference')
  return id
}

async function choose(panel: Locator, label: string, option: string | RegExp) {
  await panel.getByRole('combobox', { name: label, exact: true }).click()
  const page = panel.page()
  const item =
    typeof option === 'string'
      ? page.locator(`[role="option"][data-value="${option}"]`)
      : page.getByRole('option', { name: option })
  const id = await item.getAttribute('data-value')
  if (!id) throw new Error('Missing source reference')
  await item.click()
  return id
}

async function save(panel: Locator, provisional = false) {
  await button(panel, provisional ? 'Save provisional' : 'Confirm assertion').click()
  await expect(button(panel, 'Browse')).toHaveAttribute('aria-pressed', 'true')
  await expect(panel.getByRole('alert')).toHaveCount(0)
}

async function correct(panel: Locator, predecessor: string, value: string, source: RegExp) {
  await button(panel, 'Record').click()
  await choose(panel, 'Corrects', predecessor)
  await choose(panel, 'Source', source)
  await expect(field(panel, 'Route')).toHaveValue('/organizations')
  await field(panel, 'Value').fill(value)
  await save(panel)
  const row = organization(panel)
  await expect(row).toContainText(value)
  await expect(row).toHaveAttribute('data-memory-status', 'ESTABLISHED')
  await row.getByText('Provenance', { exact: true }).click()
  await expect(row.locator('dl')).toContainText(predecessor)
  return memoryId(row)
}

async function fillClaim(panel: Locator, route: string, attribute: string, value: string) {
  if (route) await field(panel, 'Route').fill(route)
  await field(panel, 'Subject').fill(moduleName)
  await field(panel, 'Property').fill(attribute)
  await field(panel, 'Value').fill(value)
}

async function testIntent(page: Page, project: string) {
  await authorScenario(page, project, firstTitle, '/organizations', moduleName)
  const panel = await inspect(page)
  const testRow = current(panel).locator('[data-memory-kind="TEST"]')
  await expect(testRow).toContainText(firstTitle)
  await expect(testRow).toContainText('/organizations')
  await expect(testRow).toContainText('Test intent only')
  const previous = await memoryId(testRow)
  await button(panel, 'Record').click()
  await choose(panel, 'Source', previous)
  await fillClaim(panel, '', 'Access review', 'Invitation might be required')
  await save(panel, true)
  const inference = current(panel).locator('[data-memory-kind="INFERENCE"]')
  await expect(inference).toHaveAttribute('data-memory-status', 'PROVISIONAL')
  await expect(inference).toContainText('Reverify')
  const linked = await memoryId(inference)
  await page.keyboard.press('Escape')
  await editScenario(page)
  await inspect(page)
  await expect(testRow).toContainText(updatedTitle)
  const active = await memoryId(testRow)
  expect(active).not.toEqual(previous)
  await panel.getByText(/^History \(/).click()
  for (const id of [previous, linked]) {
    await expect(entry(panel, id)).toBeVisible()
    await expect(entry(panel, id)).toHaveAttribute('data-memory-fresh', 'false')
  }
  console.log('Retired test intent and inference', { previous, linked, active })
  return active
}

const question = 'Topology supports email and password and OAuth. SSO is for organization-approved users only.'
const lookup = 'Who can use single sign-on here?'

async function establish(page: Page, project: string) {
  await page.goto(fresh(project))
  await send(page, question, 'Message received.')
  const panel = await inspect(page)
  await expect(claims(panel)).toHaveCount(0)
  await button(panel, 'Ask').click()
  await field(panel, 'Route').fill('/organizations')
  const source = await choose(panel, 'Use a Chat message', /Topology supports/)
  await expect(field(panel, 'Question')).toHaveValue(question)
  await expect(panel.getByRole('checkbox', { checked: true })).toHaveCount(0)
  await expect(button(panel, 'Send')).toHaveCount(0)
  await button(panel, 'Authorize once').click()
  await button(panel, 'Send').click()
  await button(panel, 'Review proposal').click()
  await expect(field(panel, 'Subject')).toHaveValue(moduleName)
  await expect(field(panel, 'Property')).toHaveValue(property)
  await expect(field(panel, 'Value')).toHaveValue(initial)
  await expect(field(panel, 'Route')).toHaveValue('/organizations')
  await expect(panel.getByRole('combobox', { name: 'Source' })).toContainText('Topology supports')
  await save(panel)
  const row = organization(panel)
  await expect(row).toHaveAttribute('data-memory-status', 'ESTABLISHED')
  const first = await memoryId(row)
  await row.getByText('Provenance', { exact: true }).click()
  await expect(row.locator('dl')).toContainText(source)
  await expect(row.getByRole('link', { name: 'View source' })).toHaveAttribute('href', /\/conversations\//)
  // An identical save linked to the very same message must not add corroboration.
  await button(panel, 'Record').click()
  await choose(panel, 'Source', source)
  await fillClaim(panel, '/organizations', property, initial)
  await save(panel)
  expect(await memoryId(row)).toBe(first)
  await page.keyboard.press('Escape')
  await send(
    page,
    'A correction for the organization page. Limit SSO to organization administrators only.',
    'Message received.',
  )
  await inspect(page)
  const second = await correct(panel, first, revised, /A correction/)
  await page.keyboard.press('Escape')
  await send(page, 'Restore organization SSO for each organization-approved user.', 'Message received.')
  await inspect(page)
  const latest = await correct(panel, second, initial, /Restore organization/)
  expect(new Set([first, second, latest]).size).toBe(3)
  await button(panel, 'Record').click()
  await fillClaim(panel, '/personal', property, personal)
  await save(panel)
  const personalId = await memoryId(claims(panel).filter({ hasText: personal }))
  return { first, second, latest, personalId }
}

async function request(panel: Locator, route: string, ids: string[], excluded: string[], expected: string) {
  await button(panel, 'Ask').click()
  await field(panel, 'Question').fill(lookup)
  await expect(panel.locator('[data-memory-kind="ASSERTION"]')).toHaveCount(0)
  await field(panel, 'Route').fill(route)
  await expect(button(panel, 'Send')).toHaveCount(0)
  for (const id of excluded) await expect(entry(panel, id)).toHaveCount(0)
  for (const id of ids) {
    const check = entry(panel, id).getByRole('checkbox')
    await expect(check).not.toBeChecked()
    await check.click()
  }
  await button(panel, 'Authorize once').click()
  if (panel.page().url().includes('/conversations/new') && ids.length) {
    await button(panel, 'Revoke').click()
    await expect(button(panel, 'Send')).toHaveCount(0)
    await button(panel, 'Authorize once').click()
  }
  await button(panel, 'Send').click()
  const advice = panel.getByRole('region', { name: 'Design advice' })
  await expect(advice).toContainText(expected)
  await expect(button(panel, 'Send')).toHaveCount(0)
  const text = await advice.innerText()
  for (const id of ids) expect(text).toContain(id)
  for (const id of excluded) expect(text).not.toContain(id)
  expect(text).not.toContain(revised)
  expect(text).not.toContain(updatedTitle)
  console.log('Topology scripted provider response', { route, ids, text })
  return text
}

test('Topology keeps sign-in intent scoped across corrections, Chat and Journey planning', async ({
  page,
  baseURL,
}, info) => {
  test.setTimeout(900_000)
  const target = signInFixture()
  target.listen(0, '127.0.0.1')
  await once(target, 'listening')
  try {
    const origin = 'http://127.0.0.1:' + (target.address() as AddressInfo).port
    const signIn = page.getByRole('button', { name: 'Sign in with SSO' })
    await page.goto(origin + '/organizations')
    await expect(signIn).toBeEnabled()
    await page.goto(origin + '/personal')
    await expect(signIn).toBeDisabled()
    const suffix = randomUUID().slice(0, 8)
    const project = await workspace('Topology ' + suffix, origin, moduleName)
    const otherName = 'Independent ' + suffix
    const other = await workspace(otherName, origin, moduleName)
    await page.context().addCookies([{ name: 'appraise-active-project', value: project, url: baseURL! }])
    const intent = await testIntent(page, project)
    const { first, second, latest, personalId } = await establish(page, project)
    console.log('Topology project and assertion revisions', { project, other, first, second, latest, personalId })

    await page.goto(fresh(project))
    await page.reload()
    const panel = await inspect(page)
    await expect(claims(panel)).toHaveCount(2)
    await expect(panel).toContainText('Multiple pages match')
    await expect(entry(panel, latest)).toHaveAttribute('data-memory-status', 'ESTABLISHED')
    await panel.getByText(/^History \(/).click()
    for (const id of [first, second]) await expect(entry(panel, id)).toHaveAttribute('data-memory-status', 'SUPERSEDED')
    await panel.screenshot({ path: info.outputPath('topology-history.png') })
    const expected = moduleName + ' · ' + property + ' · '
    const chat = await request(
      panel,
      '/organizations',
      [latest, intent],
      [personalId, first, second],
      expected + initial,
    )
    expect(chat).not.toContain(personal)
    expect(chat).toContain('Authentication · Test intent · Authored case')
    await panel.screenshot({ path: info.outputPath('topology-chat.png') })
    await panel.getByRole('region', { name: 'Design advice' }).screenshot({ path: info.outputPath('chat-answer.png') })

    await page.goto(plan(project))
    await inspect(page)
    const journey = await request(
      panel,
      '/organizations',
      [latest, intent],
      [personalId, first, second],
      expected + initial,
    )
    expect(journey).toEqual(chat)
    await panel.screenshot({ path: info.outputPath('topology-journey.png') })
    await panel
      .getByRole('region', { name: 'Design advice' })
      .screenshot({ path: info.outputPath('journey-answer.png') })
    await button(panel, 'Browse').click()
    const alternative = await request(
      panel,
      '/personal',
      [personalId],
      [latest, first, second, intent],
      expected + personal,
    )
    expect(alternative).not.toContain(initial)

    await page.goto(fresh(project))
    await page.getByRole('link', { name: 'New chat in ' + otherName, exact: true }).click()
    await expect(page).toHaveURL(fresh(other))
    await inspect(page)
    await expect(panel.locator('[data-memory-id]')).toHaveCount(0)
    const empty = await request(panel, '/organizations', [], [latest, personalId, intent], 'No eligible evidence')
    expect(empty).not.toContain(initial)
    expect(empty).not.toContain(personal)
  } catch (error) {
    console.log((await page.locator('body').innerText()).slice(-1800))
    await page.screenshot({ path: info.outputPath('topology-failure.png') })
    throw error
  } finally {
    target.close()
  }
})

test('a tentative Chat observation can inform a Journey without granting an expectation', async ({
  page,
  baseURL,
}, info) => {
  const project = await workspace('Invitations ' + randomUUID().slice(0, 8), 'http://127.0.0.1:31777', moduleName)
  console.log('Invitation project', project)
  await page.context().addCookies([{ name: 'appraise-active-project', value: project, url: baseURL! }])
  await page.goto(fresh(project))
  const note = 'An invitation screen came up before SSO. I may need a team invitation.'
  await send(page, note, 'Message received.')
  const panel = await inspect(page)
  await button(panel, 'Ask').click()
  await field(panel, 'Route').fill('/teams')
  const message = await choose(panel, 'Use a Chat message', /An invitation screen/)
  await button(panel, 'Authorize once').click()
  await button(panel, 'Send').click()
  await button(panel, 'Review proposal').click()
  await expect(button(panel, 'Confirm assertion')).toHaveCount(0)
  await save(panel, true)
  const inferred = current(panel).locator('[data-memory-kind="INFERENCE"]')
  await expect(inferred).toHaveAttribute('data-memory-status', 'PROVISIONAL')
  await inferred.getByText('Provenance', { exact: true }).click()
  await expect(inferred.locator('dl')).toContainText(message)
  const id = await memoryId(inferred)
  await page.goto(plan(project))
  await inspect(page)
  await button(panel, 'Ask').click()
  await field(panel, 'Route').fill('/teams')
  await field(panel, 'Question').fill('How should we test sign-in?')
  await entry(panel, id).getByRole('checkbox').click()
  await button(panel, 'Authorize once').click()
  await button(panel, 'Send').click()
  const answer = panel.getByRole('region', { name: 'Design advice' })
  await expect(answer).toContainText('Invitation may be required')
  await expect(answer).toContainText('Clarify')
  await expect(answer).not.toContainText('Suggested checks')
  await answer.screenshot({ path: info.outputPath('inference.png') })
})
