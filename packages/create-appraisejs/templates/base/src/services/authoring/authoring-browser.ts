import type { Prisma } from '@prisma/client'
import { readResourcesOutsideJourneys } from '@/services/coordinator/quality-journey-shared-resource-guard-service'
import prisma from '@/config/db-config'
import type { AuthoringLocation } from '@/lib/authoring-location'
import {
  computeStepReferenceHash,
  stepDefinitionSchema,
  stepInvocationSchema,
} from '../../../packages/cucumber-runtime/src/step-definitions/contracts.ts'

const active = (targetProjectId: string) => ({ targetProjectId, archivedAt: null })
const byName = [{ name: 'asc' }, { id: 'asc' }] as const
const scenarioPageSize = 20

export async function listAuthoringModules(projectId: string, client: Prisma.TransactionClient = prisma) {
  const scope = active(projectId)
  const modules = await client.module.findMany({
    where: scope,
    select: {
      id: true,
      name: true,
      parentId: true,
      updatedAt: true,
      testSuites: {
        where: scope,
        select: { id: true, name: true, description: true, testCases: { where: scope, select: { id: true } } },
        orderBy: [...byName],
      },
    },
    orderBy: [...byName],
  })
  const byId = new Map(modules.map(module => [module.id, module]))
  return modules.map(module => {
    const path = [module.name]
    const visited = new Set([module.id])
    for (let parentId = module.parentId; parentId && !visited.has(parentId);) {
      const parent = byId.get(parentId)
      if (!parent) break
      path.unshift(parent.name)
      visited.add(parent.id)
      parentId = parent.parentId
    }
    return {
      id: module.id,
      name: module.name,
      updatedAt: module.updatedAt,
      parentId: module.parentId && byId.has(module.parentId) ? module.parentId : null,
      label: path.join(' / '),
      scenarioCount: new Set(module.testSuites.flatMap(suite => suite.testCases.map(testCase => testCase.id))).size,
      suites: module.testSuites.map(({ testCases, ...suite }) => ({ ...suite, scenarioCount: testCases.length })),
    }
  })
}

export type AuthoringModule = Awaited<ReturnType<typeof listAuthoringModules>>[number]

function suiteMembership(projectId: string, moduleId?: string, suiteId?: string) {
  const scope = active(projectId)
  return { ...scope, id: suiteId, moduleId, module: scope } satisfies Prisma.TestSuiteWhereInput
}

// Deep links know the scenario id, but a title search can match many other
// descriptions and suites. Locate the row in the same scoped sort as the table.
async function scenarioPage(
  client: Prisma.TransactionClient,
  selection: AuthoringLocation,
  where: Prisma.TestCaseWhereInput,
  filteredIds: string[] | undefined,
  pages: number,
) {
  const requested = Math.max(1, Math.min(pages, selection.page ?? 1))
  if (!selection.preview || pages === 1) return requested
  let index = filteredIds?.indexOf(selection.preview)
  if (index === undefined) {
    const preview = await client.testCase.findFirst({
      where: { ...where, id: selection.preview },
      select: { id: true, title: true },
    })
    if (!preview) return requested
    const before = [{ title: { lt: preview.title } }, { title: preview.title, id: { lt: preview.id } }]
    index = await client.testCase.count({ where: { AND: [where, { OR: before }] } })
  }
  return index < 0 ? requested : Math.floor(index / scenarioPageSize) + 1
}

export async function listAuthoringScenarios(
  projectId: string,
  selection: AuthoringLocation,
  client: Prisma.TransactionClient = prisma,
) {
  const membership = suiteMembership(projectId, selection.module, selection.suite)
  const scope = active(projectId)
  const q = selection.q?.trim()
  const where: Prisma.TestCaseWhereInput = {
    ...scope,
    ...(selection.module || selection.suite ? { TestSuite: { some: membership } } : {}),
    ...(q
      ? {
          OR: [
            { title: { contains: q } },
            { description: { contains: q } },
            {
              TestSuite: {
                some: {
                  ...membership,
                  OR: [{ name: { contains: q } }, { module: { ...scope, name: { contains: q } } }],
                },
              },
            },
          ],
        }
      : {}),
  }
  // Compare the last recorded case outcome, independent of how many suites link the case.
  // Running and queued rows do not replace a recorded outcome.
  const lastRun = {
    where: { testRun: { targetProjectId: projectId, completedAt: { not: null } } },
    orderBy: [{ testRun: { completedAt: 'desc' } }, { id: 'desc' }],
    take: 1,
    select: {
      result: true,
      testRun: { select: { id: true, completedAt: true } },
      reportTestCases: {
        where: { report: { targetProjectId: projectId } },
        orderBy: [{ report: { createdAt: 'desc' } }, { id: 'asc' }],
        take: 1,
        select: { reportId: true },
      },
    },
  } satisfies Prisma.TestRunTestCaseFindManyArgs
  const select = {
    id: true,
    title: true,
    description: true,
    _count: { select: { steps: true } },
    TestSuite: {
      where: suiteMembership(projectId),
      orderBy: [...byName],
      select: { id: true, name: true, module: { select: { id: true, name: true } } },
    },
    TestRunTestCase: lastRun,
  } satisfies Prisma.TestCaseSelect
  // Last-outcome filtering must occur before pagination. Use the narrow outcome projection
  // only when requested; the normal search path paginates in SQLite.
  const orderBy: Prisma.TestCaseOrderByWithRelationInput[] = [{ title: 'asc' }, { id: 'asc' }]
  let filteredIds: string[] | undefined
  if (selection.outcome) {
    const candidates = await client.testCase.findMany({
      where,
      orderBy,
      select: { id: true, TestRunTestCase: { ...lastRun, select: { result: true } } },
    })
    filteredIds = candidates
      .filter(row =>
        selection.outcome === 'not-run'
          ? !row.TestRunTestCase.length
          : row.TestRunTestCase[0]?.result === selection.outcome,
      )
      .map(row => row.id)
  }
  const total = filteredIds?.length ?? (await client.testCase.count({ where }))
  const pages = Math.max(1, Math.ceil(total / scenarioPageSize))
  const page = await scenarioPage(client, selection, where, filteredIds, pages)
  const offset = (page - 1) * scenarioPageSize
  const outside = await readResourcesOutsideJourneys(client, projectId, 'TEST_CASE')
  const rows = await client.testCase.findMany({
    where: filteredIds ? { ...where, id: { in: filteredIds.slice(offset, offset + scenarioPageSize) } } : where,
    orderBy,
    select,
    skip: filteredIds ? 0 : offset,
    take: scenarioPageSize,
  })
  return {
    rows: rows.map(row => ({ ...row, outsideJourneys: outside.has(row.id) })),
    total,
    pages,
    page,
  }
}

export type AuthoringScenario = Awaited<ReturnType<typeof listAuthoringScenarios>>['rows'][number]

export async function listModuleLocators(
  projectId: string,
  moduleId: string,
  client: Prisma.TransactionClient = prisma,
) {
  const scope = active(projectId)
  const steps = await client.testCaseStep.findMany({
    where: { testCase: { ...scope, TestSuite: { some: suiteMembership(projectId, moduleId) } } },
    select: {
      invocationJson: true,
      testCase: { select: { id: true, title: true } },
      parameters: { where: { locatorId: { not: null } }, select: { locatorId: true } },
    },
  })
  const inputs = steps.map(({ invocationJson, ...step }) => {
    try {
      const invocation = stepInvocationSchema.safeParse(JSON.parse(invocationJson))
      return { ...step, invocation: invocation.success ? invocation.data : undefined }
    } catch {
      return step
    }
  })
  const definitions = await client.stepDefinition.findMany({
    where: {
      id: {
        in: [
          ...new Set(
            inputs.flatMap(step => ('invocation' in step && step.invocation ? [step.invocation.step.id] : [])),
          ),
        ],
      },
    },
    select: { definitionJson: true },
  })
  const locatorFields = new Map<string, string[]>()
  for (const row of definitions) {
    try {
      const definition = stepDefinitionSchema.parse(JSON.parse(row.definitionJson))
      locatorFields.set(
        computeStepReferenceHash(definition),
        definition.inputs.filter(input => input.type === 'locator').map(input => input.name),
      )
    } catch {
      // An unreadable definition can't identify a typed locator field.
    }
  }
  const references = new Map<string, Map<string, { id: string; title: string }>>()
  for (const step of inputs) {
    const invocation = 'invocation' in step ? step.invocation : undefined
    const related = new Set(step.parameters.flatMap(parameter => parameter.locatorId ?? []))
    if (invocation) {
      for (const field of locatorFields.get(invocation.step.definitionHash) ?? []) {
        const locatorId = invocation.inputs[field]
        if (typeof locatorId === 'string') related.add(locatorId)
      }
    }
    for (const locatorId of related) {
      const cases = references.get(locatorId) ?? new Map()
      cases.set(step.testCase.id, step.testCase)
      references.set(locatorId, cases)
    }
  }
  const rows = await client.locator.findMany({
    where: {
      ...scope,
      OR: [{ locatorGroup: { ...scope, moduleId, module: scope } }, { id: { in: [...references.keys()] } }],
    },
    orderBy: [...byName],
    select: {
      id: true,
      name: true,
      value: true,
      locatorGroupId: true,
    },
  })
  const groups = await client.locatorGroup.findMany({
    where: {
      ...scope,
      module: scope,
      OR: [{ moduleId }, { id: { in: rows.flatMap(row => row.locatorGroupId ?? []) } }],
    },
    orderBy: [...byName],
    select: { id: true, name: true, route: true, moduleId: true },
  })
  const groupIds = new Set(groups.map(group => group.id))
  return {
    groups,
    rows: rows.map(locator => ({
      ...locator,
      locatorGroupId: locator.locatorGroupId && groupIds.has(locator.locatorGroupId) ? locator.locatorGroupId : null,
      uses: [...(references.get(locator.id)?.values() ?? [])],
    })),
  }
}
