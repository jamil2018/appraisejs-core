import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { preparePlaywrightArtifact, type PlaywrightArtifactInput } from './playwright'
import { journeyOperation } from '@/lib/native-compiler/journey-steps'
import { nativeOperation } from '@/lib/native-compiler/capabilities'

const identity = { id: 'step-definition', version: '2', definitionHash: 'sha256:' + 'd'.repeat(64) }
const input: PlaywrightArtifactInput = {
  cases: [
    {
      caseId: 'case-42',
      scenarioRevisionId: 'rev-1',
      title: 'Checkout shipping',
      steps: [
        {
          stepId: 'open',
          operationId: journeyOperation.goto,
          version: '1',
          locatorMode: 'journey',
          inputs: { url: '/checkout' },
          action: identity,
        },
        {
          stepId: 'check',
          operationId: journeyOperation.equals,
          version: '1',
          locatorMode: 'journey',
          inputs: { elementName: '#shipping', elementText: 'Free', shouldEqual: true },
          action: identity,
        },
      ],
    },
  ],
}

describe('native Playwright artifact', () => {
  it('prepares deterministic direct runner source and stable Action revision mappings', () => {
    const artifact = preparePlaywrightArtifact(input)
    expect(artifact).toEqual(preparePlaywrightArtifact(input))
    expect(artifact.stepMappings).toEqual(
      ['open', 'check'].map(stepId => ({ caseId: 'case-42', scenarioRevisionId: 'rev-1', stepId, action: identity })),
    )
    expect(artifact.files.map(f => f.source).join('\n')).not.toMatch(/cucumber|node:child_process/i)
    expect(artifact.files.find(f => f.path === 'actions.cjs')?.source).toContain('async function checkEquals')
    expect(artifact.files.find(f => f.path.endsWith('.spec.cjs'))?.source).toContain('test.step("check"')
    expect(artifact.entrypoint).toEqual(['playwright', 'test'])
  })
  it('ships the exact engine-only npm lock and preserves multi-case source order', () => {
    const multi = structuredClone(input)
    multi.cases.push({ ...structuredClone(multi.cases[0]), caseId: 'case-43', scenarioRevisionId: 'rev-2' })
    const artifact = preparePlaywrightArtifact(multi)
    const lockSource = artifact.files.find(f => f.path === 'package-lock.json')!.source
    expect(lockSource).toBe(readFileSync(new URL('./playwright-package-lock.json', import.meta.url), 'utf8'))
    const lock = JSON.parse(lockSource)
    const pkg = JSON.parse(artifact.files.find(f => f.path === 'package.json')!.source)
    expect(lock.packages[''].dependencies).toEqual(pkg.dependencies)
    expect(pkg.dependencies).toEqual({ '@playwright/test': '1.61.1' })
    expect(lock.packages['node_modules/@playwright/test'].version).toBe('1.61.1')
    expect(Object.keys(lock.packages).sort()).toEqual([
      '',
      'node_modules/@playwright/test',
      'node_modules/fsevents',
      'node_modules/playwright',
      'node_modules/playwright-core',
    ])
    expect(artifact.files.map(f => f.path)).toEqual([
      'actions.cjs',
      'direct-https-reporter.cjs',
      'direct-session.cjs',
      'lifecycle.cjs',
      'managed-policy.cjs',
      'package-lock.json',
      'package.json',
      'playwright-fixtures.cjs',
      'playwright.config.cjs',
      'tests/case-1.spec.cjs',
      'tests/case-2.spec.cjs',
    ])
    expect(
      artifact.stepMappings.map(({ caseId, scenarioRevisionId, stepId }) => [caseId, scenarioRevisionId, stepId]),
    ).toEqual([
      ['case-42', 'rev-1', 'open'],
      ['case-42', 'rev-1', 'check'],
      ['case-43', 'rev-2', 'open'],
      ['case-43', 'rev-2', 'check'],
    ])
  })
  it('rejects unsupported and invalid inputs before source preparation', () => {
    const changed = structuredClone(input)
    changed.cases[0].steps[1].operationId = 'unsupported'
    expect(() => preparePlaywrightArtifact(changed)).toThrow('Unsupported')
    const strict = structuredClone(input)
    strict.cases[0].steps[1].locatorMode = 'strict'
    expect(() => preparePlaywrightArtifact(strict)).toThrow('Unsupported')
    const invalid = structuredClone(input)
    invalid.cases[0].steps[0].inputs.url = '//other.test'
    expect(() => preparePlaywrightArtifact(invalid)).toThrow()
  })
  it('requires trusted reviewed identity at preparation and marks write-capable tests', () => {
    const write = structuredClone(input)
    write.cases[0].steps.push({
      stepId: 'click',
      operationId: journeyOperation.click,
      version: '1',
      inputs: { target: '#submit' },
      action: identity,
      locatorMode: 'journey',
    })
    expect(preparePlaywrightArtifact(write).files.find(f => f.path.endsWith('.spec.cjs'))?.source).toContain(
      'APPRAISE_ALLOW_CHANGES',
    )
    write.cases[0].steps[0].action = { ...identity, definitionHash: '' }
    expect(() => preparePlaywrightArtifact(write)).toThrow('Missing reviewed Action')
  })
  it('can directly open the environment without a generated feature', () => {
    const direct = structuredClone(input)
    direct.cases[0].steps[0] = {
      stepId: 'open',
      operationId: nativeOperation.navigate,
      version: '1',
      inputs: {},
      action: identity,
    }
    expect(preparePlaywrightArtifact(direct).files.find(f => f.path === 'actions.cjs')?.source).toContain(
      'await page.goto(baseURL)',
    )
  })
})
