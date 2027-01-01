import { createServer } from 'node:http'
import { expect, test } from '@playwright/test'
import prisma from '../src/config/db-config'
import { ensureBuiltInStepDefinitionReadiness } from '../src/services/step-definition/built-in-readiness-service'

test('first no-AI test selects an engine and runs only after exact native review', async ({ page }) => {
  test.setTimeout(240000)
  if (
    !process.env.APPRAISE_E2E_CHAT_JOURNEY_DB ||
    process.env.DATABASE_URL !== 'file:' + process.env.APPRAISE_E2E_CHAT_JOURNEY_DB
  )
    throw Error('Require disposable test database.')
  const engine = process.env.APPRAISE_E2E_FIRST_ENGINE
  if (engine !== 'PLAYWRIGHT' && engine !== 'SELENIUM') throw Error('Select one native engine for this isolated test.')
  const site = createServer((_, response) =>
    response
      .writeHead(200, { 'Content-Type': 'text/html' })
      .end('<!doctype html><title>Native first checkout</title><h1>Native first checkout</h1>'),
  )
  try {
    await new Promise<void>(resolve => site.listen(43217, '127.0.0.1', resolve))
    await ensureBuiltInStepDefinitionReadiness(prisma)
    await page.goto('/projects')
    await page.getByText('Or test one page without AI').click()
    await page.getByLabel('Automation engine', { exact: true }).selectOption(engine)
    await page.getByRole('textbox', { name: 'Web address' }).fill('127.0.0.1:43217')
    await page.getByRole('button', { name: 'Create and review test', exact: true }).click()
    await expect(page).toHaveURL(/\/test-cases\/(?!create)[^/?]+/, { timeout: 120000 })
    const project = await prisma.targetProject.findFirstOrThrow({ where: { automationFramework: engine } })
    expect(await prisma.testRun.count({ where: { targetProjectId: project.id } })).toBe(0)
    expect(await prisma.testCase.count({ where: { targetProjectId: project.id } })).toBe(1)
    await page.getByRole('button', { name: 'Prepare native source', exact: true }).click()
    await expect(page.getByText(new RegExp(engine.toLowerCase() + ' · sha256:'))).toBeVisible({ timeout: 60000 })
    const artifact = await prisma.engineNativeArtifact.findFirstOrThrow({ where: { targetProjectId: project.id } })
    expect(artifact.engine).toBe(engine.toLowerCase())
    expect(await prisma.testRun.count({ where: { targetProjectId: project.id } })).toBe(0)
    await page.getByRole('button', { name: 'Run native on configured fixture', exact: true }).click()
    await expect(page.getByText('Native qualification result', { exact: true })).toBeVisible({ timeout: 180000 })
    const run = await prisma.testRun.findFirstOrThrow({
      where: { targetProjectId: project.id },
      include: { reports: true, engineNativeQualification: true },
    })
    expect(run.result).toBe('PASSED')
    expect(run.engineNativeQualification?.artifactHash).toBe(artifact.artifactHash)
    expect(await prisma.runtimeCapsule.count({ where: { testRunId: run.id } })).toBe(0)
    expect(run.reports).toHaveLength(1)
    await page.goto('/reports/' + run.reports[0].id + '?project=' + project.id)
    await expect(page.getByText('/ shows “Native first checkout”', { exact: true })).toBeVisible()
  } finally {
    site.closeAllConnections()
    if (site.listening) await new Promise<void>(resolve => site.close(() => resolve()))
    await prisma.$disconnect()
  }
})
