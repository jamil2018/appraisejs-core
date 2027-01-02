import { ServiceError } from '@/services/shared/errors'

/** Cucumber is the existing general-purpose runner and drives browsers with Playwright.
 * The native Journey pilot is a separate implementation of the declared framework. */
export function requireCompatibleProjectAutomation(
  projectId: string,
  framework: string | null | undefined,
  nativeTarget?: string,
) {
  if (framework == null) return
  if (
    process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1' &&
    nativeTarget &&
    (framework === 'PLAYWRIGHT' || framework === 'SELENIUM') &&
    framework.toLowerCase() === nativeTarget
  )
    return
  if (framework !== 'PLAYWRIGHT') {
    throw new ServiceError('This project’s automation framework is unsupported by this installation.', 'CONFLICT', 409)
  }
  const pilot =
    process.env.APPRAISE_NATIVE_JOURNEY_PROJECT === projectId ? process.env.APPRAISE_NATIVE_JOURNEY_TARGET : undefined
  if ((nativeTarget && nativeTarget !== 'playwright') || (pilot && pilot !== 'playwright')) {
    throw new ServiceError(
      'This project uses Playwright. Review the conflicting runner configuration before preparing or running tests.',
      'CONFLICT',
      409,
    )
  }
}
