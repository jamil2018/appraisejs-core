import { expect, it } from 'vitest'
import {
  evaluateJourneyStage,
  journeyStageDefinitionSchema,
  journeyStageFindingSchema,
  previewJourneyStage,
} from './stage-definition'

const definition = journeyStageDefinitionSchema.parse({
  title: 'QA sign-off',
  insertionPoint: 'AFTER_RESULTS',
  behavior: {
    kind: 'EVIDENCE_REVIEW',
    input: 'RUN_EVIDENCE',
    output: 'FINDING',
    agentPrompt: 'Summarize the recorded finding.',
  },
  presentation: { layout: 'CHECKLIST' },
})

it('previews the same typed input as a pinned advisory stage', () => {
  const finding = previewJourneyStage(definition, 'RESULT_FAILED')
  expect(finding).toEqual(evaluateJourneyStage(definition, { kind: 'RUN_EVIDENCE', result: 'FAILED' }))
  expect(finding.status).toBe('ATTENTION')
  expect(previewJourneyStage(definition, 'EVIDENCE_UNAVAILABLE').status).toBe('UNAVAILABLE')
  expect(() => previewJourneyStage(definition, 'READINESS_READY')).toThrow()
})
it('retains the original version content when its advisory mode was implicit', () => {
  expect(journeyStageDefinitionSchema.parse(definition)).toEqual(definition)
  expect(journeyStageDefinitionSchema.parse(definition).behavior).not.toHaveProperty('mode')
})

it('restricts behavior, inputs and presentation to the supported contracts', () => {
  for (const change of [
    { insertionPoint: 'BEFORE_EXECUTION' },
    { behavior: { ...definition.behavior, output: 'PERMIT_EXECUTION' } },
    { presentation: { layout: 'CHECKLIST', html: '<b>untrusted</b>' } },
    { behavior: { ...definition.behavior, tools: ['run-tests'] } },
  ])
    expect(journeyStageDefinitionSchema.safeParse({ ...definition, ...change }).success).toBe(false)
  const finding = previewJourneyStage(definition, 'RESULT_PASSED')
  expect(journeyStageFindingSchema.safeParse({ ...finding, approveDeployment: true }).success).toBe(false)
})
