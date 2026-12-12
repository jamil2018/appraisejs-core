import type { Prisma } from '@prisma/client'
import { isSharedResourceId } from '@/lib/quality-journey/shared-resource-contract'

type LocatorDependencyRead = {
  take: () => number
  rows: <T extends { id: string }>(found: T[]) => T[]
  exact: (ids: readonly string[], found: readonly { id: string }[]) => void
  refuse: (reason: 'RELATION_ENDPOINT') => never
}

/** Read incoming links without a project filter so owners can reject foreign cases. */
export async function readLocatorDependentCases(
  tx: Prisma.TransactionClient,
  locatorIds: string[],
  { take, rows, exact, refuse }: LocatorDependencyRead,
) {
  const parameters = rows(
    await tx.testCaseStepParameter.findMany({
      where: { locatorId: { in: locatorIds } },
      select: { id: true, locatorId: true, testCaseStepId: true },
      orderBy: { id: 'asc' },
      take: take(),
    }),
  )
  const locatorSet = new Set(locatorIds)
  if (
    parameters.some(
      row => row.locatorId === null || !locatorSet.has(row.locatorId) || !isSharedResourceId(row.testCaseStepId),
    )
  )
    refuse('RELATION_ENDPOINT')
  const stepIds = [...new Set(parameters.map(row => row.testCaseStepId))].sort()
  if (!stepIds.length) return []

  const steps = rows(
    await tx.testCaseStep.findMany({
      where: { id: { in: stepIds } },
      select: { id: true, testCaseId: true },
      orderBy: { id: 'asc' },
      take: take(),
    }),
  )
  exact(stepIds, steps)
  if (steps.some(row => !isSharedResourceId(row.testCaseId))) refuse('RELATION_ENDPOINT')
  const caseIds = [...new Set(steps.map(row => row.testCaseId))].sort()
  const cases = rows(
    await tx.testCase.findMany({
      where: { id: { in: caseIds } },
      select: { id: true, targetProjectId: true },
      orderBy: { id: 'asc' },
      take: take(),
    }),
  )
  exact(caseIds, cases)
  return cases
}
