import { builtInStepDefinitions } from '../../../packages/cucumber-runtime/src/step-definitions/builtins.ts'
import {
  stepDefinitionSchema,
  stepInvocationSchema,
  type StepDefinition,
  type StepInvocation,
} from '../../../packages/cucumber-runtime/src/step-definitions/contracts.ts'
import {
  displayInvocation,
  exactActionDefinition,
  protectedLocatorIds,
  type DisplayedInvocation,
} from '@/lib/action-invocation-display'
import { toStepDefinitionOption } from '@/services/step-definition/step-definition-option'
import prisma from '@/config/db-config'
import { locatorStepNames } from '@/lib/locator-step-text'

function option(definition: StepDefinition) {
  return { ...toStepDefinitionOption(definition), execution: definition.execution }
}

const builtIns = builtInStepDefinitions.map(option)
function parseJson(value: string): unknown {
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

type Parsed = { id: string; invocation: StepInvocation | undefined }

function persistedDefinition(item: { id: string; version: string; definitionJson: string }) {
  const definition = stepDefinitionSchema.safeParse(parseJson(item.definitionJson)).data
  if (
    !definition ||
    definition.identity.id !== item.id ||
    definition.identity.version !== item.version ||
    definition.identity.status === 'draft'
  )
    return null
  return option(definition)
}

async function resolveDefinitions(parsed: Parsed[]) {
  const unknownIds = new Set(
    parsed.flatMap(({ invocation }) =>
      invocation && !exactActionDefinition(invocation.step, builtIns) ? [invocation.step.id] : [],
    ),
  )
  const definitions = [...builtIns]
  if (unknownIds.size) {
    const raw = await prisma.stepDefinition.findMany({
      where: { id: { in: [...unknownIds] } },
      select: { id: true, version: true, definitionJson: true },
    })
    for (const item of raw) {
      const definition = persistedDefinition(item)
      if (definition) definitions.push(definition)
    }
  }
  return definitions
}

function referencedLocatorIds(parsed: Parsed[], definitions: typeof builtIns) {
  const ids = new Set<string>()
  for (const { invocation } of parsed) {
    if (!invocation) continue
    for (const input of exactActionDefinition(invocation.step, definitions)?.inputs ?? []) {
      const value = invocation.inputs[input.name]
      if (input.type === 'locator' && typeof value === 'string' && value.length <= 200) ids.add(value)
    }
  }
  return ids
}

async function locatorDisplay(targetProjectId: string, ids: Set<string>) {
  const locators = ids.size
    ? await prisma.locator.findMany({
        where: {
          targetProjectId,
          archivedAt: null,
          OR: [{ locatorGroupId: null }, { locatorGroup: { targetProjectId, archivedAt: null } }],
          id: { in: [...ids] },
        },
        select: { id: true, name: true, value: true, locatorGroup: { select: { name: true } } },
      })
    : []
  const names = locatorStepNames(locators.map(row => ({ ...row, groupName: row.locatorGroup?.name })))
  const protectedIds = protectedLocatorIds(locators)
  const activeIds = new Set(locators.map(locator => locator.id))
  for (const id of ids) if (!activeIds.has(id)) protectedIds.add(id)
  return { names, protectedIds }
}

/** Resolve only exact immutable references and active project-owned locators. Never compile or repair on read. */
export async function readSavedActionDisplays(
  steps: ReadonlyArray<{ id: string; invocationJson: string; protectedTarget?: boolean }>,
  targetProjectId: string,
  locatorValues: 'saved-ids' | 'proposed-names' = 'saved-ids',
): Promise<Record<string, DisplayedInvocation | null>> {
  const parsed = steps.map(step => ({
    id: step.id,
    invocation: stepInvocationSchema.safeParse(parseJson(step.invocationJson)).data,
  }))
  const definitions = await resolveDefinitions(parsed)
  const ids = locatorValues === 'proposed-names' ? new Set<string>() : referencedLocatorIds(parsed, definitions)
  const { names, protectedIds } = await locatorDisplay(targetProjectId, ids)
  return Object.fromEntries(
    parsed.map(({ id, invocation }, index) => {
      if (!invocation) return [id, null]
      const display = displayInvocation(invocation, definitions, names, protectedIds)
      maskProtectedTarget(display, steps[index]!.protectedTarget)
      const binding = exactActionDefinition(invocation.step, definitions)?.execution
      if (binding?.kind === 'operation' || binding?.kind === 'native-operation')
        display.handler = binding.handlerId + '@' + binding.handlerVersion
      if (binding?.kind === 'reviewed-extension')
        display.handler = binding.extensionId + '@' + binding.extensionVersion + ' · ' + binding.exportName
      if (binding?.kind === 'composition') display.expansion = binding.steps.map(row => row.step)
      return [id, display]
    }),
  )
}

function maskProtectedTarget(display: DisplayedInvocation, protectedTarget?: boolean) {
  if (!protectedTarget) return
  display.withheld = true
  display.parameters = display.parameters.map(p => ({ ...p, value: 'Hidden value' }))
}
