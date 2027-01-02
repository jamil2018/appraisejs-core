import { isNativeJourneyPermissionScope, ownedNativeJourneyPolicyScope } from '@/lib/engine-native/managed-policy-scope'
import { ownedNativeTargetScope } from './managed-https-admission'
import { nativePolicyScope } from '@/lib/engine-native/result'
import type { PrismaClient } from '@prisma/client'
import { canonicalContractJson } from '@/lib/catalog-contracts/canonical-json'
import { loadJourneyCapsuleSourceInTransaction, verifyJourneyResourceBytes } from '@/lib/runtime-capsule/journey-source'
import { resolveAuthoredDefinitions } from '@/lib/runtime-capsule/step-definition-closure'
import { restoreJourneyExecutionEnvironment } from '@/lib/quality-journey/execution-environment'
import { EngineNativeArtifactRepository } from '@/lib/engine-native/repository'
import { hasManagedNativePolicy } from '@/lib/engine-native/artifact'
import { executeAdmittedNativeFixtureReceipt } from './run-qualification'
import {
  assertOwnedPassiveNativeJourneyPolicy,
  assertOwnedSingleClickNativePermissionPolicy,
} from './native-journey-policy'
import { recordNativeJourneyPrelaunchRefusal } from './native-journey-admission-refusal'

/** Start only a durably claimed, consent-bound native Journey fixture run. The legacy
 * Journey source capture remains the authority for the immutable approved scenario,
 * target binding and retained shared-use proof; it does not generate executable code. */
export async function startReservedNativeJourneyFixture(input: {
  client: PrismaClient
  testRunId: string
  executionCycleId: string
  managedRoot: string
  onTerminal: () => Promise<void>
}) {
  if (
    process.env.APPRAISE_ENGINE_NATIVE_REVIEW !== '1' ||
    process.env.APPRAISE_ENGINE_NATIVE_JOURNEY_RUN_QUALIFICATION !== '1'
  )
    throw Error('Native Journey execution qualification is disabled.')
  const admitted = await input.client
    .$transaction(
      async tx => {
        const owner = await tx.qualityJourneyExecutionTestRun.findUniqueOrThrow({
          where: { testRunId: input.testRunId },
          include: { executionCycle: true, testRun: { include: { environment: true, testCases: true } } },
        })
        const cycle = owner.executionCycle,
          run = owner.testRun
        if (
          owner.status !== 'LAUNCHING' ||
          cycle.id !== input.executionCycleId ||
          run.intent !== 'QUALITY_JOURNEY' ||
          run.status !== 'QUEUED' ||
          run.result !== 'PENDING'
        )
          throw Error('Native Journey run has no exact active launch claim.')
        const source = await loadJourneyCapsuleSourceInTransaction(tx, run.id)
        const identity = source.identity
        if (
          identity.members ||
          !identity.retainedNativeSource ||
          !identity.nativeTarget ||
          identity.executionCycleId !== cycle.id ||
          identity.preparedCapsuleId !== owner.preparedCapsuleId
        )
          throw Error('Native Journey source is not the frozen retained single-scenario scope.')
        const frozen = identity.retainedNativeSource
        const permissionMode = isNativeJourneyPermissionScope(frozen.policyScope)
        if (permissionMode && process.env.APPRAISE_ENGINE_NATIVE_JOURNEY_PERMISSION_QUALIFICATION !== '1')
          throw Error('Native per-request permission qualification is disabled.')
        const env = restoreJourneyExecutionEnvironment(run)
        const origin = new URL(env.baseUrl)
        const ownedTarget = await ownedNativeTargetScope(env.baseUrl).catch(() => null)
        if (
          !ownedTarget ||
          env.credentialState !== 'NONE' ||
          env.username ||
          env.passwordEnvironmentVariable ||
          env.discoveryAuthTransitPolicyJson
        )
          throw Error('Native Journey qualification requires its exact anonymous approved target.')
        const binding = await tx.engineNativeJourneyBinding.findUniqueOrThrow({ where: { id: frozen.bindingId } })
        if (
          binding.targetProjectId !== cycle.targetProjectId ||
          binding.journeyId !== cycle.journeyId ||
          binding.preparedCapsuleId !== identity.preparedCapsuleId ||
          binding.preparedCapsuleHash !== identity.capsuleHash ||
          binding.environmentId !== cycle.environmentId ||
          binding.environmentHash !== frozen.environmentHash ||
          binding.approvalHash !== frozen.approvalHash ||
          binding.artifactHash !== frozen.artifactHash ||
          binding.engine !== identity.nativeTarget
        )
          throw Error('Native Journey prepared source differs from the consumed grant.')
        const engine = identity.nativeTarget
        const policyScope = ownedNativeJourneyPolicyScope(
          engine,
          permissionMode,
          ownedTarget.https,
          ownedTarget.direct,
          ownedTarget.https && ownedTarget.session,
        )
        const tlsTrustHash = ownedTarget.https ? ownedTarget.trustHash : undefined
        if (frozen.policyScope !== policyScope || frozen.tlsTrustHash !== tlsTrustHash)
          throw Error('The reviewed native HTTPS trust or policy changed before reservation.')

        const retained = await new EngineNativeArtifactRepository(tx).read({
          projectId: cycle.targetProjectId,
          engine,
          artifactHash: binding.artifactHash,
        })
        if (!hasManagedNativePolicy(retained.artifact) || retained.artifact.extensions?.length)
          throw Error('Native Journey artifact lacks selected-engine managed policy.')
        const selected = source.selection[0]?.testCase
        if (
          !selected ||
          source.selection.length !== 1 ||
          retained.artifact.cases.length !== 1 ||
          retained.artifact.cases[0].caseId !== selected.id ||
          retained.artifact.cases[0].scenarioRevisionId !== identity.scenarioRevisionId ||
          retained.artifact.stepMappings.length !== selected.steps.length ||
          retained.artifact.stepMappings.some(
            (s, i) =>
              s.stepId !== selected.steps[i].id ||
              canonicalContractJson(s.action) !== canonicalContractJson(selected.steps[i].invocation.step),
          )
        )
          throw Error('Retained native Journey Action identities differ from approved source.')
        if (source.verifiedRun) {
          if (Array.isArray(source.verifiedRun))
            throw Error('Native Journey fixture qualification requires a single verified read-only check.')
          const verifyPolicy = permissionMode
            ? assertOwnedSingleClickNativePermissionPolicy
            : assertOwnedPassiveNativeJourneyPolicy
          verifyPolicy(
            source.verifiedRun,
            origin.origin,
            selected.id,
            selected.steps.map(s => s.invocation.step.id),
          )
        } else throw Error('Native Journey fixture qualification requires a verified passive design.')
        const { sealedDefinitions } = await resolveAuthoredDefinitions({
          invocations: selected.steps.map(s => s.invocation),
          prisma: tx,
        })
        const locators = await tx.locator.findMany({
          where: {
            targetProjectId: cycle.targetProjectId,
            archivedAt: null,
            id: { in: source.resourceHashes.filter(r => r.id.startsWith('locator:')).map(r => r.id.slice(8)) },
          },
          select: { id: true, value: true, updatedAt: true, targetProjectId: true },
        })
        if (locators.length !== source.resourceHashes.filter(r => r.id.startsWith('locator:')).length)
          throw Error('Frozen native Journey locator inventory changed.')
        verifyJourneyResourceBytes(source, sealedDefinitions, locators)
        const current = await tx.testRun.updateMany({
          where: { id: run.id, status: 'QUEUED', result: 'PENDING' },
          data: { status: 'RUNNING' },
        })
        if (current.count !== 1) throw Error('Native Journey execution already started.')
        await tx.testRunTestCase.updateMany({
          where: { testRunId: run.id, status: 'PENDING' },
          data: { status: 'RUNNING' },
        })
        const receipt = await tx.engineNativeQualificationReceipt.create({
          data: {
            requestId: 'journey-native:' + run.id,
            targetProjectId: cycle.targetProjectId,
            artifactHash: retained.artifactHash,
            testRunId: run.id,
            journeyExecutionCycleId: cycle.id,
            caseId: selected.id,
            caseTitle: selected.title,
            environmentId: env.id,
            fixtureOrigin: origin.origin,
            policyScope: policyScope ?? nativePolicyScope(engine),
            ...(tlsTrustHash ? { tlsTrustHash } : {}),
            engine,
            status: 'RUNNING',
          },
        })
        return { receipt, engine, baseUrl: env.baseUrl, permissionMode }
      },
      { timeout: 30000 },
    )
    .catch(async error => {
      // No native launcher has been invoked. Mark the refusal only if fresh
      // exact claim and source checks prove no runtime was ever reserved.
      const recorded = await recordNativeJourneyPrelaunchRefusal(
        input.client,
        input.testRunId,
        input.executionCycleId,
      ).catch(() => false)
      if (!recorded) throw error
      return null
    })
  if (!admitted) return
  // Commit reservation before external browser/runtime I/O; asynchronous terminal reconciliation
  // uses the actual immutable native result and verified browser/process closure.
  void executeAdmittedNativeFixtureReceipt({
    client: input.client,
    ...admitted,
    managedRoot: input.managedRoot,
    enforceManagedPolicy: true,
    enforceNativePermission: admitted.permissionMode,
  })
    .catch(() => {
      /* Native receipt records blocked/cancelled result or retained unconfirmed ownership. */
    })
    .finally(async () => {
      try {
        await input.onTerminal()
      } catch {
        console.error('Native Journey terminal evidence reconciliation remains pending.')
      }
    })
}
