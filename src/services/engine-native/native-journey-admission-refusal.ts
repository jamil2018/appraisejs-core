import { isNativeHttpsPolicyScope, isNativeDirectHttpsPolicyScope } from '@/lib/engine-native/managed-policy-scope'
import type { PrismaClient } from '@prisma/client'
import { hashRuntimeCapsuleValue } from '@/lib/runtime-capsule/contracts'
import { EngineNativeArtifactRepository } from '@/lib/engine-native/repository'
import { nativePolicyScope } from '@/lib/engine-native/result'
import { restoreJourneyExecutionEnvironment } from '@/lib/quality-journey/execution-environment'

export const nativeJourneyAdmissionRefused = 'Native Journey admission refused before runner launch.'

/**
 * This helper is called solely from the failed prelaunch database transaction
 * before the caller has invoked the native process launcher. Recheck the exact
 * current claim and absence of either runner's receipt. If any join is uncertain,
 * leave recovery to the existing ownership-lost path; never infer process closure.
 */
export async function recordNativeJourneyPrelaunchRefusal(
  client: PrismaClient,
  testRunId: string,
  executionCycleId: string,
) {
  return client.$transaction(
    async tx => {
      const owner = await tx.qualityJourneyExecutionTestRun.findUnique({
        where: { testRunId },
        include: {
          executionCycle: true,
          testRun: {
            include: { testCases: true, engineNativeQualification: true, runtimeCapsule: true, environment: true },
          },
        },
      })
      if (!owner) return false
      const { executionCycle: cycle, testRun: run } = owner
      if (
        owner.status !== 'LAUNCHING' ||
        cycle.id !== executionCycleId ||
        run.intent !== 'QUALITY_JOURNEY' ||
        run.targetProjectId !== cycle.targetProjectId ||
        run.runId !== owner.runId ||
        run.status !== 'QUEUED' ||
        run.result !== 'PENDING' ||
        run.engineNativeQualification ||
        run.runtimeCapsule ||
        run.testCases.length !== 1 ||
        run.testCases[0].status !== 'PENDING' ||
        run.testCases[0].result !== 'UNTESTED' ||
        run.environmentSnapshotJson !== cycle.environmentSnapshotJson ||
        run.environmentId !== cycle.environmentId ||
        run.environmentSnapshotHash !== cycle.environmentSnapshotHash
      )
        return false
      const environment = restoreJourneyExecutionEnvironment(run)
      const fixture = new URL(environment.baseUrl)
      // A changed/missing trust file is a legitimate prelaunch refusal. Verify the
      // frozen claim and exact literal fixture origin without using the missing trust.
      if (
        !['http:', 'https:'].includes(fixture.protocol) ||
        fixture.username ||
        fixture.password ||
        fixture.search ||
        fixture.hash ||
        environment.credentialState !== 'NONE' ||
        environment.username ||
        environment.passwordEnvironmentVariable
      )
        return false
      const frozen = JSON.parse(cycle.preparedCapsulesJson)
      if (hashRuntimeCapsuleValue(frozen) !== cycle.preparedCapsulesHash) return false
      const selected = frozen.find(
        (s: { preparedCapsuleId: string }) => s.preparedCapsuleId === owner.preparedCapsuleId,
      )
      const direct = isNativeDirectHttpsPolicyScope(selected?.retainedNativeSource?.policyScope)
      const configured = direct
        ? process.env.APPRAISE_NATIVE_DIRECT_HTTPS_ORIGIN
        : process.env.APPRAISE_NATIVE_FIXTURE_ORIGIN
      if (!configured || fixture.origin !== new URL(configured).origin || (!direct && fixture.hostname !== '127.0.0.1'))
        return false
      if (
        !selected?.retainedNativeSource ||
        isNativeHttpsPolicyScope(selected.retainedNativeSource.policyScope) !== (fixture.protocol === 'https:') ||
        (fixture.protocol === 'https:' &&
          !/^sha256:[a-f0-9]{64}$/.test(selected.retainedNativeSource.tlsTrustHash ?? '')) ||
        selected.testCaseId !== run.testCases[0].testCaseId ||
        (selected.nativeTarget !== 'playwright' && selected.nativeTarget !== 'selenium')
      )
        return false
      const retained = await new EngineNativeArtifactRepository(tx).readHistorical({
        projectId: cycle.targetProjectId,
        engine: selected.nativeTarget,
        artifactHash: selected.retainedNativeSource.artifactHash,
      })
      if (
        retained.artifact.cases.length !== 1 ||
        retained.artifact.cases[0].caseId !== selected.testCaseId ||
        retained.artifact.cases[0].scenarioRevisionId !== selected.scenarioRevisionId
      )
        return false
      const binding = await tx.engineNativeJourneyBinding.findUnique({
        where: { id: selected.retainedNativeSource.bindingId },
      })
      if (
        !binding ||
        binding.targetProjectId !== cycle.targetProjectId ||
        binding.journeyId !== cycle.journeyId ||
        binding.preparedCapsuleId !== owner.preparedCapsuleId ||
        binding.preparedCapsuleHash !== selected.capsuleHash ||
        binding.artifactHash !== retained.artifactHash ||
        binding.engine !== selected.nativeTarget ||
        binding.environmentId !== cycle.environmentId ||
        binding.environmentHash !== selected.retainedNativeSource.environmentHash ||
        binding.approvalHash !== selected.retainedNativeSource.approvalHash
      )
        return false
      // A frozen prelaunch refusal is not a physical browser receipt or a product verdict.
      const now = new Date()
      const claimed = await tx.qualityJourneyExecutionTestRun.updateMany({
        where: { id: owner.id, status: 'LAUNCHING' },
        data: { status: 'FAILED' },
      })
      const changed = await tx.testRun.updateMany({
        where: { id: run.id, status: 'QUEUED', result: 'PENDING' },
        data: { status: 'COMPLETED', result: 'BLOCKED', evidenceHealth: 'infrastructure_failure', completedAt: now },
      })
      if (claimed.count !== 1 || changed.count !== 1) throw Error('Native prelaunch refusal claim changed.')
      const cases = await tx.testRunTestCase.updateMany({
        where: { testRunId: run.id, status: 'PENDING', result: 'UNTESTED' },
        data: { status: 'COMPLETED', result: 'UNTESTED' },
      })
      if (cases.count !== 1) throw Error('Native prelaunch refusal membership changed.')
      await tx.engineNativeQualificationReceipt.create({
        data: {
          requestId: 'journey-native:' + run.id,
          targetProjectId: cycle.targetProjectId,
          artifactHash: retained.artifactHash,
          testRunId: run.id,
          journeyExecutionCycleId: cycle.id,
          caseId: selected.testCaseId,
          caseTitle: retained.artifact.cases[0].title,
          environmentId: cycle.environmentId,
          fixtureOrigin: fixture.origin,
          policyScope: selected.retainedNativeSource.policyScope ?? nativePolicyScope(selected.nativeTarget),
          ...(selected.retainedNativeSource.tlsTrustHash
            ? { tlsTrustHash: selected.retainedNativeSource.tlsTrustHash }
            : {}),
          engine: selected.nativeTarget,
          status: 'ERROR',
          completedAt: now,
          errorMessage: nativeJourneyAdmissionRefused,
        },
      })
      return true
    },
    { timeout: 30000 },
  )
}
