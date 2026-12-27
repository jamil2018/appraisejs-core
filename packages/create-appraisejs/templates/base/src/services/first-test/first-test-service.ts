import { StepIcon, type Prisma } from '@prisma/client'

import prisma from '@/config/db-config'
import { createAuthoredFlowNode, updateFlowInvocation } from '@/components/diagram/authored-flow-model'
import { ROOT_MODULE_UUID } from '@/constants/form-opts/module-form-opts'
import { normalizedLoopbackOrigin } from '@/services/environment/environment-origin-reservation'
import { createLocatorGroupInTransaction } from '@/services/locator-group/locator-group-service'
import { createLocatorInTransaction } from '@/services/locator/locator-service'
import { createModuleInTransaction } from '@/services/module/module-service'
import { ServiceError } from '@/services/shared/errors'
import { toStepDefinitionOption } from '@/services/step-definition/step-definition-option'
import { createTestCaseFromInputInTransaction } from '@/services/test-case/test-case-service'
import { createIndependentAuthoredCapsuleTestRun } from '@/services/test-run/test-run-service'
import { createTestSuiteInTransaction } from '@/services/test-suite/test-suite-service'
import { builtInStepDefinitions } from '../../../packages/cucumber-runtime/src/step-definitions/index.ts'
import type { FirstTestPage } from './first-test-page'

type Tx = Prisma.TransactionClient
type FirstTestTarget = { projectId: string; environmentId: string }

const collectionName = 'First tests'
const originOf = (value: string) => normalizedLoopbackOrigin(value) ?? URL.parse(value)?.origin

/** Find the project that already tests this site. A chosen project never falls back to another one. */
export async function findFirstTestTarget(origin: string, projectId?: string): Promise<FirstTestTarget | null> {
  const environments = await prisma.environment.findMany({
    where: { archivedAt: null, targetProjectId: projectId },
    select: { id: true, baseUrl: true, targetProjectId: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  })
  const match = environments.find(environment => originOf(environment.baseUrl) === originOf(origin))
  if (match) return { projectId: match.targetProjectId, environmentId: match.id }
  if (projectId)
    throw new ServiceError(
      `This project has no environment for ${origin}. Add one, or paste an address from an existing environment.`,
      'VALIDATION',
      400,
    )
  // Registering again would replace the name and environment that this project already has.
  const registered = await prisma.targetProject.findUnique({
    where: { canonicalIdentity: `url:${origin}` },
    select: { displayName: true },
  })
  if (registered)
    throw new ServiceError(
      `${registered.displayName} is already registered for this site but has no environment for it. Add one in that project.`,
      'CONFLICT',
      409,
    )
  return null
}

function step(id: string, label: string, inputs: Record<string, unknown>, order: number) {
  const icon = order === 1 ? StepIcon.NAVIGATION : StepIcon.VALIDATION
  const definition = builtInStepDefinitions.find(item => item.identity.id === id && item.identity.version === '1')
  if (!definition) throw new ServiceError(`The built-in step ${id} is unavailable.`, 'INTERNAL')
  const option = toStepDefinitionOption(definition)
  const node = createAuthoredFlowNode(option)
  const [updated] = updateFlowInvocation([{ nodeId: node.nodeId!, node }], node.nodeId!, option, inputs, label)
  return { ...(updated!.node as typeof node), gherkinStep: updated!.node.gherkinStep ?? '', icon, order }
}

async function headingLocator(tx: Tx, projectId: string, moduleId: string, path: string, selector: string) {
  const scope = { targetProjectId: projectId, archivedAt: null }
  const group =
    (await tx.locatorGroup.findFirst({ where: { ...scope, route: path, module: scope }, select: { id: true } })) ??
    (await createLocatorGroupInTransaction(tx, { name: `Page ${path}`, moduleId, route: path }, projectId))
  const saved = await tx.locator.findMany({
    where: { ...scope, locatorGroupId: group.id },
    select: { id: true, name: true, value: true },
  })
  const same = saved.find(locator => locator.value === selector)
  if (same) return same
  const names = new Set(saved.map(locator => locator.name))
  let name = 'Page heading'
  for (let next = 2; names.has(name); next += 1) name = `Page heading ${next}`
  return createLocatorInTransaction(tx, { name, value: selector, locatorGroupId: group.id }, projectId)
}

async function firstTestsSuite(tx: Tx, projectId: string) {
  const scope = { targetProjectId: projectId, archivedAt: null }
  const suite = await tx.testSuite.findFirst({
    where: { ...scope, name: collectionName, module: { ...scope, name: collectionName } },
    select: { id: true, moduleId: true },
  })
  if (suite) return suite
  const created = await createModuleInTransaction(tx, { name: collectionName, parentId: ROOT_MODULE_UUID }, projectId)
  return createTestSuiteInTransaction(tx, { name: collectionName, moduleId: created.id }, projectId)
}

/** Save the check as an ordinary editable test. Asking for the same check again returns the saved test. */
export async function saveFirstTest({ path, check }: FirstTestPage, projectId: string) {
  const words = check.text.replace(/\s+/g, ' ')
  const title = check.kind === 'heading' ? `${path} shows “${words}”` : `${path} is titled “${words}”`
  return prisma.$transaction(async tx => {
    const suite = await firstTestsSuite(tx, projectId)
    const saved = await tx.testCase.findFirst({
      where: { targetProjectId: projectId, archivedAt: null, title, TestSuite: { some: { id: suite.id } } },
      select: { id: true },
    })
    if (saved) return { testCaseId: saved.id, testSuiteId: suite.id, title }
    const open = step('browser.navigation.goto', `the user opens ${path}`, { url: path }, 1)
    const verify =
      check.kind === 'title'
        ? step(
            'browser.browser.assertion.assert.page.title',
            `the page title is “${words}”`,
            { expected: check.text },
            2,
          )
        : step(
            'browser.assertions.text',
            `the page heading contains “${words}”`,
            {
              target: (await headingLocator(tx, projectId, suite.moduleId, path, check.selector)).id,
              text: check.text,
            },
            2,
          )
    const testCase = await createTestCaseFromInputInTransaction(
      tx,
      {
        title,
        description: 'Created from a web address, without AI. Edit it to check more.',
        testSuiteIds: [suite.id],
        steps: [open, verify],
        flowBlocks: [],
      },
      projectId,
    )
    return { testCaseId: testCase.id, testSuiteId: suite.id, title }
  })
}

export async function createFirstTestRun(
  target: FirstTestTarget,
  test: { testCaseId: string; testSuiteId: string; title: string },
) {
  const earlier = await prisma.testRun.count({
    where: { targetProjectId: target.projectId, name: { startsWith: test.title } },
  })
  return createIndependentAuthoredCapsuleTestRun({
    targetProjectId: target.projectId,
    environmentId: target.environmentId,
    name: earlier ? `${test.title} (${earlier + 1})` : test.title,
    selections: [{ testCaseId: test.testCaseId, testSuiteId: test.testSuiteId }],
  })
}
