import { randomUUID } from 'node:crypto'
import { nativeAdvancedActionDefinitions } from '../../src/lib/engine-native/native-action-catalog'
import { builtInStepDefinitions, computeStepReferenceHash } from '../../packages/cucumber-runtime/src/step-definitions'
import { expect, type Page } from '@playwright/test'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { parse } from 'yaml'
import type { NativeArtifact } from '../../src/lib/engine-native/artifact'
import { parsePlaywrightNativeResult } from '../../src/lib/engine-native/playwright-result'
import { parseSeleniumNativeResult } from '../../src/lib/engine-native/selenium-result'
import { expectedAdvancedMetricSteps } from '../../src/lib/engine-native/result'
import {
  captureNativeRunArtifacts,
  expectedNativeArtifactSteps,
  hasNativeArtifactCustody,
  readNativeArtifactDescriptors,
} from '../../src/services/engine-native/native-artifact-custody'

const exec = promisify(execFile)

export function disposableFlowProject() {
  const db = process.env.APPRAISE_E2E_CHAT_JOURNEY_DB
  if (!db || process.env.DATABASE_URL !== 'file:' + db) throw Error('Require disposable test database.')
  return randomUUID()
}

const definitions = [...builtInStepDefinitions, ...nativeAdvancedActionDefinitions]
export function flowAction(id: string, inputs: Record<string, string | number | boolean>) {
  const definition = definitions.find(d => d.identity.id === id)
  if (!definition) throw Error('Missing reviewed definition: ' + id)
  const { version } = definition.identity
  return { step: { id, version, definitionHash: computeStepReferenceHash(definition) }, inputs }
}

// Exercise both downloads through the reviewed run and collaboration screens.
// Only disposable, independent loopback scenarios with explicit approval use this helper.
export async function replayReviewedFlow(
  page: Page,
  runId: string,
  prepared: { artifactJson: string; artifactHash: string },
  statuses: string[],
  fixturePort = 43217,
) {
  const artifact: NativeArtifact = JSON.parse(prepared.artifactJson)
  const { engine, projectId } = artifact
  const retained = { artifact, artifactHash: prepared.artifactHash }
  const root = await mkdtemp(join(tmpdir(), 'reviewed-flow-'))
  async function download(name: string, directory: string) {
    const link = page.getByRole('link', { name, exact: true })
    await expect(link).toBeVisible()
    const response = await page.request.get((await link.getAttribute('href'))!)
    expect(response.ok()).toBe(true)
    const zip = join(root, directory + '.zip')
    await writeFile(zip, await response.body())
    const target = join(root, directory)
    await exec('unzip', ['-q', zip, '-d', target])
    return target
  }
  async function verify(directory: string) {
    for (const file of artifact.files) {
      const bytes = await readFile(join(directory, file.path))
      expect(bytes.equals(Buffer.from(file.source)), file.path).toBe(true)
    }
  }
  try {
    await page.goto('/test-runs/' + runId + '?project=' + projectId)
    await verify(await download('Download exact native source', 'source'))
    await page.goto('/collaboration/export-ci?project=' + projectId)
    await page
      .getByRole('region', { name: 'Reviewed native CI packages' })
      .getByRole('link', { name: 'Review source and CI package' })
      .click()
    const dir = await download('Download exact native CI package', 'ci')
    const id = 'native-' + engine + '-' + prepared.artifactHash.slice(7)
    const cwd = join(dir, 'appraise-tests', id)
    await verify(cwd)
    await exec('sha256sum', ['--check', '--strict', '.github/appraise-source/' + id + '.sha256'], { cwd: dir })
    const workflow = parse(await readFile(join(dir, '.github/workflows/appraise-' + id + '.yml'), 'utf8'))
    expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch'])
    expect(workflow.on.workflow_dispatch.inputs.allow_data_changes).toMatchObject({ type: 'boolean', default: false })
    const job = workflow.jobs['native-tests']
    expect(job.env.APPRAISE_ALLOW_CHANGES).toBe('${{ inputs.allow_data_changes }}')
    expect(job.steps).toContainEqual(expect.objectContaining({ run: 'test "$APPRAISE_ALLOW_CHANGES" = true' }))
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_PATH: '',
      NODE_OPTIONS: '',
      APPRAISE_BASE_URL: 'http://127.0.0.1:' + fixturePort,
      APPRAISE_ALLOW_CHANGES: 'true',
    }
    delete env.APPRAISE_NATIVE_POLICY
    const verifySource = job.steps.find((step: { name?: string }) => step.name === 'Verify exact reviewed source')
    expect(verifySource).toMatchObject({ 'working-directory': '.', run: expect.any(String) })
    await exec('bash', ['-e', '-o', 'pipefail', '-c', verifySource.run], { cwd: dir, env, timeout: 30_000 })
    await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd, env, timeout: 120000 })
    const { stdout } = await exec('npm', ['test', '--silent'], {
      cwd,
      env,
      timeout: 120000,
      maxBuffer: 8 * 1024 * 1024,
    })
    const reportText = engine === 'playwright' ? await readFile(join(cwd, 'test-results/report.json'), 'utf8') : stdout
    const input = {
      reportText,
      exitCode: 0,
      expectedCases: artifact.cases.map(({ caseId, flow }) => ({
        caseId,
        flow,
        stepIds: flow
          ? flow.steps.map(s => s.stepId)
          : artifact.stepMappings.filter(s => s.caseId === caseId).map(s => s.stepId),
      })),
      expectedArtifactSteps: expectedNativeArtifactSteps(retained),
      expectedAdvancedMetricSteps: expectedAdvancedMetricSteps(retained),
    }
    const result = (engine === 'playwright' ? parsePlaywrightNativeResult : parseSeleniumNativeResult)(input)
    expect(result.cases[0].status).toBe('passed')
    expect(result.cases[0].steps.map(s => s.status.toUpperCase())).toEqual(statuses)
    const descriptors = readNativeArtifactDescriptors(retained, { engine, reportText, exitCode: 0 })
    // A flat scenario without file-producing Actions has no artifact custody manifest.
    if (descriptors === undefined) {
      expect(hasNativeArtifactCustody(retained)).toBe(false)
      expect(artifact.cases.every(c => !c.flow)).toBe(true)
      expect(input.expectedArtifactSteps).toEqual([])
    }
    const { artifacts } = await captureNativeRunArtifacts(cwd, retained, result, descriptors ?? [])
    expect(new Set(artifacts.map(a => a.stepId))).toEqual(new Set(input.expectedArtifactSteps.map(s => s.stepId)))
    await verify(cwd)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
