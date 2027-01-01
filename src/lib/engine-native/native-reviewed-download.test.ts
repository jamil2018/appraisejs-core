import { expect, it } from 'vitest'
import { runInNewContext } from 'node:vm'
import { assertReviewedDownloadPlan, reviewedDownloadTarget, reviewedDownloadRuntime } from './native-reviewed-download'
import { nativeCiPackageFiles } from './ci-package'
import { preparePlaywrightArtifact } from './playwright'
import { prepareSeleniumArtifact } from './selenium'
import { sealNativeArtifact, type EngineNativePlan } from './artifact'
const step = (operationId: string, inputs: Record<string, unknown>) => ({
  stepId: operationId,
  version: '1' as const,
  operationId,
  inputs,
  action: { id: operationId, version: '1', definitionHash: 'sha256:' + 'b'.repeat(64) },
})
const file = step('artifact.file.assert.json.equals', { variableName: 'order', pointer: '/total', expectedJson: '42' })
const plan = {
  changesData: true,
  cases: [
    {
      caseId: 'owned-download',
      scenarioRevisionId: 'reviewed',
      title: 'Owned download',
      steps: [
        step('browser.navigation.goto', { url: '/' }),
        step('browser.downloads.click.and.store.download', { elementName: '#download', variableName: 'order' }),
        file,
      ],
    },
  ],
} as EngineNativePlan
it('activates only the scoped owned loopback guard, refusing alternate target and grants before browser launch', () => {
  expect(reviewedDownloadTarget('http://127.0.0.1:43217')).toBe('http://127.0.0.1:43217/')
  const env = { APPRAISE_BASE_URL: 'http://127.0.0.1:43217/', APPRAISE_ALLOW_CHANGES: 'true' } as Record<string, string>
  runInNewContext(reviewedDownloadRuntime, { URL, process: { env } })
  expect(env.APPRAISE_NATIVE_POLICY).toBe('1')
  for (const target of [
    'https://127.0.0.1:43217/',
    'http://localhost:43217/',
    'http://127.0.0.1:43217/sub',
    'http://127.0.0.1:43217/?secret=x',
    'http://127.0.0.1/',
  ]) {
    expect(() => reviewedDownloadTarget(target)).toThrow()
    expect(() =>
      runInNewContext(reviewedDownloadRuntime, { URL, process: { env: { APPRAISE_BASE_URL: target } } }),
    ).toThrow()
  }
  expect(() =>
    runInNewContext(reviewedDownloadRuntime, {
      URL,
      process: {
        env: {
          APPRAISE_BASE_URL: env.APPRAISE_BASE_URL,
          APPRAISE_ALLOW_CHANGES: 'true',
          APPRAISE_NATIVE_ALLOW_MUTATIONS: 'true',
        },
      },
    }),
  ).toThrow()
  expect(() => assertReviewedDownloadPlan([{ steps: [file, step('api.request.get', {})] }])).toThrow()
  expect(assertReviewedDownloadPlan(plan.cases)).toBe(true)
})
it.each(['playwright', 'selenium'] as const)(
  'seals the %s read-only scope in ordinary native source and export copies exact bytes',
  engine => {
    const generated = engine === 'playwright' ? preparePlaywrightArtifact(plan) : prepareSeleniumArtifact(plan)
    const artifact = sealNativeArtifact({ projectId: 'project', engine, plan, generated })
    const source = artifact.artifact.files.filter(
      f => f.path.startsWith('tests/') || f.path === 'playwright.config.cjs',
    )
    expect(source.some(f => f.source.includes("process.env.APPRAISE_NATIVE_POLICY='1'"))).toBe(true)
    if (engine === 'playwright') {
      const fixture = artifact.artifact.files.find(f => f.path === 'playwright-fixtures.cjs')!
      expect(fixture.source).toContain('(process.env.APPRAISE_BASE_URL, false)')
      expect(fixture.source).not.toContain(
        "(process.env.APPRAISE_BASE_URL, process.env.APPRAISE_ALLOW_CHANGES === 'true')",
      )
    }
    const files = nativeCiPackageFiles(artifact, { allowDataChanges: true })
    const workflow = files.find(f => f.name.startsWith('.github/workflows/'))!.bytes.toString()
    expect(workflow).toContain('Require owned HTTP loopback download target')
    expect(workflow).toContain('Require explicit data-changing execution approval')
    for (const f of artifact.artifact.files)
      expect(files.find(x => x.name.endsWith('/' + f.path))!.bytes).toEqual(Buffer.from(f.source))
  },
)
