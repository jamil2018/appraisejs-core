import { automationTargetBindingSchema, targetHashes } from '@/lib/quality-journey/automation-contracts'
import { seedHistoricalJourney } from '@/test/historical-journey-fixture'
import type { PrismaClient } from '@prisma/client'
import { canonicalContractJson } from '@/lib/catalog-contracts'
import { createQualityJourneyKernelState, hashQualityJourneyExecutionValue } from '@/lib/quality-journey'
import { captureSavedLocatorInventory } from '@/lib/quality-journey/saved-locator-snapshot'
import { preparedRuntimeCapsuleSchema } from '@/lib/quality-journey/automation-contracts'
import { defaultOperationDefinitions } from '@/lib/operation-catalog'
import { hashRuntimeCapsuleValue } from '@/lib/runtime-capsule/contracts'
import {
  scenarioBehavioralIntentHash,
  scenarioEnrichmentHash,
  scenarioLayoutHash,
} from '@/lib/quality-journey/scenario-contracts'
import { trustedHumanCoordinatorSession } from '@/services/coordinator/quality-journey-coordinator-session'
import {
  activateQualityJourneyCoordinatorSession,
  registerQualityJourneyCoordinatorSession,
} from '@/services/coordinator/quality-journey-session-service'
import { createTargetProjectFixture, seedPreDesignerHistory } from '@/test/migrated-test-database'
import {
  builtInStepDefinitions,
  canonicalStepDefinitionJson,
  computeStepDefinitionHashes,
  computeStepExecutableReadiness,
  computeStepReferenceHash,
  stepDefinitionContentHash,
} from '../../packages/cucumber-runtime/src/step-definitions/index.ts'

const digest = (character: string) => `sha256:${character.repeat(64)}`
const json = JSON.stringify
type FixtureDefinition = (typeof builtInStepDefinitions)[number]
type FixtureOperation = (typeof defaultOperationDefinitions)[number]
const noStepMetadata: (index: number, definition: FixtureDefinition) => object = () => ({})

function executionResourceHashes(
  realRuntime: boolean,
  legacyResourceHashes: boolean,
  definition: (typeof builtInStepDefinitions)[number],
  operation: (typeof defaultOperationDefinitions)[number],
) {
  const definitionHashes = computeStepDefinitionHashes(definition)
  const resourceHashes = realRuntime
    ? [
        {
          id: `step:${definition.identity.id}:${definition.identity.version}`,
          contentHash: definitionHashes.definitionHash,
        },
        {
          id: `operation:${operation.id}:${operation.version}`,
          contentHash: hashQualityJourneyExecutionValue(operation),
        },
      ].map(resource =>
        legacyResourceHashes
          ? {
              ...resource,
              kind: resource.id.startsWith('step:') ? ('STEP_DEFINITION' as const) : ('OPERATION' as const),
              sourceTargetProjectId: null,
            }
          : resource,
      )
    : []
  return resourceHashes
}

function fixtureResourceHashes(
  realRuntime: boolean,
  legacyResourceHashes: boolean,
  definition: FixtureDefinition,
  operation: FixtureOperation,
  confirmationDefinition: FixtureDefinition | null,
  confirmationOperation: FixtureOperation | null,
  confirmationLocator: { id: string; value: string; updatedAt: Date; targetProjectId: string } | null,
) {
  const resourceHashes = executionResourceHashes(realRuntime, legacyResourceHashes, definition, operation)
  if (confirmationDefinition && confirmationOperation && confirmationLocator) {
    resourceHashes.push(...executionResourceHashes(true, false, confirmationDefinition, confirmationOperation), {
      id: `locator:${confirmationLocator.id}`,
      contentHash: hashRuntimeCapsuleValue({
        id: confirmationLocator.id,
        value: confirmationLocator.value,
        updatedAt: confirmationLocator.updatedAt,
        targetProjectId: confirmationLocator.targetProjectId,
      }),
    })
  }
  return resourceHashes
}

function approvedCheckoutSteps(
  fixtureId: (value: string) => string,
  operationId: string | undefined,
  includeAssertion: boolean,
) {
  const locator = fixtureId('checkout-confirmation')
  const action =
    operationId === 'browser.mouse.click'
      ? { action: `Click locator ${locator}`, expected: 'Click performed' }
      : operationId === 'browser.assertions.visible'
        ? { action: `Assert visible locator ${locator}`, expected: 'Element is visible' }
        : { action: 'Navigate to environment base URL', expected: 'Environment is open' }
  const steps = [{ stepId: fixtureId('checkout-navigation-step'), ...action }]
  if (includeAssertion)
    steps.push({
      stepId: fixtureId('checkout-assertion-step'),
      action: `Assert element equals text for locator ${locator}`,
      expected: 'Order number:',
    })
  return steps
}

function checkoutLineageFields(
  checkoutFailure: boolean,
  label: string,
  fixtureId: (value: string) => string,
  consentFixture = false,
  approvedOperationId?: string,
  includeCheckoutAssertion = false,
) {
  if (!checkoutFailure && !consentFixture)
    return {
      scenarioFields: {
        behavioralIntentJson: label === 'execution' ? '{}' : json({ title: label }),
        behavioralIntentHash: digest('3'),
        enrichmentJson: '{}',
        enrichmentHash: digest('4'),
        layoutJson: '{}',
        layoutHash: digest('5'),
        contentHash: digest('6'),
      },
      scenarioContentHash: digest('6'),
      decisionRequestHash: digest('7'),
      decisionContentHash: digest('8'),
      manifestIdentity: {},
      stepMetadata: noStepMetadata,
    }

  const intent = {
    title: label,
    narrative: 'A guest can complete checkout and see an order number.',
    exploratoryRationale: 'Disposable checkout browser qualification.',
    expectedSignals: ['The confirmation includes Order number:.'],
    steps: consentFixture
      ? approvedCheckoutSteps(fixtureId, approvedOperationId, includeCheckoutAssertion)
      : [
          {
            stepId: fixtureId('checkout-navigation-step'),
            action: 'Navigate to the checkout page.',
            expected: 'The checkout page loads.',
          },
          {
            stepId: fixtureId('checkout-assertion-step'),
            action: 'Inspect the confirmation element.',
            expected: 'The confirmation element should contain the text "Order number:".',
          },
        ],
  }
  const scenario = {
    stableScenarioId: fixtureId('scenario-stable'),
    scenarioRevisionId: fixtureId('scenario-r1'),
    behavioralIntent: intent,
    enrichment: {
      observationIds: [fixtureId('checkout-observation')],
      resourceAssumptionIds: [],
      feasibilityNotes: [],
    },
    layout: { x: 0, y: 0, sequence: 0 },
  }
  const scenarioContentHash = hashQualityJourneyExecutionValue(scenario)
  const decisionHash = hashQualityJourneyExecutionValue({
    scenarioRevisionId: scenario.scenarioRevisionId,
    decision: 'APPROVED',
    feedback: null,
  })
  return {
    scenarioFields: {
      behavioralIntentJson: json(intent),
      behavioralIntentHash: scenarioBehavioralIntentHash(intent),
      enrichmentJson: json(scenario.enrichment),
      enrichmentHash: scenarioEnrichmentHash(scenario.enrichment),
      layoutJson: json(scenario.layout),
      layoutHash: scenarioLayoutHash(scenario.layout),
      contentHash: scenarioContentHash,
    },
    scenarioContentHash,
    decisionRequestHash: decisionHash,
    decisionContentHash: decisionHash,
    manifestIdentity: {
      materializationId: fixtureId('materialization-execution'),
      sourceScenarioRevisionId: scenario.scenarioRevisionId,
      sourceScenarioContentHash: scenarioContentHash,
    },
    stepMetadata: (index: number, definition: (typeof builtInStepDefinitions)[number]) => ({
      stepId: intent.steps[index]!.stepId,
      definition: { id: definition.identity.id, version: definition.identity.version },
    }),
  }
}

function preparedFixtureManifest(
  lineage: ReturnType<typeof checkoutLineageFields>,
  fixtureId: (value: string) => string,
  manifestOperationId: string,
  definition: FixtureDefinition,
  confirmationOperation: FixtureOperation | null,
  confirmationDefinition: FixtureDefinition | null,
  confirmationLocatorId: string | null,
) {
  const confirmationRequirement = confirmationLocatorId
    ? {
        requirementId: fixtureId('checkout-confirmation-requirement'),
        parameterName: 'target',
        locatorId: confirmationLocatorId,
      }
    : null
  return {
    schemaVersion: 'appraise.quality-journey/v1',
    ...lineage.manifestIdentity,
    testCaseId: fixtureId('case-execution'),
    suiteId: fixtureId('suite-execution'),
    steps: [
      {
        ...lineage.stepMetadata(0, definition),
        operation: { id: manifestOperationId, version: '1' },
        locatorRequirements: [],
      },
      ...(confirmationOperation && confirmationDefinition && confirmationRequirement
        ? [
            {
              ...lineage.stepMetadata(1, confirmationDefinition),
              operation: { id: confirmationOperation.id, version: '1' },
              locatorRequirements: [confirmationRequirement],
            },
          ]
        : []),
    ],
    // Materialized manifests have always frozen locator requirements, including
    // legacy resource metadata; this operation needs no supplemental selectors.
    locatorRequirements: confirmationRequirement ? [confirmationRequirement] : [],
  }
}

async function seedFixtureTarget(
  client: PrismaClient,
  workspace: string,
  baseUrl: string,
  label: string,
  checkoutFailure: boolean,
  fixtureSuffix: string,
  fixtureId: (value: string) => string,
  approvedOperationId?: string,
) {
  if (fixtureId('target-execution') !== 'target-execution' || !fixtureSuffix) {
    await createTargetProjectFixture(client, {
      id: fixtureId('target-execution'),
      kind: 'LOCAL_WORKSPACE',
      canonicalIdentity: `path:${workspace}`,
      canonicalPath: workspace,
      displayName: label,
      fingerprint: digest(fixtureSuffix ? 'b' : 'a'),
    })
    await client.environment.create({
      data: {
        id: fixtureId('environment-execution'),
        targetProjectId: fixtureId('target-execution'),
        name: 'local',
        baseUrl,
      },
    })
    await client.module.create({
      data: { id: fixtureId('module-execution'), targetProjectId: fixtureId('target-execution'), name: 'module' },
    })
  }
  await client.testSuite.create({
    data: {
      id: fixtureId('suite-execution'),
      targetProjectId: fixtureId('target-execution'),
      moduleId: fixtureId('module-execution'),
      name: fixtureId('suite'),
    },
  })
  await client.testCase.create({
    data: {
      id: fixtureId('case-execution'),
      targetProjectId: fixtureId('target-execution'),
      title: label === 'execution' ? 'case' : label,
      description: 'case',
      TestSuite: { connect: { id: fixtureId('suite-execution') } },
    },
  })
  return checkoutFailure ||
    approvedOperationId === 'browser.mouse.click' ||
    approvedOperationId === 'browser.assertions.visible'
    ? client.locatorGroup
        .create({
          data: {
            id: fixtureId('checkout-confirmation-group'),
            targetProjectId: fixtureId('target-execution'),
            moduleId: fixtureId('module-execution'),
            name: 'Checkout confirmation',
            route: '/checkout',
          },
        })
        .then(group =>
          client.locator.create({
            data: {
              id: fixtureId('checkout-confirmation'),
              targetProjectId: fixtureId('target-execution'),
              locatorGroupId: group.id,
              name: 'confirmation',
              value: '#confirmation',
            },
          }),
        )
    : null
}

async function seedFixtureLineageRows(
  client: PrismaClient,
  journeyId: string,
  cycleId: string,
  stateHash: string,
  fixtureId: (value: string) => string,
  lineage: ReturnType<typeof checkoutLineageFields>,
  frozenArtifact?: object,
  consentArtifactFault?: 'missing' | 'malformed',
) {
  await client.$executeRawUnsafe('PRAGMA foreign_keys=OFF')
  await client.qualityJourney.update({
    where: { id: journeyId },
    data: {
      stage: 'AUTOMATION',
      stateHash: stateHash,
      activeScenarioPortfolioRevisionId: fixtureId('portfolio-execution'),
    },
  })
  await client.qualityJourneyScenarioPortfolioRevision.create({
    data: {
      id: fixtureId('portfolio-execution'),
      journeyId: journeyId,
      targetProjectId: fixtureId('target-execution'),
      cycleId: cycleId,
      discoveryRevisionId: 'discovery-missing',
      discoveryCompletionHash: digest('b'),
      artifactRecordId: fixtureId('artifact-portfolio'),
      artifactId: 'portfolio',
      artifactRevisionId: fixtureId('portfolio-r1'),
      revision: 1,
      contentHash: digest('c'),
      behavioralIntentHash: digest('d'),
      enrichmentHash: digest('e'),
      layoutHash: digest('f'),
      coverageRationale: 'scope',
      graphJson: '{}',
      submissionIdempotencyKey: fixtureId('portfolio-submit'),
      submissionHash: digest('1'),
      submittedWorkItemId: fixtureId('work-missing'),
      submittedAttemptId: fixtureId('attempt-missing'),
      status: 'APPROVED',
      approvedIntentHash: digest('2'),
    },
  })
  await client.qualityJourneyScenarioRevision.create({
    data: {
      id: fixtureId('scenario-row'),
      portfolioRevisionId: fixtureId('portfolio-execution'),
      stableScenarioId: fixtureId('scenario-stable'),
      scenarioRevisionId: fixtureId('scenario-r1'),
      ...lineage.scenarioFields,
    },
  })
  await client.qualityJourneyScenarioDecision.create({
    data: {
      id: fixtureId('decision-execution'),
      portfolioRevisionId: fixtureId('portfolio-execution'),
      scenarioRevisionId: fixtureId('scenario-r1'),
      decision: 'APPROVED',
      actor: 'USER',
      idempotencyKey: fixtureId('decision-execution'),
      requestHash: lineage.decisionRequestHash,
      contentHash: lineage.decisionContentHash,
    },
  })
  if (frozenArtifact && consentArtifactFault !== 'missing')
    await client.qualityJourneyArtifact.create({
      data: {
        id: fixtureId('artifact-materialization'),
        identityKey: fixtureId('consent-materialization'),
        journeyId,
        cycleId,
        targetProjectId: fixtureId('target-execution'),
        kind: 'RUNTIME_CAPSULE',
        artifactId: fixtureId('materialization-execution'),
        contentHash: hashQualityJourneyExecutionValue(frozenArtifact),
        artifactJson: consentArtifactFault === 'malformed' ? '{' : canonicalContractJson(frozenArtifact),
      },
    })
  await client.qualityJourneyAutomationMaterialization.create({
    data: {
      id: fixtureId('materialization-execution'),
      journeyId: journeyId,
      targetProjectId: fixtureId('target-execution'),
      cycleId: cycleId,
      scenarioRevisionId: fixtureId('scenario-r1'),
      scenarioContentHash: lineage.scenarioContentHash,
      portfolioRevisionId: fixtureId('portfolio-r1'),
      portfolioRecordId: fixtureId('portfolio-execution'),
      portfolioContentHash: digest('c'),
      decisionId: fixtureId('decision-execution'),
      decisionHash: lineage.decisionContentHash,
      workItemId: fixtureId('work-missing'),
      attemptId: fixtureId('attempt-missing'),
      leaseId: fixtureId('lease'),
      ownerTokenHash: digest('9'),
      inputHash: digest('a'),
      idempotencyKey: fixtureId('materialization'),
      requestHash: digest('b'),
      materializationHash: digest('c'),
      artifactRecordId: fixtureId('artifact-materialization'),
      artifactJson: frozenArtifact ? canonicalContractJson(frozenArtifact) : '{}',
      ...(frozenArtifact && { suiteId: fixtureId('suite-execution'), testCaseId: fixtureId('case-execution') }),
    },
  })
}

async function seedFixtureDefinitions(
  client: PrismaClient,
  operation: FixtureOperation,
  realRuntime: boolean,
  checkoutFailure: boolean,
) {
  const definition = builtInStepDefinitions.find(
    item =>
      item.execution.kind === 'operation' &&
      item.execution.handlerId === operation.handler.id &&
      item.execution.handlerVersion === operation.handler.version,
  )!
  const definitionHashes = computeStepDefinitionHashes(definition)
  const registryManifestHash = stepDefinitionContentHash({ step: definition.identity })
  const publicationReceipt = {
    step: { id: definition.identity.id, version: definition.identity.version },
    ...definitionHashes,
    registryManifestHash,
    executableReadiness: computeStepExecutableReadiness(definition, registryManifestHash, 'c26-bounded-runtime'),
    conformanceRunId: 'c26-bounded-runtime',
    reviewAuthority: 'fixture-reviewer',
    publishedAt: '2026-09-29T00:00:00.000Z',
  }
  await client.stepDefinition.upsert({
    where: { id_version: { id: definition.identity.id, version: definition.identity.version } },
    update: {},
    create: {
      id: definition.identity.id,
      version: definition.identity.version,
      status: 'ready',
      title: definition.intent.title,
      description: definition.intent.description,
      definitionJson: json(definition),
      definitionHash: definitionHashes.definitionHash,
      humanProjectionHash: definitionHashes.humanProjectionHash,
      ...(realRuntime ? { agentContractHash: definitionHashes.agentContractHash } : {}),
      executionHash: definitionHashes.executionHash,
      provenanceJson: json(definition.provenance),
      ...(realRuntime
        ? {
            publicationReceipt: {
              create: {
                receiptJson: json(publicationReceipt),
                receiptHash: stepDefinitionContentHash(publicationReceipt),
                registryManifestHash,
                conformanceRunId: 'c26-bounded-runtime',
                reviewAuthority: 'fixture-reviewer',
              },
            },
          }
        : {}),
    },
  })
  const confirmationOperation = checkoutFailure
    ? defaultOperationDefinitions.find(
        item => item.id === 'browser.text.assertion.assert.element.equals.text' && item.version === '1',
      )!
    : null
  const confirmationDefinition = confirmationOperation
    ? builtInStepDefinitions.find(
        item =>
          item.execution.kind === 'operation' &&
          item.execution.handlerId === confirmationOperation.handler.id &&
          item.execution.handlerVersion === confirmationOperation.handler.version,
      )!
    : null
  if (confirmationDefinition) {
    const hashes = computeStepDefinitionHashes(confirmationDefinition)
    const registryHash = stepDefinitionContentHash({ step: confirmationDefinition.identity })
    const receipt = {
      step: { id: confirmationDefinition.identity.id, version: confirmationDefinition.identity.version },
      ...hashes,
      registryManifestHash: registryHash,
      executableReadiness: computeStepExecutableReadiness(confirmationDefinition, registryHash, 'c26-bounded-runtime'),
      conformanceRunId: 'c26-bounded-runtime',
      reviewAuthority: 'fixture-reviewer',
      publishedAt: '2026-09-29T00:00:00.000Z',
    }
    await client.stepDefinition.upsert({
      where: {
        id_version: { id: confirmationDefinition.identity.id, version: confirmationDefinition.identity.version },
      },
      update: {},
      create: {
        id: confirmationDefinition.identity.id,
        version: confirmationDefinition.identity.version,
        status: 'ready',
        title: confirmationDefinition.intent.title,
        description: confirmationDefinition.intent.description,
        definitionJson: json(confirmationDefinition),
        definitionHash: hashes.definitionHash,
        humanProjectionHash: hashes.humanProjectionHash,
        agentContractHash: hashes.agentContractHash,
        executionHash: hashes.executionHash,
        provenanceJson: json(confirmationDefinition.provenance),
        publicationReceipt: {
          create: {
            receiptJson: json(receipt),
            receiptHash: stepDefinitionContentHash(receipt),
            registryManifestHash: registryHash,
            conformanceRunId: 'c26-bounded-runtime',
            reviewAuthority: 'fixture-reviewer',
          },
        },
      },
    })
  }
  return { definition, confirmationOperation, confirmationDefinition }
}

/** Seed the live authored target and hashes for the same immutable singleton packet as production. */
async function seedCanonicalSteps(client: PrismaClient, binding: unknown) {
  const parsed = automationTargetBindingSchema.safeParse(binding)
  if (!parsed.success) {
    // Some historical negative fixtures deliberately omit canonical step fields.
    return {
      semanticHash: hashQualityJourneyExecutionValue(binding),
      suiteHash: digest('e'),
      testCaseHash: digest('f'),
      stepHash: digest('1'),
    }
  }
  const { testCase } = parsed.data
  await client.testCaseStep.createMany({
    data: testCase.steps.map(step => ({
      ...step,
      icon: step.icon as import('@prisma/client').StepIcon,
      testCaseId: testCase.id,
    })),
  })
  return targetHashes(parsed.data)
}
async function seedFixtureBinding(
  client: PrismaClient,
  journeyId: string,
  fixtureId: (value: string) => string,
  label: string,
  realRuntime: boolean,
  legacyBareStep: boolean,
  legacyResourceHashes: boolean,
  operation: FixtureOperation,
  definition: FixtureDefinition,
  confirmationOperation: FixtureOperation | null,
  confirmationDefinition: FixtureDefinition | null,
  confirmationLocator: { id: string; value: string; updatedAt: Date; targetProjectId: string } | null,
) {
  const primaryInputs = confirmationLocator && !confirmationDefinition ? { target: confirmationLocator.id } : {}
  const invocation = canonicalStepDefinitionJson({
    step: {
      id: definition.identity.id,
      version: definition.identity.version,
      definitionHash: computeStepReferenceHash(definition),
    },
    inputs: primaryInputs,
    presentation: { keyword: realRuntime ? 'Given' : 'Then', description: definition.intent.description },
  })
  const binding = {
    schemaVersion: 'appraise.quality-journey/v1',
    targetProjectId: fixtureId('target-execution'),
    moduleId: fixtureId('module-execution'),
    suite: { id: fixtureId('suite-execution'), name: fixtureId('suite'), description: null },
    testCase: {
      id: fixtureId('case-execution'),
      title: label === 'execution' ? 'case' : label,
      description: 'case',
      steps: [
        {
          ...(realRuntime
            ? {
                order: 0,
                gherkinStep: legacyBareStep
                  ? operation.humanProjections[0]!.signature
                  : `Given ${operation.humanProjections[0]!.signature}`,
                label: operation.title,
                icon: 'NAVIGATION',
              }
            : {}),
          invocationJson: invocation,
        },
        ...(confirmationDefinition && confirmationLocator
          ? [
              {
                order: 1,
                gherkinStep: 'Then the element "confirmation" should true equal the text "Order number:"',
                label: 'Order confirmation includes an order number',
                icon: 'VALIDATION',
                invocationJson: canonicalStepDefinitionJson({
                  step: {
                    id: confirmationDefinition.identity.id,
                    version: confirmationDefinition.identity.version,
                    definitionHash: computeStepReferenceHash(confirmationDefinition),
                  },
                  inputs: { elementName: confirmationLocator.id, shouldEqual: true, elementText: 'Order number:' },
                  presentation: {
                    keyword: 'Then',
                    description: 'Order confirmation includes an order number',
                  },
                }),
              },
            ]
          : []),
      ],
    },
  }
  const resourceHashes = fixtureResourceHashes(
    realRuntime,
    legacyResourceHashes,
    definition,
    operation,
    confirmationDefinition,
    confirmationOperation,
    confirmationLocator,
  )
  if (confirmationLocator && !confirmationDefinition) {
    resourceHashes.push({
      id: `locator:${confirmationLocator.id}`,
      contentHash: hashRuntimeCapsuleValue({
        id: confirmationLocator.id,
        value: confirmationLocator.value,
        updatedAt: confirmationLocator.updatedAt,
        targetProjectId: confirmationLocator.targetProjectId,
      }),
    })
  }
  await client.qualityJourneyAutomationTargetBinding.create({
    data: {
      id: fixtureId('binding-execution'),
      journeyId: journeyId,
      targetProjectId: fixtureId('target-execution'),
      ...(await seedCanonicalSteps(client, binding)),
      suiteId: fixtureId('suite-execution'),
      testCaseId: fixtureId('case-execution'),
      bindingJson: canonicalContractJson(binding),
      resourceHashJson: json(resourceHashes),
    },
  })
  await client.qualityJourneyAutomationMaterializationBinding.create({
    data: { materializationId: fixtureId('materialization-execution'), bindingId: fixtureId('binding-execution') },
  })
}

/**
 * Seeds the frozen Automation output consumed by the Phase 7 runner in a
 * migrated disposable database. Use a Prisma connection_limit of one.
 */
export async function seedPreparedJourneyExecution(
  client: PrismaClient,
  workspace: string,
  {
    actualOperationId = 'browser.forms.fill',
    manifestOperationId = actualOperationId,
    capsuleCount = 1,
    separateSuites = false,
    realRuntime = false,
    baseUrl = 'http://127.0.0.1:3000',
    legacyResourceHashes = false,
    legacyBareStep = false,
    label = 'execution',
    managed = false,
    checkoutFailure = false,
    sealSavedLocators = false,
    verifiedApproval = false,
    consentFixture = false,
    approvedOperationId,
    consentArtifactFault,
    reuseFixtureProject = false,
    fixtureSuffix = '',
  }: {
    actualOperationId?: string
    manifestOperationId?: string
    capsuleCount?: number
    separateSuites?: boolean
    realRuntime?: boolean
    baseUrl?: string
    legacyResourceHashes?: boolean
    legacyBareStep?: boolean
    label?: string
    managed?: boolean
    checkoutFailure?: boolean
    sealSavedLocators?: boolean
    verifiedApproval?: boolean
    consentFixture?: boolean
    approvedOperationId?: string
    consentArtifactFault?: 'missing' | 'malformed'
    reuseFixtureProject?: boolean
    fixtureSuffix?: string
  } = {},
) {
  if (fixtureSuffix && capsuleCount !== 1) throw new Error('Scoped fixture supports one prepared capsule.')
  if (reuseFixtureProject && !fixtureSuffix) throw Error('Fixture suffix required for a second Journey')
  const fixtureId = (value: string) =>
    reuseFixtureProject && ['target-execution', 'module-execution', 'environment-execution'].includes(value)
      ? value
      : fixtureSuffix
        ? `${value}-${fixtureSuffix}`
        : value
  const lineage = checkoutLineageFields(
    checkoutFailure || verifiedApproval,
    label,
    fixtureId,
    consentFixture,
    approvedOperationId,
    checkoutFailure,
  )
  const confirmationLocator = await seedFixtureTarget(
    client,
    workspace,
    baseUrl,
    label,
    checkoutFailure,
    fixtureSuffix,
    fixtureId,
    approvedOperationId,
  )
  const created = await seedHistoricalJourney(
    {
      targetProjectId: fixtureId('target-execution'),
      idempotencyKey: fixtureId('journey-create'),
      requirement: { objective: label === 'execution' ? 'exercise phase seven' : label },
      ...(managed ? { hostingMode: 'APP_SERVER_LOCAL_V1' as const } : {}),
    },
    client,
  )
  if (managed && !created.replayed) await seedPreDesignerHistory(client, created.journey.journeyId)
  const session =
    managed && realRuntime ? await activateFixtureSession(client, created, fixtureId('target-execution')) : null
  const state = createQualityJourneyKernelState({
    journeyId: created.journey.journeyId,
    targetProjectId: fixtureId('target-execution'),
    activeCycleId: created.journey.activeCycleId,
    stage: 'AUTOMATION',
  })
  // Phase 6's relational antecedents are already tested in their own suite.
  // This uses a migrated SQLite database to seed the smallest frozen output
  // packet consumed by the Phase 7 coordinator boundary.
  const operationId = consentFixture
    ? (approvedOperationId ?? 'browser.navigation.navigate.to.environment.base.url')
    : actualOperationId
  const operation = defaultOperationDefinitions.find(item => item.id === operationId && item.version === '1')!
  const { definition, confirmationOperation, confirmationDefinition } = await seedFixtureDefinitions(
    client,
    operation,
    realRuntime || consentFixture,
    checkoutFailure,
  )
  const confirmationRequirements =
    confirmationLocator && checkoutFailure
      ? [
          {
            requirementId: fixtureId('checkout-confirmation-requirement'),
            parameterName: 'elementName',
            locatorId: confirmationLocator.id,
          },
        ]
      : []
  const consentManifest = consentFixture
    ? {
        schemaVersion: 'appraise.quality-journey/v1',
        kind: 'PREPARED_RUNTIME_CAPSULE',
        ...lineage.manifestIdentity,
        suiteId: fixtureId('suite-execution'),
        testCaseId: fixtureId('case-execution'),
        steps: [
          {
            stepId: fixtureId('checkout-navigation-step'),
            definition: {
              id: definition.identity.id,
              version: definition.identity.version,
              definitionHash: computeStepReferenceHash(definition),
            },
            operation: { id: operation.id, version: operation.version, handler: operation.handler },
            parameters: [],
            testData: [],
            locatorRequirements:
              confirmationLocator && approvedOperationId
                ? [
                    {
                      requirementId: fixtureId('checkout-primary-requirement'),
                      parameterName: 'target',
                      locatorId: confirmationLocator.id,
                    },
                  ]
                : [],
          },
          ...(confirmationDefinition && confirmationOperation
            ? [
                {
                  stepId: fixtureId('checkout-assertion-step'),
                  definition: {
                    id: confirmationDefinition.identity.id,
                    version: confirmationDefinition.identity.version,
                    definitionHash: computeStepReferenceHash(confirmationDefinition),
                  },
                  operation: {
                    id: confirmationOperation.id,
                    version: confirmationOperation.version,
                    handler: confirmationOperation.handler,
                  },
                  parameters: [
                    { name: 'shouldEqual', type: 'boolean', value: true },
                    { name: 'elementText', type: 'string', value: 'Order number:' },
                  ],
                  testData: [],
                  locatorRequirements: confirmationRequirements,
                },
              ]
            : []),
        ],
        locatorRequirements: checkoutFailure
          ? confirmationRequirements
          : confirmationLocator && approvedOperationId
            ? [
                {
                  requirementId: fixtureId('checkout-primary-requirement'),
                  parameterName: 'target',
                  locatorId: confirmationLocator.id,
                },
              ]
            : [],
      }
    : undefined
  const sealedSavedLocators =
    sealSavedLocators && confirmationLocator
      ? await captureSavedLocatorInventory(client, fixtureId('target-execution'), [confirmationLocator.id])
      : null
  const frozenArtifact = consentManifest && {
    ...consentManifest,
    ...(sealedSavedLocators && { savedLocators: sealedSavedLocators }),
    decision: { id: fixtureId('decision-execution'), contentHash: lineage.decisionContentHash },
    portfolioRevisionId: fixtureId('portfolio-r1'),
    portfolioHash: digest('c'),
  }
  await seedFixtureLineageRows(
    client,
    created.journey.journeyId,
    created.journey.activeCycleId,
    state.stateHash,
    fixtureId,
    lineage,
    frozenArtifact,
    consentArtifactFault,
  )
  await seedFixtureBinding(
    client,
    created.journey.journeyId,
    fixtureId,
    label,
    realRuntime || consentFixture,
    legacyBareStep,
    legacyResourceHashes,
    operation,
    definition,
    confirmationOperation,
    confirmationDefinition,
    confirmationLocator,
  )
  const baseManifest =
    consentManifest ??
    preparedFixtureManifest(
      lineage,
      fixtureId,
      manifestOperationId,
      definition,
      confirmationOperation,
      confirmationDefinition,
      confirmationLocator?.id ?? null,
    )
  const manifest = sealedSavedLocators ? { ...baseManifest, savedLocators: sealedSavedLocators } : baseManifest
  const manifestHash = hashQualityJourneyExecutionValue(manifest)
  const capsuleHash =
    realRuntime || consentFixture
      ? hashQualityJourneyExecutionValue(
          preparedRuntimeCapsuleSchema.parse({
            schemaVersion: 'appraise.quality-journey/v1',
            capsuleId: fixtureId('prepared-execution'),
            journeyId: created.journey.journeyId,
            targetProjectId: fixtureId('target-execution'),
            cycleId: created.journey.activeCycleId,
            materializationId: fixtureId('materialization-execution'),
            inputHash: digest('a'),
            manifestHash,
            status: 'PREPARED',
          }),
        )
      : digest('b')
  await client.qualityJourneyPreparedRuntimeCapsule.create({
    data: {
      id: fixtureId('prepared-execution'),
      journeyId: created.journey.journeyId,
      targetProjectId: fixtureId('target-execution'),
      cycleId: created.journey.activeCycleId,
      materializationId: fixtureId('materialization-execution'),
      inputHash: digest('a'),
      capsuleHash,
      manifestJson: canonicalContractJson(manifest),
      manifestHash,
    },
  })
  if (capsuleCount === 2) {
    await seedSecondPreparedCapsule(
      client,
      created.journey.journeyId,
      created.journey.activeCycleId,
      manifest,
      verifiedApproval,
      separateSuites,
    )
  }
  await client.$executeRawUnsafe('PRAGMA foreign_keys=ON')
  if (realRuntime)
    await seedRetainedProducerLineage(
      client,
      session,
      fixtureId('materialization-execution'),
      fixtureId('legacy-automator-authorization'),
    )
  if (realRuntime && capsuleCount === 2)
    await seedRetainedProducerLineage(
      client,
      session,
      'materialization-execution-2',
      'legacy-automator-authorization-2',
    )
  return {
    journeyId: created.journey.journeyId,
    targetProjectId: fixtureId('target-execution'),
    testCaseId: fixtureId('case-execution'),
    stateHash: state.stateHash,
    cycleId: created.journey.activeCycleId,
    preparedRuntimeCapsuleIds:
      capsuleCount === 2
        ? [fixtureId('prepared-execution'), 'prepared-execution-2']
        : [fixtureId('prepared-execution')],
  }
}

async function seedSecondPreparedCapsule(
  client: PrismaClient,
  journeyId: string,
  cycleId: string,
  firstManifest: unknown,
  verifiedApproval = false,
  separateSuites = false,
) {
  const suiteId = separateSuites ? 'suite-execution-2' : 'suite-execution'
  const testCaseId = separateSuites ? 'case-execution-2' : 'case-execution'
  const bindingId = separateSuites ? 'binding-execution-2' : 'binding-execution'
  if (separateSuites) {
    const targetProjectId = 'target-execution'
    await client.testSuite.create({
      data: { id: suiteId, targetProjectId, moduleId: 'module-execution', name: 'second suite' },
    })
    await client.testCase.create({
      data: {
        id: testCaseId,
        targetProjectId,
        title: 'second scenario',
        description: 'case',
        TestSuite: { connect: { id: suiteId } },
      },
    })
    const first = await client.qualityJourneyAutomationTargetBinding.findUniqueOrThrow({
      where: { id: 'binding-execution' },
    })
    const binding = JSON.parse(first.bindingJson)
    binding.suite = { ...binding.suite, id: suiteId, name: 'second suite' }
    binding.testCase = { ...binding.testCase, id: testCaseId, title: 'second scenario' }
    await client.qualityJourneyAutomationTargetBinding.create({
      data: {
        ...first,
        id: bindingId,
        suiteId,
        testCaseId,
        ...(await seedCanonicalSteps(client, binding)),
        bindingJson: canonicalContractJson(binding),
      },
    })
  }
  const original = firstManifest as { steps: Array<{ stepId: string; operation: { id: string } }> }
  const secondId = (id: string) =>
    id === 'checkout-confirmation' ? id : id === 'scenario-r1' ? 'scenario-r2' : `${id}-2`
  const approval = verifiedApproval
    ? checkoutLineageFields(true, 'second scenario', secondId, true, original.steps[0]?.operation.id)
    : undefined
  const manifest = verifiedApproval
    ? {
        ...(firstManifest as object),
        suiteId,
        testCaseId,
        materializationId: 'materialization-execution-2',
        sourceScenarioRevisionId: 'scenario-r2',
        sourceScenarioContentHash: approval!.scenarioContentHash,
        steps: original.steps.map(step => ({ ...step, stepId: secondId(step.stepId) })),
      }
    : firstManifest
  const frozenArtifact = verifiedApproval
    ? {
        ...(manifest as object),
        decision: { id: 'decision-execution-2', contentHash: approval!.decisionContentHash },
        portfolioRevisionId: 'portfolio-r1',
        portfolioHash: digest('c'),
      }
    : undefined
  await client.qualityJourneyScenarioRevision.create({
    data: {
      id: 'scenario-row-2',
      portfolioRevisionId: 'portfolio-execution',
      stableScenarioId: 'scenario-stable-2',
      scenarioRevisionId: 'scenario-r2',
      behavioralIntentJson: '{}',
      behavioralIntentHash: digest('4'),
      enrichmentJson: '{}',
      enrichmentHash: digest('5'),
      layoutJson: '{}',
      layoutHash: digest('6'),
      contentHash: digest('7'),
      ...approval?.scenarioFields,
    },
  })
  await client.qualityJourneyScenarioDecision.create({
    data: {
      id: 'decision-execution-2',
      portfolioRevisionId: 'portfolio-execution',
      scenarioRevisionId: 'scenario-r2',
      decision: 'APPROVED',
      actor: 'USER',
      idempotencyKey: 'decision-execution-2',
      requestHash: approval?.decisionRequestHash ?? digest('8'),
      contentHash: approval?.decisionContentHash ?? digest('9'),
    },
  })
  if (frozenArtifact)
    await client.qualityJourneyArtifact.create({
      data: {
        id: 'artifact-materialization-2',
        identityKey: 'consent-materialization-2',
        journeyId,
        cycleId,
        targetProjectId: 'target-execution',
        kind: 'RUNTIME_CAPSULE',
        artifactId: 'materialization-execution-2',
        contentHash: hashQualityJourneyExecutionValue(frozenArtifact),
        artifactJson: canonicalContractJson(frozenArtifact),
      },
    })
  await client.qualityJourneyAutomationMaterialization.create({
    data: {
      id: 'materialization-execution-2',
      journeyId,
      targetProjectId: 'target-execution',
      cycleId,
      scenarioRevisionId: 'scenario-r2',
      scenarioContentHash: approval?.scenarioContentHash ?? digest('7'),
      portfolioRevisionId: 'portfolio-r1',
      portfolioRecordId: 'portfolio-execution',
      portfolioContentHash: digest('c'),
      decisionId: 'decision-execution-2',
      decisionHash: approval?.decisionContentHash ?? digest('9'),
      workItemId: 'work-missing-2',
      attemptId: 'attempt-missing-2',
      leaseId: 'lease-2',
      ownerTokenHash: digest('a'),
      inputHash: digest('b'),
      idempotencyKey: 'materialization-2',
      requestHash: digest('c'),
      materializationHash: digest('d'),
      artifactRecordId: 'artifact-materialization-2',
      artifactJson: frozenArtifact ? canonicalContractJson(frozenArtifact) : '{}',
      ...(frozenArtifact && { suiteId, testCaseId }),
    },
  })
  await client.qualityJourneyAutomationMaterializationBinding.create({
    data: { materializationId: 'materialization-execution-2', bindingId },
  })
  const manifestHash = hashQualityJourneyExecutionValue(manifest)
  const capsuleHash = verifiedApproval
    ? hashQualityJourneyExecutionValue(
        preparedRuntimeCapsuleSchema.parse({
          schemaVersion: 'appraise.quality-journey/v1',
          capsuleId: 'prepared-execution-2',
          journeyId,
          targetProjectId: 'target-execution',
          cycleId,
          materializationId: 'materialization-execution-2',
          inputHash: digest('b'),
          manifestHash,
          status: 'PREPARED',
        }),
      )
    : digest('c')
  await client.qualityJourneyPreparedRuntimeCapsule.create({
    data: {
      id: 'prepared-execution-2',
      journeyId,
      targetProjectId: 'target-execution',
      cycleId,
      materializationId: 'materialization-execution-2',
      inputHash: digest('b'),
      capsuleHash,
      manifestJson: canonicalContractJson(manifest),
      manifestHash,
    },
  })
}

async function activateFixtureSession(
  client: PrismaClient,
  created: Awaited<ReturnType<typeof seedHistoricalJourney>>,
  targetProjectId: string,
) {
  const scope = { journeyId: created.journey.journeyId, targetProjectId }
  const principalId = 'project:disposable-checkout'
  const registered = await registerQualityJourneyCoordinatorSession(
    { ...scope, ownerPrincipalId: principalId, hostKind: 'APP_SERVER_LOCAL_V1', idempotencyKey: 'checkout-session' },
    client,
  )
  await activateQualityJourneyCoordinatorSession(
    {
      ...scope,
      coordinatorPrincipalId: principalId,
      coordinatorSessionId: registered.session.id,
      authority: trustedHumanCoordinatorSession,
      approvedBy: 'local-ui',
      requestId: 'checkout-activate',
      expectedOwnershipVersion: 0,
      expectedStateHash: created.journey.stateHash,
    },
    client,
  )
  return { sessionId: registered.session.id, coordinatorGeneration: 1 }
}

/** Supply the retained Automator lineage that the real runner validates before launch. */
async function seedRetainedProducerLineage(
  client: PrismaClient,
  session: Awaited<ReturnType<typeof activateFixtureSession>> | null,
  materializationId = 'materialization-execution',
  authorizationId = 'legacy-automator-authorization',
) {
  await client.$transaction(async tx => {
    const materialization = await tx.qualityJourneyAutomationMaterialization.findUniqueOrThrow({
      where: { id: materializationId },
    })
    const { journeyId, targetProjectId, cycleId, workItemId, attemptId, leaseId, inputHash } = materialization
    const role = 'AUTOMATOR'
    const roleContractDigest = digest('d')
    await tx.qualityJourneyWorkItem.create({
      data: {
        id: workItemId,
        journeyId,
        targetProjectId,
        cycleId,
        role,
        status: 'COMPLETED',
        currentAttempt: 1,
        inputHash,
        roleContractDigest,
      },
    })
    await tx.qualityJourneyWorkAuthorization.create({
      data: {
        id: authorizationId,
        journeyId,
        targetProjectId,
        workItemId,
        role,
        roleContractDigest,
        capabilityProfileId: 'legacy-automator-profile',
        capabilityProfileHash: digest('e'),
        authorizationJson: '{}',
        authorizationHash: hashQualityJourneyExecutionValue({}),
      },
    })
    const startedAt = new Date('2026-09-05T00:00:00.000Z')
    const completedAt = new Date('2026-09-05T00:00:30.000Z')
    await tx.qualityJourneyWorkAttempt.create({
      data: {
        id: attemptId,
        workItemId,
        attempt: 1,
        status: 'COMPLETED',
        leaseId,
        ownerTokenHash: materialization.ownerTokenHash,
        leaseExpiresAt: new Date('2026-09-05T00:01:00.000Z'),
        heartbeatSeconds: 30,
        authorizationId,
        startedAt,
        completedAt,
      },
    })
    await tx.qualityJourneyWorkAttemptSessionBinding.create({
      data: {
        attemptId,
        journeyId,
        targetProjectId,
        assignmentGeneration: 1,
        workItemId,
        role,
        authorizationId,
        leaseId,
        inputHash,
        ...(session ?? {}),
        provenance: session ? 'CLAIM_SESSION_V1' : 'CLAIM_EXPLICIT_LEGACY_NO_SESSION_V1',
      },
    })
  })
}
