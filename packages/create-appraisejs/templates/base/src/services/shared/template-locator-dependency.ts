import type { Prisma } from '@prisma/client'
import { createHash } from 'node:crypto'
import {
  computeStepReferenceHash,
  stepDefinitionSchema,
  stepInvocationSchema,
} from '../../../packages/cucumber-runtime/src/step-definitions/contracts'

type Reader = Pick<
  Prisma.TransactionClient,
  'templateTestCaseStepParameter' | 'templateTestCaseStep' | 'stepDefinition'
>
type Budget = {
  take: () => number
  rows: <T extends { id: string }>(found: T[]) => T[]
  refuse: (reason: 'TEMPLATE_INVOCATION_UNVERIFIABLE') => never
}
export function templateLocatorRefusalMessage(reason: string) {
  if (reason === 'TEMPLATE_LOCATOR_DEPENDENCY_UNSUPPORTED')
    return 'A test case template uses this locator. Replace the reference in the template and save it before trying again.'
  if (reason === 'TEMPLATE_INVOCATION_UNVERIFIABLE')
    return 'Appraise could not verify a template step. Review its step definition before trying again.'
  return undefined
}

const jsonNeedle = (value: string) => JSON.stringify(value).slice(1, -1)

async function exactDefinition(tx: Reader, invocation: ReturnType<typeof stepInvocationSchema.parse>, budget: Budget) {
  const reference = invocation.step
  const found = budget.rows(
    await tx.stepDefinition.findMany({
      where: { id: reference.id, version: reference.version, status: { in: ['ready', 'deprecated'] } },
      select: { id: true, version: true, definitionJson: true },
      take: budget.take(),
    }),
  )
  if (found.length !== 1) budget.refuse('TEMPLATE_INVOCATION_UNVERIFIABLE')
  let definition: ReturnType<typeof stepDefinitionSchema.parse>
  try {
    definition = stepDefinitionSchema.parse(JSON.parse(found[0].definitionJson))
  } catch {
    budget.refuse('TEMPLATE_INVOCATION_UNVERIFIABLE')
  }
  if (
    found[0].id !== definition.identity.id ||
    found[0].version !== definition.identity.version ||
    reference.definitionHash !== computeStepReferenceHash(definition)
  )
    budget.refuse('TEMPLATE_INVOCATION_UNVERIFIABLE')
  return definition
}

/** Check explicit FK/scalar defaults and exact locator invocation inputs before destructive writes. */
export async function hasTemplateLocatorDependency(tx: Reader, locatorIds: readonly string[], budget: Budget) {
  if (!locatorIds.length) return false
  const ids = new Set(locatorIds)
  return (
    (await referencesParameter(tx, locatorIds, ids, budget)) ||
    (await referencesInvocation(tx, locatorIds, ids, budget)) ||
    referencesDefinitionDefault(tx, locatorIds, ids, budget)
  )
}

function parseInvocation(raw: string, budget: Budget) {
  try {
    return stepInvocationSchema.parse(JSON.parse(raw))
  } catch {
    return budget.refuse('TEMPLATE_INVOCATION_UNVERIFIABLE')
  }
}

async function referencesParameter(tx: Reader, locatorIds: readonly string[], ids: Set<string>, budget: Budget) {
  const parameters = budget.rows(
    await tx.templateTestCaseStepParameter.findMany({
      where: {
        OR: [
          { defaultLocatorId: { in: [...locatorIds] } },
          { locatorId: { in: [...locatorIds] } },
          { defaultValue: { in: [...locatorIds] } },
        ],
      },
      select: {
        id: true,
        name: true,
        type: true,
        defaultValue: true,
        defaultLocatorId: true,
        locatorId: true,
        templateTestCaseStep: { select: { invocationJson: true } },
      },
      orderBy: { id: 'asc' },
      take: budget.take(),
    }),
  )
  for (const parameter of parameters) {
    if (
      (parameter.defaultLocatorId && ids.has(parameter.defaultLocatorId)) ||
      (parameter.locatorId && ids.has(parameter.locatorId))
    )
      return true
    if (!ids.has(parameter.defaultValue)) continue
    if (parameter.type === 'LOCATOR') return true
    const invocation = parseInvocation(parameter.templateTestCaseStep.invocationJson, budget)
    const definition = await exactDefinition(tx, invocation, budget)
    if (definition.inputs.some(field => field.name === parameter.name && field.type === 'locator')) return true
  }

  return false
}

async function referencesInvocation(tx: Reader, locatorIds: readonly string[], ids: Set<string>, budget: Budget) {
  // SQL only narrows candidates. Parse the invocation and exact definition so
  // presentation text and non-locator inputs cannot become dependencies.
  for (let offset = 0; offset < locatorIds.length; offset += 64) {
    const chunk = locatorIds.slice(offset, offset + 64)
    const candidates = budget.rows(
      await tx.templateTestCaseStep.findMany({
        where: { OR: chunk.map(id => ({ invocationJson: { contains: jsonNeedle(id) } })) },
        select: { id: true, invocationJson: true },
        orderBy: { id: 'asc' },
        take: budget.take(),
      }),
    )
    for (const candidate of candidates) {
      const invocation = parseInvocation(candidate.invocationJson, budget)
      const matching = Object.entries(invocation.inputs).filter(
        ([, value]) => typeof value === 'string' && ids.has(value),
      )
      if (!matching.length) continue
      const definition = await exactDefinition(tx, invocation, budget)
      if (
        definition.inputs.some(
          field =>
            field.type === 'locator' &&
            matching.some(([name, value]) => name === field.name && value === invocation.inputs[name]),
        )
      )
        return true
    }
  }
  return false
}

async function referencesDefinitionDefault(
  tx: Reader,
  locatorIds: readonly string[],
  ids: Set<string>,
  budget: Budget,
) {
  // A ready definition may supply a locator default even when the saved
  // invocation omits that input and therefore contains no locator ID itself.
  for (let offset = 0; offset < locatorIds.length; offset += 64) {
    const chunk = locatorIds.slice(offset, offset + 64)
    const found = await tx.stepDefinition.findMany({
      where: {
        status: { in: ['ready', 'deprecated'] },
        OR: chunk.map(id => ({ definitionJson: { contains: jsonNeedle(id) } })),
      },
      select: { id: true, version: true, definitionJson: true },
      orderBy: [{ id: 'asc' }, { version: 'asc' }],
      take: budget.take(),
    })
    const definitions = budget.rows(
      found.map(row => ({
        ...row,
        sourceId: row.id,
        id: createHash('sha256')
          .update(JSON.stringify([row.id, row.version]))
          .digest('hex'),
      })),
    )
    for (const row of definitions) {
      const definition = readStoredDefinition(row, budget)
      const defaults = definition.inputs.filter(
        field => field.type === 'locator' && typeof field.defaultValue === 'string' && ids.has(field.defaultValue),
      )
      if (!defaults.length) continue
      if (await usesOmittedDefault(tx, definition, defaults, budget)) return true
    }
  }
  return false
}

async function usesOmittedDefault(
  tx: Reader,
  definition: ReturnType<typeof stepDefinitionSchema.parse>,
  defaults: { name: string }[],
  budget: Budget,
) {
  const referenceHash = computeStepReferenceHash(definition)
  const candidates = budget.rows(
    await tx.templateTestCaseStep.findMany({
      where: { invocationJson: { contains: jsonNeedle(definition.identity.id) } },
      select: { id: true, invocationJson: true },
      orderBy: { id: 'asc' },
      take: budget.take(),
    }),
  )
  for (const candidate of candidates) {
    const invocation = parseInvocation(candidate.invocationJson, budget)
    if (
      invocation.step.id !== definition.identity.id ||
      invocation.step.version !== definition.identity.version ||
      invocation.step.definitionHash !== referenceHash
    )
      continue
    if (defaults.some(field => !Object.hasOwn(invocation.inputs, field.name))) return true
  }
  return false
}

function readStoredDefinition(row: { sourceId: string; version: string; definitionJson: string }, budget: Budget) {
  let definition: ReturnType<typeof stepDefinitionSchema.parse>
  try {
    definition = stepDefinitionSchema.parse(JSON.parse(row.definitionJson))
  } catch {
    budget.refuse('TEMPLATE_INVOCATION_UNVERIFIABLE')
  }
  if (row.sourceId !== definition.identity.id || row.version !== definition.identity.version)
    budget.refuse('TEMPLATE_INVOCATION_UNVERIFIABLE')
  return definition
}
