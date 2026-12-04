import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'

import prisma from '@/config/db-config'
import { githubActionsWorkflow, playwrightWorkflowPath } from '@/lib/project-export/playwright-project'

const [app, home] = process.argv.slice(2)
assert.ok(app && home && new URL(app).hostname === '127.0.0.1')
assert.ok(process.env.DATABASE_URL === 'file:' + join(home, 'actions.db'))

const contents = Buffer.from(githubActionsWorkflow())
const file = {
  path: playwrightWorkflowPath,
  type: 'file',
  encoding: 'base64',
  size: contents.length,
  sha: createHash('sha1')
    .update('blob ' + contents.length + '\0')
    .update(contents)
    .digest('hex'),
  content: contents.toString('base64').replace(/.{60}/g, '$&\n'),
}
const state = {
  file,
  account: 42,
  unauthorized: false,
  repositories: {
    north: {
      id: 418,
      revision: '',
      workflowId: 471,
      unregistered: true,
      runs: [] as ReturnType<typeof hostedRun>[],
      changedFile: false,
      missingBranch: false,
      mismatchedAttempt: false,
      reportedRepoId: 418,
    },
    south: { id: 419, revision: '', workflowId: 472, unregistered: false, runs: [] as ReturnType<typeof hostedRun>[] },
  },
}
type FixtureRepo = { id: number; revision: string; workflowId: number }
function hostedRun(repo: FixtureRepo, id: number, attempt: number, status: string, conclusion: string | null) {
  return {
    id,
    run_attempt: attempt,
    workflow_id: repo.workflowId,
    repository: { id: repo.id },
    head_repository: { id: repo.id },
    head_branch: 'main',
    head_sha: repo.revision,
    event: 'workflow_dispatch',
    status,
    conclusion,
  }
}
const save = () => writeFile(join(home, 'actions-fixture.json'), JSON.stringify(state))
async function project(key: keyof typeof state.repositories) {
  const path = join(home, key)
  await mkdir(path)
  const git = (...args: string[]) =>
    execFileSync('/usr/bin/git', ['-C', path, '-c', 'core.hooksPath=/dev/null', ...args], { encoding: 'utf8' }).trim()
  git('init', '-qb', 'main')
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    key,
    '--allow-empty',
  )
  git('config', '--local', 'remote.origin.url', 'https://github.com/' + key + '/receipt.git')
  state.repositories[key].revision = git('rev-parse', 'HEAD')
  return prisma.targetProject.create({
    data: {
      id: randomUUID(),
      kind: 'LOCAL_WORKSPACE',
      displayName: 'Receipt',
      canonicalIdentity: 'path:' + path,
      canonicalPath: path,
      fingerprint: randomUUID(),
    },
  })
}
const readLog = async () =>
  (await readFile(join(home, 'gh-reads.jsonl'), 'utf8'))
    .trim()
    .split('\n')
    .map(
      line =>
        JSON.parse(line) as {
          method: string
          endpoint: string
          envIsClean: boolean
        },
    )
async function snapshot() {
  const directory = join(home, '.appraise/github-setup')
  const preferences = await Promise.all(
    (await readdir(directory)).sort().map(path => readFile(join(directory, path), 'utf8')),
  )
  return {
    preferences,
    projects: await prisma.targetProject.count(),
    runs: await prisma.testRun.count(),
    consents: await prisma.qualityJourneyExecutionConsent.count(),
    reports: await prisma.qualityJourneyExecutionEvidenceReceipt.count(),
  }
}

async function exercise() {
  const north = await project('north')
  const south = await project('south')
  const remote = state.repositories.north
  const other = state.repositories.south
  other.runs = [hostedRun(other, 7201, 1, 'completed', 'success')]
  await save()

  const browser = await chromium.launch()
  try {
    const context = await browser.newContext()
    const page = await context.newPage()
    const unexpectedRequests: string[] = []
    await context.route('**/*', route => {
      const request = route.request()
      if (new URL(request.url()).origin === new URL(app).origin) return route.continue()
      unexpectedRequests.push(request.url())
      return route.abort()
    })
    async function connect(projectId: string, key: string) {
      await page.goto(app + '/authoring?project=' + projectId)
      await page.getByRole('link', { name: 'Integrations', exact: true }).click()
      await page.getByRole('link', { name: 'GitHub setup', exact: true }).click()
      await page.getByLabel('GitHub repository URL').fill('https://github.com/' + key + '/receipt')
      await page.getByLabel('Expected GitHub username').fill('fixture-actor')
      await page.getByRole('button', { name: 'Check and save setup' }).click()
      await expect(page.getByText('Repository and branch verified from this host.')).toBeVisible()
      await page.getByRole('link', { name: 'Workspace', exact: true }).click()
      await page.getByRole('link', { name: 'Test Runs', exact: true }).click()
      await expect(page.getByRole('heading', { name: 'Test Runs', exact: true })).toBeVisible()
    }
    const section = page.getByRole('region', { name: 'GitHub Actions status' })
    const exactLink = page.getByRole('link', { name: 'Open exact attempt on GitHub' })
    await connect(south.id, 'south')
    await page.getByRole('link', { name: 'GitHub Actions status' }).click()
    await expect(section).toContainText('south/receipt')
    await expect(section).toContainText('Run 7201 · Attempt 1')
    await connect(north.id, 'north')
    const before = await snapshot()
    await page.getByRole('link', { name: 'GitHub Actions status' }).click()
    await expect(section).toContainText('not registered in GitHub Actions')
    await expect(section.getByRole('link', { name: 'GitHub setup in Integrations' })).toHaveAttribute(
      'href',
      '/collaboration/github?project=' + north.id,
    )
    const live = page.url()

    remote.unregistered = false
    await save()
    await page.reload()
    await expect(section).toContainText('No manual Appraise workflow run was found')
    const passed = hostedRun(remote, 7100, 2, 'completed', 'success')
    remote.runs = [
      hostedRun(remote, 7104, 1, 'queued', null),
      hostedRun(remote, 7103, 1, 'in_progress', null),
      hostedRun(remote, 7102, 1, 'completed', 'cancelled'),
      hostedRun(remote, 7101, 1, 'completed', 'failure'),
      passed,
    ]
    await save()
    await page.getByRole('link', { name: 'Check current revision' }).click()
    for (const label of ['Queued', 'In progress', 'Cancelled', 'Failed', 'Passed'])
      await expect(section.getByText(label, { exact: true })).toBeVisible()
    await expect(section).toContainText('Multiple runs match this revision')
    await expect(exactLink).toHaveCount(0)
    await page.setViewportSize({ width: 320, height: 760 })
    const selected = section.getByRole('link', { name: 'Run 7100 · Attempt 2', exact: true })
    // Reach the run link with Tab from the preceding attempt, then activate via Enter.
    await section.getByRole('link', { name: 'Run 7101 · Attempt 1', exact: true }).focus()
    await page.keyboard.press('Tab')
    await expect(selected).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(exactLink).toHaveAttribute('href', 'https://github.com/north/receipt/actions/runs/7100/attempts/2')
    await expect(section.getByText('Passed', { exact: true })).toBeVisible()
    await expect(section).toContainText('has not verified a test report or artifacts')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
    const pinned = page.url()
    const exactURL = await exactLink.getAttribute('href')
    await page.reload()
    await expect(exactLink).toHaveAttribute('href', exactURL!)
    await expect(section.getByRole('button', { name: /run/i })).toHaveCount(0)
    await expect(section.getByRole('link', { name: /artifact|report/i })).toHaveCount(0)

    remote.mismatchedAttempt = true
    await save()
    await page.reload()
    await expect(section).toContainText('did not return the exact run attempt')
    await expect(exactLink).toHaveCount(0)
    remote.mismatchedAttempt = false
    const oldRevision = remote.revision
    remote.revision = 'b'.repeat(40)
    await save()
    await page.reload()
    await expect(section).toContainText('revision no longer matches')
    await expect(exactLink).toHaveCount(0)
    remote.revision = oldRevision
    remote.changedFile = true
    await save()
    await page.goto(live)
    await expect(section).toContainText('differs from the canonical workflow')
    await expect(exactLink).toHaveCount(0)
    remote.changedFile = false
    remote.reportedRepoId = 888
    await save()
    await page.reload()
    await expect(section).toContainText('differs from this project’s saved connection')
    remote.reportedRepoId = remote.id
    state.account = 99
    await save()
    await page.reload()
    await expect(section).toContainText('differs from this project’s saved account')
    state.account = 42
    state.unauthorized = true
    await save()
    await page.reload()
    await expect(section).toContainText('session could not be verified')
    state.unauthorized = false
    await save()

    const foreign = new URL(pinned)
    foreign.searchParams.set('project', south.id)
    const beforeForeign = (await readLog()).length
    await page.goto(foreign.toString())
    await expect(section).toContainText('no longer matches')
    await expect(exactLink).toHaveCount(0)
    assert.ok((await readLog()).slice(beforeForeign).every(call => !call.endpoint.includes('/actions/runs/7100')))
    await page.goto(pinned)
    await expect(exactLink).toHaveAttribute('href', exactURL!)
    await page.getByRole('link', { name: 'Back to Test Runs' }).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { name: 'Test Runs', exact: true })).toBeVisible()
    assert.equal(new URL(page.url()).searchParams.get('project'), north.id)
    assert.deepEqual(await snapshot(), before)
    assert.deepEqual(unexpectedRequests, [])
    const calls = await readLog()
    assert.ok(calls.length > 0 && calls.every(call => call.method === 'GET' && call.envIsClean))
    console.log(
      JSON.stringify(
        {
          north: north.id,
          south: south.id,
          branch: 'main',
          revision: remote.revision,
          exactURL,
          observations: [
            'unregistered',
            'no run',
            'queued',
            'in progress',
            'cancelled',
            'failed',
            'passed',
            'exact reload',
            'mismatched receipt',
            'stale ref',
            'modified workflow',
            'wrong repository',
            'wrong account',
            'revoked session',
            'same-name foreign project refusal',
            'scoped return',
          ],
          viewport: 320,
          getOnlyRequests: calls.length,
          externalBrowserRequests: unexpectedRequests,
          unchanged: {
            projects: before.projects,
            runs: before.runs,
            reports: before.reports,
            consents: before.consents,
          },
        },
        null,
        2,
      ),
    )
  } finally {
    await browser.close()
  }
}
exercise()
  .catch(error => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
