import { hasTemplateLocatorDependency } from './template-locator-dependency'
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

/** Templates and conflict records have no mutable-root projection for a locator change. */
export async function assertLocatorDependenciesSupported(
  tx: Prisma.TransactionClient,
  locatorIds: string[],
  budget: Pick<LocatorDependencyRead, 'take' | 'rows'> & {
    refuse: (
      reason:
        | 'TEMPLATE_INVOCATION_UNVERIFIABLE'
        | 'TEMPLATE_LOCATOR_DEPENDENCY_UNSUPPORTED'
        | 'LOCATOR_CONFLICT_DEPENDENCY_UNSUPPORTED',
    ) => never
  },
) {
  if (await hasTemplateLocatorDependency(tx, locatorIds, budget))
    budget.refuse('TEMPLATE_LOCATOR_DEPENDENCY_UNSUPPORTED')
  const conflicts = budget.rows(
    await tx.conflictResolution.findMany({
      where: { OR: [{ entityId: { in: locatorIds } }, { conflictingEntityId: { in: locatorIds } }] },
      select: { id: true },
      orderBy: { id: 'asc' },
      take: budget.take(),
    }),
  )
  if (conflicts.length) budget.refuse('LOCATOR_CONFLICT_DEPENDENCY_UNSUPPORTED')
}

export async function collectLocatorCaseEffects(
  tx: Prisma.TransactionClient,
  targetProjectId: string,
  locatorIds: string[],
  budget: LocatorDependencyRead & Parameters<typeof assertLocatorDependenciesSupported>[2],
  addCase: (id: string) => void,
) {
  if (!locatorIds.length) return
  const cases = await readLocatorDependentCases(tx, locatorIds, budget)
  for (const row of cases) {
    if (row.targetProjectId !== targetProjectId) budget.refuse('RELATION_ENDPOINT')
    addCase(row.id)
  }
  await assertLocatorDependenciesSupported(tx, locatorIds, budget)
}

export function createLocatorReadBudget(
  refuse: (reason: 'ROWS_UNBOUNDED' | 'ROW_ID_OR_DUPLICATE' | 'RELATION_ENDPOINT') => never,
) {
  let examined = 0
  const take = () => 65_536 - examined + 1
  const rows = <T extends { id: string }>(found: T[]) => {
    if (found.length > 65_536 - examined) refuse('ROWS_UNBOUNDED')
    examined += found.length
    const seen = new Set<string>()
    for (const row of found) {
      if (!isSharedResourceId(row.id) || seen.has(row.id)) refuse('ROW_ID_OR_DUPLICATE')
      seen.add(row.id)
    }
    return found
  }
  const exact = (ids: readonly string[], found: readonly { id: string }[]) => {
    const expected = new Set(ids)
    if (found.length !== expected.size || found.some(row => !expected.has(row.id))) refuse('RELATION_ENDPOINT')
  }
  return { take, rows, exact }
}
