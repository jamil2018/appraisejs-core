import type { PrismaClient } from '@prisma/client'
import prisma from '@/config/db-config'
import { canonicalContractJson } from '@/lib/catalog-contracts'
import type { AutomationTargetBinding } from '@/lib/quality-journey/automation-contracts'
import { currentReviewedGroup, verifiedTargetPacket } from '@/services/coordinator/journey-suite-custody'
import { preparedIntentRelations, verifiedMappings } from '@/services/coordinator/prepared-approved-intent'
import { verifiedApprovalChain } from '@/services/coordinator/prepared-scenario-approval'
import { ServiceError } from '@/services/shared/errors'
import { TestRunArtifactAccessService } from '@/services/test-run/test-run-artifact-access-service'

type SavedCase = Pick<AutomationTargetBinding['testCase'], 'id' | 'steps' | 'title'> & {
  description: string | null
  testSuiteIds: string[]
}

function matchesSavedCase(test: SavedCase, packet: AutomationTargetBinding) {
  if (!test.testSuiteIds.includes(packet.suite.id)) return false
  const steps = test.steps
    .toSorted((a, b) => a.order - b.order)
    .map(({ order, label, gherkinStep, icon, invocationJson }) => ({
      order,
      label,
      gherkinStep,
      icon,
      invocationJson,
    }))
  return (
    canonicalContractJson({ id: test.id, title: test.title, description: test.description, steps }) ===
    canonicalContractJson(packet.testCase)
  )
}

async function approvedPreparation(
  tx: Parameters<typeof verifiedApprovalChain>[0],
  targetProjectId: string,
  row: Parameters<typeof verifiedMappings>[0],
  test: SavedCase,
) {
  const binding = row.targetBindingAssociations[0]?.targetBinding
  const packet = binding && verifiedTargetPacket(binding)
  if (!packet || !matchesSavedCase(test, packet)) return false
  if (!(await verifiedApprovalChain(tx, { targetProjectId, journeyId: row.journeyId }, row.decisionId))) return false
  return !packet.suite.membership || (await currentReviewedGroup(tx, packet))
}

/** Link only the verified preparation that still describes these exact ordered steps. */
async function matchingPreparation(
  targetProjectId: string,
  test: SavedCase,
  capsuleId: string | undefined,
  client: PrismaClient,
) {
  return client.$transaction(async tx => {
    const row = await tx.qualityJourneyAutomationMaterialization.findFirst({
      where: {
        targetProjectId,
        testCaseId: test.id,
        status: 'MATERIALIZED',
        journey: { targetProjectId },
        ...(capsuleId !== undefined && { preparedCapsule: { id: capsuleId } }),
      },
      include: preparedIntentRelations,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    })
    if (!row) return null
    const mappings = verifiedMappings(row)
    if (!mappings || !row.preparedCapsule || !(await approvedPreparation(tx, targetProjectId, row, test))) return null
    const run = await tx.qualityJourneyExecutionTestRun.findFirst({
      where: {
        preparedCapsuleId: row.preparedCapsule.id,
        executionCycle: { targetProjectId, journeyId: row.journeyId },
        testRun: {
          targetProjectId,
          testCases: { some: { testCaseId: test.id } },
          runtimeCapsule: { targetProjectId, manifestJson: { contains: '"native-script"' } },
        },
      },
      select: { testRunId: true, runId: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    })
    return {
      revisionId: row.scenarioRevisionId,
      contentHash: row.scenarioContentHash,
      run,
      approvedSteps: mappings.map(mapping => mapping.sourceScenarioStepId),
    }
  })
}

/** Reuse the sealed run reader. Never invoke the export compiler when inspecting a saved scenario. */
export async function readSavedScenarioLineage(
  targetProjectId: string,
  test: SavedCase,
  capsuleId?: string,
  client: PrismaClient = prisma,
) {
  const preparation = await matchingPreparation(targetProjectId, test, capsuleId, client)
  if (!preparation) return null
  const { run, revisionId, contentHash, approvedSteps } = preparation
  const lineage = { revisionId, approvedSteps }
  if (!run) return { ...lineage, source: null }
  try {
    const artifact = await new TestRunArtifactAccessService(client).readNativeSource({
      expectedTargetProjectId: targetProjectId,
      expectedTestRunId: run.testRunId,
      runId: run.runId,
    })
    if (
      artifact &&
      artifact.scenarioRevisionId === revisionId &&
      artifact.scenarioContentHash === contentHash &&
      artifact.steps.length === approvedSteps.length &&
      artifact.steps.every((step, index) => step.approvedStepId === approvedSteps[index])
    ) {
      return { ...lineage, source: { testRunId: run.testRunId, hash: artifact.sourceHash, target: artifact.target } }
    }
  } catch (error) {
    if (!(error instanceof ServiceError)) throw error
  }
  return { ...lineage, source: null }
}
