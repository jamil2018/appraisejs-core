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
import { readLocatorNames } from '@/services/test-case/locator-names'
import { createTestCaseFromInputInTransaction } from '@/services/test-case/test-case-service'
import { createTestSuiteInTransaction } from '@/services/test-suite/test-suite-service'

type Tx = Prisma.TransactionClient
type Answer = { content: string; records: ConversationRecord[] }

const collectionName = 'Chat tests'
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
  suite: { type: 'string', description: 'Suite the user named, otherwise a short name for the feature.' },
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

async function chatModule(tx: Tx, targetProjectId: string) {
  return (
    (await tx.module.findFirst({
      where: { ...active(targetProjectId), name: collectionName, parentId: null },
      select: { id: true },
    })) ??
    (await createModuleInTransaction(tx, { name: collectionName, parentId: ROOT_MODULE_UUID }, targetProjectId, 'chat'))
  )
}

async function findSuite(tx: Tx, targetProjectId: string, name: string) {
  const suites = await tx.testSuite.findMany({
    // SQLite compares “contains” without case.
    where: { ...active(targetProjectId), name: { contains: name }, module: active(targetProjectId) },
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    select: { id: true, name: true },
  })
  // Once a project has a Journey, only suites kept outside Journeys can take more tests.
  const open = (await tx.qualityJourney.findFirst({ where: { targetProjectId }, select: { id: true } }))
    ? await readResourcesOutsideJourneys(tx, targetProjectId, 'TEST_SUITE')
    : undefined
  return suites.find(suite => suite.name.trim().toLowerCase() === name.toLowerCase() && (!open || open.has(suite.id)))
}

/** Steps with the same words must do the same thing in one run, so each control name has one locator. */
async function locatorFor(tx: Tx, targetProjectId: string, { name, selector }: Control) {
  const group =
    (await tx.locatorGroup.findFirst({
      where: { ...active(targetProjectId), name: controlsName },
      select: { id: true },
    })) ??
    (await createLocatorGroupInTransaction(
      tx,
      { name: controlsName, moduleId: (await chatModule(tx, targetProjectId)).id, route: '/' },
      targetProjectId,
      'chat',
    ))
  // Reuse it even if the person has corrected the selector since.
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

async function saveTests(tx: Tx, targetProjectId: string, suiteName: string, planned: ReturnType<typeof planTests>) {
  const suite =
    (await findSuite(tx, targetProjectId, suiteName)) ??
    (await createTestSuiteInTransaction(
      tx,
      { name: suiteName, moduleId: (await chatModule(tx, targetProjectId)).id },
      targetProjectId,
      'chat',
    ))
  const tests = []
  for (const test of planned) {
    const title = await unusedTitle(tx, suite.id, test.title)
    const steps = []
    for (const [index, { id, words, control, inputs }] of test.steps.entries()) {
      const target = control && { [control.input]: (await locatorFor(tx, targetProjectId, control)).id }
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
        const result = await saveTests(tx, targetProjectId, draft.suite, planned)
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
      steps: { orderBy: { order: 'asc' }, select: { id: true, gherkinStep: true } },
      TestSuite: { where: active(targetProjectId), select: { name: true }, orderBy: { name: 'asc' } },
    },
  })
  if (!test) return test
  const [outside, names] = await Promise.all([
    isOutsideJourneys(prisma, targetProjectId, { kind: 'TEST_CASE', resourceId: testCaseId }),
    readLocatorNames(test.steps, targetProjectId),
  ])
  return {
    reviewed: !outside,
    suites: test.TestSuite.map(suite => suite.name),
    steps: test.steps.map(step => ({
      id: step.id,
      words: sentence(nameLocatorsInText(step.gherkinStep.replace(/^(?:Given|When|Then|And|But)\s+/, ''), names)),
    })),
  }
}
