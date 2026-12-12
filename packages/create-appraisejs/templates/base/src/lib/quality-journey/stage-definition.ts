import { z } from 'zod'

export const journeyStageDefinitionSchema = z
  .object({
    title: z.string().trim().min(1).max(100),
    insertionPoint: z.enum(['BEFORE_EXECUTION', 'AFTER_RESULTS']),
    behavior: z
      .object({
        kind: z.literal('EVIDENCE_REVIEW'),
        mode: z.enum(['ADVISORY', 'REQUIRE_READY']).optional(),
        input: z.enum(['READINESS', 'RUN_EVIDENCE']),
        output: z.literal('FINDING'),
        agentPrompt: z.string().trim().min(1).max(1500).optional(),
      })
      .strict(),
    presentation: z.object({ layout: z.enum(['SUMMARY', 'CHECKLIST']) }).strict(),
  })
  .strict()
  .refine(value => (value.insertionPoint === 'BEFORE_EXECUTION') === (value.behavior.input === 'READINESS'), {
    message: 'Choose readiness before execution or run evidence after results.',
    path: ['behavior', 'input'],
  })
export type JourneyStageDefinition = z.infer<typeof journeyStageDefinitionSchema>

export const journeyStageFixtureSchema = z.enum([
  'READINESS_READY',
  'READINESS_MISSING',
  'RESULT_PASSED',
  'RESULT_FAILED',
  'EVIDENCE_UNAVAILABLE',
])
export type JourneyStageFixture = z.infer<typeof journeyStageFixtureSchema>

export const journeyStageFindingSchema = z
  .object({
    status: z.enum(['READY', 'ATTENTION', 'UNAVAILABLE']),
    summary: z.string().trim().min(1).max(512),
    items: z.array(z.string().trim().min(1).max(512)).max(12),
  })
  .strict()
export type JourneyStageFinding = z.infer<typeof journeyStageFindingSchema>

export const journeyStageInputSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('READINESS'), prepared: z.boolean() }).strict(),
  z.object({ kind: z.literal('RUN_EVIDENCE'), result: z.enum(['PASSED', 'FAILED', 'UNAVAILABLE']) }).strict(),
])

export function evaluateJourneyStage(
  definition: JourneyStageDefinition,
  value: z.infer<typeof journeyStageInputSchema>,
): JourneyStageFinding {
  const input = journeyStageInputSchema.parse(value)
  if (definition.behavior.input !== input.kind) throw new Error('The selected input does not match the stage behavior.')
  if (input.kind === 'READINESS') {
    return input.prepared
      ? {
          status: 'READY',
          summary: 'Approved test preparation is available.',
          items: ['Review the prepared checks and the run target.'],
        }
      : {
          status: 'ATTENTION',
          summary: 'Test preparation is pending.',
          items: ['Return to the Journey to review its current preparation status.'],
        }
  }
  if (input.result === 'UNAVAILABLE')
    return {
      status: 'UNAVAILABLE',
      summary: 'Run evidence is unavailable.',
      items: ['Reopen the original result to check its evidence.'],
    }
  if (input.result === 'FAILED')
    return {
      status: 'ATTENTION',
      summary: 'The recorded test failed.',
      items: [
        'Review the failed assertion and its original approval.',
        'Check whether a human accepted any residual risk.',
      ],
    }
  return {
    status: 'READY',
    summary: 'The recorded test passed.',
    items: ['Review the original test result and its scope.'],
  }
}

export function journeyStageDecision(definition: JourneyStageDefinition, finding: JourneyStageFinding) {
  if (definition.behavior.mode !== 'REQUIRE_READY') return 'ADVISORY'
  return finding.status === 'READY' ? 'ALLOW' : 'HOLD'
}

export function journeyStageFixtureInput(fixture: JourneyStageFixture) {
  const inputs = {
    READINESS_READY: { kind: 'READINESS', prepared: true },
    READINESS_MISSING: { kind: 'READINESS', prepared: false },
    RESULT_PASSED: { kind: 'RUN_EVIDENCE', result: 'PASSED' },
    RESULT_FAILED: { kind: 'RUN_EVIDENCE', result: 'FAILED' },
    EVIDENCE_UNAVAILABLE: { kind: 'RUN_EVIDENCE', result: 'UNAVAILABLE' },
  } as const
  return inputs[journeyStageFixtureSchema.parse(fixture)]
}

export function previewJourneyStage(definition: JourneyStageDefinition, fixture: JourneyStageFixture) {
  return evaluateJourneyStage(journeyStageDefinitionSchema.parse(definition), journeyStageFixtureInput(fixture))
}
