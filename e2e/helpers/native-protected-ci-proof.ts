import { execFile, execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, type Page } from '@playwright/test'
import { parse as parseYaml } from 'yaml'

/** Verify the actual AppraiseJS optional review, downloaded exact bytes, GitHub
 * secret-reference isolation and native CLI with disposable synthetic values.
 * No GitHub secret service or workflow dispatch is involved. */
export async function verifyProtectedNativeCiExport(input: {
  page: Page
  artifactHash: string
  artifactJson: string
  engine: 'playwright' | 'selenium'
  target: string
  privateValues: readonly string[]
  resolveAlias: (alias: string) => string | undefined
}) {
  const panel = input.page.getByRole('region', { name: 'Protected native CI secret references' })
  const link = panel.getByRole('link', { name: 'Download exact protected native CI package' })
  await expect(panel).toBeVisible()
  await expect(panel).toContainText(input.target)
  await expect(link).toHaveCount(0)
  await panel.getByRole('checkbox', { name: /Approve these exact value-free secret references/ }).check()
  await expect(link).toBeVisible()
  const href = (await link.getAttribute('href'))!
  const missing = new URL(href, 'http://placeholder.invalid')
  missing.searchParams.delete('ciIdentityReviewHash')
  expect((await input.page.request.get(missing.pathname + missing.search)).ok()).toBe(false)
  missing.searchParams.set('ciIdentityReviewHash', 'sha256:' + 'f'.repeat(64))
  expect((await input.page.request.get(missing.pathname + missing.search)).ok()).toBe(false)
  const response = await input.page.request.get(href)
  expect(response.ok()).toBe(true)
  const dir = await mkdtemp(join(tmpdir(), 'appraise-protected-ci-'))
  try {
    const archive = join(dir, 'source.zip')
    await writeFile(archive, await response.body())
    execFileSync('unzip', ['-q', archive, '-d', dir])
    const id = 'native-' + input.engine + '-' + input.artifactHash.slice(7)
    const packageDir = join(dir, 'appraise-tests', id)
    const retained = JSON.parse(input.artifactJson) as { files: { path: string; source: string }[] }
    for (const file of retained.files)
      expect(await readFile(join(packageDir, file.path))).toEqual(Buffer.from(file.source))
    execFileSync('sha256sum', ['--check', '--strict', '.github/appraise-source/' + id + '.sha256'], { cwd: dir })
    const workflowText = await readFile(join(dir, '.github/workflows/appraise-' + id + '.yml'), 'utf8')
    const mappingText = await readFile(join(dir, 'appraise-ci-' + id + '-identity-references.json'), 'utf8')
    for (const value of input.privateValues) {
      expect(workflowText).not.toContain(value)
      expect(mappingText).not.toContain(value)
      for (const file of retained.files) expect(file.source).not.toContain(value)
    }
    const workflow = parseYaml(workflowText)
    const job = workflow.jobs['native-tests']
    expect(JSON.stringify(job.env)).not.toContain('secrets.')
    const runStep = job.steps.find((step: { name?: string }) => step.name === 'Execute reviewed native source')
    expect(runStep).toBeDefined()
    for (const step of job.steps) if (step !== runStep) expect(JSON.stringify(step)).not.toContain('secrets.')
    const targetGuard = job.steps.find(
      (step: { name?: string }) => step.name === 'Require exact reviewed protected target',
    )
    expect(targetGuard.env.APPRAISE_REVIEWED_BASE_URL).toBe(input.target)
    expect(
      job.steps.find((step: { name?: string }) => step.name === 'Require explicit data-changing execution approval'),
    ).toBeDefined()
    const publicEnv: NodeJS.ProcessEnv = {
      NODE_ENV: 'test',
      ...Object.fromEntries(
        Object.entries(process.env).filter(([key]) =>
          [
            'PATH',
            'HOME',
            'TMPDIR',
            'TMP',
            'TEMP',
            'LANG',
            'LC_ALL',
            'CHROME_BIN',
            'CHROMEDRIVER_PATH',
            'PLAYWRIGHT_BROWSERS_PATH',
            'CI',
          ].includes(key),
        ),
      ),
    }
    const env: NodeJS.ProcessEnv = { ...publicEnv, APPRAISE_BASE_URL: input.target, APPRAISE_ALLOW_CHANGES: 'true' }
    for (const [key, raw] of Object.entries(runStep.env as Record<string, string>)) {
      const match = /^\$\{\{ secrets\.([A-Z0-9_]+) \}\}$/.exec(raw)
      if (match) {
        const value = input.resolveAlias(match[1])
        expect(value, 'reviewed named alias has matching synthetic value').toBeDefined()
        env[key] = value!
      } else env[key] = raw
    }
    await promisify(execFile)('npm', ['ci', '--include=dev', '--ignore-scripts'], {
      cwd: packageDir,
      env: publicEnv,
      timeout: 120000,
    })
    const run = await promisify(execFile)('npm', ['test', '--silent'], {
      cwd: packageDir,
      env,
      timeout: 120000,
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
    })
    const report =
      input.engine === 'playwright' ? await readFile(join(packageDir, 'test-results/report.json'), 'utf8') : run.stdout
    for (const value of input.privateValues) {
      expect(run.stdout).not.toContain(value)
      expect(run.stderr).not.toContain(value)
      expect(report).not.toContain(value)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
