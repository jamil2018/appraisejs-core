import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  builtInStepDefinitions,
  computeStepReferenceHash,
} from '../../../packages/cucumber-runtime/src/step-definitions'
import { compileAuthoredPortablePlaywright } from './authored-export-plan'

const saved = 'http://127.0.0.1:4000'
const locators = [
  { id: 'heading', name: 'Page heading 2', value: 'h2:visible >> nth=1' },
  { id: 'add', name: 'Add button', value: 'role=button[name="Add"]' },
  { id: 'cart', name: 'Cart', value: '#cart' },
  { id: 'login', name: 'Password', value: '#login' },
]

type Step = [id: string, inputs?: Record<string, unknown>]
function compile(...steps: Step[]) {
  const definitions = steps.map(([id]) => {
    const definition = builtInStepDefinitions.find(item => item.identity.id === id)!
    return { definition, step: { id, version: '1', definitionHash: computeStepReferenceHash(definition) } }
  })
  const invocations = steps.map(([, inputs = {}], index) => ({ step: definitions[index].step, inputs }))
  return compileAuthoredPortablePlaywright({
    invocations: invocations as Parameters<typeof compileAuthoredPortablePlaywright>[0]['invocations'],
    definitions,
    locators,
    baseUrls: [saved + '/'],
  })
}
const open: Step = ['browser.navigation.goto', { url: '/shop' }]
const contains = (expected: string, shouldContain: boolean): Step => [
  'browser.assertions.text-contains',
  { elementName: 'cart', shouldContain, elementText: expected },
]

describe('exporting a test that a person saved', { timeout: 30_000 }, () => {
  let directory: string
  let origin: string
  let changed = false
  const server = createServer((request, response) =>
    response.writeHead(200, { 'Content-Type': 'text/html' }).end(
      request.url === '/shop'
        ? `<title>Shop</title><h2>Menu</h2><h2>${changed ? 'Closed' : 'Fresh bread'} today</h2><button>Add</button>
           <p id="cart">Items: 0</p><script>document.querySelector('button').onclick = () => setTimeout(() => {
             document.querySelector('#cart').textContent = 'Items: 1' }, 200)</script>`
        : '<h2>Wrong page</h2>',
    ),
  )
  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'appraise-authored-export-'))
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  })
  afterAll(async () => {
    server.close()
    await rm(directory, { recursive: true, force: true })
  })
  async function run(source: string, allowChanges = '') {
    const file = path.join(directory, crypto.randomUUID() + '.cjs')
    await writeFile(file, source.replace('const timeoutMs = 15000', 'const timeoutMs = 3000'))
    const env = {
      ...process.env,
      NODE_PATH: path.resolve('node_modules'),
      APPRAISE_BASE_URL: origin,
      APPRAISE_ALLOW_CHANGES: allowChanges,
    }
    return new Promise<{ status: string; reason?: string; steps: { status: string }[] }>(resolve =>
      execFile(process.execPath, [file], { env }, (_, stdout) => resolve(JSON.parse(stdout))),
    )
  }

  it('checks the same heading on another address and notices when it changes', async () => {
    const { source, changesData } = compile(
      ['browser.navigation.goto', { url: saved + '/shop' }],
      ['browser.assertions.text', { target: 'heading', text: 'Fresh bread' }],
    )
    expect(source).not.toContain(saved)
    expect(changesData).toBe(false)
    expect(await run(source)).toMatchObject({ status: 'PASSED' })
    changed = true
    expect(await run(source)).toMatchObject({ status: 'FAILED', steps: [{ status: 'PASSED' }, { status: 'FAILED' }] })
    changed = false
  })

  it('runs a test that clicks only when changes are allowed, and accepts text the click left alone', async () => {
    const { source } = compile(
      open,
      ['browser.mouse.click', { target: 'add' }],
      contains('Items: 1', true),
      contains('Items: 0', false),
      [
        'browser.text.assertion.assert.element.equals.text',
        { elementName: 'add', shouldEqual: true, elementText: 'Add' },
      ],
    )
    expect(await run(source)).toMatchObject({ status: 'SKIPPED', reason: expect.stringContaining('clicks') })
    expect(await run(source, 'true')).toMatchObject({ status: 'PASSED' })
  })

  it.each<[string, Step[]]>([
    ['opens a page outside', [['browser.navigation.goto', { url: 'https://elsewhere.example/shop' }]]],
    ['can’t be exported yet', [open, ['browser.hover.hover', { elementName: 'add' }]]],
    ['no longer saved', [open, ['browser.assertions.text', { target: 'removed', text: 'Shop' }]]],
    ['looks like a password', [open, ['browser.forms.fill', { target: 'login', value: 'hunter2' }]]],
    ['looks like a password', [['browser.navigation.goto', { url: '/shop?token=abcdefgh1234' }]]],
    ['full site address', [open, ['browser.browser.assertion.assert.full.url', { expected: saved + '/shop' }]]],
    ['doesn’t open a page', [['browser.browser.assertion.assert.page.title', { expected: 'Shop' }]]],
  ])('says why it leaves out a test: %s', (reason, steps) => {
    expect(() => compile(...steps)).toThrow(reason)
  })
})
