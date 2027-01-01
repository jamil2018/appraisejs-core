import { preparePlaywrightArtifact } from './playwright'
import { prepareSeleniumArtifact } from './selenium'
import { engineNativePlanSchema, type NativeEngine, type EngineNativePlan } from './artifact'
import type { EngineNativeArtifactRepository } from './repository'

/** Preparation is the only process that invokes the selected native emitter.
 * Consumers resolve the retained digest, never call this method implicitly. */
export async function prepareReviewedEngineSource(input: {
  repository: EngineNativeArtifactRepository
  projectId: string
  engine: NativeEngine
  plan: EngineNativePlan
}) {
  const plan = engineNativePlanSchema.parse(input.plan)
  const nativePlan = {
    cases: plan.cases,
    changesData: plan.changesData,
    reviewedExtensions: plan.reviewedExtensions,
    ...(plan.permissionMode ? { permissionMode: plan.permissionMode } : {}),
  }
  const generated =
    input.engine === 'playwright'
      ? preparePlaywrightArtifact(nativePlan)
      : input.engine === 'selenium'
        ? prepareSeleniumArtifact(nativePlan)
        : null
  if (!generated) throw new Error('Unsupported selected native engine.')
  return input.repository.prepare({
    projectId: input.projectId,
    engine: input.engine,
    plan,
    generated,
  })
}
