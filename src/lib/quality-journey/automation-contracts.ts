import { createHash } from 'node:crypto'
import { z } from 'zod'
import { parseSeleniumNativeLocator } from '@/lib/engine-native/selenium-selector'
import { canonicalContractJson } from '@/lib/catalog-contracts'
import { qualityJourneyContractVersion, qualityJourneyIdentifierSchema, workerResultEnvelopeSchema } from './contracts'

const id = qualityJourneyIdentifierSchema
const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/)

export const preparedRuntimeCapsuleSchema = z
  .object({
    schemaVersion: z.literal(qualityJourneyContractVersion),
    capsuleId: id,
    journeyId: id,
    targetProjectId: id,
    cycleId: id,
    materializationId: id,
    inputHash: digest,
    manifestHash: digest,
    status: z.literal('PREPARED'),
    // This is an explicit phase boundary. A managed RuntimeCapsule is created
    // only by Phase 7 with a TestRun binding.
    testRunId: z.never().optional(),
    runtimeCapsuleId: z.never().optional(),
  })
  .strict()

/** Durable target ownership proof.  It deliberately describes authored
 * content rather than generated IDs, so semantic reuse is bounded by a full
 * canonical packet and cannot become a name-only lookup. */
export const automationTargetBindingSchema = z
  .object({
    schemaVersion: z.literal(qualityJourneyContractVersion),
    targetProjectId: id,
    moduleId: id,
    suite: z
      .object({
        id,
        name: z.string(),
        description: z.string().nullable(),
        membership: z
          .object({
            version: z.literal('REVIEWED_REQUIREMENT_GROUP_V1'),
            caseIds: z
              .array(id)
              .min(2)
              .max(512)
              .refine(ids => ids.every((value, index) => index === 0 || ids[index - 1]! < value)),
          })
          .strict()
          .optional(),
      })
      .strict(),
    testCase: z
      .object({
        id,
        title: z.string(),
        description: z.string(),
        steps: z
          .array(
            z
              .object({
                order: z.number().int().nonnegative(),
                gherkinStep: z.string(),
                label: z.string(),
                icon: z.string(),
                invocationJson: z.string(),
              })
              .strict(),
          )
          .min(1)
          .max(128),
      })
      .strict(),
  })
  .strict()
  .refine(
    packet => !packet.suite.membership || packet.suite.membership.caseIds.includes(packet.testCase.id),
    'Grouped suite membership must contain the exact bound test case.',
  )

export type AutomationTargetBinding = z.infer<typeof automationTargetBindingSchema>
/** Legacy packet semantics remain its original single-case membership. */
export function exactGroupedSuiteMembership(packet: AutomationTargetBinding, liveCaseIds: readonly string[]) {
  const expected = packet.suite.membership?.caseIds ?? [packet.testCase.id]
  return (
    liveCaseIds.length === expected.length && [...liveCaseIds].sort().every((value, index) => value === expected[index])
  )
}

const operationMappingSchema = z
  .object({
    id,
    version: z.string().min(1).max(64),
    handler: z.object({ id, version: z.string().min(1).max(64), contentHash: digest }).strict(),
  })
  .strict()
const parameterSchema = z
  .object({ name: z.string().min(1).max(200), type: z.string().min(1).max(100), value: z.unknown().optional() })
  .strict()
const testDataRequirementSchema = z
  .object({ key: z.string().min(1).max(200), type: z.string().min(1).max(100), value: z.unknown().optional() })
  .strict()
const locatorRequirementSchema = z
  .object({
    requirementId: id,
    parameterName: z.string().min(1).max(200),
    locatorId: id.optional(),
    runtimeParameter: z.boolean().optional(),
    reviewedSelector: z
      .object({
        selector: z
          .string()
          .min(5)
          .max(2000)
          .regex(/^(?:css=|selenium-text=)/)
          .refine(
            value => !value.startsWith('selenium-text=') || parseSeleniumNativeLocator(value)?.kind === 'rendered-text',
          )
          .refine(value => !value.includes('>>') && !/[\r\n]/.test(value)),
        reason: z.string().min(1).max(2000),
        evidenceHash: digest.optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.reviewedSelector && (!value.runtimeParameter || value.locatorId))
      context.addIssue({
        code: 'custom',
        message: 'A reviewed supplemental selector requires only a runtime locator binding.',
      })
    if (!value.locatorId && !value.runtimeParameter)
      context.addIssue({
        code: 'custom',
        message: 'A locator requirement needs a same-target locator or runtime parameter.',
      })
  })
const stepMaterializationSchema = z
  .object({
    sourceScenarioStepId: id,
    stepDefinition: z.object({ id, version: z.string().min(1).max(64), definitionHash: digest }).strict(),
    operation: operationMappingSchema,
    parameters: z.array(parameterSchema).max(128),
    testData: z.array(testDataRequirementSchema).max(128),
    locatorRequirements: z.array(locatorRequirementSchema).max(128),
  })
  .strict()
export const automationScenarioMaterializationSchema = z
  .object({ scenarioRevisionId: id, steps: z.array(stepMaterializationSchema).min(1).max(128) })
  .strict()

/** An approved action may need several operations; every action remains covered in source order. */
export function preservesOrderedScenarioSteps(sourceIds: string[], operationSourceIds: string[]) {
  if (!sourceIds.length || operationSourceIds.length > 128) return false
  const groups = operationSourceIds.filter((id, index) => index === 0 || id !== operationSourceIds[index - 1])
  return groups.length === sourceIds.length && groups.every((id, index) => id === sourceIds[index])
}

export function operatorLocatorRequirementId(
  scenarioRevisionId: string,
  reviewedSelector: { selector: string; reason: string; evidenceHash?: string },
) {
  return `operator-locator:${hashAutomationMaterialization({ scenarioRevisionId, reviewedSelector }).slice(7)}`
}

/** Shared by draft compilation and canonical acceptance; interactive supplemental selectors require attempt-bound evidence. */
export function validateAutomationLocatorSemantics(
  operationId: string,
  requirements: Array<z.infer<typeof locatorRequirementSchema>>,
) {
  for (const requirement of requirements) {
    if (
      requirement.reviewedSelector &&
      !requirement.reviewedSelector.evidenceHash &&
      ![
        'browser.assertions.visible',
        'browser.assertions.text',
        'browser.data.diagnostics.capture.page.screenshot',
      ].includes(operationId)
    )
      throw new Error('Supplemental selectors are limited to noninteractive observation operations.')
    if (!requirement.locatorId && !requirement.reviewedSelector)
      throw new Error('Runtime locator requirements need an exact reviewed supplemental selector or frozen locator.')
  }
}

export const automationMaterializationRequestSchema = z
  .object({
    journeyId: id,
    targetProjectId: id,
    workItemId: id,
    attemptId: id,
    leaseId: id,
    ownerToken: z.string().min(1),
    idempotencyKey: id,
    expectedInputHash: digest,
    expectedScopeHash: digest,
    scenarios: z.array(automationScenarioMaterializationSchema).min(1).max(512),
    result: workerResultEnvelopeSchema,
  })
  .strict()
  .superRefine((value, context) => {
    if (new Set(value.scenarios.map(scenario => scenario.scenarioRevisionId)).size !== value.scenarios.length)
      context.addIssue({ code: 'custom', path: ['scenarios'], message: 'Scenario revisions must be unique.' })
    if (value.result.role !== 'AUTOMATOR')
      context.addIssue({
        code: 'custom',
        path: ['result', 'role'],
        message: 'Automator materialization requires the Automator role.',
      })
    if (value.result.status !== 'COMPLETED')
      context.addIssue({
        code: 'custom',
        path: ['result', 'status'],
        message: 'Automator materialization requires a completed worker result.',
      })
    if (value.result.outputs.some(output => !['TEST_SUITE', 'TEST_CASE', 'RUNTIME_CAPSULE'].includes(output.kind)))
      context.addIssue({
        code: 'custom',
        path: ['result', 'outputs'],
        message: 'Output artifact kind is forbidden for role.',
      })
  })

export function hashAutomationMaterialization(value: unknown) {
  return `sha256:${createHash('sha256').update(canonicalContractJson(value)).digest('hex')}`
}

export function hashAutomationTargetBinding(value: unknown) {
  return hashAutomationMaterialization(automationTargetBindingSchema.parse(value))
}

export function targetSemanticHash(binding: z.infer<typeof automationTargetBindingSchema>) {
  return hashAutomationMaterialization({
    schemaVersion: binding.schemaVersion,
    targetProjectId: binding.targetProjectId,
    moduleId: binding.moduleId,
    suite: {
      name: binding.suite.name,
      description: binding.suite.description,
      ...(binding.suite.membership && { membership: binding.suite.membership }),
    },
    testCase: {
      title: binding.testCase.title,
      description: binding.testCase.description,
      steps: binding.testCase.steps,
    },
  })
}

export function targetHashes(binding: z.infer<typeof automationTargetBindingSchema>) {
  const stepHash = hashAutomationMaterialization(binding.testCase.steps)
  const suiteHash = hashAutomationMaterialization({
    targetProjectId: binding.targetProjectId,
    moduleId: binding.moduleId,
    suite: binding.suite,
  })
  const testCaseHash = hashAutomationTargetBinding(binding)
  return { semanticHash: targetSemanticHash(binding), suiteHash, testCaseHash, stepHash }
}
