import { createHash } from 'node:crypto'
import { parsePlaywrightNativeResult } from './playwright-result'
import { parseSeleniumNativeResult } from './selenium-result'
import type { SealedNativeArtifact } from './artifact'
import type { EngineNativeArtifactRepository } from './repository'
import type { launchMaterializedNativeQualification } from './launch'

/** Native reporters are normalized by engine, not by compiling Cucumber output.
 * Every step is matched to the retained action/step identity. */
export async function readNativeQualificationResult(input: {
  repository: EngineNativeArtifactRepository
  projectId: string
  result: Awaited<ReturnType<typeof launchMaterializedNativeQualification>>
}) {
  const { result } = input
  const retained = await input.repository.read({
    projectId: input.projectId,
    engine: result.engine,
    artifactHash: result.artifactHash,
  })
  return verifyHistoricalNativeResult(retained, result)
}

/** Evidence-only verification. Retired source may describe a prior execution but cannot be launched. */
export function verifyHistoricalNativeResult(
  retained: SealedNativeArtifact,
  result: Awaited<ReturnType<typeof launchMaterializedNativeQualification>>,
) {
  if (
    retained.artifactHash !== result.artifactHash ||
    retained.artifact.engine !== result.engine ||
    retained.artifact.executableHash !== result.executableHash ||
    'sha256:' + createHash('sha256').update(result.reportText).digest('hex') !== result.reportHash ||
    result.closure.runtimeBrowserCleanup !== 'CLOSE_ACKNOWLEDGED'
  )
    throw Error('Native execution evidence does not match the retained artifact.')
  const expectedCases = retained.artifact.cases.map(c => ({
    caseId: c.caseId,
    stepIds: retained.artifact.stepMappings.filter(s => s.caseId === c.caseId).map(s => s.stepId),
  }))
  const payload = { reportText: result.reportText, exitCode: result.exitCode, expectedCases }
  return result.engine === 'playwright' ? parsePlaywrightNativeResult(payload) : parseSeleniumNativeResult(payload)
}
