import prisma from '@/config/db-config'
import { locatorStepNames } from '@/lib/locator-step-text'

/** What to call the locators whose IDs appear in these saved steps. */
export async function readLocatorNames(steps: ReadonlyArray<{ gherkinStep: string }>, targetProjectId: string) {
  const words = new Set(steps.flatMap(step => step.gherkinStep.match(/[\w-]+/g) ?? []))
  const locators = await prisma.locator.findMany({
    where: {
      targetProjectId,
      archivedAt: null,
      OR: [{ locatorGroupId: null }, { locatorGroup: { targetProjectId, archivedAt: null } }],
      id: { in: [...words] },
    },
    select: { id: true, name: true, locatorGroup: { select: { name: true } } },
  })
  return locatorStepNames(locators.map(row => ({ ...row, groupName: row.locatorGroup?.name })))
}
