import { hasNativeScenarioBindings, nativeScenarioBindingSelect } from '@/lib/engine-native/native-scenario-bindings'
import type { Prisma, PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { canonicalContractJson } from '@/lib/catalog-contracts/canonical-json'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'
import { normalizeReviewedJourney } from '@/lib/runtime-capsule/journey-native-plan'
import {
  engineNativePlanSchema,
  hashReviewedNativePlan,
  ENGINE_NATIVE_COMPILER_REVISION,
  type NativeEngine,
} from '@/lib/engine-native/artifact'
import { EngineNativeArtifactRepository } from '@/lib/engine-native/repository'
import { prepareReviewedEngineSource } from '@/lib/engine-native/prepare'
import { exportRetainedNativeArtifact } from '@/lib/engine-native/export'
import { isNativePlaywrightMutating } from '@/lib/engine-native/playwright'
import { isNativeSeleniumMutating } from '@/lib/engine-native/selenium'
import { normalizeStockNativeAction } from './saved-scenario-source'
import { resolveNativeFixtureBindings } from './native-fixture-service'
import { isSingleClickPermissionJourney } from '@/lib/engine-native/journey-passive-operations'
import {
  preparedSourceRequest,
  readApprovedPreparedNativeSource,
  readPreparedNativeEnvironment,
} from '@/services/coordinator/prepared-native-export'
import type { StepInvocation } from '../../../packages/cucumber-runtime/src/step-definitions/contracts'

type Request = z.infer<typeof preparedSourceRequest>
/** Current approved capsule + project-selected engine + immutable native source plan.
 * This boundary performs no execution and never compiles on a read or download. */
async function readJourneyNativePlan(tx: Prisma.TransactionClient, input: Request) {
  const project = await tx.targetProject.findUnique({
    where: { id: input.targetProjectId },
    select: { automationFramework: true },
  })
  const engine: NativeEngine =
    project?.automationFramework === 'PLAYWRIGHT'
      ? 'playwright'
      : project?.automationFramework === 'SELENIUM'
        ? 'selenium'
        : (() => {
            throw Error('Choose the native project engine.')
          })()
  if (input.target !== engine) throw Error('Prepared native source must use the project automation engine.')
  const env = await readPreparedNativeEnvironment(tx, input)
  const source = await readApprovedPreparedNativeSource(tx, input, { requireLegacyCompatibility: false })
  const locators = source.locators.map(l => ({ id: l.id, value: l.value, name: l.id }))
  const { steps, approvedStepIds } = normalizeReviewedJourney(source, {
    assess: () => ({ eligible: true }),
    read(_manifest, row) {
      const definition = source.definitions.find(
        d => canonicalContractJson(d.step) === canonicalContractJson(row.definition),
      )?.definition
      if (!definition) throw Error('Native Journey Action definition changed.')
      const inputs = Object.fromEntries([
        ...row.parameters.map(p => [p.name, p.value] as const),
        ...row.testData.map(p => [p.key, p.value] as const),
        ...row.locatorRequirements.map(p => [p.parameterName, p.locatorId ?? p.requirementId] as const),
      ])
      const invocation = { step: row.definition, inputs } as StepInvocation
      const normalized = normalizeStockNativeAction({
        definition,
        invocation,
        engine,
        locators,
        baseUrls: [env.baseUrl],
        surface: 'journey',
      })
      return { inputs: normalized.inputs, locatorMode: 'journey' }
    },
  })
  const selected = source.selection[0].testCase
  const current = await tx.testCase.findUnique({ where: { id: selected.id }, select: nativeScenarioBindingSelect })
  if (!current || hasNativeScenarioBindings(current))
    throw Error('Managed Journey execution requires a saved scenario without native flows, sessions or API clients.')
  const changesData =
    source.changesData ||
    steps.some(s => (engine === 'playwright' ? isNativePlaywrightMutating : isNativeSeleniumMutating)(s.operationId))
  const fixtures = await resolveNativeFixtureBindings(tx, input.targetProjectId, steps)
  const plan = engineNativePlanSchema.parse({
    ...(fixtures.length ? { fixtures } : {}),
    compilerRevision: ENGINE_NATIVE_COMPILER_REVISION,
    changesData,
    ...(source.changesData && isSingleClickPermissionJourney(steps.map(s => s.operationId))
      ? { permissionMode: 'per-request-v1' }
      : {}),
    cases: [
      {
        caseId: selected.id,
        scenarioRevisionId: source.identity.scenarioRevisionId,
        title: selected.title,
        steps: steps.map((step, i) => ({ ...step, action: selected.steps[i].invocation.step })),
      },
    ],
  })
  const bindingIdentity = {
    targetProjectId: input.targetProjectId,
    preparedCapsuleId: input.capsuleId,
    preparedCapsuleHash: input.capsuleHash,
    environmentHash: input.environmentHash,
    engine,
    preparationRevision: ENGINE_NATIVE_COMPILER_REVISION,
  }
  return {
    engine,
    plan,
    bindingIdentity,
    approval: source.approval,
    approvalHash: hashCanonical({ approval: source.approval, approvedStepIds }),
  }
}

export async function prepareJourneyNativeSource(tx: Prisma.TransactionClient, input: Request) {
  const read = await readJourneyNativePlan(tx, input)
  const prepared = await prepareReviewedEngineSource({
    repository: new EngineNativeArtifactRepository(tx),
    projectId: input.targetProjectId,
    engine: read.engine,
    plan: read.plan,
  })
  const existing = await tx.engineNativeJourneyBinding.findUnique({
    where: {
      targetProjectId_preparedCapsuleId_preparedCapsuleHash_environmentHash_engine_preparationRevision:
        read.bindingIdentity,
    },
  })
  if (existing) {
    if (
      existing.artifactHash !== prepared.artifactHash ||
      existing.approvalHash !== read.approvalHash ||
      existing.journeyId !== input.journeyId ||
      existing.environmentId !== input.environmentId
    )
      throw Error('The retained Journey native preparation has changed. Review a new approved revision.')
  } else
    await tx.engineNativeJourneyBinding.create({
      data: {
        ...read.bindingIdentity,
        journeyId: input.journeyId,
        environmentId: input.environmentId,
        approvalHash: read.approvalHash,
        artifactHash: prepared.artifactHash,
      },
    })
  return prepared
}

export async function readRetainedJourneyNativePreparation(tx: Prisma.TransactionClient, input: Request) {
  const read = await readJourneyNativePlan(tx, input)
  const binding = await tx.engineNativeJourneyBinding.findUnique({
    where: {
      targetProjectId_preparedCapsuleId_preparedCapsuleHash_environmentHash_engine_preparationRevision:
        read.bindingIdentity,
    },
  })
  if (
    !binding ||
    binding.journeyId !== input.journeyId ||
    binding.environmentId !== input.environmentId ||
    binding.approvalHash !== read.approvalHash
  )
    throw Error('Review and prepare this exact approved native Journey source before downloading.')
  const repository = new EngineNativeArtifactRepository(tx)
  const artifact = await repository.read({
    projectId: input.targetProjectId,
    engine: read.engine,
    artifactHash: binding.artifactHash,
  })
  if (artifact.artifact.planHash !== hashReviewedNativePlan(read.engine, read.plan))
    throw Error('Retained native Journey source differs from the current approved plan.')
  return { artifact, binding, plan: read.plan, approval: read.approval }
}
export async function readRetainedJourneyNativeSource(tx: Prisma.TransactionClient, input: Request) {
  return (await readRetainedJourneyNativePreparation(tx, input)).artifact
}
export async function downloadRetainedJourneyNativeSource(client: PrismaClient, input: Request) {
  return client.$transaction(
    async tx => {
      const retained = await readRetainedJourneyNativeSource(tx, input)
      return {
        artifactHash: retained.artifactHash,
        engine: retained.artifact.engine,
        zip: await exportRetainedNativeArtifact({
          repository: new EngineNativeArtifactRepository(tx),
          projectId: input.targetProjectId,
          engine: retained.artifact.engine,
          artifactHash: retained.artifactHash,
        }),
      }
    },
    { timeout: 30000 },
  )
}
