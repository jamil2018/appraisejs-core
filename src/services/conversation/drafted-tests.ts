import { parseSeleniumNativeLocator } from '@/lib/engine-native/selenium-selector'
import { protectedLocatorIds } from '@/lib/action-invocation-display'
import { readModulePaths } from '@/services/shared/module-paths'
import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { z } from 'zod'

import prisma from '@/config/db-config'
import { canonicalContractJson } from '@/lib/catalog-contracts'
import { safeActionText } from '@/lib/action-invocation-display'
import { ServiceError } from '@/services/shared/errors'
import { stepInvocationSchema } from '../../../packages/cucumber-runtime/src/step-definitions/invocation-contracts.ts'
import {
  resolveChatPlacement,
  resolveChatControls,
  UnfinishedDraft,
  type ChatPlacement,
} from './drafted-test-placement'
import { ROOT_MODULE_UUID } from '@/constants/form-opts/module-form-opts'
import type { ConversationRecord } from '@/lib/conversation/workspace-records'
import { nameLocatorsInText } from '@/lib/locator-step-text'
import { builtInStep } from '@/services/authoring/built-in-step'
import { isOutsideJourneys } from '@/services/coordinator/quality-journey-shared-resource-guard-service'
import { createLocatorGroupInTransaction } from '@/services/locator-group/locator-group-service'
import { createLocatorInTransaction } from '@/services/locator/locator-service'
import { createModuleInTransaction } from '@/services/module/module-service'
import { readSavedActionDisplays } from '@/services/test-case/saved-action-display'
import { readLocatorNames } from '@/services/test-case/locator-names'
import { createTestCaseFromInputInTransaction } from '@/services/test-case/test-case-service'
import { createTestSuiteInTransaction } from '@/services/test-suite/test-suite-service'

type Tx = Prisma.TransactionClient
type Answer = { content: string; records: ConversationRecord[] }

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
const groupSchema = z
  .object({
    module: line(160).min(1).optional(),
    suite: line(160).min(3),
    tests: z
      .array(z.object({ title: line(160).min(3), steps: z.array(draftedStep).min(1).max(20) }).strict())
      .min(1)
      .max(5),
  })
  .strict()
type DraftedTests = z.infer<typeof groupSchema>
const groupsSchema = z
  .array(groupSchema)
  .min(1)
  .max(5)
  .refine(groups => groups.flatMap(group => group.tests).length <= 5)
// Also accept single-group calls from previous tool sessions.
export const draftedTestsSchema = z.union([
  z.object({ groups: groupsSchema }).strict(),
  groupSchema.transform(group => ({ groups: [group] })),
])
const previewGroup = z
  .object({
    modulePath: z.string(),
    suiteName: z.string(),
    newModule: z.boolean(),
    newSuite: z.boolean(),
    locked: z.boolean(),
    controls: z.object({ name: z.string(), create: z.boolean() }).strict().nullable(),
    tests: z
      .array(
        z
          .object({
            title: z.string(),
            steps: z
              .array(
                z
                  .object({
                    words: z.string(),
                    protectedTarget: z.boolean().optional(),
                    invocation: stepInvocationSchema,
                  })
                  .strict(),
              )
              .min(1)
              .max(20),
          })
          .strict(),
      )
      .min(1)
      .max(5),
  })
  .strict()
export const chatDraftSchema = z
  .object({
    groups: groupsSchema,
    preview: z.array(previewGroup).min(1).max(5),
    reviewHash: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict()
export type ChatDraft = z.infer<typeof chatDraftSchema>

const strict = (properties: object) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
})
const groupParameters = strict({
  module: {
    type: 'string',
    description:
      'Exact existing feature module name or full module path (Parent / Child), or a meaningful new feature module name. Never use a generic Chat tests module.',
  },
  suite: {
    type: 'string',
    description: 'Exact suite within the selected module, otherwise a short coherent test group name.',
  },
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

export const draftedTestsParameters = strict({
  groups: {
    type: 'array',
    description: 'Group by module and suite. Up to five tests total across all groups.',
    items: groupParameters,
  },
})

type Control = { name: string; selector: string }
/** A step in the words a person reads, and the built-in step that performs it. */
type PlannedStep = {
  id: string
  words: string
  control?: Control & { input: 'target' | 'elementName' }
  inputs?: Record<string, string>
}
const checks = new Set<DraftedStep['do']>(['see_text', 'not_see_text', 'see', 'not_see', 'path_is', 'title_is'])

function pagePath(value: string, baseUrls: string[]) {
  const parsed = URL.parse(value, 'https://relative.invalid')
  if (
    !parsed ||
    parsed.username ||
    parsed.password ||
    [...parsed.searchParams.keys()].some(key => /pass(word)?|secret|credential|token|auth|api.?key/i.test(key))
  )
    throw new UnfinishedDraft('Use a page path without credentials or private parameters.')
  if (/^\/(?![/\\])/.test(value)) return value
  const url = URL.parse(value)
  if (url && baseUrls.some(baseUrl => URL.parse(baseUrl)?.origin === url.origin)) return url.pathname + url.search
  throw new UnfinishedDraft(
    `That address isn’t a page of this project’s site. Give a page path such as /login, or add an environment for that site.`,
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
  if (kind === 'fill' && /password|passcode|secret|credential|token|api.?key/i.test(step.name))
    throw new UnfinishedDraft('Use the configured password field instead of typing a credential.')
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

type Saved = { suite: { id: string; name: string }; tests: Array<{ id: string; title: string }> }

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

type Preview = ChatDraft['preview'][number]
type DraftPlan = ChatPlacement & {
  tests: ReturnType<typeof planTests>
  controls: Awaited<ReturnType<typeof resolveChatControls>>
}

function proposedGroup({ module, suite, tests, controls }: DraftPlan): Preview {
  const protectedIds = protectedLocatorIds(controls?.controls ?? [])
  const masked = new Set(controls?.controls.filter(row => protectedIds.has(row.id)).map(row => row.name))
  return {
    modulePath: module.path,
    suiteName: suite.name,
    newModule: !module.id,
    newSuite: !suite.id,
    locked: suite.locked,
    controls: controls ? { name: controls.name, create: !controls.id } : null,
    tests: tests.map(test => ({
      title: test.title,
      steps: test.steps.map(({ id, words, control, inputs }, index) => {
        const protectedTarget = control && masked.has(control.name)
        if (protectedTarget && id === 'browser.forms.fill')
          throw new UnfinishedDraft('Use the configured password field instead of typing a credential.')
        const target = control && { [control.input]: control.name }
        const { invocation } = builtInStep(id, words, { ...target, ...inputs }, index + 1)
        return {
          ...(protectedTarget ? { protectedTarget: true } : {}),
          words: sentence(words),
          invocation: stepInvocationSchema.parse(invocation),
        }
      }),
    })),
  }
}

async function refuseDuplicates(tx: Tx, targetProjectId: string, plan: DraftPlan, proposed: Preview) {
  const saved = plan.suite.id
    ? await tx.testCase.findMany({
        where: { ...active(targetProjectId), TestSuite: { some: { ...active(targetProjectId), id: plan.suite.id } } },
        select: { title: true, steps: { orderBy: { order: 'asc' }, select: { invocationJson: true } } },
      })
    : []
  const titles = new Set(saved.map(test => test.title.trim().toLowerCase()))
  const names = new Map(plan.controls?.controls.map(control => [control.id, control.name]))
  const signatures = new Set(
    saved.map(test =>
      canonicalContractJson(
        test.steps.map(row => {
          const invocation = stepInvocationSchema.parse(JSON.parse(row.invocationJson))
          const { step, inputs } = invocation
          return {
            step,
            inputs: Object.fromEntries(
              Object.entries(inputs).map(([key, value]) => [
                key,
                typeof value === 'string' && (key === 'target' || key === 'elementName')
                  ? (names.get(value) ?? value)
                  : value,
              ]),
            ),
          }
        }),
      ),
    ),
  )
  for (const test of proposed.tests) {
    const key = test.title.toLowerCase()
    const signature = canonicalContractJson(test.steps.map(({ invocation: { step, inputs } }) => ({ step, inputs })))
    if (titles.has(key) || signatures.has(signature))
      throw new UnfinishedDraft(
        'This suite already has a test with that title or the same steps. Review the existing tests or revise the draft.',
      )
    titles.add(key)
    signatures.add(signature)
  }
}

function bindSeleniumElement(step: PlannedStep, control: Control, request: DraftedStep, saved?: string) {
  if (saved !== undefined) {
    if (parseSeleniumNativeLocator(saved)?.kind !== 'css')
      throw new UnfinishedDraft(
        'This saved control needs a compatible Selenium CSS locator. Review the control before drafting again.',
      )
    control.selector = saved
  } else if (request.element !== 'password field') {
    if (request.element !== 'button')
      throw new UnfinishedDraft('Choose a saved CSS control for this Selenium step.')
    control.selector = 'button[aria-label=' + JSON.stringify(request.name) + ']'
    step.words += ' (button with this exact aria-label)'
  }
}

/** Pin text checks to the requested value. A matching locator name alone cannot
 * prove that its selector still tests the words shown in the draft. */
function bindDraftControl(
  step: PlannedStep,
  request: DraftedStep,
  existing: Map<string, string>,
  selenium: boolean,
) {
  const { control } = step
  if (!control) return
  const saved = existing.get(control.name)
  if (['see_text', 'not_see_text'].includes(request.do)) {
    if (selenium) {
      control.selector = 'selenium-text=' + JSON.stringify(request.value)
      step.words += ' (exact visible text)'
    }
    if (saved !== undefined && saved !== control.selector)
      throw new UnfinishedDraft(
        'The saved text locator no longer checks the requested words. Review the control before drafting again.',
      )
  } else if (selenium) bindSeleniumElement(step, control, request, saved)
  if (selenium && !parseSeleniumNativeLocator(control.selector))
    throw new UnfinishedDraft('Choose a compatible saved CSS control or a shorter exact label for Selenium.')
}

function bindDraftControls(
  tests: DraftPlan['tests'],
  controls: DraftPlan['controls'],
  group: DraftedTests,
  selenium: boolean,
) {
  const existing = new Map(controls?.controls.map(row => [row.name, row.value]))
  for (const [i, test] of tests.entries()) {
    for (const [j, step] of test.steps.entries()) {
      bindDraftControl(step, group.tests[i]!.steps[j]!, existing, selenium)
    }
  }
}

/** Resolve all existing identities before creating any resources. A replay must match the same placement,
 * controls, inputs and built-in definitions that were offered for review. */
async function prepareDraft(tx: Tx, targetProjectId: string, groups: DraftedTests[]) {
  const environments = await tx.environment.findMany({
    where: active(targetProjectId),
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    select: { id: true, name: true, baseUrl: true },
  })
  const { automationFramework } = await tx.targetProject.findUniqueOrThrow({
    where: { id: targetProjectId },
    select: { automationFramework: true },
  })
  if (process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1' && !automationFramework)
    throw new UnfinishedDraft('Choose the project’s native engine in Settings before drafting tests.')
  const plans: DraftPlan[] = []
  const preview: Preview[] = []
  const destinations = new Set<string>()
  for (const group of groups) {
    const tests = planTests(
      group,
      environments.map(row => row.baseUrl),
    )
    const { module: destination, suite } = await resolveChatPlacement(tx, targetProjectId, group)
    const canonical =
      plans.find(plan => plan.module.path.toLowerCase() === destination.path.toLowerCase())?.module ?? destination
    if (canonical.id !== destination.id)
      throw new UnfinishedDraft('The module path is ambiguous. Choose another module.')
    const key = JSON.stringify([canonical.path.toLowerCase(), suite.name.toLowerCase()])
    if (destinations.has(key)) throw new UnfinishedDraft('Combine tests for the same module and suite into one group.')
    destinations.add(key)
    const names = tests.flatMap(test => test.steps.flatMap(step => (step.control ? [step.control.name] : [])))
    const controls = await resolveChatControls(tx, targetProjectId, canonical, names)
    bindDraftControls(tests, controls, group, automationFramework === 'SELENIUM')
    const plan = { module: canonical, suite, tests, controls }
    const groupView = proposedGroup(plan)
    await refuseDuplicates(tx, targetProjectId, plan, groupView)
    plans.push(plan)
    preview.push(groupView)
  }
  const reviewHash = createHash('sha256')
    .update(canonicalContractJson({ targetProjectId, automationFramework, groups, plans, preview }))
    .digest('hex')
  return { draft: { groups, preview, reviewHash }, plans, environments }
}

type PreparedDraft = Awaited<ReturnType<typeof prepareDraft>>

type DraftResources = { modules: Map<string, string>; groups: Map<string, string>; locators: Map<string, string> }

async function persistPlacement(
  tx: Tx,
  targetProjectId: string,
  { module, suite, controls }: Omit<DraftPlan, 'tests'>,
  { modules, groups, locators }: DraftResources,
) {
  const moduleKey = module.path.toLowerCase()
  const moduleId =
    module.id ??
    modules.get(moduleKey) ??
    (
      await createModuleInTransaction(
        tx,
        { name: module.name, parentId: module.parentId ?? ROOT_MODULE_UUID },
        targetProjectId,
        'chat',
      )
    ).id
  modules.set(moduleKey, moduleId)
  const suiteId =
    suite.id ?? (await createTestSuiteInTransaction(tx, { name: suite.name, moduleId }, targetProjectId, 'chat')).id
  if (controls) {
    const groupId =
      controls.id ??
      groups.get(moduleId) ??
      (
        await createLocatorGroupInTransaction(
          tx,
          { name: controls.name, moduleId, route: '/' },
          targetProjectId,
          'chat',
        )
      ).id
    groups.set(moduleId, groupId)
    for (const locator of controls.controls) locators.set(JSON.stringify([moduleId, locator.name]), locator.id)
  }

  return { moduleId, suiteId }
}

async function persistControls(
  tx: Tx,
  targetProjectId: string,
  moduleId: string,
  planned: PlannedStep[],
  { locators, groups }: DraftResources,
) {
  const steps = []
  for (const [index, { id, words, control, inputs }] of planned.entries()) {
    const args: Record<string, string> = { ...inputs }
    if (control) {
      const key = JSON.stringify([moduleId, control.name])
      const locatorId =
        locators.get(key) ??
        (
          await createLocatorInTransaction(
            tx,
            {
              name: control.name,
              value: control.selector,
              locatorGroupId: groups.get(moduleId)!,
            },
            targetProjectId,
            'chat',
          )
        ).id
      locators.set(key, locatorId)
      args[control.input] = locatorId
    }
    steps.push(builtInStep(id, words, args, index + 1))
  }

  return steps
}

async function persistDraft(tx: Tx, targetProjectId: string, { plans, environments }: PreparedDraft): Promise<Answer> {
  const cache: DraftResources = { modules: new Map(), groups: new Map(), locators: new Map() }
  const saved: Saved[] = []
  for (const { module, suite, tests, controls } of plans) {
    const { moduleId, suiteId } = await persistPlacement(tx, targetProjectId, { module, suite, controls }, cache)
    const result: Saved = { suite: { id: suiteId, name: suite.name }, tests: [] }
    for (const { title, steps: planned } of tests) {
      const steps = await persistControls(tx, targetProjectId, moduleId, planned, cache)
      const { id } = await createTestCaseFromInputInTransaction(
        tx,
        { title, description: 'Drafted in Chat.', testSuiteIds: [suiteId], steps, flowBlocks: [] },
        targetProjectId,
        'chat',
      )
      result.tests.push({ id, title })
    }
    saved.push(result)
  }
  if (saved.length === 1) return describeSaved(saved[0]!, environments)
  const records = saved.flatMap(group =>
    group.tests.map(({ id, title }) => ({ kind: 'TEST_CASE' as const, id, title, testPreview: true as const })),
  )
  return { content: `Saved ${records.length} tests in ${saved.length} suites. Nothing has run.`, records }
}

/** The provider can only attach a proposed group to a reply. Never keep a typed password in a draft. */
export async function offerDraftedTests(
  targetProjectId: string,
  request: z.infer<typeof draftedTestsSchema>,
  signal?: AbortSignal,
): Promise<Answer> {
  signal?.throwIfAborted()
  const groups = structuredClone(request.groups)
  for (const group of groups)
    for (const test of group.tests)
      for (const step of test.steps)
        if (step.element === 'password field' && step.do === 'fill') {
          step.value = ''
          step.name = ''
        }
  try {
    const { draft } = await prisma.$transaction(tx => prepareDraft(tx, targetProjectId, groups))
    signal?.throwIfAborted()
    return {
      content: 'Review the proposed tests and their placement before saving.',
      records: [
        {
          kind: 'TEST_CASE',
          destination: 'create',
          id: targetProjectId,
          title: 'Review drafted tests',
          testDraft: draft,
        },
      ],
    }
  } catch (error) {
    if (error instanceof UnfinishedDraft) return { content: `Nothing was saved. ${error.message}`, records: [] }
    throw error
  }
}

type Scope = { targetProjectId: string; conversationId: string; messageId: string }
export async function confirmDraftedTests({ targetProjectId, conversationId, messageId }: Scope, reviewHash: string) {
  const stale = () =>
    new ServiceError('This draft or its placement changed. Reload the chat and request a fresh draft.', 'CONFLICT')
  return prisma.$transaction(
    async tx => {
      const where = { id: messageId, conversationId, role: 'APPRAISE' as const, conversation: { targetProjectId } }
      const message = await tx.projectConversationMessage.findFirst({ where, select: { recordsJson: true } })
      if (!message?.recordsJson) throw stale()
      const records: ConversationRecord[] = JSON.parse(message.recordsJson)
      const matches = records.filter(
        row =>
          row.kind === 'TEST_CASE' &&
          row.destination === 'create' &&
          row.id === targetProjectId &&
          row.testDraft?.reviewHash === reviewHash,
      )
      const parsed = chatDraftSchema.safeParse(matches[0]?.testDraft)
      if (matches.length !== 1 || !parsed.success) throw stale()
      const prepared = await prepareDraft(tx, targetProjectId, parsed.data.groups).catch(error => {
        if (error instanceof UnfinishedDraft) throw stale()
        throw error
      })
      if (canonicalContractJson(prepared.draft) !== canonicalContractJson(parsed.data)) throw stale()
      const result = await persistDraft(tx, targetProjectId, prepared)
      const updated = await tx.projectConversationMessage.updateMany({
        where: { ...where, recordsJson: message.recordsJson },
        data: {
          ...(records.length === 1 && { content: result.content }),
          recordsJson: JSON.stringify(records.flatMap(row => (row === matches[0] ? result.records : [row]))),
        },
      })
      if (updated.count !== 1) throw stale()
      return result
    },
    { timeout: 20_000 },
  )
}

/** The test as it is saved now, so the preview follows later edits. */
export async function readTestPreview(targetProjectId: string, testCaseId: string) {
  const test = await prisma.testCase.findFirst({
    where: { ...active(targetProjectId), id: testCaseId },
    select: {
      title: true,
      steps: { orderBy: { order: 'asc' }, select: { id: true, gherkinStep: true, invocationJson: true } },
      TestSuite: {
        where: { ...active(targetProjectId), module: active(targetProjectId) },
        select: { id: true, name: true, module: { select: { id: true, name: true } } },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      },
    },
  })
  if (!test) return test
  const [outside, names, actions, paths] = await Promise.all([
    isOutsideJourneys(prisma, targetProjectId, { kind: 'TEST_CASE', resourceId: testCaseId }),
    readLocatorNames(test.steps, targetProjectId),
    readSavedActionDisplays(test.steps, targetProjectId),
    readModulePaths(prisma, targetProjectId),
  ])
  return {
    title: test.title,
    reviewed: !outside,
    suites: test.TestSuite.map(suite => suite.name),
    placements: test.TestSuite.map(suite => ({
      moduleId: suite.module.id,
      moduleName: paths.get(suite.module.id) ?? suite.module.name,
      suiteId: suite.id,
      suiteName: suite.name,
    })),
    steps: test.steps.map(step => ({
      id: step.id,
      action: actions[step.id] ?? null,
      words: safeActionText(
        sentence(nameLocatorsInText(step.gherkinStep.replace(/^(?:Given|When|Then|And|But)\s+/, ''), names)),
        actions[step.id] ?? null,
      ),
    })),
  }
}
