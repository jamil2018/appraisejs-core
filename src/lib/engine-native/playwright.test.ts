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
