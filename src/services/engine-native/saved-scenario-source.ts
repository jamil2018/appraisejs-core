import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { canonicalContractJson } from '@/lib/catalog-contracts/canonical-json'
import { stepInvocationSchema } from '../../../packages/cucumber-runtime/src/step-definitions/invocation-contracts'
import { resolveAuthoredDefinitions } from '@/lib/runtime-capsule/step-definition-closure'
import { readPortableAuthoredStep } from '@/lib/runtime-capsule/authored-export-plan'
import { isPortable } from '@/lib/runtime-capsule/journey-export-plan'
import { readReviewedPlaywrightExtension } from './reviewed-native-extension'
import type { ReviewedNativeExtension } from '@/lib/engine-native/artifact'
import { prepareReviewedEngineSource } from '@/lib/engine-native/prepare'
import { isNativePlaywrightMutating } from '@/lib/engine-native/playwright'
import { isNativeSeleniumMutating } from '@/lib/engine-native/selenium'
import { EngineNativeArtifactRepository } from '@/lib/engine-native/repository'
import { engineNativePlanSchema, type NativeEngine } from '@/lib/engine-native/artifact'
import { ServiceError } from '@/services/shared/errors'

function selectedEngine(framework: string | null): NativeEngine {
  if (framework === 'PLAYWRIGHT') return 'playwright'
  if (framework === 'SELENIUM') return 'selenium'
  throw new ServiceError('Choose a native automation engine for this project before preparing source.', 'CONFLICT', 409)
}

type Selection = { projectId: string; caseId: string; expectedUpdatedAt: Date }

/**
 * Reads a saved case, resolves the exact reviewed Action versions and current
 * locator/environment bindings. This reads semantic input only; it does not
 * compile or run executable code. Restrict this first slice to portable,
 * supported authored scenarios and never substitute another engine.
 */
export async function readSavedNativeScenarioPlan(tx: Prisma.TransactionClient, selection: Selection) {
  const project = await tx.targetProject.findUnique({
    where: { id: selection.projectId },
    select: { automationFramework: true },
  })
  const engine = selectedEngine(project?.automationFramework ?? null)
  const testCase = await tx.testCase.findFirst({
    where: { id: selection.caseId, targetProjectId: selection.projectId, archivedAt: null },
    select: {
      id: true,
      title: true,
      updatedAt: true,
      steps: {
        select: { id: true, order: true, invocationJson: true },
        orderBy: { order: 'asc' },
        take: 129,
      },
      flowBlocks: { select: { id: true }, take: 1 },
    },
  })
  if (!testCase || testCase.updatedAt.getTime() !== selection.expectedUpdatedAt.getTime())
    throw new ServiceError('The saved scenario changed. Reopen it before preparing native source.', 'CONFLICT', 409)
  if (testCase.flowBlocks.length)
    throw new ServiceError('Grouped flow blocks are not qualified for native preparation.', 'CONFLICT', 409)
  if (!testCase.steps.length || testCase.steps.length > 128)
    throw new ServiceError('Prepare a saved scenario with 1–128 supported Actions.', 'VALIDATION', 400)
  const invocations = testCase.steps.map(step => stepInvocationSchema.parse(JSON.parse(step.invocationJson)))
  const { sealedDefinitions, locatorIds } = await resolveAuthoredDefinitions({ invocations, prisma: tx })
  const [locators, environments] = await Promise.all([
    tx.locator.findMany({
      where: { id: { in: [...locatorIds] }, targetProjectId: selection.projectId, archivedAt: null },
      select: { id: true, name: true, value: true },
    }),
    tx.environment.findMany({
      where: { targetProjectId: selection.projectId, archivedAt: null },
      select: { baseUrl: true },
    }),
  ])
  const authored = {
    invocations,
    definitions: sealedDefinitions,
    locators,
    baseUrls: environments.map(row => row.baseUrl),
  }
  const reviewedExtensions: ReviewedNativeExtension[] = []
  for (const sealed of sealedDefinitions) {
    if (sealed.definition.execution.kind !== 'reviewed-extension') continue
    if (engine !== 'playwright')
      throw new ServiceError(
        'This Action is a reviewed Playwright extension. No Selenium implementation is published.',
        'CONFLICT',
        409,
      )
    const matching = invocations.filter(inv => canonicalContractJson(inv.step) === canonicalContractJson(sealed.step))
    if (matching.length)
      reviewedExtensions.push(await readReviewedPlaywrightExtension(tx, { sealed, invocations: matching, locators }))
  }
  const steps = invocations.map((invocation, index) => {
    const custom = reviewedExtensions.find(
      e => canonicalContractJson(e.action) === canonicalContractJson(invocation.step),
    )
    if (custom)
      return {
        stepId: testCase.steps[index]!.id,
        operationId: invocation.step.id,
        version: '1' as const,
        inputs: invocation.inputs,
        reviewedExtension: true as const,
        action: invocation.step,
      }
    const normalized = readPortableAuthoredStep(authored, invocation, index)
    if (!isPortable(normalized))
      throw new ServiceError('This Action checks a fixed site address and is not portable.', 'CONFLICT', 409)
    return {
      stepId: testCase.steps[index]!.id,
      operationId: normalized.operationId,
      version: normalized.version,
      inputs: normalized.inputs,
      action: invocation.step,
    }
  })
  if (
    !['browser.navigation.goto', 'browser.navigation.navigate.to.environment.base.url'].includes(steps[0]!.operationId)
  )
    throw new ServiceError('Native preparation requires a first Action opening the selected site.', 'VALIDATION', 400)
  const isMutating = engine === 'playwright' ? isNativePlaywrightMutating : isNativeSeleniumMutating
  const changesData = reviewedExtensions.length > 0 || steps.some(s => isMutating(s.operationId))
  const revisionDigest = createHash('sha256')
    .update(
      canonicalContractJson({
        caseId: testCase.id,
        title: testCase.title,
        steps,
        changesData,
        engine,
        extensions: reviewedExtensions.map(e => ({
          action: e.action,
          sourceHash: e.sourceHash,
          compiledHash: e.compiledHash,
          artifactHash: e.artifactHash,
          locatorBindings: e.locatorBindings,
        })),
      }),
    )
    .digest('hex')
  const scenarioRevisionId = testCase.id + ':' + revisionDigest
  const plan = engineNativePlanSchema.parse({
    cases: [{ caseId: testCase.id, scenarioRevisionId, title: testCase.title, steps }],
    changesData,
    ...(reviewedExtensions.length ? { reviewedExtensions } : {}),
  })
  return { engine, plan }
}

/** Explicit preparation on a previously saved scenario. Never called by Run or Export. */
export async function prepareSavedNativeScenarioInTransaction(tx: Prisma.TransactionClient, selection: Selection) {
  const { engine, plan } = await readSavedNativeScenarioPlan(tx, selection)
  return prepareReviewedEngineSource({
    repository: new EngineNativeArtifactRepository(tx),
    projectId: selection.projectId,
    engine,
    plan,
  })
}
