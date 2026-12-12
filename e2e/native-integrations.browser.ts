import { expect, test, type Locator, type Page } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import prisma from '../src/config/db-config'
import { saveGithubSetupPreference } from '../src/services/github-setup/preferences'
import { setupNativeFixture } from './helpers/github-native-fixture'

const hub = '/collaboration'
const repository = hub + '/repository'
const changes = hub + '/changes'
const ci = '/test-runs/ci'
const fixtureDirectory = process.env.APPRAISE_NATIVE_GH_FIXTURE!
const captureOnly = process.env.APPRAISE_NATIVE_CAPTURE_ONLY === '1'

let fixture: Awaited<ReturnType<typeof setupNativeFixture>>

function scoped(path: string, id = fixture.a.id) {
  return path + (path.includes('?') ? '&' : '?') + 'project=' + id
}

async function connect(page: Page) {
  await page.getByRole('button', { name: 'Verify GitHub read access', exact: true }).click()
  await expect(
    page.getByRole('main').getByRole('status').getByText('Repository and branch verified from this host.'),
  ).toBeVisible()
}

async function openDetails(summary: Locator) {
  await expect(summary).toBeVisible()
  if ((await summary.locator('..').getAttribute('open')) === null) await summary.press('Enter')
}

async function openHunkNotes(file: Locator) {
  for (const summary of await file.getByText('Hunk feedback', { exact: true }).all()) await openDetails(summary)
}

test.beforeAll(async () => {
  fixture = await setupNativeFixture(fixtureDirectory, test.info().workerIndex)
})
test.afterAll(() => prisma.$disconnect())

test.beforeEach(async ({ page, context, baseURL }) => {
  await context.addCookies([{ name: 'appraise-active-project', value: fixture.b.id, url: baseURL! }])
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await page.addInitScript(() => localStorage.setItem('theme', 'light'))
  await context.route('**/*', route =>
    new URL(route.request().url()).origin === new URL(baseURL!).origin ? route.continue() : route.abort(),
  )
})

test('connects the registered checkout explicitly and tracks the exact Actions attempt', async ({ page }) => {
  test.skip(captureOnly, 'The comparator run captures only equivalent visuals.')
  const { a, b, change, requests, gitReads } = fixture
  const before = await requests()
  const gitBefore = await gitReads()
  await page.goto(scoped(hub))
  await expect(page.getByRole('heading', { name: 'Integrations' })).toBeVisible()
  await expect(page.getByRole('main').getByRole('link', { name: /Repository/ })).toBeVisible()
  expect(await requests()).toEqual(before)
  expect(await gitReads()).toBe(gitBefore)

  await page.goto(scoped(hub + '/export-ci'))
  await expect(page.getByRole('region', { name: 'Download tests' })).toContainText('standalone Playwright ZIP')
  await expect(page.getByRole('link', { name: 'GitHub Actions status in Test Runs' })).toBeVisible()
  expect(await requests()).toEqual(before)

  await page.goto(scoped('/test-runs'))
  await page.getByRole('link', { name: 'GitHub Actions status' }).click()
  await expect(
    page.getByRole('main').getByRole('status').getByText('Connect this project’s repository', { exact: false }),
  ).toBeVisible()
  await page.getByRole('link', { name: 'Open Repository' }).click()
  await openDetails(page.getByText('Checkout details', { exact: true }))
  await expect(page.getByText(a.checkout, { exact: true })).toBeVisible()
  await expect(page.getByText('feature/review', { exact: true })).toBeVisible()
  expect(await requests()).toEqual(before)

  await change({ mode: 'signed-out' })
  await page.getByRole('button', { name: 'Verify GitHub read access' }).click()
  await expect(page.getByRole('main').getByRole('alert')).toContainText('gh auth login --hostname github.com')
  await change({ mode: 'online', status: 'none', attempt: 1 })
  await connect(page)
  await expect(page.getByRole('main').getByRole('status')).toContainText('fixture-org/alpha · Private · main · octocat')
  await expect(page.getByRole('main').getByRole('status')).toContainText('permissions are checked separately')
  await openDetails(page.getByText('GitHub & CI links', { exact: true }))
  await page.getByRole('link', { name: 'GitHub Actions status' }).click()
  await expect(page.getByRole('main').getByRole('status')).toContainText('No manual Appraise workflow run')
  await expect(page.getByText(a.repository, { exact: true })).toBeVisible()
  await page.getByText('Resolved revision', { exact: true }).click()
  await expect(page.getByText(a.head, { exact: true })).toBeVisible()
  await change({ status: 'queued' })
  await page.getByRole('link', { name: 'Check current revision' }).click()
  await expect(page.getByText('Queued', { exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Run 722 · Attempt 1' }).click()
  await expect(page.getByRole('main').getByRole('status')).toHaveText('Queued')
  const exact = page.url()
  const exactLink = page.getByRole('link', { name: 'Open exact attempt on GitHub' })
  await expect(exactLink).toHaveAttribute('href', 'https://github.com/' + a.repository + '/actions/runs/722/attempts/1')

  for (const [status, label] of [
    ['in_progress', 'In progress'],
    ['success', 'Passed'],
    ['failure', 'Failed'],
  ] as const) {
    await change({ status })
    await page.getByRole('link', { name: 'Recheck this attempt' }).click()
    await expect(page.getByRole('main').getByRole('status')).toHaveText(label)
    expect(page.url()).toBe(exact)
  }
  await change({ attempt: 2, status: 'success' })
  await page.getByRole('link', { name: 'Recheck this attempt' }).click()
  await expect(page.getByRole('main').getByRole('status')).toHaveText('Failed')
  await page.getByRole('link', { name: 'Check current revision' }).click()
  await page.getByRole('link', { name: 'Run 722 · Attempt 2' }).click()
  await expect(page.getByRole('main').getByRole('status')).toHaveText('Passed')
  const secondAttempt = page.url()
  await page.getByRole('link', { name: 'Previous attempt' }).click()
  await expect(page.getByRole('main').getByRole('status')).toHaveText('Failed')
  expect(page.url()).toBe(exact)

  await change({ otherRun: 'queued' })
  await page.getByRole('link', { name: 'Check current revision' }).click()
  await expect(page.getByText('Multiple runs match this revision.', { exact: false })).toBeVisible()
  const olderSelection = page.getByRole('link', { name: 'Run 811 · Attempt 1' })
  const newSelection = page.getByRole('link', { name: 'Run 722 · Attempt 2' })
  const pending = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const transport = Promise.withResolvers<void>()
  const slowRoute = (url: URL) => url.pathname === ci && url.searchParams.get('run') === '811'
  await page.route(
    slowRoute,
    async route => {
      try {
        const response = await route.fetch()
        expect(response.ok()).toBe(true)
        const body = await response.text()
        expect(body).toContain('Queued')
        expect(body).toContain('811')
        pending.resolve()
        await release.promise
        await route.fulfill({ response, body })
        transport.resolve()
      } catch (error) {
        pending.reject(error)
        transport.reject(error)
      }
    },
    { times: 1 },
  )
  try {
    await olderSelection.click({ noWaitAfter: true })
    await pending.promise
    await newSelection.click({ noWaitAfter: true })
    await expect(page).toHaveURL(secondAttempt)
    await expect(page.getByRole('main').getByRole('status')).toHaveText('Passed')
  } finally {
    release.resolve()
  }
  await transport.promise
  await expect(page).toHaveURL(secondAttempt)
  await expect(page.getByRole('main').getByRole('status')).toHaveText('Passed')
  await page.getByRole('link', { name: 'Check current revision' }).click()
  await olderSelection.click()
  await expect(page.getByRole('main').getByRole('status')).toHaveText('Queued')
  await expect(exactLink).toHaveAttribute('href', 'https://github.com/' + a.repository + '/actions/runs/811/attempts/1')
  await page.goto(exact)
  await expect(page.getByRole('main').getByRole('status')).toHaveText('Failed')
  await page.goto(secondAttempt)
  await expect(page.getByRole('main').getByRole('status')).toHaveText('Passed')
  await change({ otherRun: undefined })

  for (const [mode, message] of [
    ['offline', 'host could not reach GitHub'],
    ['signed-out', 'session could not be verified'],
    ['not-registered', 'is not registered in GitHub Actions'],
  ] as const) {
    await change({ mode })
    await page.reload()
    await expect(page.getByRole('main').getByRole('status')).toContainText(message)
    await expect(exactLink).toHaveCount(0)
  }
  await change({ mode: 'online' })

  const missingProject = new URL(exact)
  missingProject.searchParams.delete('project')
  const count = (await requests()).length
  await page.goto(missingProject.toString())
  await expect(page.getByRole('main').getByRole('status')).toContainText('No result link is available')
  expect(await requests()).toHaveLength(count)

  await page.goto(scoped(repository, b.id))
  await openDetails(page.getByText('Checkout details', { exact: true }))
  await expect(page.getByText(b.checkout, { exact: true })).toBeVisible()
  await expect(page.getByText(a.repository, { exact: true })).toHaveCount(0)
  await connect(page)
  const foreign = new URL(exact)
  foreign.searchParams.set('project', b.id)
  await page.goto(foreign.toString())
  await expect(page.getByRole('main').getByRole('status')).toContainText('no longer matches the current connection')
  await expect(exactLink).toHaveCount(0)
  await page.getByRole('link', { name: 'Check current revision' }).click()
  await expect(page.getByText(b.repository, { exact: true })).toBeVisible()

  expect(await prisma.collaborationBinding.count({ where: { targetProjectId: { in: [a.id, b.id] } } })).toBe(0)
  expect((await requests()).every(request => request.method === 'GET' && request.cwd === '/')).toBe(true)
})

test('reviews local staged and working text with revision-bound drafts and explicit Chat send', async ({ page }) => {
  test.skip(captureOnly, 'The comparator run captures only equivalent visuals.')
  const { a, b, requests, gitReads } = fixture
  const before = await requests()
  const index = a.git('ls-files', '--stage')
  const notes = page.getByRole('textbox', { name: /^Draft feedback for/ })
  const mark = page.getByRole('checkbox', { name: 'Mark as viewed' })
  const openFile = async () => {
    const summary = page.locator('summary').filter({ hasText: /^review\.txt .*Modified/ })
    await openDetails(summary)
    await openHunkNotes(summary.locator('..'))
  }
  const chat = page.getByRole('link', { name: 'Open review chat' })
  await page.setViewportSize({ width: 320, height: 900 })
  await page.goto(scoped(changes))
  await openFile()
  expect(await gitReads()).toContain(a.checkout)
  await openDetails(page.getByText('Review tools', { exact: true }))
  await expect(page.getByText('Agent review for Git diffs is unavailable.', { exact: false })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Request review' })).toHaveCount(0)
  await expect(page.getByText('+<b>Working preview</b>', { exact: true })).toBeVisible()
  await expect(page.locator('pre b')).toHaveCount(0)
  await expect(page.getByText('untracked.txt')).toHaveCount(0)
  await expect(page.getByText('private fixture text excluded from review')).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  await mark.press('Space')
  await expect(mark).toBeChecked()
  await notes.fill('Check the working behavior.')
  await page.reload()
  await openFile()
  await expect(mark).toBeChecked()
  await expect(notes).toHaveValue('Check the working behavior.')

  const stagedMode = page.getByRole('link', { name: 'Staged', exact: true })
  await stagedMode.press('Enter')
  await expect(stagedMode).toHaveAttribute('aria-current', 'page')
  await openFile()
  await expect(page.getByText('+staged preview', { exact: true })).toBeVisible()
  await expect(page.getByText('+<b>Working preview</b>', { exact: true })).toHaveCount(0)
  await expect(notes).toHaveValue('')
  const workingMode = page.getByRole('link', { name: 'Working tree', exact: true })
  await workingMode.press('Enter')
  await expect(workingMode).toHaveAttribute('aria-current', 'page')
  await openFile()
  await expect(notes).toHaveValue('Check the working behavior.')
  await chat.click()

  const staleUrl = page.url()
  const draft = page.getByRole('textbox', { name: 'Message' })
  await expect(draft).toHaveValue('Check the working behavior.')
  expect(await prisma.projectConversation.count({ where: { targetProjectId: a.id } })).toBe(0)
  await writeFile(a.file, 'new revision\n')
  await page.getByRole('button', { name: 'Save note in Chat' }).click()
  await expect(page.getByText('The checkout changed. Return to Changes and reopen the review draft.')).toBeVisible()
  expect(await prisma.projectConversation.count({ where: { targetProjectId: a.id } })).toBe(0)
  const foreign = new URL(staleUrl)
  foreign.searchParams.set('project', b.id)
  await page.goto(foreign.toString())
  await expect(
    page.getByRole('main').getByRole('status').filter({ hasText: 'stale or unavailable for this project' }),
  ).toBeVisible()
  await expect(draft).toHaveCount(0)

  await page.goto(scoped(changes))
  await expect(page.getByRole('main').getByRole('status')).toContainText('Revision changed')
  await openFile()
  await expect(mark).not.toBeChecked()
  await expect(notes).toHaveValue('')
  const typedFeedback = 'Create an environment named Fixture with base URL https://fixture.invalid'
  const remove = page.getByRole('button', { name: 'Removed line 1', exact: true })
  await remove.press('Enter')
  await expect(remove).toHaveAttribute('aria-expanded', 'true')
  const lineNote = page.getByRole('textbox', { name: 'Line feedback for Removed line 1' })
  await expect(lineNote).toBeFocused()
  await lineNote.fill(typedFeedback)
  await page.getByRole('link', { name: 'Open line note in Chat' }).click()
  await expect(draft).toHaveValue(typedFeedback)
  await expect(page.getByText('review.txt · Removed line 1', { exact: true })).toBeVisible()
  const sentRevision = new URL(page.url()).searchParams.get('revision')!
  const literalFeedback = typedFeedback + '/review'
  await draft.fill(literalFeedback)
  await expect(draft).toHaveValue(literalFeedback)
  const save = page.waitForResponse(
    response => new URL(response.url()).pathname === '/conversations/new' && response.request().method() === 'POST',
  )
  await page.getByRole('button', { name: 'Save note in Chat' }).click()
  expect((await save).ok()).toBe(true)
  const transcript = page.getByRole('list', { name: 'Messages' })
  await expect(transcript.getByText(literalFeedback)).toBeVisible()
  await expect(transcript.getByText(/Saved review notes for review.txt at/)).toBeVisible()
  await expect(transcript).toContainText('Review revision ' + sentRevision)
  await expect(transcript).toContainText('Removed line 1')
  expect(await prisma.projectConversation.count({ where: { targetProjectId: b.id } })).toBe(0)
  expect(await prisma.environment.count({ where: { targetProjectId: a.id } })).toBe(0)
  expect(a.git('ls-files', '--stage')).toBe(index)
  expect(a.git('rev-parse', 'HEAD')).toBe(a.head)
  expect(await requests()).toEqual(before)
  await writeFile(a.file, '<b>Working preview</b>\n')
})

test('reads a same-repository pull request and refuses a fork without loading its contents', async ({ page }) => {
  test.skip(captureOnly, 'The comparator run captures only equivalent visuals.')
  const { a, change, requests } = fixture
  const input = page.getByRole('textbox', { name: 'Pull request number' })
  await page.goto(scoped(repository))
  if (await page.getByRole('button', { name: 'Verify GitHub read access', exact: true }).isVisible())
    await connect(page)
  await page.goto(scoped(changes))
  await page.getByRole('link', { name: 'Review GitHub branch' }).click()
  const comparison = page.getByRole('region', { name: 'GitHub branch', exact: true })
  await expect(comparison).toContainText('The local and GitHub branch tips match.')
  await expect(comparison.getByRole('link', { name: 'Review pull request in AppraiseJS' })).toBeVisible()
  await page.getByRole('link', { name: 'Back to Changes' }).click()
  await change({ pullHead: a.head, checkResult: 'failure' })
  await input.fill('17')
  await page.getByRole('button', { name: 'Open pull request' }).click()
  await expect(page.getByRole('heading', { name: 'Refine review filters' })).toBeVisible()
  const savedPull = page.url()
  expect(new URL(savedPull).searchParams.get('pullScope')).toMatch(/^[a-f0-9]{64}$/)
  await page.getByText(/review\.txt · modified/i).click()
  await expect(page.getByText('+Hosted preview', { exact: true })).toBeVisible()
  await page.getByText('Comments', { exact: true }).click()
  await expect(page.getByText('Fixture discussion.', { exact: true })).toBeVisible()
  await expect(page.getByText('Fixture inline comment.', { exact: true })).toBeVisible()
  await page.getByText('Check runs for this PR head', { exact: true }).click()
  await expect(page.getByText('Fixture checks · failure', { exact: true })).toBeVisible()
  await expect(page.getByText('See GitHub for required checks and merge readiness.', { exact: true })).toBeVisible()
  await openDetails(page.getByText('Revision details', { exact: true }))
  await expect(page.getByText('HEAD', { exact: true }).locator('..')).toContainText(a.head)
  await expect(page.getByRole('link', { name: 'Open on GitHub' })).toHaveAttribute(
    'href',
    'https://github.com/' + a.repository + '/pull/17',
  )
  await expect(page.getByRole('link', { name: 'Open review chat' })).toHaveCount(0)
  await openDetails(page.getByText('Hunk feedback', { exact: true }))
  const notes = page.getByRole('textbox', { name: /^Draft feedback for/ })
  await notes.fill('A private hosted review draft.')
  await change({ pullHead: 'e'.repeat(40) })
  await page.getByRole('link', { name: 'Refresh pull request' }).click()
  await expect(page.getByRole('main').getByRole('status')).toContainText('Revision changed')
  await page.getByText(/review\.txt · modified/i).click()
  await openDetails(page.getByText('Hunk feedback', { exact: true }))
  await expect(notes).toHaveValue('')
  await change({ pullHead: 'f'.repeat(40), checkResult: 'success' })

  const before = (await requests()).length
  const fork = new URL(savedPull)
  fork.searchParams.set('pr', '18')
  await page.goto(fork.toString())
  await expect(page.getByRole('main').getByRole('status')).toContainText(
    'requires a pull request from the connected repository',
  )
  expect((await requests()).slice(before).map(request => request.endpoint)).toEqual([
    'user',
    'repos/' + a.repository,
    'repos/' + a.repository + '/pulls/18',
  ])
  a.git('remote', 'set-url', 'origin', 'https://github.com/' + fixture.b.repository + '.git')
  await page.goto(scoped(repository))
  await page.getByRole('button', { name: 'Recheck GitHub read access', exact: true }).click()
  await expect(page.getByText('Repository and branch verified from this host.')).toBeVisible()
  const afterRecheck = (await requests()).length
  await page.goto(savedPull)
  await expect(page.getByRole('main').getByRole('status')).toContainText('repository connection changed')
  expect(await requests()).toHaveLength(afterRecheck)
  a.git('remote', 'set-url', 'origin', 'https://github.com/' + a.repository + '.git')
  expect((await requests()).every(request => request.method === 'GET')).toBe(true)
})

test('captures the same configured repository, local changes and exact attempt in both builds', async ({
  page,
}, testInfo) => {
  const { a, change } = fixture
  await saveGithubSetupPreference(
    {
      id: a.id,
      canonicalPath: a.checkout,
      canonicalIdentity: a.canonicalIdentity,
      normalizedRemoteOrigin: null,
      displayName: 'Native integration fixture',
      kind: 'LOCAL_WORKSPACE',
      source: 'url',
    },
    {
      repository: a.repository,
      repositoryId: a.repositoryId,
      branch: 'main',
      account: 'octocat',
      accountId: 42,
    },
  )
  await change({ mode: 'online', status: 'success', attempt: 2 })
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  for (const [viewport, width, height] of [
    ['desktop', 1440, 900],
    ['narrow', 320, 900],
  ] as const) {
    await page.setViewportSize({ width, height })
    for (const [name, route] of [
      ['repository', repository],
      ['changes', changes],
      ['actions', ci],
    ] as const) {
      await page.goto(scoped(route))
      if (name === 'actions') {
        await page.getByRole('link', { name: 'Run 722 · Attempt 2' }).click()
        await expect(page.getByRole('link', { name: 'Open exact attempt on GitHub' })).toHaveAttribute(
          'href',
          'https://github.com/' + a.repository + '/actions/runs/722/attempts/2',
        )
        await expect(page.getByText('Passed', { exact: true })).toBeVisible()
      }
      if (name === 'changes' && (await page.getByText(/review\.txt · Modified/i).count()))
        await page.getByText(/review\.txt · Modified/i).click()
      await expect(page.locator('[data-page-transition]')).toHaveCSS('opacity', '1')
      await expect(page.getByRole('main')).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      await page.screenshot({
        path: testInfo.outputPath(name + '-' + viewport + '.png'),
        animations: 'disabled',
        fullPage: true,
      })
    }
  }
  expect(errors).toEqual([])
})

/**
 * The index changes between the two working previews while HEAD and the file stay fixed.
 * In particular, the surviving third edit takes the old first hunk's position in the UI.
 */
test('keeps feedback on its original snapshot when only one unstaged hunk is staged', async ({ page }) => {
  test.skip(captureOnly, 'The comparator run captures only equivalent visuals.')
  const { a, b, requests } = fixture
  const countBefore = await prisma.projectConversation.count({ where: { targetProjectId: b.id } })
  const callsBefore = await requests()
  const name = 'multi-hunk.txt'
  const path = join(b.checkout, name)
  const lines = Array.from({ length: 32 }, (_, index) => 'Fixture line ' + (index + 1))
  const source = (edits: Record<number, string>) => lines.map((line, index) => edits[index] ?? line).join('\n') + '\n'
  const first = { 2: 'First change' }
  const second = { 13: 'Second change', 14: 'Second change' }
  const third = { 24: 'Third change' }

  await writeFile(path, source({}))
  b.git('add', '--', name)
  b.git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'Add multi-hunk fixture file',
    '--',
    name,
  )
  await writeFile(path, source(first))
  b.git('add', '--', name)
  const originalIndex = b.git('rev-parse', ':' + name)
  const head = b.git('rev-parse', 'HEAD')
  await writeFile(path, source({ ...first, ...second, ...third }))
  const workingBytes = await readFile(path)
  const helperFile = join(fixtureDirectory, 'first-and-second.txt')
  await writeFile(helperFile, source({ ...first, ...second }))
  const nextIndex = b.git('hash-object', '-w', helperFile)

  const file = page
    .locator('summary')
    .filter({ hasText: /^multi-hunk\.txt/ })
    .locator('..')
  const openFile = async () => {
    await expect(file).toBeVisible()
    await openDetails(file.locator(':scope > summary'))
    await openHunkNotes(file)
  }
  const notes = file.getByRole('textbox', { name: /^Draft feedback for/ })
  const working = scoped(changes, b.id)
  await page.goto(working)
  await openFile()
  await expect(notes).toHaveCount(2)
  await expect(file.getByText('+Second change', { exact: true })).toHaveCount(2)
  await expect(file.getByText('+Third change', { exact: true })).toBeVisible()
  const oldFeedback = 'A note on the second change'
  await notes.nth(0).fill(oldFeedback)
  const reviewLine = (name: string) => file.getByRole('button', { name, exact: true })
  const feedback = (name: string) => file.getByRole('textbox', { name: 'Line feedback for ' + name })
  const lineChat = file.getByRole('link', { name: 'Open line note in Chat' })
  await reviewLine('Added line 14').press('Enter')
  await feedback('Added line 14').fill('Feedback on the first identical addition')
  await reviewLine('Added line 15').press('Enter')
  await expect(feedback('Added line 15')).toHaveValue('')
  await feedback('Added line 15').fill('Feedback on the second identical addition')
  await reviewLine('Removed line 14').press('Enter')
  await expect(feedback('Removed line 14')).toHaveValue('')
  await feedback('Removed line 14').fill('Feedback on the removed line')
  const removedHref = await lineChat.getAttribute('href')
  const staged = page.getByRole('link', { name: 'Staged', exact: true })
  await staged.click()
  await expect(staged).toHaveAttribute('aria-current', 'page')
  await openFile()
  await expect(file.getByText('+First change', { exact: true })).toBeVisible()
  await expect(notes).toHaveCount(1)
  await expect(notes).toHaveValue('')
  const unstaged = page.getByRole('link', { name: 'Working tree', exact: true })
  await unstaged.click()
  await expect(unstaged).toHaveAttribute('aria-current', 'page')
  await openFile()
  await expect(notes.nth(0)).toHaveValue(oldFeedback)
  await reviewLine('Added line 14').press('Enter')
  await expect(feedback('Added line 14')).toHaveValue('Feedback on the first identical addition')
  const forged = new URL((await lineChat.getAttribute('href'))!, page.url())
  forged.searchParams.set('line', '16')
  await page.goto(forged.toString())
  await expect(page.getByRole('main').getByRole('status')).toContainText('stale or unavailable')
  await expect(page.getByRole('button', { name: 'Save note in Chat' })).toHaveCount(0)
  const liveRemoved = new URL(removedHref!, page.url())
  const foreignLine = new URL(liveRemoved)
  foreignLine.searchParams.set('project', a.id)
  await page.goto(foreignLine.toString())
  await expect(page.getByRole('main').getByRole('status')).toContainText('stale or unavailable')
  await expect(page.getByRole('button', { name: 'Save note in Chat' })).toHaveCount(0)
  await page.goto(liveRemoved.toString())
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('Feedback on the removed line')
  await page.goto(working)
  await openFile()
  await reviewLine('Added line 15').press('Enter')
  await expect(feedback('Added line 15')).toHaveValue('Feedback on the second identical addition')
  await lineChat.click()
  const oldChat = page.url()
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('Feedback on the second identical addition')
  b.git('update-index', '--cacheinfo', '100644,' + nextIndex + ',' + name)
  expect(b.git('rev-parse', 'HEAD')).toBe(head)
  expect(await readFile(path)).toEqual(workingBytes)
  expect(b.git('diff', '--cached', '--', name)).toContain('+Second change')
  expect(b.git('diff', '--cached', '--', name)).not.toContain('Third change')
  expect(b.git('diff', '--', name)).toContain('+Third change')
  expect(b.git('diff', '--', name)).not.toContain('+Second change')

  await page.getByRole('button', { name: 'Save note in Chat' }).click()
  await expect(page.getByRole('main').getByRole('alert')).toContainText('The checkout changed.')
  expect(await prisma.projectConversation.count({ where: { targetProjectId: b.id } })).toBe(countBefore)
  await page.getByRole('link', { name: 'Back to Changes' }).click()
  await page.getByRole('link', { name: 'Refresh changes' }).click()
  await expect(page.getByRole('main').getByRole('status')).toContainText('saved with their original snapshot')
  await openFile()
  await expect(notes).toHaveCount(1)
  await expect(notes).toHaveValue('')
  await expect(file.getByText('+Third change', { exact: true })).toBeVisible()
  await reviewLine('Added line 25').press('Enter')
  await expect(feedback('Added line 25')).toHaveValue('')
  await feedback('Added line 25').fill('A separate line note on the third change')
  await notes.fill('A separate note on the third change')
  const newChat = await file.getByRole('link', { name: 'Open review chat' }).getAttribute('href')
  expect(new URL(newChat!, oldChat).searchParams.get('revision')).not.toBe(
    new URL(oldChat).searchParams.get('revision'),
  )

  await page.goto(oldChat)
  await expect(page.getByRole('main').getByRole('status')).toContainText('stale or unavailable')
  await expect(page.getByRole('button', { name: 'Save note in Chat' })).toHaveCount(0)
  b.git('update-index', '--cacheinfo', '100644,' + originalIndex + ',' + name)
  await page.goto(working)
  await openFile()
  await expect(notes.nth(0)).toHaveValue(oldFeedback)
  await expect(notes.nth(1)).toHaveValue('')
  await page.goto(oldChat)
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('Feedback on the second identical addition')

  b.git('update-index', '--cacheinfo', '100644,' + nextIndex + ',' + name)
  await page.goto(working)
  await openFile()
  await expect(notes).toHaveValue('A separate note on the third change')
  await reviewLine('Added line 25').press('Enter')
  await expect(feedback('Added line 25')).toHaveValue('A separate line note on the third change')
  expect(await requests()).toEqual(callsBefore)
})
