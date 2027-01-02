import { expect, it } from 'vitest'
import { groundedAssessment, investigationHash, previousAssessments, readAssessment } from './investigation-result'
import { evidenceState } from '@/lib/quality-journey/understanding-evidence'
const input = {
  provider: 'CHATGPT',
  model: 'test',
  investigator: 'Observed',
  triager: 'Reproduced',
  verdict: 'TARGET_DEFECT',
  observations: ['exact', 'word', 'phrase', 'absent', 'suggestion'].map(probe => ({
    probe,
    outcome: ['word', 'suggestion'].includes(probe) ? 'found' : 'empty',
  })),
}
it.each(['exact', 'word', 'absent'])('requires a reliable %s control', probe => {
  expect(
    groundedAssessment({
      ...input,
      observations: input.observations.map(o => (o.probe === probe ? { ...o, outcome: 'unknown' } : o)),
    }).verdict,
  ).toBe('INCONCLUSIVE')
})
it('cannot convert a passing recheck to a test defect or use duplicate probes', () => {
  expect(groundedAssessment({ ...input, verdict: 'VALIDATION_DEFECT' }).verdict).toBe('INCONCLUSIVE')
  expect(() => groundedAssessment({ ...input, observations: Array(5).fill(input.observations[0]) })).toThrow()
})
it('retains an earlier assessment and rejects stale or substituted bindings', () => {
  const binding = { reportId: 'r', reportHash: 'h', scenarioId: 's', journeyId: 'j', targetProjectId: 'p' }
  const result = groundedAssessment({ ...input, verdict: 'INCONCLUSIVE' })
  const row = {
    ...binding,
    attemptId: 'a',
    startedAt: new Date(),
    completedAt: new Date(),
    attempts: 1,
    status: 'complete',
    phase: 'complete',
    resultJson: JSON.stringify(result),
    resultHash: investigationHash({ ...binding, attemptId: 'a' }, result),
  }
  const prior = previousAssessments(row, binding)
  expect(groundedAssessment({ ...input, prior }).prior?.[0].result).toEqual(result)
  for (const key of Object.keys(binding))
    expect(readAssessment(row, { ...binding, [key]: 'different' })).toBeUndefined()
  expect(readAssessment({ ...row, attemptId: 'b' }, binding)).toBeUndefined()
})
it('allows later verified evidence to supersede an investigated failure', () => {
  expect(
    evidenceState({
      kind: 'behavior',
      runs: [
        { completedAt: new Date(1), state: 'inconclusive', investigation: { verdict: 'TARGET_DEFECT' } },
        { completedAt: new Date(2), state: 'verified' },
      ],
    }),
  ).toBe('verified')
})
