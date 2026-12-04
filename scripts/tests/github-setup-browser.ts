import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { chromium, expect } from '@playwright/test'

import prisma from '@/config/db-config'
import { createTargetProjectFixture } from '@/test/migrated-test-database'

const [app, hostRoot, evidence] = process.argv.slice(2)
assert.ok(app && hostRoot && evidence && new URL(app).hostname === 'localhost')
assert.ok(process.env.DATABASE_URL?.endsWith('/github-setup.db'))

async function exercise() {
  const state = (value: unknown) => writeFile(join(hostRoot, 'gh-state.json'), JSON.stringify(value))
  async function project(name: string, repository: string) {
    const path = join(hostRoot, name)
    await mkdir(path)
    const git = (...args: string[]) => execFileSync('/usr/bin/git', args, { cwd: path }).toString().trim()
    git('init', '-q', '--initial-branch=main')
    git(
      '-c',
      'user.name=Setup fixture',
      '-c',
      'user.email=setup@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '--allow-empty',
      '-qm',
      'Fixture base',
    )
    git('config', 'remote.origin.url', 'https://github.com/' + repository + '.git')
    const setup = await createTargetProjectFixture(prisma, {
      id: randomUUID(),
      kind: 'LOCAL_WORKSPACE',
      displayName: name,
      canonicalIdentity: 'path:' + path,
      canonicalPath: path,
      fingerprint: randomUUID(),
    })
    return { id: setup.id, base: git('rev-parse', 'HEAD'), path }
  }
  const one = await project('North checkout', 'fixture-org/receipt')
  const two = await project('South checkout', 'fixture-org/south')
  await state({ base: one.base, mode: 'read-only' })
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ reducedMotion: 'reduce' })
    const main = page.getByRole('main')
    const check = main.getByRole('button', { name: /Check and save setup|Recheck and save/ })
    const preview = main.getByRole('region', { name: 'Repository preview' })
    const repository = main.getByLabel('GitHub repository URL')
    const account = main.getByLabel('Expected GitHub username')
    const branch = main.getByLabel('Base branch')
    const open = (id: string) => page.goto(app + '/collaboration/github?project=' + id)
    await page.route('**/*', route =>
      new URL(route.request().url()).origin === new URL(app).origin ? route.continue() : route.abort(),
    )
    await page.goto(app + '/authoring?project=' + one.id)
    await page.getByRole('link', { name: 'Integrations', exact: true }).click()
    await main.getByRole('link', { name: 'GitHub setup', exact: true }).press('Enter')
    await expect(main.getByRole('heading', { name: 'GitHub setup', exact: true })).toBeVisible()
    assert.equal(await readFile(join(hostRoot, 'gh-requests.jsonl'), 'utf8').catch(() => ''), '')
    const originalConfig = await readFile(join(one.path, '.git', 'config'))
    await repository.fill('https://github.com/fixture-org/receipt')
    await account.fill('another-account')
    await check.press('Enter')
    await expect(preview.getByRole('alert')).toContainText('using octocat on this host')
    await account.fill('octocat')
    await check.press('Enter')
    await expect(preview.getByRole('status')).toContainText('Repository and branch verified')
    await expect(preview.getByText('fixture-org/receipt · Private')).toBeVisible()
    await expect(preview.getByText('Read-only access reported.')).toBeVisible()
    await expect(preview.getByText('The checkout matches the selected branch revision.')).toBeVisible()
    await expect(branch).toHaveValue('main')
    await branch.fill('release/nightly')
    await expect(preview.getByRole('status')).toContainText('Inputs changed')
    await check.press('Enter')
    await expect(preview.getByText('release/nightly', { exact: true })).toBeVisible()
    await page.screenshot({ path: join(evidence, 'github-setup-desktop.png'), animations: 'disabled' })
    await page.reload()
    await expect(branch).toHaveValue('release/nightly')
    await expect(preview.getByRole('status')).toContainText('Saved preferences')

    await state({ mode: 'expired' })
    await check.press('Enter')
    await expect(preview.getByRole('alert')).toContainText('signed out, expired, or revoked')
    await expect(preview.getByRole('link', { name: 'Review Playwright export' })).toHaveCount(0)
    assert.ok(!(await page.content()).includes('fixture-only-diagnostic'))
    await state({ mode: 'no-access' })
    await check.press('Enter')
    await expect(preview.getByRole('alert')).toContainText('private repository access')

    await page.getByRole('button', { name: 'Active project', exact: true }).press('Enter')
    await page.getByRole('menuitem', { name: 'South checkout' }).press('Enter')
    await expect(page).toHaveURL(app + '/collaboration/github?project=' + two.id)
    await expect(repository).toHaveValue('')
    await repository.fill('https://github.com/fixture-org/receipt')
    await account.fill('octocat')
    const transcript = join(hostRoot, 'gh-requests.jsonl')
    const before = await readFile(transcript, 'utf8')
    await check.press('Enter')
    await expect(preview.getByRole('alert')).toContainText('does not match this checkout’s origin')
    assert.equal(await readFile(transcript, 'utf8'), before)

    await state({ mode: 'public', repository: 'fixture-org/south', base: two.base })
    await page.setViewportSize({ width: 320, height: 760 })
    await repository.fill('https://github.com/fixture-org/south')
    await branch.fill('')
    await branch.press('Tab')
    await expect(check).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(preview.getByText('fixture-org/south · Public')).toBeVisible()
    await expect(preview.getByRole('link', { name: 'Review Playwright export' })).toHaveAttribute(
      'href',
      '/authoring/playwright-export?project=' + two.id,
    )
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
    await page.screenshot({ path: join(evidence, 'github-setup-320.png'), fullPage: true, animations: 'disabled' })
    await preview.getByRole('link', { name: 'Review Playwright export' }).press('Enter')
    await expect(main.getByRole('heading', { name: 'Export project to Playwright' })).toBeVisible()
    await expect(page).toHaveURL(app + '/authoring/playwright-export?project=' + two.id)
    await open(one.id)
    await expect(repository).toHaveValue('https://github.com/fixture-org/receipt')
    await expect(branch).toHaveValue('release/nightly')
    assert.equal(await prisma.collaborationOperation.count(), 0)
    assert.equal(await prisma.testRun.count(), 0)
    assert.deepEqual(await readFile(join(one.path, '.git', 'config')), originalConfig)
    const requests = (await readFile(transcript, 'utf8'))
      .trim()
      .split('\n')
      .map(line => JSON.parse(line))
    assert.ok(requests.every(request => request.args[5] === 'GET' && !request.overrideSeen && request.promptsDisabled))
    const preferences = join(hostRoot, '.appraise', 'github-setup')
    const saved = await Promise.all((await readdir(preferences)).map(name => readFile(join(preferences, name), 'utf8')))
    assert.equal(saved.length, 2)
    assert.ok(saved.every(value => !value.includes('synthetic-override') && !value.includes('fixture-only-diagnostic')))
    console.log(
      JSON.stringify({
        checkedProjects: 2,
        requests: requests.length,
        capabilityChecksOnly: true,
        savedBranches: ['release/nightly', 'main'],
        credentialOverrideExcluded: true,
        wrongAccount: true,
        revoked: true,
        privateDenied: true,
        foreignOriginRefusedBeforeCli: true,
        browserWidth: 320,
        exportReviewOpened: true,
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
