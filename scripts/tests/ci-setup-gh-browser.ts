import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'

import prisma from '@/config/db-config'
import { deterministicPlaywrightZip } from '@/lib/project-export/playwright-project'
import { exportPlaywrightProject } from '@/services/coordinator/playwright-project-export'
import { createTargetProjectFixture } from '@/test/migrated-test-database'

const [app, provider, checkout, temporary, mode] = process.argv.slice(2)
assert.ok(app && provider && checkout && temporary)
assert.ok([app, provider].every(url => new URL(url).hostname === '127.0.0.1'))
assert.ok(process.env.DATABASE_URL?.endsWith('/ci-review.db'))

async function state(select?: string) {
  const response = await fetch(provider + '/fixture' + (select ? '?mode=' + select : ''))
  assert.ok(response.ok)
  return response.json()
}

const cli = (overrides: Record<string, unknown> = {}) =>
  writeFile(join(temporary, 'gh-fixture.json'), JSON.stringify({ provider, ...overrides }))

async function exercise() {
  const { targetProjectId } = await prisma.qualityJourney.findFirstOrThrow()
  await prisma.targetProject.update({
    where: { id: targetProjectId },
    data: { kind: 'LOCAL_WORKSPACE', canonicalPath: checkout, canonicalIdentity: 'path:' + checkout },
  })
  const other = await createTargetProjectFixture(prisma, {
    id: randomUUID(),
    kind: 'REMOTE_BLACK_BOX',
    displayName: 'Other fixture project',
    canonicalIdentity: 'url:https://other.example.invalid',
    normalizedRemoteOrigin: 'https://other.example.invalid',
    fingerprint: randomUUID(),
  })
  const files = await exportPlaywrightProject(targetProjectId)
  const browser = await chromium.launch()
  try {
    await cli()
    const open = async () => {
      const page = await browser.newPage()
      await page.route('**/*', route =>
        new URL(route.request().url()).origin === new URL(app).origin ? route.continue() : route.abort(),
      )
      return page
    }
    const first = await open()
    await first.goto(app + '/authoring?project=' + targetProjectId)
    await first.getByRole('link', { name: 'Integrations', exact: true }).click()
    await first.getByRole('link', { name: 'GitHub setup', exact: true }).click()
    await first.getByLabel('GitHub repository URL').fill('https://github.com/fixture-org/receipt')
    await first.getByLabel('Expected GitHub username').fill('octocat')
    await first.getByRole('button', { name: 'Check and save setup' }).click()
    await expect(first.getByText('Repository and branch verified from this host.')).toBeVisible()
    await first.getByRole('link', { name: 'Review Playwright export' }).click()
    await first.getByRole('link', { name: 'Set up CI', exact: true }).click()
    const confirm = first.getByRole('button', { name: 'Create setup PR', exact: true })
    if (mode === 'stock') {
      await expect(
        first.getByText('GitHub CLI setup PR creation is unavailable for this review.', { exact: false }),
      ).toBeVisible()
      await expect(confirm).toHaveCount(0)
      const link = first.getByRole('link', { name: 'Download Playwright project' })
      const [download] = await Promise.all([first.waitForEvent('download'), link.click()])
      const output = await download.path()
      assert.ok(output)
      const zipped = await readFile(output)
      assert.deepEqual(zipped, await deterministicPlaywrightZip(files))
      assert.deepEqual((await state()).writes, [])
      const cliLog = await readFile(join(temporary, 'cli-calls.jsonl'), 'utf8')
      assert.ok(!cliLog.includes('repositories/418'))
      console.log(
        JSON.stringify({
          mode,
          requestedCliWrite: true,
          stockButtonAbsent: true,
          exactZipSha256: createHash('sha256').update(zipped).digest('hex'),
          writes: [],
        }),
      )
      return
    }
    if (mode === 'workflow-present') {
      await expect(
        first.getByText('GitHub CLI setup is limited to repositories without existing workflow files.', {
          exact: false,
        }),
      ).toBeVisible()
      await expect(confirm).toHaveCount(0)
      await expect(first.getByRole('link', { name: 'Download Playwright project' })).toBeVisible()
      assert.deepEqual((await state()).writes, [])
      console.log(JSON.stringify({ mode, existingWorkflowBlocked: true, writes: [] }))
      return
    }
    await expect(confirm).toBeVisible()
    const review = first.url()
    assert.equal(new URL(review).pathname, '/collaboration/setup-ci')
    assert.match(new URL(review).searchParams.get('export') ?? '', /^[a-f0-9]{64}$/)
    await expect(first.getByText('Trigger', { exact: false }).filter({ hasText: /workflow_dispatch/ })).toBeVisible()
    const initial = await state()
    assert.deepEqual(initial.writes, [])

    if (mode === 'identity') {
      const foreign = await open()
      const wrongScope = new URL(review)
      wrongScope.searchParams.set('project', other.id)
      await foreign.goto(wrongScope.toString())
      await expect(foreign.getByRole('main').getByRole('alert')).toContainText('changed or could not be verified')
      await expect(foreign.getByRole('button', { name: 'Create setup PR' })).toHaveCount(0)
      await cli({ accountId: 55 })
      await confirm.click()
      await expect(first.getByRole('main').getByRole('alert')).toContainText(
        'account, destination, or reviewed base changed',
      )
      assert.deepEqual((await state()).writes, [])
      await cli({ scopes: 'repo' })
      await confirm.click()
      await expect(first.getByRole('main').getByRole('alert')).toContainText('workflow files')
      assert.deepEqual((await state()).writes, [])
      await cli()
      await state('wrong-repo')
      await confirm.click()
      await expect(first.getByRole('main').getByRole('alert')).toContainText(
        'account, destination, or reviewed base changed',
      )
      assert.deepEqual((await state()).writes, [])
      await state('read-only')
      await confirm.click()
      await expect(first.getByRole('main').getByRole('alert')).toContainText('did not return a verifiable response')
      assert.deepEqual((await state()).writes, [])
      await state('normal')
      await cli({ scopes: null })
      await first.reload()
      await expect(confirm).toHaveCount(0)
      await expect(first.getByRole('link', { name: 'Download Playwright project' })).toBeVisible()
      assert.deepEqual((await state()).writes, [])
      console.log(
        JSON.stringify({
          mode,
          foreignProjectRefused: true,
          wrongAccountRefused: true,
          wrongRepositoryIdRefused: true,
          missingRepositoryPushRefused: true,
          missingAndUnknownWorkflowPermission: true,
          writes: [],
        }),
      )
      return
    }
    const success = first.getByText('Draft #1 verified', { exact: false })
    if (mode === 'race') {
      const second = await open()
      await second.goto(review)
      await Promise.all([confirm.click(), second.getByRole('button', { name: 'Create setup PR' }).click()])
      await Promise.all([
        expect(success).toBeVisible({ timeout: 60_000 }),
        expect(second.getByText('Draft #1 verified', { exact: false })).toBeVisible({ timeout: 60_000 }),
      ])
    } else {
      await state(mode)
      await confirm.click()
      if (mode === 'move-base-after-ref') {
        await expect(first.getByRole('main').getByRole('alert')).toContainText(
          /approved GitHub repository|reviewed base changed/,
          {
            timeout: 60_000,
          },
        )
        const stopped = await state()
        assert.deepEqual(stopped.writes, ['/git/trees', '/git/commits', '/git/refs'])
        assert.equal(stopped.drafts.length, 0)
        await first.reload()
        await confirm.click()
        await expect(first.getByRole('main').getByRole('alert')).toContainText(
          /approved GitHub repository|reviewed base changed/,
          {
            timeout: 60_000,
          },
        )
        assert.deepEqual(await state(), stopped)
        console.log(
          JSON.stringify({ mode, draftCount: 0, writes: stopped.writes, base: stopped.base, refs: stopped.refs }),
        )
        return
      }
      await expect(first.getByRole('main').getByRole('alert')).toContainText('did not confirm the write', {
        timeout: 60_000,
      })
      await expect(success).toHaveCount(0)
      const unconfirmed = await state()
      assert.equal(unconfirmed.drafts.length, 1)
      await first.reload()
      await confirm.click()
      if (mode === 'lost-stale-draft') {
        await expect(first.getByRole('main').getByRole('alert')).toContainText(
          'Needs review: the GitHub base changed',
          { timeout: 60_000 },
        )
        const [draft] = unconfirmed.drafts
        assert.notEqual(draft.base.sha, initial.base)
        assert.deepEqual(unconfirmed.writes, ['/git/trees', '/git/commits', '/git/refs', '/pulls'])
        await expect(first.getByRole('link', { name: 'Open draft #1 on GitHub' })).toHaveAttribute(
          'href',
          'https://github.com/fixture-org/receipt/pull/1',
        )
        await expect(success).toHaveCount(0)
        assert.deepEqual(await state(), unconfirmed)
        console.log(
          JSON.stringify({
            mode,
            reviewedBase: initial.base,
            actualBase: draft.base.sha,
            branch: draft.head.ref,
            head: draft.head.sha,
            writes: unconfirmed.writes,
            noSuccess: true,
            writeFreeReopen: true,
          }),
        )
        return
      }
      await expect(success).toBeVisible({ timeout: 60_000 })
    }
    await expect(first.getByRole('link', { name: 'View PR' })).toHaveAttribute(
      'href',
      'https://github.com/fixture-org/receipt/pull/1',
    )
    const result = await state()
    assert.deepEqual(result.writes, ['/git/trees', '/git/commits', '/git/refs', '/pulls'])
    assert.equal(result.drafts.length, 1)
    const [draft] = result.drafts
    const commit = new Map<string, { message: string; parents: { sha: string }[]; tree: { sha: string } }>(
      result.commits,
    ).get(draft.head.sha)!
    assert.deepEqual(commit.parents, [{ sha: initial.base }])
    assert.ok(commit.message.endsWith(draft.body))
    const expected = Array.from(files, ([path, content]) => ({
      path,
      mode: '100644',
      type: 'blob',
      sha: createHash('sha1')
        .update('blob ' + Buffer.byteLength(content) + '\0')
        .update(content)
        .digest('hex'),
    }))
    assert.deepEqual(new Map(result.trees).get(commit.tree.sha), [...initial.original, ...expected])
    assert.deepEqual(result.refs, [...initial.refs, [draft.head.ref, draft.head.sha]])
    await first.reload()
    await confirm.click()
    await expect(success).toBeVisible({ timeout: 60_000 })
    assert.deepEqual(await state(), result)
    const calls = (await readFile(join(temporary, 'cli-calls.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map(line => JSON.parse(line))
    assert.ok(calls.every(call => !call.unexpectedEnvironment && call.promptsDisabled))
    assert.ok(calls.filter(call => call.method === 'POST').every(call => call.path.startsWith('repositories/418/')))
    console.log(
      JSON.stringify({
        mode,
        writes: result.writes,
        draft: draft.number,
        repositoryId: 418,
        base: draft.base.sha,
        head: draft.head.sha,
        branch: draft.head.ref,
        exactFiles: expected.length,
        writeFreeReopen: true,
      }),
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
