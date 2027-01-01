import type { Prisma } from '@prisma/client'
import { canonicalContractJson as json } from '@/lib/catalog-contracts'
import {
  automationTargetBindingSchema,
  exactGroupedSuiteMembership,
  targetHashes,
  type AutomationTargetBinding,
} from '@/lib/quality-journey/automation-contracts'

type Target = Prisma.QualityJourneyAutomationTargetBindingGetPayload<object>

export function verifiedTargetPacket(
  row: Pick<
    Target,
    | 'bindingJson'
    | 'testCaseId'
    | 'suiteId'
    | 'targetProjectId'
    | 'semanticHash'
    | 'suiteHash'
    | 'stepHash'
    | 'testCaseHash'
  >,
) {
  try {
    const packet = automationTargetBindingSchema.parse(JSON.parse(row.bindingJson))
    const hashes = targetHashes(packet)
    if (
      packet.targetProjectId === row.targetProjectId &&
      packet.testCase.id === row.testCaseId &&
      packet.suite.id === row.suiteId &&
      json(packet) === row.bindingJson &&
      hashes.semanticHash === row.semanticHash &&
      hashes.suiteHash === row.suiteHash &&
      hashes.testCaseHash === row.testCaseHash &&
      hashes.stepHash === row.stepHash
    )
      return packet
  } catch {
    /* An unreadable binding cannot establish ownership. */
  }
  return null
}

/** Only for current authority. Historical readers use the original frozen packets even after retirement. */
export async function currentReviewedGroup(
  tx: Prisma.TransactionClient,
  packet: AutomationTargetBinding,
  selection: 'current' | 'frozen-rerun' = 'current',
) {
  const { targetProjectId, moduleId, suite } = packet

  // A terminal predecessor owns its frozen singleton labels. Renaming the live test
  // cannot rewrite that snapshot. Always verify ownership, membership and exact steps.
  const frozenLabels = selection === 'frozen-rerun' && !suite.membership
  const take = (suite.membership?.caseIds.length ?? 1) + 1
  const [live, bindings] = await Promise.all([
    tx.testSuite.findFirst({
      where: {
        id: suite.id,
        targetProjectId,
        moduleId,
        archivedAt: null,
        module: { targetProjectId, archivedAt: null },
      },
      select: {
        name: true,
        description: true,
        testCases: {
          take,
          select: {
            id: true,
            targetProjectId: true,
            archivedAt: true,
            title: true,
            description: true,
            TestSuite: { take: 2, select: { id: true } },
            steps: {
              orderBy: { order: 'asc' },
              take: 129,
              select: { order: true, gherkinStep: true, label: true, icon: true, invocationJson: true },
            },
          },
        },
      },
    }),
    tx.qualityJourneyAutomationTargetBinding.findMany({ where: { targetProjectId, suiteId: suite.id }, take }),
  ])
  if (
    !live ||
    (!frozenLabels && live.name !== suite.name) ||
    live.description !== suite.description ||
    !exactGroupedSuiteMembership(
      packet,
      live.testCases.map(row => row.id),
    ) ||
    !exactGroupedSuiteMembership(
      packet,
      bindings.map(row => row.testCaseId),
    )
  )
    return false
  const byId = new Map(bindings.map(row => [row.testCaseId, verifiedTargetPacket(row)]))
  return live.testCases.every(({ id, title, description, steps, TestSuite, archivedAt, targetProjectId: owner }) => {
    const retained = byId.get(id)
    return (
      retained &&
      retained.moduleId === moduleId &&
      json(retained.suite) === json(suite) &&
      owner === targetProjectId &&
      !archivedAt &&
      TestSuite.length === 1 &&
      TestSuite[0]!.id === suite.id &&
      json(retained.testCase) ===
        json({ id, title: frozenLabels ? retained.testCase.title : title, description, steps })
    )
  })
}
