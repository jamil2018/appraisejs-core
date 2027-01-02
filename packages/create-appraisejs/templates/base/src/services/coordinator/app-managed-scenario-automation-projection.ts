import { coverageCriteria, coverageGaps } from '@/lib/quality-journey/requirement-coverage'
import {
  designChoices,
  designScenarioKey,
  designMapping,
  designPin,
  assertDesignIntent,
  requireConcrete,
  DesignFieldError,
} from './journey-design-gates'
import { pinnedPlan } from './journey-design-gates-service'
import { z } from 'zod'
import { scenarioPortfolioSchema, automationScenarioMaterializationSchema } from '@/lib/quality-journey'
import { approvedBinding, assertApprovedBrowserAssertions } from '@/lib/quality-journey/approved-browser-assertions'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'
import {
  preservesOrderedScenarioSteps,
  operatorLocatorRequirementId,
  validateAutomationLocatorSemantics,
} from '@/lib/quality-journey/automation-contracts'
import { ServiceError } from '@/services/shared/errors'
import {
  stepDefinitionSchema,
  validateStepInvocationInputs,
} from '../../../packages/cucumber-runtime/src/step-definitions/contracts'
import type { readInternalScenarioDesignerAssignment } from './quality-journey-scenario-service'
import type { readInternalAutomatorAssignment } from './quality-journey-automation-service'
import {
  explorePreparationOperations,
  explorePreparationScenario,
  type ExplorePreparationEvidence,
} from './explore-preparation-evidence'
import { exploreOperationInputs } from './explore-preparation-recovery-record'
import { ManagedScenarioCoverageError, missingScenarioRequirements } from './managed-scenario-coverage'
import {
  appManagedScenarioAutomationOutputSchema,
  type AppManagedScenarioAutomationRole,
} from './app-managed-scenario-automation-contract'

type DesignerContext = Awaited<ReturnType<typeof readInternalScenarioDesignerAssignment>> & {
  portfolioRevisionId: string
}
type AutomatorContext = Awaited<ReturnType<typeof readInternalAutomatorAssignment>>
function deny(message: string): never {
  throw new ServiceError(message, 'CONFLICT')
}
function rejectedScenarioIntents(context: DesignerContext) {
  const revision = context.revisionContext
  const decisions = revision?.feedback?.decisions as Array<{ scenarioRevisionId: string; decision: string }> | undefined
  const rejected = new Set(decisions?.filter(row => row.decision === 'REJECTED').map(row => row.scenarioRevisionId))
  return new Set(
    revision?.portfolio.scenarios
      .filter(scenario => rejected.has(scenario.scenarioRevisionId))
      .map(scenario => hashCanonical(scenario.behavioralIntent)),
  )
}
function assertManagedScenarioCoverage(
  context: DesignerContext,
  requiredIds: string[],
  scenarios: Array<{ behavioralIntent: { requirementIds?: string[] } }>,
) {
  const rejected = rejectedScenarioIntents(context)
  const missing = missingScenarioRequirements(
    requiredIds,
    scenarios
      .filter(scenario => !rejected.has(hashCanonical(scenario.behavioralIntent)))
      .flatMap(scenario => scenario.behavioralIntent.requirementIds ?? []),
  )
  if (missing.length) throw new ManagedScenarioCoverageError(missing)
  const gaps = coverageGaps({
    analysis: { content: context.analysisCharter },
    scenarios: scenarios
      .filter(s => !rejected.has(hashCanonical(s.behavioralIntent)))
      .map(s => ({ intent: s.behavioralIntent })),
  })
  if (gaps.length)
    throw new DesignFieldError(
      'behavioralIntent.coverageChecks',
      gaps[0].requirementId +
        ' — ' +
        gaps[0].reason +
        ' Compare every criterion with the actual actions and expected results. Leave unsupported behavior unverified.',
    )
}
const sorted = (values: string[]) => [...new Set(values)].sort()
const generatedId = (kind: string, ...parts: unknown[]) => `${kind}:${hashCanonical(parts).slice(7)}`
function decodeValue(value: unknown): unknown {
  if (value && typeof value === 'object' && 'json' in value) {
    try {
      return JSON.parse((value as { json: string }).json)
    } catch {
      deny('Automation encoded JSON value is invalid.')
    }
  }
  return value
}

type LocatorRequirement = z.infer<
  typeof automationScenarioMaterializationSchema
>['steps'][number]['locatorRequirements'][number]

function assertVerifiedCorrectionPlan(
  proposed: Array<{ bindingId: string; sourceStepIndex?: number }>,
  verified: Array<{ bindingId: string; sourceStepIndex: number }> | undefined,
  evidence?: ExplorePreparationEvidence,
) {
  if (!evidence?.loadingRaceVerified) return
  if (
    !verified ||
    proposed.length !== verified.length ||
    proposed.some(
      (step, index) =>
        step.bindingId !== verified[index]!.bindingId || step.sourceStepIndex !== verified[index]!.sourceStepIndex,
    )
  )
    deny('The agent did not confirm the exact verified correction plan.')
}

function hasMixedSourceIndexes(steps: Array<{ sourceStepIndex?: number }>) {
  return (
    steps.some(step => step.sourceStepIndex !== undefined) && steps.some(step => step.sourceStepIndex === undefined)
  )
}

function denyApprovedStepMapping({
  scenario,
  approvedCount,
  proposal,
  sourceIndexes,
}: {
  scenario: number
  approvedCount?: number
  proposal: Array<{ sourceStepIndex?: number }>
  sourceIndexes: number[]
}): never {
  const approvedStepMismatch =
    approvedCount === undefined ? undefined : describeStepMismatch(scenario, approvedCount, proposal, sourceIndexes)
  throw new ServiceError('Automation changed the approved scenario steps.', 'CONFLICT', undefined, {
    approvedStepMismatch,
  })
}

function describeStepMismatch(
  scenario: number,
  count: number,
  proposal: Array<{ sourceStepIndex?: number }>,
  indexes: number[],
) {
  if (hasMixedSourceIndexes(proposal)) return { scenario, reason: 'MIXED_REFERENCES' }
  const approved = Array.from({ length: count }, (_, index) => index)
  const bound = new Set(indexes)
  const missing = approved.filter(index => !bound.has(index)).map(index => index + 1)
  if (missing.length) return { scenario, reason: 'OMITTED', steps: missing }
  const ordered = indexes.filter((index, offset) => index !== indexes[offset - 1])
  const reordered = approved.filter(index => ordered[index] !== index).map(index => index + 1)
  return {
    scenario,
    reason: indexes.some(index => index < 0 || index >= count) ? 'OUTSIDE_APPROVAL' : 'OUT_OF_ORDER',
    steps: reordered,
  }
}

function projectReviewedSelector(
  locator: LocatorRequirement,
  authorized: LocatorRequirement['reviewedSelector'],
  scenarioRevisionId: string,
  evidence?: ExplorePreparationEvidence,
): LocatorRequirement {
  if (locator.reviewedSelector?.evidenceHash) deny('A provider cannot supply its own preparation evidence digest.')
  if (!locator.reviewedSelector) return locator
  const reviewedSelector =
    evidence &&
    authorized &&
    authorized.selector === locator.reviewedSelector.selector &&
    authorized.reason === locator.reviewedSelector.reason
      ? { ...locator.reviewedSelector, evidenceHash: hashCanonical(evidence) }
      : locator.reviewedSelector
  return {
    ...locator,
    reviewedSelector,
    requirementId: operatorLocatorRequirementId(scenarioRevisionId, reviewedSelector),
  }
}

export function appManagedPreparationProjection(
  role: AppManagedScenarioAutomationRole,
  value: unknown,
  evidence?: ExplorePreparationEvidence,
  ownEnvironmentNavigation = false,
) {
  const designer = value as DesignerContext
  const automator = value as AutomatorContext
  const requirementIds =
    role === 'TEST_SCENARIO_DESIGNER'
      ? designer.analysisCharter.requirements.map((row: { requirementId: string }) => row.requirementId)
      : []
  const observationIds =
    role === 'TEST_SCENARIO_DESIGNER' ? designer.targetObservation.observations.map(row => row.observationId) : []
  const resourceIds =
    role === 'TEST_SCENARIO_DESIGNER'
      ? sorted(
          [
            designer.resourceResolution.reusable,
            designer.resourceResolution.incompatible,
            designer.resourceResolution.stale,
            designer.resourceResolution.crossTarget,
          ]
            .flat()
            .map(row => row.resourceId),
        )
      : []
  const bindings =
    role === 'AUTOMATOR'
      ? automator.stepDefinitions
          .flatMap(row => {
            const definition = stepDefinitionSchema.parse(row.definition)
            if (definition.execution.kind !== 'operation') return []
            const execution = definition.execution
            return automator.operations
              .filter(
                operation =>
                  operation.handler.id === execution.handlerId &&
                  operation.handler.version === execution.handlerVersion,
              )
              .map(operation => ({
                bindingId: '',
                definition,
                operationInputs: operation.inputs,
                stepDefinition: {
                  id: definition.identity.id,
                  version: definition.identity.version,
                  definitionHash: row.definitionHash,
                },
                operation: { id: operation.id, version: operation.version, handler: operation.handler },
                title: definition.intent.title,
                guidance: definition.agent.usageGuidance,
                inputs: definition.inputs,
                keywordCompatibility: definition.human.keywordCompatibility,
              }))
          })
          .sort(
            (a, b) =>
              JSON.stringify(a.stepDefinition).localeCompare(JSON.stringify(b.stepDefinition)) ||
              a.operation.id.localeCompare(b.operation.id),
          )
          .map((binding, index) => ({ ...binding, bindingId: `binding-${index + 1}` }))
      : []
  const sourceScenarios =
    role === 'AUTOMATOR'
      ? automator.scenarios.map((scenario, index) => ({ scenarioKey: `scenario-${index + 1}`, scenario }))
      : []
  const environmentNavigation = 'browser.navigation.navigate.to.environment.base.url'
  const navigationBindings = bindings.filter(
    binding =>
      binding.operation.id === environmentNavigation &&
      binding.operation.version === '1' &&
      binding.inputs.length === 0 &&
      binding.operationInputs.length === 0,
  )
  const appOwnedNavigation = new Map<string, { sourceStepIndex: number; bindingId: string }>()
  if (ownEnvironmentNavigation && !evidence) {
    for (const { scenarioKey, scenario } of sourceScenarios) {
      const steps = scenario.behavioralIntent.steps
      const first = steps[0] && approvedBinding(steps[0])
      if (
        steps.length <= 1 ||
        first?.kind !== 'ACTION_SEQUENCE' ||
        first.operations.length !== 1 ||
        first.operations[0] !== environmentNavigation
      )
        continue
      if (navigationBindings.length !== 1)
        deny('App-owned environment navigation requires one exact frozen zero-input binding.')
      appOwnedNavigation.set(scenarioKey, { sourceStepIndex: 0, bindingId: navigationBindings[0]!.bindingId })
    }
  }
  const directed = evidence && explorePreparationOperations(evidence)
  const recoveryMappings =
    directed &&
    sourceScenarios.map(({ scenarioKey, scenario }) => {
      const key = explorePreparationScenario(scenario.behavioralIntent)
      if (!key) return deny('Explore evidence does not cover the exact approved scenario.')
      const steps = directed[key].flatMap((operations, sourceStepIndex) =>
        operations.map(operation => {
          const binding = bindings.find(row => row.operation.id === operation.operation)
          if (!binding) return deny('Explore evidence requires a missing frozen operation binding.')
          const inputs = exploreOperationInputs(operation, scenario.scenarioRevisionId, evidence!)
          return {
            sourceStepIndex,
            bindingId: binding.bindingId,
            ...inputs,
            parameters: inputs.parameters.map(parameter => ({
              ...parameter,
              value: parameter.type === 'json' ? { json: JSON.stringify(parameter.value) } : parameter.value,
            })),
            locatorRequirements: inputs.locatorRequirements.map(locator => ({
              ...locator,
              locatorId: undefined,
              reviewedSelector: {
                selector: locator.reviewedSelector.selector,
                reason: locator.reviewedSelector.reason,
              },
            })),
          }
        }),
      )
      return { scenarioKey, steps }
    })
  const designScenarios =
    role === 'TEST_SCENARIO_DESIGNER' && designer.designPlans ? designChoices(designer.designPlans) : undefined
  const designMaterializations =
    role === 'AUTOMATOR' && automator.designPlans
      ? sourceScenarios.map(({ scenario }, index) =>
          designMapping(pinnedPlan(scenario, automator.designPlans!, index), scenario),
        )
      : undefined
  const designMappings = designMaterializations?.map(({ steps }, index) => {
    const { scenarioKey, scenario } = sourceScenarios[index]!
    return {
      scenarioKey,
      steps: steps.map(step => {
        const binding = bindings.find(
          row =>
            hashCanonical(row.stepDefinition) === hashCanonical(step.stepDefinition) &&
            hashCanonical(row.operation) === hashCanonical(step.operation),
        )
        if (!binding) throw new DesignFieldError('bindingId', 'The exact binding is unavailable.')
        return {
          bindingId: binding.bindingId,
          sourceStepIndex: scenario.behavioralIntent.steps.findIndex(row => row.stepId === step.sourceScenarioStepId),
          parameters: [],
          testData: [],
          locatorRequirements: [],
        }
      }),
    }
  })
  const choices =
    role === 'TEST_SCENARIO_DESIGNER'
      ? {
          ...(designScenarios ? { designScenarios } : {}),
          requirementIds,
          coverageCriteria: coverageCriteria(designer.analysisCharter),
          observationIds,
          resourceAssumptionIds: resourceIds,
          bindings: undefined,
          scenarioKeys:
            'Choose unique short local keys; graph edges and shared setup refer to those keys. Appraise generates all artifact and step IDs.',
        }
      : {
          ...(designMappings ? { designMappings } : {}),
          ...(recoveryMappings ? { verifiedExploreMappings: recoveryMappings } : {}),
          bindings: bindings.map(binding => ({
            bindingId: binding.bindingId,
            operationId: binding.operation.id,
            title: binding.title,
            guidance: binding.guidance,
            inputs: binding.inputs.map(input => ({
              ...input,
              channel: input.type === 'locator' ? 'locatorRequirements' : 'parameters',
              required:
                input.required ||
                Boolean(binding.operationInputs.find(operationInput => operationInput.name === input.name)?.required),
            })),
            keywordCompatibility: binding.keywordCompatibility,
          })),
          scenarios: sourceScenarios.map(({ scenarioKey, scenario }) => ({
            scenarioKey,
            behavioralIntent: {
              ...scenario.behavioralIntent,
              steps: scenario.behavioralIntent.steps.map((step, sourceStepIndex) => ({
                sourceStepIndex,
                action: step.action,
                expected: step.expected,
                approvedBinding: approvedBinding(step) ?? null,
                ...(appOwnedNavigation.get(scenarioKey)?.sourceStepIndex === sourceStepIndex ? { appOwned: true } : {}),
              })),
            },
          })),
          locatorIds: automator.resourceBindings
            .filter(resource => resource.id.startsWith('locator:'))
            .map(resource => resource.id.slice('locator:'.length)),
        }

  function compile(output: z.infer<typeof appManagedScenarioAutomationOutputSchema>, submissionIdempotencyKey: string) {
    if (output.arguments.idempotencyKey !== submissionIdempotencyKey)
      deny('Preparation output changed its fixed submission identity.')
    if (role === 'TEST_SCENARIO_DESIGNER') {
      if (output.toolName !== 'quality_journey_scenarios_submit') deny('Preparation output changed its assigned role.')
      const model = output.arguments.portfolio
      if (designScenarios) {
        requireConcrete(model.coverageRationale, 'coverageRationale')
        if (model.scenarios.length !== designScenarios.length)
          throw new DesignFieldError('scenarios', 'Include each verified example once.')
      }
      const byKey = new Map(model.scenarios.map(scenario => [scenario.scenarioKey, scenario]))
      if (byKey.size !== model.scenarios.length) deny('Scenario keys must be unique.')
      const revisionId = (key: string) => {
        if (!byKey.has(key)) deny('Scenario graph refers to an unknown scenario key.')
        return generatedId('scenario-revision', designer.portfolioRevisionId, key)
      }
      const scenarios = model.scenarios
        .map((scenario, index) => {
          if (scenario.behavioralIntent.requirementIds?.some(id => !requirementIds.includes(id)))
            deny('Scenario requirement is outside the approved Analysis.')
          if (scenario.enrichment.observationIds.some(id => !observationIds.includes(id)))
            deny('Scenario observation is outside completed Discovery.')
          if (scenario.enrichment.resourceAssumptionIds.some(id => !resourceIds.includes(id)))
            deny('Scenario resource assumption is outside completed Discovery.')
          const compiled = {
            stableScenarioId: generatedId('scenario', designer.portfolioId, scenario.scenarioKey),
            scenarioRevisionId: revisionId(scenario.scenarioKey),
            behavioralIntent: {
              ...scenario.behavioralIntent,
              ...(scenario.behavioralIntent.requirementIds
                ? { requirementIds: sorted(scenario.behavioralIntent.requirementIds) }
                : {}),
              steps: scenario.behavioralIntent.steps.map((step, stepIndex) => ({
                ...step,
                stepId: generatedId('scenario-step', designer.portfolioId, scenario.scenarioKey, stepIndex),
              })),
            },
            enrichment: {
              ...scenario.enrichment,
              observationIds: sorted(scenario.enrichment.observationIds),
              resourceAssumptionIds: sorted(scenario.enrichment.resourceAssumptionIds),
            },
            layout: { x: index * 320, y: 0, sequence: index },
          }
          if (designer.designPlans && designScenarios) {
            const plan = designer.designPlans.find(row => designScenarioKey(row) === scenario.scenarioKey)
            if (!plan) throw new DesignFieldError(`scenarios[${index}].scenarioKey`, 'Choose an issued example.')
            assertDesignIntent(plan, compiled.behavioralIntent, index)
            const expected = designScenarios.find(row => row.scenarioKey === scenario.scenarioKey)!
            if (hashCanonical(compiled.enrichment) !== hashCanonical(expected.enrichment))
              throw new DesignFieldError(
                `scenarios[${index}].enrichment`,
                'Retain the issued observations and operations, leaving feasibility notes empty.',
              )
            compiled.enrichment.feasibilityNotes = [designPin(plan, compiled)]
          }
          return compiled
        })
        .sort((a, b) => a.stableScenarioId.localeCompare(b.stableScenarioId))
      const edges = model.graph.edges
        .map(({ sourceScenarioKey, targetScenarioKey, ...edge }) => ({
          ...edge,
          sourceScenarioRevisionId: revisionId(sourceScenarioKey),
          targetScenarioRevisionId: revisionId(targetScenarioKey),
        }))
        .sort((a, b) =>
          `${a.sourceScenarioRevisionId}\0${a.targetScenarioRevisionId}\0${a.relation}`.localeCompare(
            `${b.sourceScenarioRevisionId}\0${b.targetScenarioRevisionId}\0${b.relation}`,
          ),
        )
      assertManagedScenarioCoverage(designer, requirementIds, scenarios)
      const portfolio = scenarioPortfolioSchema.parse({
        schemaVersion: 'appraise.quality-journey/v1',
        journeyId: 'projection',
        targetProjectId: 'projection',
        portfolioId: designer.portfolioId,
        portfolioRevisionId: designer.portfolioRevisionId,
        cycleId: designer.cycleId,
        discoveryRevisionId: designer.discoveryRevisionId,
        discoveryCompletionHash: designer.discoveryCompletionHash,
        ...(designer.revisionContext
          ? { predecessorPortfolioRevisionId: designer.revisionContext.portfolio.portfolioRevisionId }
          : {}),
        coverageRationale: model.coverageRationale,
        scenarios,
        graph: {
          edges,
          sharedSetup: model.graph.sharedSetup
            .map(setup => ({
              setupId: generatedId('scenario-setup', designer.portfolioId, setup.setupKey),
              label: setup.label,
              scenarioRevisionIds: sorted(setup.scenarioKeys.map(revisionId)),
            }))
            .sort((a, b) => a.setupId.localeCompare(b.setupId)),
        },
      })
      const publicPortfolio = Object.fromEntries(
        Object.entries(portfolio).filter(([key]) => !['journeyId', 'targetProjectId'].includes(key)),
      )
      return {
        toolName: output.toolName,
        arguments: { idempotencyKey: submissionIdempotencyKey, portfolio: publicPortfolio },
      }
    }
    if (output.toolName !== 'quality_journey_automation_materialize')
      deny('Preparation output changed its assigned role.')
    if (
      new Set(output.arguments.scenarios.map(row => row.scenarioKey)).size !== automator.scenarios.length ||
      output.arguments.scenarios.length !== automator.scenarios.length
    )
      deny('Automation must cover every approved scenario exactly once.')
    if (designMappings && designMaterializations) {
      for (const [index, expected] of designMappings.entries()) {
        const actual = output.arguments.scenarios.find(row => row.scenarioKey === expected.scenarioKey)
        if (!actual || actual.steps.length !== expected.steps.length)
          throw new DesignFieldError(`scenarios[${index}].steps`, 'Confirm every reviewed operation in order.')
        for (const [position, step] of expected.steps.entries()) {
          if (hashCanonical(actual.steps[position]) !== hashCanonical(step))
            throw new DesignFieldError(
              `scenarios[${index}].steps[${position}]`,
              'Retain the issued binding and source index without supplying inputs.',
            )
        }
      }
      return {
        toolName: output.toolName,
        arguments: { idempotencyKey: submissionIdempotencyKey, scenarios: designMaterializations },
      }
    }
    const scenarios = output.arguments.scenarios.map(proposal => {
      const recovery = recoveryMappings?.find(row => row.scenarioKey === proposal.scenarioKey)
      const source = sourceScenarios.find(row => row.scenarioKey === proposal.scenarioKey)?.scenario
      assertVerifiedCorrectionPlan(proposal.steps, recovery?.steps, evidence)
      // The verified repair owns selector and inventory inputs. Provider text cannot alter or transcribe them.
      const owned = appOwnedNavigation.get(proposal.scenarioKey)
      if (owned && proposal.steps.some(step => step.sourceStepIndex === undefined || step.sourceStepIndex === 0))
        deny('Automation cannot supply an operation for app-owned environment navigation.')
      const proposedSteps = owned
        ? [{ ...owned, parameters: [], testData: [], locatorRequirements: [] }, ...proposal.steps]
        : evidence?.loadingRaceVerified && recovery
          ? recovery.steps
          : proposal.steps
      const sourceIndexes = proposedSteps.map((step, index) => step.sourceStepIndex ?? index)
      if (
        !source ||
        !preservesOrderedScenarioSteps(
          source.behavioralIntent.steps.map((_, index) => String(index)),
          sourceIndexes.map(String),
        ) ||
        hasMixedSourceIndexes(proposal.steps)
      )
        denyApprovedStepMapping({
          scenario: sourceScenarios.findIndex(row => row.scenarioKey === proposal.scenarioKey) + 1,
          approvedCount: source?.behavioralIntent.steps.length,
          proposal: proposal.steps,
          sourceIndexes,
        })
      const materialization = automationScenarioMaterializationSchema.parse({
        scenarioRevisionId: source.scenarioRevisionId,
        steps: proposedSteps.map(({ bindingId, sourceStepIndex, ...step }, index) => {
          const sourceIndex = sourceStepIndex ?? index
          const binding = bindings.find(row => row.bindingId === bindingId)
          if (!binding) deny('Automation selected a binding outside the frozen resources.')
          const parameters = step.parameters.map(parameter => ({ ...parameter, value: decodeValue(parameter.value) }))
          // Native output may use the input's declared locator type in the flat parameter channel.
          // Project that representation only when it binds an exact frozen canonical locator input and ID.
          const locatorParameters = parameters.filter(parameter => parameter.type === 'locator')
          for (const parameter of locatorParameters) {
            if (
              !binding.operationInputs.some(input => input.name === parameter.name && input.type === 'locator') ||
              typeof parameter.value !== 'string' ||
              !automator.resourceBindings.some(resource => resource.id === `locator:${parameter.value}`)
            )
              deny('Automation selected a locator outside the frozen resources or canonical operation.')
          }
          const projectedStep = {
            ...step,
            parameters: parameters.filter(parameter => parameter.type !== 'locator'),
            testData: step.testData.map(parameter => ({ ...parameter, value: decodeValue(parameter.value) })),
            locatorRequirements: [
              ...step.locatorRequirements.map(locator =>
                projectReviewedSelector(
                  locator,
                  recovery?.steps[index]?.locatorRequirements[0]?.reviewedSelector,
                  source.scenarioRevisionId,
                  evidence,
                ),
              ),
              ...locatorParameters.map(parameter => ({
                requirementId: generatedId(
                  'locator-requirement',
                  source.scenarioRevisionId,
                  index,
                  parameter.name,
                  parameter.value,
                ),
                parameterName: parameter.name,
                locatorId: parameter.value as string,
              })),
            ],
          }
          try {
            validateAutomationLocatorSemantics(binding.operation.id, projectedStep.locatorRequirements)
          } catch (error) {
            deny(error instanceof Error ? error.message : 'Automation locator semantics are invalid.')
          }
          const entries = [
            ...projectedStep.parameters.map(parameter => ({
              name: parameter.name,
              type: parameter.type,
              value: parameter.value,
              locator: false,
            })),
            ...projectedStep.testData.map(parameter => ({
              name: parameter.key,
              type: parameter.type,
              value: parameter.value,
              locator: false,
            })),
            ...projectedStep.locatorRequirements.map(parameter => ({
              name: parameter.parameterName,
              type: 'locator',
              value: parameter.locatorId ?? parameter.requirementId,
              locator: true,
            })),
          ]
          const names = entries.map(entry => entry.name)
          if (
            new Set(names).size !== names.length ||
            entries.some(
              entry =>
                !binding.operationInputs.some(
                  input =>
                    input.name === entry.name &&
                    input.type === entry.type &&
                    (input.type === 'locator') === entry.locator,
                ),
            ) ||
            binding.operationInputs.some(input => input.required && !names.includes(input.name))
          )
            deny('Automation inputs do not match the selected canonical operation.')
          if (
            projectedStep.locatorRequirements.some(
              locator =>
                locator.locatorId &&
                !automator.resourceBindings.some(resource => resource.id === `locator:${locator.locatorId}`),
            )
          )
            deny('Automation selected a locator outside the frozen resources.')
          try {
            validateStepInvocationInputs(
              binding.definition,
              Object.fromEntries(entries.map(entry => [entry.name, entry.value])),
            )
          } catch {
            deny('Automation input values do not match the selected Step Definition.')
          }
          return {
            ...projectedStep,
            sourceScenarioStepId: source.behavioralIntent.steps[sourceIndex]!.stepId,
            stepDefinition: binding.stepDefinition,
            operation: binding.operation,
          }
        }),
      })
      assertApprovedBrowserAssertions(source.behavioralIntent.steps, materialization.steps)
      return materialization
    })
    return { toolName: output.toolName, arguments: { idempotencyKey: submissionIdempotencyKey, scenarios } }
  }
  return {
    choices,
    memoryObjective:
      role === 'TEST_SCENARIO_DESIGNER'
        ? designer.analysisCharter.requirements.map((r: { statement: string }) => r.statement).join(' ')
        : sourceScenarios
            .flatMap(({ scenario }) => [
              scenario.behavioralIntent.title,
              ...scenario.behavioralIntent.steps.flatMap(step => [step.action, step.expected]),
            ])
            .join(' '),
    verifiedSelections:
      designScenarios?.length &&
      designer.designPlans?.some(p => p.check.probe.live || p.check.probe.dataRule) &&
      designScenarios.every(s => s.behavioralIntent.coverageChecks?.length)
        ? designScenarios
        : undefined,
    compile,
    appOwnedNavigation: appOwnedNavigation.size > 0 || Boolean(designMappings || designScenarios),
  }
}
