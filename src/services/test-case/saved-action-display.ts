import { builtInStepDefinitions } from '../../../packages/cucumber-runtime/src/step-definitions/index.ts'
import { stepInvocationSchema } from '../../../packages/cucumber-runtime/src/step-definitions/contracts.ts'
import { displayInvocation } from '@/lib/action-invocation-display'
import { toStepDefinitionOption } from '@/services/step-definition/step-definition-option'
import prisma from '@/config/db-config'
import { locatorStepNames } from '@/lib/locator-step-text'
import { stepDefinitionSchema } from '../../../packages/cucumber-runtime/src/step-definitions/contracts.ts'

/** Resolve exact references and only active project-owned locator names. Old/corrupt bindings are explicit, never guessed. */
export async function readSavedActionDisplays(steps: ReadonlyArray<{ id: string; invocationJson: string }>, targetProjectId: string) {
  const parsed = steps.map(step => {
    try { return { id: step.id, invocation: stepInvocationSchema.safeParse(JSON.parse(step.invocationJson)).data } }
    catch { return { id: step.id, invocation: undefined } }
  })
  const references = parsed.flatMap(row => row.invocation ? [row.invocation.step] : [])
  const raw = await prisma.stepDefinition.findMany({ where: { id: { in: [...new Set(references.map(ref => ref.id))] } }, select: { definitionJson: true } })
  const definitions = [...builtInStepDefinitions.map(toStepDefinitionOption)]
  for (const item of raw) {
    // Actions are immutable global catalogue definitions. Only exact references resolve.
    try {
      const parsedDefinition = stepDefinitionSchema.safeParse(JSON.parse(item.definitionJson)).data
      if (parsedDefinition) definitions.push(toStepDefinitionOption(parsedDefinition))
    } catch {}
  }
  const ids = [...new Set(parsed.flatMap(row => row.invocation ? Object.values(row.invocation.inputs).filter(
    (value): value is string => typeof value === 'string' && value.length <= 200) : []))]
  const locators = await prisma.locator.findMany({ where: { targetProjectId, archivedAt: null, id: { in: ids } },
    select: { id: true, name: true, locatorGroup: { select: { name: true } } } })
  const names = locatorStepNames(locators.map(row => ({ ...row, groupName: row.locatorGroup?.name })))
  return Object.fromEntries(parsed.map(row => [row.id, row.invocation ? displayInvocation(row.invocation, definitions, names) : null]))
}
