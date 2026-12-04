import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'

import prisma from '@/config/db-config'
import { checkGithubSetup } from '@/services/github-setup/github-setup'
import { saveGithubSetupPreference } from '@/services/github-setup/preferences'

import { landRehearsalCheckout } from './fixtures/land-rehearsal-checkout'
import { readFixtureDispatch, restartableLandServer } from './land-job-restart-browser'

const [app, home, mode] = process.argv.slice(2)
assert.ok(app && home && mode && new URL(app).hostname === '127.0.0.1')
assert.ok(process.env.DATABASE_URL?.endsWith('/land.db'))

async function exercise() {
  const f = await landRehearsalCheckout(home, mode === 'mask' ? 'mask' : 'clean')
  const { targetProjectId } = await prisma.qualityJourney.findFirstOrThrow()
  await prisma.targetProject.update({
    where: { id: targetProjectId },
    data: {
      kind: 'LOCAL_WORKSPACE',
      canonicalPath: f.checkout,
      canonicalIdentity: 'path:' + f.checkout,
    },
  })
  if (mode !== 'ownership')
    await prisma.collaborationBinding.create({
      data: {
        targetProjectId,
        repositoryRoot: f.checkout,
        portableProjectId: f.observation.portableProjectId,
        remoteName: 'origin',
        trackedBranch: 'main',
        // The isolated CLI supplies scope evidence. Disable the unrelated background Git observer.
        remoteAuthRepairRequired: true,
      },
    })
  const index = await readFile(join(f.checkout, '.git', 'index'))
  const source = await readFile(join(f.checkout, 'appraise/collaboration/test-cases/receipt-case.json'))
  const localRefs = f.git('show-ref')
  const bare = (...args: string[]) =>
    execFileSync('/usr/bin/git', ['--git-dir=' + f.bare, ...args], { encoding: 'utf8' }).trim()
  const remoteRefs = bare('show-ref')
  const project = {
    id: targetProjectId,
    kind: 'LOCAL_WORKSPACE' as const,
    canonicalPath: f.checkout,
    canonicalIdentity: 'path:' + f.checkout,
    normalizedRemoteOrigin: null,
    displayName: 'Land fixture',
    source: 'url' as const,
  }
  const checked = await checkGithubSetup(
    project,
    { repositoryUrl: 'https://github.com/fixture-org/receipt', account: 'octocat', branch: '' },
    null,
    { APPRAISE_GITHUB_CLI_ENABLED: '1', APPRAISE_GITHUB_CLI_PATH: join(home, 'gh') },
  )
  assert.equal(checked.ok, true)
  if (!checked.ok) throw new Error('The fake checkout and account could not be verified.')
  const cwd = process.cwd()
  try {
    process.chdir(home)
    await saveGithubSetupPreference(project, checked.preference)
  } finally {
    process.chdir(cwd)
  }
  const browser = await chromium.launch()
  const restart = mode === 'restart' ? restartableLandServer(app, home, process.env.APPRAISE_FIXTURE_INITIAL_PID) : null
  try {
    const page = await browser.newPage()
    await page.route('**/*', route =>
      new URL(route.request().url()).origin === new URL(app).origin ? route.continue() : route.abort(),
    )
    await page.goto(app + '/authoring?project=' + targetProjectId)
    await page.getByRole('link', { name: 'Export project to Playwright', exact: true }).click()
    const panel = page.getByRole('region', { name: 'Conflict review' })
    await expect(page.getByRole('heading', { name: 'Export project to Playwright' })).toBeVisible()
    await page.setViewportSize({ width: 320, height: 760 })
    const revision = panel.getByTestId('land-revision')
    const initial = panel.getByRole('button', { name: 'Request proposal' })
    const revise = panel.getByRole('button', { name: 'Ask agent to revise' })
    const textbox = panel.getByRole('textbox', { name: 'What should the agent revise?' })
    const send = panel.getByRole('button', { name: 'Send revision' })
    const history = panel.getByRole('list', { name: 'Proposal history' })
    const status = panel.getByRole('status')
    let first: string | null = null
    let replacement: string | null = null
    let cancelAccepted = false
    let restarts = 0
    if (mode === 'stock') {
      await expect(page.getByRole('link', { name: 'Download Playwright project' })).toBeVisible()
      await expect(panel).toHaveCount(0)
      const held = await page.request.post(app + '/api/authoring/land-review?project=' + targetProjectId, {
        headers: { Origin: app },
        data: { action: 'request', scope: 'a'.repeat(64), previous: null, attempt: randomUUID(), feedback: null },
      })
      assert.equal(held.status(), 404)
    } else if (mode === 'mask' || mode === 'ownership') {
      await expect(panel.getByRole('alert')).toContainText(
        mode === 'mask' ? 'What expected behavior should this test verify?' : 'collaboration ownership',
      )
      await expect(initial).toHaveCount(0)
    } else if (mode === 'offline') {
      await expect(status).toContainText('provider is unavailable')
      await expect(initial).toHaveCount(0)
    } else if (mode === 'malformed' || mode === 'wrong-scope' || mode === 'stale-output') {
      await initial.press('Enter')
      await expect(status).toContainText('response could not be verified')
      await expect(history).toHaveCount(0)
      await expect(initial).toBeEnabled()
    } else if (restart) {
      await expect(initial).toBeVisible()
      // Persist enqueue and interrupt the first advance before it reaches the server.
      const endpoint = app + '/api/authoring/land-review?project=' + targetProjectId
      let interrupted = false
      await page.route(endpoint, async route => {
        const body = route.request().postDataJSON()
        if (body?.action === 'advance' && !interrupted) {
          interrupted = true
          await route.abort()
        } else {
          await route.continue()
        }
      })
      const initialRequest = page.waitForResponse(
        response => response.url() === endpoint && response.request().postDataJSON()?.action === 'request',
      )
      await initial.press('Enter')
      const queued = await initialRequest
      const initialBody = queued.request().postDataJSON()
      assert.equal((await queued.json()).status, 'queued')
      await expect(status).toContainText('response was interrupted')
      assert.deepEqual(readFixtureDispatch(home, initialBody.scope, initialBody.attempt), {
        state: 'queued',
        dispatched: 0,
      })
      const competing = await page.request.post(endpoint, {
        headers: { Origin: app },
        data: {
          ...initialBody,
          attempt: randomUUID(),
        },
      })
      assert.equal((await competing.json()).status, 'stale')
      await restart.restart()
      restarts++
      await page.reload()
      await expect(status).toContainText('Proposal queued')
      const continueQueued = panel.getByRole('button', { name: 'Continue queued proposal' })
      await continueQueued.press('Enter')
      await expect(history.getByRole('listitem')).toHaveCount(1, { timeout: 25000 })
      await revise.press('Enter')
      await textbox.fill('Use the feature label.')
      const dispatchedRequest = page.waitForRequest(
        request => request.url() === endpoint && request.postDataJSON()?.action === 'request',
      )
      await send.press('Enter')
      const revisionBody = (await dispatchedRequest).postDataJSON()
      await expect
        .poll(() => readFixtureDispatch(home, revisionBody.scope, revisionBody.attempt), { timeout: 15000 })
        .toEqual({ state: 'preparing', dispatched: 1 })
      await restart.restart()
      restarts++
      await page.reload()
      await expect(status).toContainText('Preparing proposal')
      const duplicate = await page.request.post(endpoint, {
        headers: { Origin: app },
        data: {
          action: 'advance',
          scope: revisionBody.scope,
          attempt: revisionBody.attempt,
        },
      })
      assert.equal((await duplicate.json()).status, 'preparing')
      await expect(history.getByRole('listitem')).toHaveCount(1)
      await panel.getByRole('button', { name: 'Cancel request' }).press('Enter')
      await expect(status).toContainText('Request cancelled')
      assert.deepEqual(readFixtureDispatch(home, revisionBody.scope, revisionBody.attempt), {
        state: 'cancelled',
        dispatched: 1,
      })
      await page.reload()
      await expect(history.getByRole('listitem')).toHaveCount(1)
      await expect(panel.getByRole('button', { name: 'Continue queued proposal' })).toHaveCount(0)
      cancelAccepted = true
    } else {
      const firstResponse = page.waitForResponse(
        response => response.url().includes('/api/authoring/land-review') && response.request().method() === 'POST',
      )
      await initial.press('Enter')
      const reply = await firstResponse
      assert.equal(reply.status(), 200)
      const initialResult = await reply.json()
      assert.equal(initialResult.status, 'queued')
      const initialScope = reply.request().postDataJSON().scope
      await expect(history).toContainText('Initial proposal uses the base label', { timeout: 25000 })
      await expect(panel).toContainText('Tests were not run')
      await expect(panel).toContainText('Land is unavailable')
      await panel.getByText('Label diff and revision evidence').press('Enter')
      first = await revision.textContent()
      assert.match(first ?? '', /^[a-f0-9]{64}$/)
      await expect(panel.getByText(f.head, { exact: true })).toBeVisible()
      await expect(panel.getByText(f.base, { exact: true })).toBeVisible()
      await expect(panel.getByText(f.ancestor, { exact: true })).toBeVisible()
      await revise.press('Enter')
      await expect(textbox).toBeFocused()
      if (mode === 'stale') {
        await textbox.fill('Keep the feature label.')
        const request = page.waitForRequest(
          candidate =>
            candidate.url().includes('/api/authoring/land-review') && candidate.postDataJSON()?.action === 'request',
        )
        await send.press('Enter')
        const body = (await request).postDataJSON()
        await expect
          .poll(() => readFixtureDispatch(home, body.scope, body.attempt), { timeout: 15000 })
          .toEqual({ state: 'preparing', dispatched: 1 })
        bare('update-ref', 'refs/heads/main', f.movedBase, f.base)
        const pull = JSON.parse(await readFile(join(home, 'open-pr.json'), 'utf8'))
        pull.base.sha = f.movedBase
        await writeFile(join(home, 'open-pr.json'), JSON.stringify(pull))
        await expect(status).toContainText('The review changed', { timeout: 20000 })
        await expect(history.getByRole('listitem')).toHaveCount(1)
        await expect(send).toHaveCount(0)
      } else {
        const forged = {
          action: 'request',
          scope: initialScope,
          previous: first,
          attempt: randomUUID(),
          feedback: 'Use the feature label.',
        }
        const wrongProject = await page.request.post(app + '/api/authoring/land-review?project=' + randomUUID(), {
          headers: { Origin: app },
          data: forged,
        })
        assert.equal(wrongProject.status(), 400)
        const foreignOrigin = await page.request.post(app + '/api/authoring/land-review?project=' + targetProjectId, {
          headers: { Origin: 'http://example.invalid' },
          data: forged,
        })
        assert.equal(foreignOrigin.status(), 403)
        await expect(history.getByRole('listitem')).toHaveCount(1)
        await textbox.fill('Change what the assertion checks.')
        await send.press('Enter')
        await expect(status).toContainText('Which label should this review use', { timeout: 20000 })
        await expect(history.getByRole('listitem')).toHaveCount(1)
        const feedback = 'Use the feature branch’s label.'
        await textbox.fill(feedback)
        const revisionRequest = page.waitForRequest(
          request =>
            request.url().includes('/api/authoring/land-review') && (request.postData() ?? '').includes(feedback),
        )
        await send.press('Enter')
        await revisionRequest
        const cancel = panel.getByRole('button', { name: 'Cancel request' })
        await expect(cancel).toBeEnabled()
        // Wait for server acceptance of the cancel request, then inspect the first request's terminal result.
        const cancelResponse = page.waitForResponse(
          response =>
            response.url().includes('/api/authoring/land-review') &&
            (response.request().postData() ?? '').includes('"action":"cancel"'),
        )
        await cancel.press('Enter')
        cancelAccepted = (await (await cancelResponse).json()).status === 'cancelled'
        assert.equal(cancelAccepted, true)
        await expect(status).toContainText('Request cancelled', { timeout: 20000 })
        await expect(history.getByRole('listitem')).toHaveCount(1)
        await expect(textbox).toHaveValue(feedback)
        await send.press('Enter')
        await expect(history).toContainText('Revised proposal uses the feature label', { timeout: 25000 })
        await expect(history.getByRole('listitem')).toHaveCount(2)
        await expect(history).toContainText('You: ' + feedback)
        await expect(panel.getByText(first!, { exact: true })).toBeVisible()
        replacement = await revision.textContent()
        assert.match(replacement ?? '', /^[a-f0-9]{64}$/)
        assert.notEqual(first, replacement)
        await page.reload()
        await expect(history.getByRole('listitem')).toHaveCount(2)
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
      }
    }
    await expect(page.getByRole('button', { name: 'Land changes', exact: true })).toHaveCount(0)
    assert.deepEqual(await readFile(join(f.checkout, '.git', 'index')), index)
    assert.deepEqual(await readFile(join(f.checkout, 'appraise/collaboration/test-cases/receipt-case.json')), source)
    assert.equal(f.git('show-ref'), localRefs)
    assert.equal(
      bare('show-ref'),
      mode === 'stale' ? remoteRefs.replace(f.base + ' refs/heads/main', f.movedBase + ' refs/heads/main') : remoteRefs,
    )
    assert.equal(await readFile(join(home, 'attempts.jsonl'), 'utf8').catch(() => ''), '')
    assert.equal(await readFile(f.sentinel, 'utf8').catch(() => ''), '')
    console.log(
      JSON.stringify({
        mode,
        head: f.head,
        base: f.base,
        mergeBase: f.ancestor,
        proposal: first,
        revision: replacement,
        cancelAccepted,
        restarts,
        primaryIndexAndRefsPreserved: true,
        unexpectedRemoteWrite: false,
        hookRan: false,
      }),
    )
  } finally {
    await browser.close()
    await restart?.stop()
  }
}
exercise()
  .catch(error => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
