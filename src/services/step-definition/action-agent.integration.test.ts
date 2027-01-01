import { promises as fs } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'

import { PrismaClient } from '@prisma/client'
import { afterEach, beforeEach, expect, it } from 'vitest'

import { withStep, type ActionChatEntry, type ActionChatEvent } from '@/lib/step-definition/action-chat'
import { copyMigratedTestDatabase } from '@/test/migrated-test-database'
import { replyInActionChat } from './action-agent'
import type { ActionAgentMove, ActionProposal } from './action-agent-proposal'
import { StepDefinitionExtensionService } from './step-definition-extension-service'
import { StepDefinitionRegistryService } from './step-definition-registry-service'

let folder: string
let prisma: PrismaClient
let shop: Server
let orders: string[]
let target: { projectId: string; environmentId: string }

beforeEach(async () => {
  folder = await fs.mkdtemp(path.join(os.tmpdir(), 'action-agent-'))
  const database = path.join(folder, 'test.db')
  await copyMigratedTestDatabase(database)
  prisma = new PrismaClient({ datasourceUrl: `file:${database}` })
  orders = []
  shop = createServer((request, response) => {
    if (request.method === 'POST') orders.push(request.url!)
    response.setHeader('content-type', 'text/html')
    response.end(`<title>Shop</title><ul><li>Desk lamp <b data-testid="price">$42</b></li></ul>
      <button onclick="fetch('/orders', { method: 'POST' }).then(() => { this.textContent = 'Ordered' })">Order</button>`)
  })
  await new Promise<void>(done => shop.listen(0, '127.0.0.1', done))
  const project = await prisma.targetProject.create({
    data: { displayName: 'Shop', canonicalIdentity: 'shop', kind: 'LOCAL_WORKSPACE', fingerprint: 'shop' },
  })
  const environment = await prisma.environment.create({
    data: {
      name: 'Staging',
      baseUrl: `http://127.0.0.1:${(shop.address() as AddressInfo).port}`,
      targetProjectId: project.id,
    },
  })
  target = { projectId: project.id, environmentId: environment.id }
})
afterEach(async () => {
  shop.close()
  await prisma.$disconnect()
  await fs.rm(folder, { recursive: true, force: true })
})

const handler = (body: string) => `import { expect } from '@playwright/test'
import type { ActionHandler } from './contract.js'
export const handler: ActionHandler = async (inputs, { page }) => {
  ${body}
  return {}
}
`
const price = (read: string): ActionProposal => ({
  title: 'checkProductPrice',
  description: '',
  kind: 'checks',
  runtime: 'browser',
  outputs: [],
  inputs: [
    { name: 'product', type: 'string', description: 'Product name' },
    { name: 'price', type: 'number', description: 'Price' },
  ],
  examples: [
    {
      inputs: [
        { name: 'product', value: 'Desk lamp' },
        { name: 'price', value: '42' },
      ],
      expected: [],
    },
  ],
  code: handler(`const card = page.getByRole('listitem').filter({ hasText: String(inputs.product) })
  const shown = await card.getByTestId('price').innerText()
  expect(${read}).toBe(inputs.price)`),
})
const order: ActionProposal = {
  ...price(''),
  title: 'order',
  kind: 'does',
  inputs: [],
  examples: [{ inputs: [], expected: [] }],
  code: handler(`await page.getByRole('button', { name: 'Order' }).click()
  await expect(page.getByRole('button', { name: 'Ordered' })).toBeVisible({ timeout: 2_000 })`),
}
const total = (extra: number): ActionProposal => ({
  title: 'addNumbers',
  description: 'Adds two numbers.',
  kind: 'does',
  runtime: 'node',
  inputs: [
    { name: 'left', type: 'number', description: 'First number.' },
    { name: 'right', type: 'number', description: 'Second number.' },
  ],
  outputs: [{ name: 'total', type: 'number', description: 'The sum.' }],
  examples: [
    {
      inputs: [
        { name: 'left', value: '2' },
        { name: 'right', value: '3' },
      ],
      expected: [{ name: 'total', value: '5' }],
    },
    {
      inputs: [
        { name: 'left', value: '4' },
        { name: 'right', value: '5' },
      ],
      expected: [{ name: 'total', value: '9' }],
    },
  ],
  code: `import type { ActionHandler } from './contract.js'
export const handler: ActionHandler = async ({ left, right }) => ({ total: left + right + ${extra} })
`,
})

const move = (next: ActionAgentMove['next'], message: string, extra: Partial<ActionAgentMove> = {}) => ({
  next,
  message,
  choices: [],
  path: '',
  action: null,
  ...extra,
})

/** A chat with an agent whose replies are written in the test. The pages, the drafts and the tries are real. */
function chat() {
  const state = {
    draftId: null as string | null,
    revision: 0,
    entries: [] as ActionChatEntry[],
    prompts: [] as string[],
    schemas: [] as object[],
  }
  const extensions = new StepDefinitionExtensionService(prisma, folder)
  const send = async (
    said: string,
    moves: object[],
    options: {
      allowChanges?: boolean
      before?: (request: number) => unknown
      signal?: AbortSignal
      environmentId?: string
    } = {},
  ) => {
    const events: ActionChatEvent[] = []
    state.entries.push({ who: 'you', text: said })
    await replyInActionChat(
      prisma,
      {
        request: {
          ...target,
          ...(options.environmentId !== undefined ? { environmentId: options.environmentId } : {}),
          replyId: crypto.randomUUID(),
          draftId: state.draftId,
          path: '/',
          selection: { provider: 'CHATGPT', model: 'gpt-5.5' },
          entries: state.entries,
          allowChanges: options.allowChanges ?? false,
          unsaved: null,
        },
        signal: options.signal ?? new AbortController().signal,
        emit: event => events.push(event),
        ask: async (prompt, schema) => {
          state.schemas.push(schema)
          state.prompts.push(prompt)
          await options.before?.(state.prompts.length)
          const next = moves.shift()
          if (!next) throw new Error('The agent was asked more often than expected.')
          return JSON.stringify(next)
        },
      },
      folder,
    )
    for (const event of events) {
      if (event.kind === 'entry') state.entries.push(event.entry)
      if (event.kind === 'step') state.entries = withStep(state.entries, event.step)
      if (event.kind === 'draft') Object.assign(state, { draftId: event.draft.id, revision: event.draft.revision })
    }
    expect(events.at(-1)).toEqual({ kind: 'done' })
    return events
  }
  return { extensions, send, state }
}

const steps = (events: ActionChatEvent[]) => events.flatMap(event => (event.kind === 'step' ? [event.step] : []))
const lastDraft = (events: ActionChatEvent[]) => events.filter(event => event.kind === 'draft').at(-1)!

it('asks, reads the page, writes the action, fixes a failed try and leaves publishing to the person', async () => {
  const { extensions, send, state } = chat()
  await send('Check a product’s price', [move('ask', 'What if the product isn’t there?', { choices: ['Fail'] })])
  expect(state.entries.at(-1)).toEqual({ who: 'agent', text: 'What if the product isn’t there?', choices: ['Fail'] })

  const events = await send('Fail', [
    move('look', '', { path: '/products' }),
    move('write', 'Wrote the function, the inputs and the code.', { action: price('Number(shown)') }),
    move('write', 'Changed the code to ignore the currency sign', {
      action: price("Number(shown.replace('$', ''))"),
    }),
  ])

  expect(steps(events)).toEqual([
    { text: 'Opened /products on Staging in a separate browser', ok: true },
    { text: 'Wrote the function, the inputs and the code', ok: true },
    { text: expect.stringMatching(/^Tried it\. Example 1 failed: it expected 42, but found NaN/), ok: false },
    { text: 'Changed the code to ignore the currency sign', ok: true },
    { text: 'Tried it again. The example passed', ok: true },
  ])
  expect(state.entries.at(-1)).toMatchObject({
    who: 'agent',
    text: expect.stringMatching(/1 of 1 example passed[\s\S]*expected 42, but found NaN/),
  })
  // The agent works from the real page, and from the real failure.
  expect(state.prompts.at(-2)).toContain('data-testid=\\"price\\"')
  expect(state.prompts.at(-1)).toMatch(/NaN/)
  // The page can publish exactly what was tried, and nothing is published yet.
  const { checks, draft, handlerSource } = lastDraft(events)
  expect(checks).toMatchObject({ passed: true, tries: [{ passed: true, screenshot: expect.any(String) }] })
  const saved = await new StepDefinitionRegistryService(prisma).readDraft(draft.id)
  expect(saved).toMatchObject({ revision: draft.revision, definition: draft.definition })
  expect((await extensions.readDraftArtifact(draft.id))?.handlerSource).toBe(handlerSource)
  expect(await extensions.readDraftChat(draft.id)).toEqual(state.entries)
}, 60_000)

it('explains the sign error and the verified change without an extra provider turn', async () => {
  const { send, state, extensions } = chat()
  const original: ActionProposal = {
    ...total(0),
    title: 'absoluteGap',
    description: 'Returns the absolute difference between two numbers.',
    outputs: [{ name: 'result', type: 'number', description: 'Distance between the two numbers.' }],
    examples: [
      [9, 4, 5],
      [3, 8, 5],
      [7, 7, 0],
    ].map(([left, right, expected]) => ({
      inputs: [
        { name: 'left', value: String(left) },
        { name: 'right', value: String(right) },
      ],
      expected: [{ name: 'result', value: String(expected) }],
    })),
    code: total(0).code.replace('total: left + right + 0', 'result: left - right'),
  }
  const corrected = { ...original, code: original.code.replace('left - right', 'Math.abs(left - right)') }
  const repair = {
    cause:
      'The function subtracted right from left, so it returned a negative number when the second input was larger.',
    change: 'I wrapped the subtraction in `Math.abs()` so the distance is the same in either order.',
  }
  const events = await send(
    'Reproduce the sign bug, then fix the function.',
    [
      move('write', 'Ran the original subtraction', {
        action: original,
        repair: { cause: 'Invented cause', change: 'Invented change' },
      }),
      move('write', 'Used the absolute difference', { action: corrected, repair }),
    ],
    { environmentId: '' },
  )
  const reply = events.find(event => event.kind === 'entry')!.entry
  expect(state.schemas).toHaveLength(2)
  expect(state.schemas[0]).not.toHaveProperty('properties.repair')
  expect(state.schemas[1]).toHaveProperty('properties.repair')
  expect(state.prompts[1]).toContain('repair.cause')
  expect(state.prompts[1]).toContain('"actual":"-5"')
  expect(reply.text).toContain('Verified absoluteGap on attempt 2.** 3 of 3 unit tests passed.')
  expect(reply.text).toContain('Code change ·')
  expect(reply.text).toContain('Math.abs ( left - right')
  expect(reply.text).toContain('**What went wrong (AI diagnosis)**  \n' + repair.cause)
  expect(reply.text).toContain('**How I fixed it**  \n' + repair.change)
  expect(reply.text).toContain('Test case 2 expected result to be 5 but got -5.')
  expect(reply.text).not.toContain('Invented')
  expect((await extensions.readDraftChat(state.draftId!))?.at(-1)).toEqual(reply)
}, 60_000)

it('distinguishes an attempted change from a verified repair and excludes premature status claims', async () => {
  const { send } = chat()
  const events = await send(
    'Add two numbers',
    [
      move('write', 'Added numbers', { action: total(2) }),
      move('write', 'Reduced the offset', {
        action: total(1),
        repair: { cause: 'The code added two to every sum.', change: 'I reduced the extra amount by one.' },
      }),
      move('write', 'Changed the offset', {
        action: total(3),
        repair: { cause: 'The sum had an offset.', change: 'All tests passed.' },
      }),
      move('answer', 'Everything passed!'),
    ],
    { environmentId: '' },
  )
  const reply = events.find(event => event.kind === 'entry')!.entry
  expect(reply.text).toContain('0 of 2 unit tests passed, 2 failed')
  expect(reply.text).toContain('**What I tried**  \nI reduced the extra amount by one.')
  expect(reply.text).not.toMatch(/How I fixed it|All tests passed|Everything passed/)
}, 60_000)

it('runs the same unit tests again after an automatic repair in one reply', async () => {
  const { send, state } = chat()
  const events = await send(
    'Add two numbers',
    [
      move('write', 'Created the function and tests', { action: total(1) }),
      {
        ...move('write', 'Corrected the code', { action: total(0) }),
        summary: "The fixed version hasn't been tested yet.",
      },
    ],
    { environmentId: '' },
  )
  expect(steps(events).map(step => step.ok)).toEqual([true, false, true, true])
  expect(state.prompts[1]).toContain('"actual":"6"')
  expect(lastDraft(events).checks.passed).toBe(true)
  const reply = state.entries.at(-1)
  expect(reply).toMatchObject({ who: 'agent', text: expect.stringContaining('2 of 2 unit tests passed') })
  expect(reply).toMatchObject({ text: expect.stringContaining('Test case 1 expected total to be 5 but got 6') })
  expect(reply).toMatchObject({ text: expect.stringContaining('Test case 2 expected total to be 9 but got 10') })
  expect(JSON.stringify(reply)).not.toContain("hasn't been tested")
  expect(state.prompts).toHaveLength(2)
}, 60_000)

it('reports compiler errors fixed before a successful run and saves the same final response', async () => {
  const { send, state, extensions } = chat()
  const broken = total(0)
  broken.code = broken.code.replace('left + right + 0', 'left === "bad" ? 0 : left + right')
  const events = await send(
    'Add two numbers',
    [
      move('write', 'Wrote a function', { action: broken }),
      {
        ...move('write', 'Removed the invalid comparison', { action: total(0) }),
        summary: "The fixed version hasn't been tested yet.",
      },
    ],
    { environmentId: '' },
  )
  const reply = events.find(event => event.kind === 'entry')!.entry
  expect(reply.text).toContain('addNumbers')
  expect(reply.text).toContain('2 of 2 unit tests passed')
  expect(reply.text).toContain('attempt 2')
  expect(reply.text).toContain('Code change ·')
  expect(reply.text).not.toContain('AI diagnosis')
  expect(reply.text).not.toContain('"bad"')
  expect(reply.text).toMatch(/Line 2: .*no overlap/)
  expect(reply.text).not.toContain("hasn't been tested")
  expect((await extensions.readDraftChat(state.draftId!))?.at(-1)).toEqual(reply)
  expect(state.prompts).toHaveLength(2)
}, 60_000)

it('distinguishes a compiler failure from cases that ran and failed, preserving the question', async () => {
  const { send, state } = chat()
  const broken = total(0)
  broken.code = broken.code.replace('left + right + 0', 'unknownNumber')
  await send(
    'Add two numbers',
    [
      move('write', 'Wrote the function', { action: broken }),
      move('ask', 'Which input should I use?', { choices: ['Left', 'Right'] }),
    ],
    { environmentId: '' },
  )
  expect(state.entries.at(-1)).toMatchObject({
    who: 'agent',
    text: expect.stringMatching(/No tests ran\.[\s\S]*unknownNumber[\s\S]*Which input should I use\?/),
    choices: ['Left', 'Right'],
  })
}, 60_000)

it('reports partial results when the repair limit is reached without claiming a fix', async () => {
  const { send, state } = chat()
  const partial = total(0)
  partial.code = partial.code.replace('left + right + 0', 'left + right + (left === 4 ? 1 : 0)')
  const events = await send(
    'Add two numbers',
    Array.from({ length: 5 }, () =>
      move('write', 'Revised the function', {
        action: partial,
        repair: { cause: 'Unsubstantiated cause.', change: 'Unsubstantiated edit.' },
      }),
    ),
    { environmentId: '' },
  )
  const reply = events.find(event => event.kind === 'entry')!.entry
  expect(reply.text).toContain('1 of 2 unit tests passed, 1 failed')
  expect(reply.text).toContain('I stopped after 5 attempts')
  expect(reply.text.match(/Test case 2 expected/g)).toHaveLength(1)
  expect(reply.text).not.toContain('Fixed before')
  expect(reply.text).not.toContain('Unsubstantiated')
  expect(state.prompts).toHaveLength(5)
}, 60_000)

it('generates Node test cases, retries a wrong result and preserves expectations across replies', async () => {
  const { extensions, send, state } = chat()
  const failedEvents = await send(
    'Create an add function and test two input pairs',
    [move('write', 'Created the function and two tests', { action: total(1) }), move('answer', 'Everything passed!')],
    { environmentId: '' },
  )
  const final = failedEvents.find(event => event.kind === 'entry')!.entry
  expect(final.text).toContain('0 of 2 unit tests passed, 2 failed')
  expect(final.text).not.toContain('Everything passed!')
  expect(final.text).not.toContain('Fixed before')
  const failed = lastDraft(failedEvents)
  expect(failed.checks.passed).toBe(false)
  expect(failed.checks.tries).toMatchObject([
    { passed: false, comparisons: [{ name: 'total', expected: '5', actual: '6', passed: false }] },
    { passed: false, comparisons: [{ name: 'total', expected: '9', actual: '10', passed: false }] },
  ])
  expect(failed.checks.tries.every(item => !item.url && !item.screenshot)).toBe(true)
  const artifact = await extensions.readDraftArtifact(state.draftId!)
  expect(artifact?.examples).toMatchObject([
    { inputs: { left: 2, right: 3 }, expected: { total: 5 } },
    { inputs: { left: 4, right: 5 }, expected: { total: 9 } },
  ])
  const stored = await new StepDefinitionRegistryService(prisma).readDraft(state.draftId!)
  expect(stored.definition).toMatchObject({
    agent: { examples: [{ inputs: { left: 2, right: 3 } }, { inputs: { left: 4, right: 5 } }] },
  })
  expect(stored.definition).not.toHaveProperty('agent.examples.0.expected')
  expect(stored.definition).not.toHaveProperty('agent.examples.1.expected')

  const changedExpectation = total(1)
  changedExpectation.examples[0]!.expected[0]!.value = '6'
  const corrected = await send(
    'Keep the expected answers and fix the code',
    [
      move('write', 'Changed the expected answer', { action: changedExpectation }),
      move('write', 'Fixed the addition', {
        action: total(0),
        repair: { cause: 'An extra one was added to each sum.', change: 'I removed the extra one.' },
      }),
    ],
    { environmentId: '' },
  )
  const nextReply = corrected.find(event => event.kind === 'entry')!.entry
  expect(nextReply.text).toContain('2 of 2 unit tests passed')
  expect(nextReply.text).not.toContain('Fixed before')
  expect(nextReply.text).toContain('**How I fixed it**  \nI removed the extra one.')
  expect(corrected.filter(event => event.kind === 'draft')).toHaveLength(2)
  expect(lastDraft(corrected).checks).toMatchObject({
    passed: true,
    tries: [
      { passed: true, comparisons: [{ name: 'total', expected: '5', actual: '5', passed: true }] },
      { passed: true, comparisons: [{ name: 'total', expected: '9', actual: '9', passed: true }] },
    ],
  })
  expect(state.prompts.some(prompt => prompt.includes('"actual":"6"'))).toBe(true)
  expect((await extensions.readDraftArtifact(state.draftId!))?.examples).toMatchObject([
    { expected: { total: 5 } },
    { expected: { total: 9 } },
  ])
}, 60_000)

it('generates and verifies an expected return value from a browser action', async () => {
  const { extensions, send } = chat()
  const proposal: ActionProposal = {
    ...price("Number(shown.replace('$', ''))"),
    title: 'readProductPrice',
    outputs: [{ name: 'amount', type: 'number', description: 'The shown price.' }],
    examples: [
      {
        inputs: [
          { name: 'product', value: 'Desk lamp' },
          { name: 'price', value: '42' },
        ],
        expected: [{ name: 'amount', value: '42' }],
      },
    ],
    code: `import type { ActionHandler } from './contract.js'
export const handler: ActionHandler = async ({ product }, { page }) => {
  const card = page.getByRole('listitem').filter({ hasText: product })
  const shown = await card.getByTestId('price').innerText()
  return { amount: Number(shown.replace('$', '')) }
}
`,
  }
  const events = await send('Read the price as a returned number', [
    move('look', '', { path: '/products' }),
    move('write', 'Created and verified the browser function', { action: proposal }),
  ])
  const result = lastDraft(events)
  expect(result.checks).toMatchObject({
    passed: true,
    tries: [
      {
        passed: true,
        comparisons: [{ name: 'amount', expected: '42', actual: '42', passed: true }],
        screenshot: expect.any(String),
      },
    ],
  })
  expect((await extensions.readDraftArtifact(result.draft.id))?.examples).toMatchObject([{ expected: { amount: 42 } }])
}, 60_000)

it('changes the site only after the person allows it', async () => {
  const { send, state } = chat()
  const held = await send('Order something', [move('write', 'Wrote the code', { action: order })])
  expect(orders).toEqual([])
  expect(steps(held).at(-1)!.text).toBe('Held back a change to Staging: POST /orders')
  expect(lastDraft(held).checks.passed).toBe(false)
  expect(state.entries.at(-1)).toMatchObject({ who: 'agent', asksToChange: true })

  const allowed = await send('Try it', [], { allowChanges: true })
  expect(orders).toEqual(['/orders'])
  expect(lastDraft(allowed).checks.passed).toBe(true)
  expect(state.entries.at(-1)).toMatchObject({ text: expect.stringContaining('1 of 1 example passed') })
}, 60_000)

it('gives the agent another go after a reply it can’t use', async () => {
  const { send, state } = chat()
  const wrong: ActionProposal = { ...price('42'), title: 'Invalid function name' }
  await send('Check a price', [
    { next: 'dance' },
    move('write', 'Wrote it', { action: wrong }),
    move('answer', 'I need more detail.'),
  ])
  expect(state.prompts.at(-1)).toMatch(/couldn’t be used[\s\S]*couldn’t be saved/)
  expect(state.entries.at(-1)).toEqual({ who: 'agent', text: 'I need more detail.' })
  expect(state.draftId).toBeNull()
})

it('never writes over a change made somewhere else while it works', async () => {
  const { extensions, send, state } = chat()
  await send('Check a price', [move('write', 'Wrote it', { action: price("Number(shown.replace('$', ''))") })])
  const mine = handler('// Changed by hand')
  await send('Ignore spaces', [move('write', 'Changed it', { action: price('Number(shown.trim())') })], {
    before: () =>
      extensions.saveDraftArtifact(state.draftId!, state.revision, {
        handlerSource: mine,
        examples: [{ name: 'Example 1', inputs: { product: 'Desk lamp', price: 42 } }],
      }),
  })
  expect(state.entries.at(-1)).toMatchObject({ text: expect.stringMatching(/changed somewhere else/) })
  expect((await extensions.readDraftArtifact(state.draftId!))?.handlerSource).toBe(mine)
}, 60_000)

it('stops when the person stops it, and keeps what it saved', async () => {
  const { extensions, send, state } = chat()
  const stop = new AbortController()
  await send('Check a price', [move('write', 'Wrote it', { action: price('Number(shown)') }), move('answer', 'Hi')], {
    signal: stop.signal,
    before: request => request === 2 && stop.abort(),
  })
  expect(state.entries.at(-1)).toMatchObject({ text: expect.stringMatching(/^Stopped\./) })
  expect((await extensions.readDraftArtifact(state.draftId!))?.handlerSource).toContain('Number(shown)')
}, 60_000)
