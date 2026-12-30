import type { Prisma } from '@prisma/client'

import { ServiceError } from '@/services/shared/errors'

const maxNamed = 3

function quotedList(names: string[]) {
  const unique = [...new Set(names)].sort((left, right) => left.localeCompare(right))
  const shown = unique.slice(0, maxNamed).map(name => `“${name}”`)
  const more = unique.length - shown.length
  return more > 0 ? `${shown.join(', ')} and ${more} more` : shown.join(', ')
}

const stringsIn = (json: string) => [...json.matchAll(/"([\w-]+)"/g)].map(match => match[1])

/** A test whose locator is gone can't run, and its whole suite is refused with it. Say who needs it instead. */
export async function refuseWhileLocatorsAreInUse(
  tx: Prisma.TransactionClient,
  targetProjectId: string,
  locatorIds: readonly string[],
  subject: 'locator' | 'locator group' | 'module',
) {
  if (!locatorIds.length) return
  const deleting = new Set(locatorIds)
  // Steps name their locators in the saved invocation. The parameter's own locatorId is often empty.
  const usedBy = (json: string) => stringsIn(json).filter(id => deleting.has(id))
  const live = { targetProjectId, archivedAt: null }
  const tests = (
    await tx.testCaseStep.findMany({
      where: { testCase: live },
      select: { invocationJson: true, testCase: { select: { title: true } } },
    })
  ).flatMap(step => usedBy(step.invocationJson).map(id => ({ id, name: step.testCase.title })))
  const templates = (
    await tx.templateTestCaseStep.findMany({
      where: { templateTestCase: live },
      select: { invocationJson: true, templateTestCase: { select: { name: true } } },
    })
  ).flatMap(step => usedBy(step.invocationJson).map(id => ({ id, name: step.templateTestCase.name })))
  if (!tests.length && !templates.length) return
  const usedIds = [...new Set([...tests, ...templates].map(use => use.id))]
  const used = await tx.locator.findMany({ where: { id: { in: usedIds } }, select: { name: true } })
  const users = [
    tests.length && `test scenarios: ${quotedList(tests.map(use => use.name))}`,
    templates.length && `scenario templates: ${quotedList(templates.map(use => use.name))}`,
  ].filter(Boolean)
  throw new ServiceError(
    `This ${subject} is still in use. ${quotedList(used.map(row => row.name))} ${used.length === 1 ? 'is' : 'are'} used by these ${users.join(' and these ')}. Choose another locator in those steps, or delete what uses it, then try again.`,
    'CONFLICT',
    409,
  )
}
