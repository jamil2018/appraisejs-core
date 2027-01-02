import { expect, it } from 'vitest'
import { assessmentHash, assessEvidence, readAdaptive } from './adaptive-assessment'
import { evidenceState } from '@/lib/quality-journey/understanding-evidence'

const input = {
  model: 'model',
  provider: 'provider',
  contextHash: 'context',
  memoryCount: 2,
  hasFailure: true,
  investigator: 'The menu is visible but disabled.',
  triager: 'It cannot be expanded as required.',
  experiments: [
    {
      tool: 'inspect',
      role: 'button',
      purpose: 'Inspect menu',
      region: 'header',
      route: '/',
      field: '',
      expected: '',
      value: '',
    },
  ],
  observations: [{ probe: 'Inspect menu', outcome: 'observed', detail: 'Disabled' }],
  citations: [0, 1],
  verdict: 'TARGET_DEFECT',
  learning: 'The menu control is disabled on the landing page.',
}
it.each(['unknown', 'blocked'])('never accepts %s observations as proof', outcome => {
  const result = assessEvidence({ ...input, observations: [{ ...input.observations[0], outcome }] })
  expect(result.verdict).toBe('INCONCLUSIVE')
  expect(result.learning).toBe('')
})
it('requires real evidence, with sealed failures available for diagnosing validation problems', () => {
  expect(assessEvidence({ ...input, citations: [42] }).verdict).toBe('INCONCLUSIVE')
  const sealedOnly = { ...input, observations: [], experiments: [], citations: [0] }
  expect(assessEvidence(sealedOnly).verdict).toBe('INCONCLUSIVE')
  expect(assessEvidence({ ...sealedOnly, verdict: 'VALIDATION_DEFECT' }).verdict).toBe('INCONCLUSIVE')
  expect(assessEvidence({ ...input, citations: [1] }).verdict).toBe('INCONCLUSIVE')
  expect(assessEvidence(input).verdict).toBe('TARGET_DEFECT')
  expect(assessEvidence({ ...sealedOnly, verdict: 'VALIDATION_DEFECT', hasFailure: false }).verdict).toBe(
    'INCONCLUSIVE',
  )
  expect(() => assessEvidence({ ...input, experiments: [] })).toThrow()
})
it('checks project, report, scenario, and assessment integrity before updating memory', () => {
  const result = assessEvidence(input)
  const binding = { reportId: 'report', reportHash: 'h', journeyId: 'j', targetProjectId: 'p', scenarioId: 'menu' }
  const identity = { ...binding, attemptId: 'attempt' }
  const row = {
    ...identity,
    status: 'complete',
    phase: 'complete',
    resultHash: assessmentHash(identity, result),
    resultJson: JSON.stringify(result),
    startedAt: new Date(),
    completedAt: new Date(),
    attempts: 1,
  }
  expect(readAdaptive(row, binding)).toEqual(result)
  for (const key of Object.keys(binding)) expect(readAdaptive(row, { ...binding, [key]: 'other' })).toBeUndefined()
  expect(
    readAdaptive({ ...row, resultJson: JSON.stringify({ ...result, learning: 'Edited' }) }, binding),
  ).toBeUndefined()
  expect(readAdaptive({ ...row, status: 'running' }, binding)).toBeUndefined()
})
it.each([
  ['VALIDATION_DEFECT', 'validation'],
  ['ENVIRONMENT', 'environment'],
  ['INTERMITTENT', 'intermittent'],
  ['DATA_ISSUE', 'data'],
])('preserves the diagnosis %s separately from the run', (verdict, state) => {
  expect(
    evidenceState({
      kind: 'behavior',
      runs: [{ completedAt: new Date(), state: 'inconclusive', investigation: { verdict } }],
    }),
  ).toBe(state)
})

it('keeps only distinct findings with reliable citations even when the test remains inconclusive', () => {
  const fact = {
    label: 'Menu',
    statement: 'The control was disabled.',
    confidence: 'HIGH',
    subfeature: '',
    citations: [1],
  }
  const result = assessEvidence({
    ...input,
    verdict: 'INCONCLUSIVE',
    citations: [],
    experiments: [...input.experiments, ...input.experiments],
    observations: [...input.observations, { ...input.observations[0], outcome: 'blocked' }],
    behaviors: [{ ...fact, citations: [2] }, { ...fact, citations: [6] }, fact, fact],
  })
  expect(result.behaviors).toEqual([fact])
})
