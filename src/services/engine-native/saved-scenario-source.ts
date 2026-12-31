import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { canonicalContractJson } from '@/lib/catalog-contracts/canonical-json'
import { stepInvocationSchema } from '../../../packages/cucumber-runtime/src/step-definitions/invocation-contracts'
import { resolveAuthoredDefinitions } from '@/lib/runtime-capsule/step-definition-closure'
import { readPortableAuthoredSteps } from '@/lib/runtime-capsule/authored-export-plan'
import { prepareReviewedEngineSource } from '@/lib/engine-native/prepare'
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
  const normalized = readPortableAuthoredSteps({
    invocations,
    definitions: sealedDefinitions,
    locators,
    baseUrls: environments.map(row => row.baseUrl),
  })
  const steps = normalized.steps.map((step, index) => ({
    stepId: testCase.steps[index]!.id,
    operationId: step.operationId,
    version: step.version,
    inputs: step.inputs,
    // Ordinary saved tests do not pretend to carry verified Journey interaction evidence.
    action: invocations[index]!.step,
  }))
  const changesData =
    normalized.changesData || steps.some(s => ['browser.forms.fill', 'browser.input.clear'].includes(s.operationId))
  const revisionDigest = createHash('sha256')
    .update(
      canonicalContractJson({
        caseId: testCase.id,
        title: testCase.title,
        steps,
        changesData,
        engine,
      }),
    )
    .digest('hex')
  const scenarioRevisionId = testCase.id + ':' + revisionDigest
  const plan = engineNativePlanSchema.parse({
    cases: [{ caseId: testCase.id, scenarioRevisionId, title: testCase.title, steps }],
    changesData,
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
