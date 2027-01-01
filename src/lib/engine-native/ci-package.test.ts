import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { expect, it } from 'vitest'
import { parse } from 'yaml'
import { createHash } from 'node:crypto'
import { preparePlaywrightArtifact } from './playwright'
import { prepareSeleniumArtifact } from './selenium'
import { sealNativeArtifact, type EngineNativePlan } from './artifact'
import { nativeCiPackageFiles } from './ci-package'

const plan: EngineNativePlan = {
  cases: [
    {
      caseId: 'checkout',
      scenarioRevisionId: 'reviewed',
      title: 'Checkout',
      steps: [
        {
          stepId: 'open',
          operationId: 'browser.navigation.goto',
          version: '1',
          inputs: { url: '/checkout' },
          action: { id: 'open', version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) },
        },
      ],
    },
  ],
}

it.each(['playwright', 'selenium'] as const)(
  'copies %s source byte-exact and emits only a manual CI wrapper',
  engine => {
    const retained = sealNativeArtifact({
      projectId: 'project',
      engine,
      plan,
      generated: engine === 'playwright' ? preparePlaywrightArtifact(plan) : prepareSeleniumArtifact(plan),
    })
    const files = nativeCiPackageFiles(retained)
    const prefix = 'appraise-tests/native-' + engine + '-' + retained.artifactHash.slice(7) + '/'
    expect(files.filter(file => file.name.startsWith(prefix)).length).toBe(retained.artifact.files.length)
    for (const file of retained.artifact.files) {
      const copy = files.find(item => item.name === prefix + file.path)!
      expect(copy.bytes).toEqual(Buffer.from(file.source))
      expect('sha256:' + createHash('sha256').update(copy.bytes).digest('hex')).toBe(file.hash)
    }
    const workflow = parse(files.find(file => file.name.startsWith('.github/workflows/'))!.bytes.toString())
    expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch'])
    expect(workflow.permissions).toEqual({ contents: 'read' })
    expect(workflow.jobs['native-tests'].env).toEqual({
      APPRAISE_BASE_URL: '${{ inputs.base_url }}',
      APPRAISE_ALLOW_CHANGES: 'false',
    })
    const instructions = files.find(file => file.name.endsWith('.md'))!.bytes.toString()
    expect(instructions).toContain('default branch')
    expect(instructions).toContain('immediate pre-merge proof')
    expect(instructions).toContain('APPRAISE_BASE_URL=')
    const commands = workflow.jobs['native-tests'].steps.flatMap((step: { run?: string }) => step.run ?? []).join('\n')
    expect(commands).toContain('sha256sum --check --strict')
    expect(commands).toContain('npm ci --include=dev --ignore-scripts')
    expect(commands).toContain('npm test')
    expect(commands).not.toMatch(/cucumber|compile/i)
    expect(commands.includes('playwright install')).toBe(engine === 'playwright')
    expect(commands.includes('chromedriver')).toBe(engine === 'selenium')
    expect(() =>
      nativeCiPackageFiles({
        ...retained,
        artifact: {
          ...retained.artifact,
          files: retained.artifact.files.map((f, i) => (i === 0 ? { ...f, source: f.source + '\nchanged' } : f)),
        },
      }),
    ).toThrow()
  },
)

it.each(['playwright', 'selenium'] as const)('requires explicit mutation dispatch for exact %s CI wrapper', engine => {
  const retained = sealNativeArtifact({
    projectId: 'project',
    engine,
    plan,
    generated: engine === 'playwright' ? preparePlaywrightArtifact(plan) : prepareSeleniumArtifact(plan),
  })
  const files = nativeCiPackageFiles(retained, { allowDataChanges: true })
  const workflow = parse(files.find(f => f.name.startsWith('.github/workflows/'))!.bytes.toString())
  expect(workflow.on.workflow_dispatch.inputs.allow_data_changes).toMatchObject({
    default: false,
    type: 'boolean',
    required: true,
  })
  expect(workflow.jobs['native-tests'].env.APPRAISE_ALLOW_CHANGES).toBe('${{ inputs.allow_data_changes }}')
  expect(
    workflow.jobs['native-tests'].steps.find(
      (step: { name?: string }) => step.name === 'Require explicit data-changing execution approval',
    ).run,
  ).toBe('test "$APPRAISE_ALLOW_CHANGES" = true')
  for (const f of retained.artifact.files)
    expect(files.find(x => x.name.endsWith('/' + f.path))!.bytes).toEqual(Buffer.from(f.source))
})

it.each(['playwright', 'selenium'] as const)('pins the exact clean %s CI file set before test discovery', engine => {
  const retained = sealNativeArtifact({
    projectId: 'project',
    engine,
    plan,
    generated: engine === 'playwright' ? preparePlaywrightArtifact(plan) : prepareSeleniumArtifact(plan),
  })
  const files = nativeCiPackageFiles(retained)
  const workflow = parse(files.find(f => f.name.startsWith('.github/workflows/'))!.bytes.toString())
  const guard = workflow.jobs['native-tests'].steps.find(
    (s: { name?: string }) => s.name === 'Verify exact reviewed source',
  ).run
  const cwd = mkdtempSync(join(tmpdir(), 'native-ci-clean-'))
  try {
    for (const file of files) {
      const path = join(cwd, file.name)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, file.bytes)
    }
    const verify = () => spawnSync('bash', ['-c', guard], { cwd, encoding: 'utf8' })
    const original = verify()
    expect(original.status, original.stderr).toBe(0)
    const extra = join(
      cwd,
      workflow.jobs['native-tests'].defaults.run['working-directory'],
      'tests',
      engine === 'playwright' ? 'unreviewed.spec.js' : 'unreviewed.test.cjs',
    )
    writeFileSync(extra, '')
    expect(verify().status).toBe(1)
    unlinkSync(extra)
    const manifest = join(cwd, files.find(f => f.name.endsWith('.sha256'))!.name)
    symlinkSync(manifest, extra)
    expect(verify().status).toBe(1)
    unlinkSync(extra)
    writeFileSync(manifest, '\n', { flag: 'a' })
    expect(verify().status).toBe(1)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})
