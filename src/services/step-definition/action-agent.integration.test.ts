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
  title: 'Check a product price',
  description: '',
  sentence: 'the price of {product} should be {price}',
  kind: 'checks',
  inputs: [
    { name: 'product', type: 'string', description: 'Product name' },
    { name: 'price', type: 'number', description: 'Price' },
  ],
  examples: [
    [
      { input: 'product', value: 'Desk lamp' },
      { input: 'price', value: '42' },
    ],
  ],
  code: handler(`const card = page.getByRole('listitem').filter({ hasText: String(inputs.product) })
  const shown = await card.getByTestId('price').innerText()
  expect(${read}).toBe(inputs.price)`),
})
const order: ActionProposal = {
  ...price(''),
  title: 'Order',
  sentence: 'I order',
  kind: 'does',
  inputs: [],
  examples: [],
  code: handler(`await page.getByRole('button', { name: 'Order' }).click()
  await expect(page.getByRole('button', { name: 'Ordered' })).toBeVisible({ timeout: 2_000 })`),
}
const move = (next: ActionAgentMove['next'], message: string, extra: Partial<ActionAgentMove> = {}) => ({
  ...{ next, message, choices: [], path: '', action: null, summary: '' },
  ...extra,
})

/** A chat with an agent whose replies are written in the test. The pages, the drafts and the tries are real. */
function chat() {
  const state = {
    draftId: null as string | null,
    revision: 0,
    entries: [] as ActionChatEntry[],
    prompts: [] as string[],
  }
  const extensions = new StepDefinitionExtensionService(prisma, folder)
  const send = async (
    said: string,
    moves: object[],
    options: { allowChanges?: boolean; before?: (request: number) => unknown; signal?: AbortSignal } = {},
  ) => {
    const events: ActionChatEvent[] = []
    state.entries.push({ who: 'you', text: said })
    await replyInActionChat(
      prisma,
      {
        request: {
          ...target,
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
        ask: async prompt => {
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
    move('write', 'Wrote the sentence, the inputs and the code.', { action: price('Number(shown)') }),
    move('write', 'Changed the code to ignore the currency sign', {
      action: price("Number(shown.replace('$', ''))"),
      summary: 'It compares the number in the price.',
    }),
  ])

  expect(steps(events)).toEqual([
    { text: 'Opened /products on Staging in a separate browser', ok: true },
    { text: 'Wrote the sentence, the inputs and the code', ok: true },
    { text: expect.stringMatching(/^Tried it\. Example 1 failed: it expected 42, but found NaN/), ok: false },
    { text: 'Changed the code to ignore the currency sign', ok: true },
    { text: 'Tried it again. The example passed', ok: true },
  ])
  expect(state.entries.at(-1)).toEqual({ who: 'agent', text: 'It compares the number in the price.' })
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
}, 60_000)

it('gives the agent another go after a reply it can’t use', async () => {
  const { send, state } = chat()
  const wrong = { ...price('42'), sentence: 'the price should be {price' }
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
