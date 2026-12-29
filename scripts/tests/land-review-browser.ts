import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect, type Page } from '@playwright/test'

import prisma from '@/config/db-config'
import { checkGithubSetup } from '@/services/github-setup/github-setup'
import { saveGithubSetupPreference } from '@/services/github-setup/preferences'

import { landRehearsalCheckout } from './fixtures/land-rehearsal-checkout'

const [app, home, mode] = process.argv.slice(2)
assert.ok(app && home && mode && new URL(app).hostname === '127.0.0.1')
assert.ok(process.env.DATABASE_URL?.endsWith('/land.db'))

type Checkout = Awaited<ReturnType<typeof landRehearsalCheckout>>

async function registerFixture(f: Checkout, targetProjectId: string) {
  await prisma.targetProject.update({
    where: { id: targetProjectId },
    data: { kind: 'LOCAL_WORKSPACE', canonicalPath: f.checkout, canonicalIdentity: 'path:' + f.checkout },
  })
  if (mode === 'ownership') return
  await prisma.collaborationBinding.create({
    data: {
      targetProjectId,
      repositoryRoot: f.checkout,
      portableProjectId: f.observation.portableProjectId,
      remoteName: 'origin',
      trackedBranch: 'main',
      remoteAuthRepairRequired: true,
    },
  })
}

async function connectFixture(f: Checkout, targetProjectId: string) {
  const project = {
    id: targetProjectId,
    kind: 'LOCAL_WORKSPACE' as const,
    canonicalPath: f.checkout,
    canonicalIdentity: 'path:' + f.checkout,
    normalizedRemoteOrigin: null,
    displayName: 'Land fixture',
    source: 'url' as const,
  }
  const settings = { APPRAISE_GITHUB_CLI_ENABLED: '1', APPRAISE_GITHUB_CLI_PATH: join(home, 'gh') }
  const checked = await checkGithubSetup(
    project,
    { repositoryUrl: 'https://github.com/fixture-org/receipt', account: 'octocat', branch: '' },
    null,
    settings,
  )
  assert.equal(checked.ok, true)
  if (!checked.ok) throw new Error('The fixture checkout could not be verified.')
  const cwd = process.cwd()
  try {
    process.chdir(home)
    await saveGithubSetupPreference(project, checked.preference)
  } finally {
    process.chdir(cwd)
  }
}

async function reviewChoice(page: Page, f: Checkout) {
  const panel = page.getByRole('region', { name: 'Conflict review' })
  await expect(panel).toContainText('base “Base receipt label”; feature “Feature receipt label”')
  await panel.getByRole('button', { name: 'Review labels' }).click()
  const history = panel.getByRole('list', { name: 'Proposal history' })
  await expect(history).toContainText('Initial proposal uses the base label')
  await panel.getByRole('button', { name: 'Revise choice', exact: true }).click()
  await panel.getByRole('button', { name: 'Use feature label' }).click()
  await panel.getByRole('button', { name: 'Revise choice', exact: true }).last().click()
  await expect(history).toContainText('Revised proposal uses the feature label')
  await page.reload()
  await expect(history.getByRole('listitem')).toHaveCount(2)
  const review = panel.getByRole('button', { name: 'Review local resolution' })
  if (process.env.APPRAISE_GITHUB_BRANCH_WRITE_ENABLED !== '1') {
    await expect(review).toHaveCount(0)
    await expect(panel).toContainText('host must enable GitHub branch writes')
    return
  }
  await review.click()
  await panel.getByRole('button', { name: 'Confirm: create local resolution branch' }).click()
  await expect(panel).toContainText('Local branch: appraise/land-resolution/')
  const branch =
    (await panel.getByRole('status').filter({ hasText: 'Local branch:' }).textContent())?.match(
      /Local branch: ([^ ]+)\. Commit: ([a-f0-9]{40})/,
    ) ?? []
  assert.ok(branch[1] && branch[2])
  assert.equal(f.git('show', '-s', '--format=%P', branch[2]), `${f.base} ${f.head}`)
  assert.equal(f.git('rev-parse', branch[1]), branch[2])
}

async function reviewPanel(page: Page, f: Checkout, targetProjectId: string) {
  await page.goto(app + '/collaboration/changes?project=' + targetProjectId)
  await page.getByRole('link', { name: 'Review GitHub branch' }).click()
  const panel = page.getByRole('region', { name: 'Conflict review' })
  await expect(panel).toBeVisible({ timeout: 20000 })
  if (mode !== 'mask' && mode !== 'ownership') return reviewChoice(page, f)
  await expect(panel.getByRole('alert')).toContainText(
    mode === 'mask' ? 'What expected behavior should this test verify?' : 'collaboration ownership',
  )
  await expect(panel.getByRole('button', { name: 'Review labels' })).toHaveCount(0)
}

async function exercise() {
  const f = await landRehearsalCheckout(home, mode === 'mask' ? 'mask' : mode === 'locator' ? 'locator' : 'clean')
  const { targetProjectId } = await prisma.qualityJourney.findFirstOrThrow()
  await registerFixture(f, targetProjectId)
  const index = await readFile(join(f.checkout, '.git', 'index'))
  const refs = f.git('show-ref')
  const remoteRefs = execFileSync('/usr/bin/git', ['--git-dir=' + f.bare, 'show-ref'], { encoding: 'utf8' })
  await connectFixture(f, targetProjectId)

  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    await page.route('**/*', async route => {
      if (new URL(route.request().url()).origin !== new URL(app).origin) return route.abort()
      return route.continue()
    })
    await reviewPanel(page, f, targetProjectId)
    assert.deepEqual(await readFile(join(f.checkout, '.git', 'index')), index)
    assert.equal(f.git('rev-parse', 'HEAD'), f.head)
    assert.equal(f.git('status', '--porcelain'), '')
    assert.ok(f.git('show-ref').includes(refs))
    assert.equal(execFileSync('/usr/bin/git', ['--git-dir=' + f.bare, 'show-ref'], { encoding: 'utf8' }), remoteRefs)
    await assert.rejects(readFile(f.sentinel), { code: 'ENOENT' })
    await writeFile(join(home, 'land-browser-result.json'), JSON.stringify({ mode, head: f.head, base: f.base }))
  } finally {
    await browser.close()
  }
}

async function main() {
  try {
    await exercise()
  } catch (error) {
    console.error(error)
    process.exitCode = 1
  } finally {
    await prisma.$disconnect()
  }
}
void main()
