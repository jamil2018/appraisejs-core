import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'

import prisma from '@/config/db-config'
import { createTargetProjectFixture } from '@/test/migrated-test-database'

const [app, home, mode] = process.argv.slice(2)
assert.ok(app && home && mode && new URL(app).hostname === '127.0.0.1')
assert.ok(process.env.DATABASE_URL?.endsWith('/branch.db'))
const checkout = join(home, 'checkout')
const bare = join(home, 'bare.git')
const config = join(home, 'branch-fixture.json')
const updateFixture = (state: Record<string, unknown> = {}) => writeFile(config, JSON.stringify({ bare, ...state }))
const fixture = JSON.parse(await readFile(join(home, 'fixture-refs.json'), 'utf8')) as {
  base: string
  published: string
  local: string
  future: string
  divergent: string
}
const remote = (...args: string[]) =>
  execFileSync('/usr/bin/git', ['--git-dir=' + bare, ...args], { encoding: 'utf8' }).trim()
const attempts = async () =>
  (await readFile(join(home, 'attempts.jsonl'), 'utf8').catch(() => ''))
    .trim()
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line) as { action: string })
const ref = (name: string) => remote('rev-parse', 'refs/heads/' + name)
const track = (commit: string) => remote('update-ref', 'refs/heads/feature/receipt', commit)

async function exercise() {
  const { targetProjectId } = await prisma.qualityJourney.findFirstOrThrow()
  await prisma.targetProject.update({
    where: { id: targetProjectId },
    data: {
      kind: 'LOCAL_WORKSPACE',
      canonicalPath: checkout,
      canonicalIdentity: 'path:' + checkout,
    },
  })
  const second = await createTargetProjectFixture(prisma, {
    id: randomUUID(),
    kind: 'REMOTE_BLACK_BOX',
    displayName: 'Another project',
    normalizedRemoteOrigin: 'https://other.example.invalid',
    canonicalIdentity: 'url:https://other.example.invalid',
    fingerprint: randomUUID(),
  })
  const driver = await chromium.launch()
  try {
    const open = async () => {
      const page = await driver.newPage({ acceptDownloads: true })
      await page.route('**/*', route =>
        new URL(route.request().url()).origin === new URL(app).origin ? route.continue() : route.abort(),
      )
      return page
    }
    const page = await open()
    await page.goto(app + '/authoring?project=' + targetProjectId)
    await page.getByRole('link', { name: 'Integrations', exact: true }).click()
    await page.getByRole('link', { name: 'GitHub setup', exact: true }).click()
    await page.getByLabel('GitHub repository URL').fill('https://github.com/fixture-org/receipt')
    await page.getByLabel('Expected GitHub username').fill('octocat')
    await page.getByRole('button', { name: 'Check and save setup' }).click()
    await expect(page.getByText('Repository and branch verified from this host.')).toBeVisible()
    await page.getByRole('link', { name: 'Review Playwright export' }).click()
    const card = page.getByRole('region', { name: 'GitHub branch' })
    const push = card.getByRole('button', { name: 'Push branch' })
    const openPull = card.getByRole('button', { name: 'Open PR', exact: true })
    const view = card.getByRole('link', { name: 'View PR', exact: true })
    await expect(card).toContainText('commits ahead')
    const review = page.url()
    assert.equal(new URL(review).pathname, '/authoring/playwright-export')
    assert.deepEqual(await attempts(), [])
    assert.equal(ref('main'), fixture.base)

    if (mode === 'stock') {
      await expect(card).toContainText('Branch writes are unavailable')
      await expect(push).toHaveCount(0)
      await expect(openPull).toHaveCount(0)
      await page.setViewportSize({ width: 320, height: 760 })
      await expect(card).toBeVisible()
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
      await writeFile(
        join(home, 'open-pr.json'),
        JSON.stringify({
          number: 23,
          state: 'open',
          head: { ref: 'feature/receipt', sha: fixture.published, repo: { id: 418 } },
          base: { ref: 'main', sha: fixture.base, repo: { id: 418 } },
          body: null,
        }),
      )
      await page.reload()
      await expect(view).toHaveAttribute('href', 'https://github.com/fixture-org/receipt/pull/23')
      await expect(openPull).toHaveCount(0)
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('link', { name: 'Download Playwright project' }).click(),
      ])
      const path = await download.path()
      assert.ok(path)
      const sum = createHash('sha256')
        .update(await readFile(path))
        .digest('hex')
      assert.equal(sum, 'cdf903d02a1e318c9a4c9c7312cd2d17fd6114ccc3888de7f0c07b154b480198')
      assert.deepEqual(await attempts(), [])
      console.log(
        JSON.stringify({ mode, held: true, exactExistingPull: 23, exactZip: sum, viewport: 320, attempts: [] }),
      )
      return
    }

    if (mode === 'read') {
      for (const [commit, text] of [
        [fixture.local, 'branch tips match'],
        [fixture.future, 'branch is ahead'],
        [fixture.divergent, 'have diverged'],
      ]) {
        track(commit)
        await page.reload()
        await expect(card).toContainText(text)
        await expect(push).toHaveCount(0)
      }
      track(fixture.local)
      await updateFixture({ foreign: true })
      await page.reload()
      await expect(card).toContainText('branch status is unavailable')
      await expect(view).toHaveCount(0)
      await expect(openPull).toHaveCount(0)
      const other = new URL(review)
      other.searchParams.set('project', second.id)
      await page.goto(other.toString())
      await expect(card).toContainText('Connect this checkout')
      await expect(push).toHaveCount(0)
      assert.deepEqual(await attempts(), [])
      console.log(
        JSON.stringify({
          mode,
          ahead: true,
          equal: true,
          behind: true,
          diverged: true,
          foreignPullRefused: true,
          otherProjectIsolated: true,
          attempts: [],
        }),
      )
      return
    }

    await expect(push).toBeVisible()
    await expect(openPull).toHaveCount(0)
    if (mode === 'identity' || mode === 'switch-branch') {
      if (mode === 'identity') await updateFixture({ account: 55 })
      else execFileSync('/usr/bin/git', ['-C', checkout, 'switch', '-q', 'main'])
      await push.click()
      await expect(card.getByRole('alert')).toContainText('branch review changed')
      if (mode === 'switch-branch') {
        await card.getByRole('button', { name: 'Check branch status' }).press('Enter')
        await expect(card).toContainText('Choose a feature branch')
        await expect(push).toHaveCount(0)
      }
      assert.deepEqual(await attempts(), [])
      assert.equal(ref('feature/receipt'), fixture.published)
      console.log(JSON.stringify({ mode, refused: true, attempts: [] }))
      return
    }

    if (mode !== 'ship') {
      await updateFixture({ mode, moveBase: fixture.divergent })
      await push.click()
      await expect(card.getByRole('alert')).toContainText('could not be verified', { timeout: 35_000 })
      assert.equal(ref('feature/receipt'), fixture.published)
      assert.equal(ref('main'), mode === 'drift' ? fixture.divergent : fixture.base)
      await card.getByRole('button', { name: 'Check branch status' }).press('Enter')
      await expect(push).toHaveCount(0)
      if (mode === 'hold') await expect(card).toContainText('already has a confirmation')
      assert.deepEqual(
        (await attempts()).map(row => row.action),
        ['push'],
      )
      console.log(
        JSON.stringify({
          mode,
          base: ref('main'),
          head: ref('feature/receipt'),
          unconfirmed: true,
          writeFreeReopen: true,
        }),
      )
      return
    }

    await updateFixture({ mode: 'lost' })
    const concurrent = await open()
    await concurrent.goto(review)
    const concurrentPush = concurrent
      .getByRole('region', { name: 'GitHub branch' })
      .getByRole('button', { name: 'Push branch' })
    await expect(concurrentPush).toBeVisible()
    await Promise.all([push.click(), concurrentPush.click()])
    await expect.poll(async () => ref('feature/receipt'), { timeout: 30_000 }).toBe(fixture.local)
    await expect
      .poll(
        async () => {
          const first = await card.innerText()
          const second = await concurrent.getByRole('region', { name: 'GitHub branch' }).innerText()
          return (first + second).includes('GitHub now matches the reviewed branch.')
        },
        { timeout: 30_000 },
      )
      .toBe(true)
    const recheck = card.getByRole('button', { name: 'Check branch status' })
    await expect
      .poll(async () => (await card.innerText()).includes('branch tips match') || (await recheck.isVisible()))
      .toBe(true)
    if (await recheck.isVisible()) await recheck.press('Enter')
    await expect(card).toContainText('branch tips match', { timeout: 30_000 })
    await expect(openPull).toBeVisible()
    assert.deepEqual(
      (await attempts()).map(row => row.action),
      ['push'],
    )
    assert.equal(ref('main'), fixture.base)
    assert.equal(await readFile(join(home, 'open-pr.json'), 'utf8').catch(() => ''), '')
    await openPull.press('Enter')
    await expect(view).toHaveAttribute('href', 'https://github.com/fixture-org/receipt/pull/17', { timeout: 30_000 })
    await expect(card).toContainText('Draft pull request verified')
    const receipt = JSON.parse(await readFile(join(home, 'open-pr.json'), 'utf8'))
    assert.equal(receipt.head.sha, fixture.local)
    assert.equal(receipt.head.ref, 'feature/receipt')
    assert.equal(receipt.base.sha, fixture.base)
    assert.equal(receipt.base.ref, 'main')
    assert.equal(receipt.head.repo.id, 418)
    assert.equal(receipt.base.repo.id, 418)
    await page.reload()
    await expect(view).toHaveAttribute('href', 'https://github.com/fixture-org/receipt/pull/17')
    await expect(openPull).toHaveCount(0)
    assert.deepEqual(
      (await attempts()).map(row => row.action),
      ['push', 'open-pr'],
    )
    assert.equal(ref('main'), fixture.base)
    console.log(
      JSON.stringify({
        mode,
        pushAndDraftAckLost: true,
        attempts: await attempts(),
        receipt,
        basePreserved: true,
        writeFreeReopen: true,
      }),
    )
  } finally {
    await driver.close()
  }
}
exercise()
  .catch(error => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
