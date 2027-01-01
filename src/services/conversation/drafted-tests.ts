import type { Prisma } from '@prisma/client'
import { z } from 'zod'

import prisma from '@/config/db-config'
import { ROOT_MODULE_UUID } from '@/constants/form-opts/module-form-opts'
import type { ConversationRecord } from '@/lib/conversation/workspace-records'
import { nameLocatorsInText } from '@/lib/locator-step-text'
import { builtInStep } from '@/services/authoring/built-in-step'
import {
  isOutsideJourneys,
  readResourcesOutsideJourneys,
} from '@/services/coordinator/quality-journey-shared-resource-guard-service'
import { createLocatorGroupInTransaction } from '@/services/locator-group/locator-group-service'
import { createLocatorInTransaction } from '@/services/locator/locator-service'
import { createModuleInTransaction } from '@/services/module/module-service'
import { readSavedActionDisplays } from '@/services/test-case/saved-action-display'
import { readLocatorNames } from '@/services/test-case/locator-names'
import { createTestCaseFromInputInTransaction } from '@/services/test-case/test-case-service'
import { createTestSuiteInTransaction } from '@/services/test-suite/test-suite-service'

type Tx = Prisma.TransactionClient
type Answer = { content: string; records: ConversationRecord[] }

const controlsName = 'Controls in Chat tests'

const line = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .regex(/^\P{Cc}*$/u)
const stepKinds = [
  'open',
  'click',
  'fill',
  'press',
  'select',
  'check',
  'uncheck',
  'see_text',
  'not_see_text',
  'see',
  'not_see',
  'path_is',
  'title_is',
] as const
const roles = {
  button: 'button',
  link: 'link',
  'text field': 'textbox',
  'search field': 'searchbox',
  'number field': 'spinbutton',
  dropdown: 'combobox',
  checkbox: 'checkbox',
  'radio button': 'radio',
  tab: 'tab',
  'menu item': 'menuitem',
  heading: 'heading',
  image: 'img',
} as const
const elements = [...(Object.keys(roles) as (keyof typeof roles)[]), 'password field', 'none'] as const

const draftedStep = z
  .object({ do: z.enum(stepKinds), element: z.enum(elements), name: line(160), value: line(500) })
  .strict()
type DraftedStep = z.infer<typeof draftedStep>
export const draftedTestsSchema = z
  .object({
    module: line(160).min(1).optional(),
    suite: line(160).min(3),
    tests: z
      .array(z.object({ title: line(160).min(3), steps: z.array(draftedStep).min(1).max(20) }).strict())
      .min(1)
      .max(5),
  })
  .strict()
type DraftedTests = z.infer<typeof draftedTestsSchema>

const strict = (properties: object) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
})
export const draftedTestsParameters = strict({
  module: {
    type: 'string',
    description: 'Exact existing feature module name or full module path (Parent / Child), or a meaningful new feature module name. Never use a generic Chat tests module. Use separate calls for different module/suite groups.',
  },
  suite: { type: 'string', description: 'Exact suite within the selected module, otherwise a short coherent test group name.' },
  tests: {
    type: 'array',
    description: 'One to five tests.',
    items: strict({
      title: { type: 'string' },
      steps: {
        type: 'array',
        description:
          'Up to 20 steps. Start with open. End with at least one see_text, not_see_text, see, not_see, path_is or title_is.',
        items: strict({
          do: { type: 'string', enum: stepKinds },
          element: {
            type: 'string',
            enum: elements,
            description: 'For click, fill, press, select, check, uncheck, see and not_see. Otherwise none.',
          },
          name: { type: 'string', description: 'Full visible label of that element. Otherwise empty string.' },
          value: {
            type: 'string',
            description:
              'Page path for open and path_is, text to type, key to press, option to select, or text to look for. Otherwise empty string. Never a password.',
          },
        }),
      },
    }),
  },
})

type Control = { name: string; selector: string }
/** A step in the words a person reads, and the built-in step that performs it. */
type PlannedStep = {
  id: string
  words: string
  control?: Control & { input: 'target' | 'elementName' }
  inputs?: Record<string, unknown>
}
const checks = new Set<DraftedStep['do']>(['see_text', 'not_see_text', 'see', 'not_see', 'path_is', 'title_is'])

/** The reason goes to the person, so it says what to add. */
class UnfinishedDraft extends Error {}

function pagePath(value: string, baseUrls: string[]) {
  if (/^\/(?![/\\])/.test(value)) return value
  const url = URL.parse(value)
  if (url && baseUrls.some(baseUrl => URL.parse(baseUrl)?.origin === url.origin)) return url.pathname + url.search
  throw new UnfinishedDraft(
    `“${value}” isn’t a page of this project’s site. Give a page path such as /login, or add an environment for that site.`,
  )
}

function control({ element, name }: DraftedStep): Control {
  if (element === 'password field') return { name: 'password field', selector: 'input[type="password"]' }
  if (element === 'none' || !name)
    throw new UnfinishedDraft('A step doesn’t say which control it uses. Name the control.')
  return { name: `“${name}” ${element}`, selector: `role=${roles[element]}[name=${JSON.stringify(name)}i]` }
}

function shownText(value: string): Control {
  return { name: `text “${value}”`, selector: `:text(${JSON.stringify(value)}):visible >> nth=0` }
}

const valueNames = {
  fill: 'the text to type',
  press: 'the key to press',
  select: 'the option to choose',
  see_text: 'the text to look for',
  not_see_text: 'the text to look for',
  title_is: 'the page title',
} as const

function appears(target: Control, words: string, state: 'visible' | 'hidden'): PlannedStep {
  return {
    id: 'browser.synchronization.wait.for.element.state',
    words,
    control: { ...target, input: 'elementName' },
    inputs: { state },
  }
}

type PageStepKind = 'open' | 'path_is' | 'title_is' | 'see_text' | 'not_see_text'
type ControlStepKind = Exclude<DraftedStep['do'], PageStepKind>

const pageSteps: Record<PageStepKind, (value: string, baseUrls: string[]) => PlannedStep> = {
  open: (value, baseUrls) => {
    const url = pagePath(value, baseUrls)
    return { id: 'browser.navigation.goto', words: `the user opens ${url}`, inputs: { url } }
  },
  path_is: (value, baseUrls) => {
    const route = pagePath(value, baseUrls).replace(/[?#].*$/, '')
    return {
      id: 'browser.navigation.assertion.assert.url.route.equals',
      words: `the page address is ${route}`,
      inputs: { route },
    }
  },
  title_is: value => ({
    id: 'browser.browser.assertion.assert.page.title',
    words: `the page title is “${value}”`,
    inputs: { expected: value },
  }),
  see_text: value => appears(shownText(value), `the page shows “${value}”`, 'visible'),
  not_see_text: value => appears(shownText(value), `the page doesn’t show “${value}”`, 'hidden'),
}

const tick =
  (kind: 'check' | 'uncheck') =>
  (target: Control): PlannedStep => ({
    id: `browser.input.${kind}`,
    words: `the user ${kind}s the ${target.name}`,
    control: { ...target, input: 'elementName' },
  })

const controlSteps: Record<ControlStepKind, (target: Control, value: string) => PlannedStep> = {
  see: target => appears(target, `the ${target.name} is visible`, 'visible'),
  not_see: target => appears(target, `the ${target.name} isn’t visible`, 'hidden'),
  click: target => ({
    id: 'browser.mouse.click',
    words: `the user clicks the ${target.name}`,
    control: { ...target, input: 'target' },
  }),
  fill: (target, value) => ({
    id: 'browser.forms.fill',
    words: `the user fills the ${target.name} with “${value}”`,
    control: { ...target, input: 'target' },
    inputs: { value },
  }),
  press: (target, value) => ({
    id: 'browser.keyboard.press.key.on.element',
    words: `the user presses ${value} in the ${target.name}`,
    control: { ...target, input: 'elementName' },
    inputs: { key: value },
  }),
  select: (target, value) => ({
    id: 'browser.forms.select.dropdown.option.by.label',
    words: `the user selects “${value}” in the ${target.name}`,
    control: { ...target, input: 'elementName' },
    inputs: { label: value },
  }),
  check: tick('check'),
  uncheck: tick('uncheck'),
}

const isPageStep = (kind: DraftedStep['do']): kind is PageStepKind => kind in pageSteps

function planStep(step: DraftedStep, baseUrls: string[]): PlannedStep {
  const { do: kind, value } = step
  // Appraise fills a password from the environment, so a drafted one is never saved.
  if (kind === 'fill' && step.element === 'password field') {
    const target = control(step)
    return {
      id: 'browser.forms.fill.configured.credential',
      words: `the user fills the ${target.name} with the password saved in the environment`,
      control: { ...target, input: 'target' },
    }
  }
  if (kind in valueNames && !value)
    throw new UnfinishedDraft(`A step is missing ${valueNames[kind as keyof typeof valueNames]}.`)
  return isPageStep(kind) ? pageSteps[kind](value, baseUrls) : controlSteps[kind](control(step), value)
}

function planTests({ tests }: DraftedTests, baseUrls: string[]) {
  return tests.map(({ title, steps }) => {
    if (steps[0]!.do !== 'open') throw new UnfinishedDraft(`“${title}” needs the page it starts on, such as /login.`)
    if (!steps.some(step => checks.has(step.do)))
      throw new UnfinishedDraft(`“${title}” doesn’t check anything yet. Say what the page should show at the end.`)
    return { title, steps: steps.map(step => planStep(step, baseUrls)) }
  })
}

const active = (targetProjectId: string) => ({ targetProjectId, archivedAt: null })

type ScopedModule = { id: string; name: string; parentId: string | null }
const sameName = (left: string, right: string) => left.trim().toLowerCase() === right.trim().toLowerCase()

function modulePath(module: ScopedModule, modules: ReadonlyMap<string, ScopedModule>): string | null {
  const path = [module.name]
  const visited = new Set([module.id])
  for (let id = module.parentId; id; ) {
    const parent = modules.get(id)
    if (!parent || visited.has(id)) return null
    visited.add(id)
    path.unshift(parent.name)
    id = parent.parentId
  }
  return path.join(' / ')
}

async function resolveChatModule(tx: Tx, targetProjectId: string, name: string | undefined, suite: string) {
  const modules = await tx.module.findMany({
    where: active(targetProjectId), select: { id: true, name: true, parentId: true },
    orderBy: { id: 'asc' },
  })
  const byId = new Map(modules.map(module => [module.id, module]))
  // Old saved tool calls without a module are still readable. Reuse the exact
  // unique suite's active module if possible, not an unrelated catch-all.
  if (!name) {
    const suites = await tx.testSuite.findMany({
      where: { ...active(targetProjectId), module: active(targetProjectId) },
      select: { name: true, moduleId: true },
    })
    const owners = [...new Set(suites.filter(row => sameName(row.name, suite)).map(row => row.moduleId))]
    if (owners.length > 1) throw new UnfinishedDraft('That suite exists in multiple modules. Say which module to use.')
    if (owners.length === 1) {
      const found = byId.get(owners[0]!)
      if (!found || !modulePath(found, byId)) throw new UnfinishedDraft('The suite’s module is no longer available.')
      return found
    }
  }
  const requested = (name ?? suite).split('/').map(part => part.trim()).filter(Boolean).join(' / ')
  if (!requested) throw new UnfinishedDraft('Choose a feature module.')
  const pathMatches = modules.filter(row => {
    const path = modulePath(row, byId)
    return path !== null && (sameName(path, requested) || (!requested.includes('/') && sameName(row.name, requested)))
  })
  if (pathMatches.length > 1) throw new UnfinishedDraft('That module name is ambiguous. Say its full module path.')
  if (pathMatches.length === 1) return pathMatches[0]!
  const parts = requested.split(' / ')
  const leaf = parts.pop()!
  const ancestors = parts.join(' / ')
  const parents = ancestors ? modules.filter(row => {
    const path = modulePath(row, byId)
    return path !== null && sameName(path, ancestors)
  }) : []
  if (ancestors && parents.length !== 1) throw new UnfinishedDraft('The selected parent module is missing or ambiguous.')
  return await createModuleInTransaction(tx, { name: leaf, parentId: parents[0]?.id ?? ROOT_MODULE_UUID }, targetProjectId, 'chat')
}

async function resolveChatSuite(tx: Tx, targetProjectId: string, moduleId: string, name: string) {
  const suites = await tx.testSuite.findMany({
    where: { ...active(targetProjectId), moduleId, module: active(targetProjectId) },
    orderBy: { id: 'asc' }, select: { id: true, name: true },
  })
  const open = (await tx.qualityJourney.findFirst({ where: { targetProjectId }, select: { id: true } }))
    ? await readResourcesOutsideJourneys(tx, targetProjectId, 'TEST_SUITE')
    : undefined
  const exact = suites.filter(suite => sameName(suite.name, name))
  if (exact.length > 1) throw new UnfinishedDraft('That suite name is ambiguous within the selected module.')
  if (exact[0] && (!open || open.has(exact[0].id))) return exact[0]
  // A reviewed/locked suite may not be modified by ordinary Chat. Give new
  // editable tests a clearly separate suite instead of a duplicate name.
  const candidate = exact[0] ? name + ' (Chat draft)' : name
  const matching = suites.filter(suite => sameName(suite.name, candidate))
  if (matching.length > 1 || (matching.length && open && !open.has(matching[0]!.id)))
    throw new UnfinishedDraft('The selected suite has a locked or ambiguous draft group. Choose a different suite name.')
  return matching[0] ?? await createTestSuiteInTransaction(tx, { name: candidate, moduleId }, targetProjectId, 'chat')
}

/** Control reuse is limited to the same module and an editable Chat-owned locator group. */
async function locatorFor(tx: Tx, targetProjectId: string, moduleId: string, { name, selector }: Control) {
  const groups = await tx.locatorGroup.findMany({
    where: { ...active(targetProjectId), name: controlsName, moduleId },
    select: { id: true, name: true }, orderBy: { id: 'asc' },
  })
  const open = (await tx.qualityJourney.findFirst({ where: { targetProjectId }, select: { id: true } }))
    ? await readResourcesOutsideJourneys(tx, targetProjectId, 'LOCATOR_GROUP') : undefined
  const editable = groups.filter(row => !open || open.has(row.id))
  if (editable.length > 1) throw new UnfinishedDraft('The module’s Chat locator group is ambiguous.')
  const group = editable[0] ?? await createLocatorGroupInTransaction(
    tx,
    { name: groups.length ? controlsName + ' (editable)' : controlsName, moduleId, route: '/' },
    targetProjectId,
    'chat',
  )
  return (
    (await tx.locator.findFirst({
      where: { ...active(targetProjectId), locatorGroupId: group.id, name },
      select: { id: true },
    })) ??
    (await createLocatorInTransaction(tx, { name, value: selector, locatorGroupId: group.id }, targetProjectId, 'chat'))
  )
}

async function unusedTitle(tx: Tx, suiteId: string, title: string) {
  const saved = await tx.testCase.findMany({
    where: { TestSuite: { some: { id: suiteId } }, archivedAt: null, title: { startsWith: title } },
    select: { title: true },
  })
  const titles = new Set(saved.map(row => row.title))
  let candidate = title
  for (let next = 2; titles.has(candidate); next += 1) candidate = `${title} (${next})`
  return candidate
}

async function saveTests(tx: Tx, targetProjectId: string, moduleName: string | undefined, suiteName: string, planned: ReturnType<typeof planTests>) {
  const module = await resolveChatModule(tx, targetProjectId, moduleName, suiteName)
  const suite = await resolveChatSuite(tx, targetProjectId, module.id, suiteName)
  const tests = []
  for (const test of planned) {
    const title = await unusedTitle(tx, suite.id, test.title)
    const steps = []
    for (const [index, { id, words, control, inputs }] of test.steps.entries()) {
      const target = control && { [control.input]: (await locatorFor(tx, targetProjectId, module.id, control)).id }
      steps.push(builtInStep(id, words, { ...target, ...inputs }, index + 1))
    }
    const { id } = await createTestCaseFromInputInTransaction(
      tx,
      { title, description: 'Drafted in Chat.', testSuiteIds: [suite.id], steps, flowBlocks: [] },
      targetProjectId,
      'chat',
    )
    tests.push({ id, title })
  }
  return { suite: { id: suite.id, name: suite.name }, tests }
}

type Saved = Awaited<ReturnType<typeof saveTests>>

/** With one environment the reply has a Run button, so it needs no words about running. */
function howToRun(tests: string, them: string, environments: { name: string }[]) {
  if (environments.length === 1) return ''
  const [first] = environments
  return first
    ? ` To run ${them}, send: Run ${tests} on “${first.name}”`
    : ` To run ${them}, first add an environment with the address of your site.`
}

function describeSaved({ suite, tests }: Saved, environments: { id: string; name: string }[]): Answer {
  const savedRun = environments.length === 1 ? { savedRun: { environmentId: environments[0]!.id } } : {}
  const cases = tests.map(({ id, title }) => ({ kind: 'TEST_CASE' as const, id, title, testPreview: true as const }))
  if (tests.length === 1) {
    const { title } = tests[0]!
    return {
      content: `Saved “${title}” in the “${suite.name}” suite.${howToRun(`the test “${title}”`, 'it', environments)}`,
      records: cases.map(record => ({ ...record, ...savedRun })),
    }
  }
  return {
    content: `Saved ${tests.length} tests in the “${suite.name}” suite.${howToRun(`the “${suite.name}” suite`, 'them', environments)}`,
    records: [...cases, { kind: 'TEST_SUITE' as const, id: suite.id, title: suite.name, ...savedRun }],
  }
}

const sentence = (words: string) => words.charAt(0).toUpperCase() + words.slice(1)

/** Save the tests Chat wrote. They are ordinary editable tests, and none of them runs until the person starts it. */
export async function saveDraftedTests(
  targetProjectId: string,
  draft: DraftedTests,
  signal?: AbortSignal,
): Promise<Answer> {
  const environments = await prisma.environment.findMany({
    where: active(targetProjectId),
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    select: { id: true, name: true, baseUrl: true },
  })
  try {
    const planned = planTests(
      draft,
      environments.map(row => row.baseUrl),
    )
    const saved = await prisma.$transaction(
      async tx => {
        const result = await saveTests(tx, targetProjectId, draft.module, draft.suite, planned)
        // A reply the person stopped must not leave tests behind.
        signal?.throwIfAborted()
        return result
      },
      { timeout: 20_000 },
    )
    return describeSaved(saved, environments)
  } catch (error) {
    if (error instanceof UnfinishedDraft) return { content: `Nothing was saved. ${error.message}`, records: [] }
    throw error
  }
}

/** The test as it is saved now, so the preview follows later edits. */
export async function readTestPreview(targetProjectId: string, testCaseId: string) {
  const test = await prisma.testCase.findFirst({
    where: { ...active(targetProjectId), id: testCaseId },
    select: {
      steps: { orderBy: { order: 'asc' }, select: { id: true, gherkinStep: true, invocationJson: true } },
      TestSuite: { where: { ...active(targetProjectId), module: active(targetProjectId) }, select: { id: true, name: true, module: { select: { id: true, name: true } } }, orderBy: [{ name: 'asc' }, { id: 'asc' }] },
    },
  })
  if (!test) return test
  const [outside, names, actions] = await Promise.all([
    isOutsideJourneys(prisma, targetProjectId, { kind: 'TEST_CASE', resourceId: testCaseId }),
    readLocatorNames(test.steps, targetProjectId),
    readSavedActionDisplays(test.steps, targetProjectId),
  ])
  return {
    reviewed: !outside,
    suites: test.TestSuite.map(suite => suite.name),
    placements: test.TestSuite.map(suite => ({ moduleId: suite.module.id, moduleName: suite.module.name, suiteId: suite.id, suiteName: suite.name })),
    steps: test.steps.map(step => ({
      id: step.id,
      action: actions[step.id] ?? null,
      words: sentence(nameLocatorsInText(step.gherkinStep.replace(/^(?:Given|When|Then|And|But)\s+/, ''), names)),
    })),
  }
}
