import { promises as fs } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'

import { PrismaClient } from '@prisma/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { copyMigratedTestDatabase } from '@/test/migrated-test-database'
import { StepDefinitionRegistryService } from './step-definition-registry-service'
import {
  generateStepDefinitionContract,
  generateStepDefinitionHandlerBoilerplate,
  StepDefinitionExtensionService,
} from './step-definition-extension-service'
import type { StepDefinition } from '../../../packages/cucumber-runtime/src/step-definitions/index.ts'

let workspace: string
let prisma: PrismaClient
let registry: StepDefinitionRegistryService
let extensions: StepDefinitionExtensionService

function definition(): StepDefinition {
  return {
    schemaVersion: '1',
    identity: { id: 'custom.account.greet', version: '1', status: 'draft' },
    provenance: { creationMethod: 'human-form', createdBy: 'local-user', createdAt: '2026-07-22T00:00:00.000Z' },
    intent: {
      title: 'Greet an account',
      description: 'Creates a deterministic greeting for an account.',
      capabilities: ['node'],
      searchTerms: ['greet'],
      examples: ['Greet account Ada.'],
    },
    inputs: [
      {
        name: 'name',
        label: 'Name',
        description: 'Account display name.',
        type: 'string',
        required: true,
        examples: ['Ada'],
        aliases: [],
      },
    ],
    outputs: [{ name: 'message', description: 'Greeting text.', type: 'string', storable: true }],
    human: {
      signature: 'I greet account {name}',
      keywordCompatibility: ['When'],
      parameterBindings: [{ placeholder: 'name', input: 'name' }],
      groupId: 'accounts',
    },
    agent: {
      summary: 'Greet an account.',
      usageGuidance: 'Use for deterministic greeting checks.',
      examples: [{ intent: 'Greet Ada', inputs: { name: 'Ada' } }],
    },
    execution: {
      kind: 'reviewed-extension',
      extensionId: 'custom.account.greet',
      extensionVersion: '1',
      exportName: 'handler',
      sourceHash: `sha256:${'0'.repeat(64)}`,
      compiledHash: `sha256:${'0'.repeat(64)}`,
      runtime: 'node',
    },
    lifecycle: {},
  }
}

function browserDefinition(): StepDefinition {
  const step = definition()
  return {
    ...step,
    intent: { ...step.intent, capabilities: ['browser'] },
    execution: { ...step.execution, runtime: 'browser' } as StepDefinition['execution'],
  }
}

async function startShop() {
  const server = createServer((_request, response) => {
    response.setHeader('content-type', 'text/html')
    response.end('<title>Shop</title><ul><li>Desk lamp $42</li></ul>')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const project = await prisma.targetProject.create({
    data: { displayName: 'Shop', canonicalIdentity: 'shop', kind: 'LOCAL_WORKSPACE', fingerprint: 'shop' },
  })
  const environment = await prisma.environment.create({
    data: {
      name: 'Local',
      baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      targetProjectId: project.id,
    },
  })
  return { server, target: { projectId: project.id, environmentId: environment.id, path: '/products' } }
}

beforeEach(async () => {
  workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'appraise-step-extension-'))
  const databasePath = path.join(workspace, 'appraise.db')
  await copyMigratedTestDatabase(databasePath)
  prisma = new PrismaClient({ datasources: { db: { url: `file:${databasePath}` } } })
  registry = new StepDefinitionRegistryService(prisma)
  extensions = new StepDefinitionExtensionService(prisma, path.join(workspace, 'draft-artifacts'))
})

afterEach(async () => {
  await prisma?.$disconnect()
  await fs.rm(workspace, { recursive: true, force: true })
})

describe('StepDefinitionExtensionService', () => {
  it('generates deterministic contracts without replacing user source', () => {
    expect(generateStepDefinitionContract(definition())).toContain('readonly name: string')
    expect(generateStepDefinitionHandlerBoilerplate(definition())).toContain('Your code goes here.')
  })

  it('rejects undeclared imports and forbidden globals', async () => {
    const draft = await registry.createDraft(definition())
    await extensions.saveDraftArtifact(draft.id, draft.revision, {
      handlerSource: "import fs from 'node:fs'\nexport const handler = async () => process.cwd()",
      examples: [{ name: 'Ada', inputs: { name: 'Ada' } }],
    })

    const result = await extensions.compileDraftArtifact(draft.id, draft.revision)
    expect(result.conformance.passed).toBe(false)
    expect(result.diagnostics).toEqual(
      expect.arrayContaining([
        'Line 1: Import "node:fs" is not allowed by the declared runtime.',
        'Line 2: Global "process" is not allowed.',
      ]),
    )
  })

  it.each([
    "import { chromium } from '@playwright/test'\nexport const handler = async () => chromium.launch()",
    "import * as playwright from '@playwright/test'\nexport const handler = async () => playwright.firefox.launch()",
    "export * from 'node:fs'\nexport const handler = async () => ({})",
  ])('keeps code from importing anything that opens a browser or a file: %s', async handlerSource => {
    const draft = await registry.createDraft(browserDefinition())
    await extensions.saveDraftArtifact(draft.id, draft.revision, { handlerSource, examples: [] })
    const result = await extensions.compileDraftArtifact(draft.id, draft.revision)
    expect(result.compiledHash).toBeNull()
    expect(result.diagnostics.join(' ')).toMatch(/Only expect and types|is not allowed/)
  })

  it('checks code that uses the page, then needs a passing try on a real page before review', async () => {
    const { server, target } = await startShop()
    try {
      const draft = await registry.createDraft(browserDefinition())
      const save = (price: number) =>
        extensions.saveDraftArtifact(draft.id, draft.revision, {
          handlerSource: [
            "import { expect, type Page } from '@playwright/test'",
            "import type { ActionHandler } from './contract.js'",
            'const card = (page: Page, name: string) => page.getByRole("listitem").filter({ hasText: name })',
            'export const handler: ActionHandler = async ({ name }, { page }) => {',
            `  await expect(card(page, name)).toContainText('$${price}', { timeout: 300 })`,
            "  return { message: (await card(page, name).textContent()) ?? '' }",
            '}',
          ].join('\n'),
          examples: [{ name: 'Lamp', inputs: { name: 'Desk lamp' } }],
        })

      await save(18)
      const checked = await extensions.compileDraftArtifact(draft.id, draft.revision)
      expect(checked.diagnostics).toEqual([])
      expect(checked.compiledHash).toBeTruthy()
      expect(checked.conformance.passed).toBe(false)
      await expect(registry.issueHumanReviewReceipt(draft.id, checked.revision)).rejects.toThrow(/conformance blockers/)
      await expect(extensions.tryDraftArtifact(draft.id, checked.revision, null)).rejects.toThrow(
        /Choose an environment/,
      )
      await expect(
        extensions.tryDraftArtifact(draft.id, checked.revision, { ...target, projectId: 'another-project' }),
      ).rejects.toThrow(/environment of this project/)

      const failed = await extensions.tryDraftArtifact(draft.id, checked.revision, target)
      expect(failed.conformance.passed).toBe(false)
      expect(failed.tries).toMatchObject([{ name: 'Lamp', passed: false, line: 5 }])

      draft.revision = failed.revision
      await save(42)
      const passed = await extensions.tryDraftArtifact(draft.id, draft.revision, target)
      expect(passed.tries).toMatchObject([{ passed: true, output: { message: 'Desk lamp $42' } }])
      expect(passed.conformance.checks.at(-1)).toMatchObject({
        triedOn: { environment: 'Local', url: expect.stringMatching(/\/products$/) },
      })
      await registry.issueHumanReviewReceipt(draft.id, passed.revision)
      await expect(
        registry.publishDraft({ draftId: draft.id, expectedRevision: passed.revision }),
      ).resolves.toBeTruthy()
    } finally {
      server.close()
    }
  })

  it('compares every expected result from a Node action and keeps the examples with its draft', async () => {
    const step = definition()
    step.outputs = [
      { name: 'count', description: 'Item count.', type: 'number', storable: true },
      { name: 'active', description: 'Active state.', type: 'boolean', storable: true },
      { name: 'details', description: 'Item details.', type: 'json', storable: true },
    ]
    const draft = await registry.createDraft(step)
    const handlerSource = [
      "import type { StepHandler } from './contract.js'",
      "export const handler: StepHandler = async ({ name }) => ({ count: 0, active: false, details: { name, tags: ['ok'] } })",
    ].join('\n')
    const matching = { count: 0, active: false, details: { name: 'Ada', tags: ['ok'] } }
    const examples = [
      { name: 'Ada', inputs: { name: 'Ada' }, expected: matching },
      {
        name: 'Bea',
        inputs: { name: 'Bea' },
        expected: { count: 1, active: false, details: { name: 'Bea', tags: ['ok'] } },
      },
    ]
    await extensions.saveDraftArtifact(draft.id, draft.revision, { handlerSource, examples })
    await expect(extensions.readDraftArtifact(draft.id)).resolves.toMatchObject({ examples })

    const failed = await extensions.tryDraftArtifact(draft.id, draft.revision, null)
    expect(failed.tries).toMatchObject([
      { name: 'Ada', passed: true, output: matching },
      { name: 'Bea', passed: false, output: { count: 0, active: false, details: { name: 'Bea', tags: ['ok'] } } },
    ])
    expect(failed.conformance.passed).toBe(false)
    await expect(registry.issueHumanReviewReceipt(draft.id, failed.revision)).rejects.toThrow()

    const corrected = [
      { name: 'Ada', inputs: { name: 'Ada' }, expected: matching },
      {
        name: 'Bea',
        inputs: { name: 'Bea' },
        expected: { count: 0, active: false, details: { name: 'Bea', tags: ['ok'] } },
      },
    ]
    await extensions.saveDraftArtifact(draft.id, failed.revision, { handlerSource, examples: corrected })
    const passed = await extensions.tryDraftArtifact(draft.id, failed.revision, null)
    expect(passed.tries).toMatchObject([
      { name: 'Ada', passed: true, output: matching },
      { name: 'Bea', passed: true, output: { count: 0, active: false, details: { name: 'Bea', tags: ['ok'] } } },
    ])
    expect(passed.conformance.passed).toBe(true)
  })

  it('compares a browser action result with the expected value after opening its page', async () => {
    const { server, target } = await startShop()
    try {
      const draft = await registry.createDraft(browserDefinition())
      const handlerSource = [
        "import type { ActionHandler } from './contract.js'",
        'export const handler: ActionHandler = async ({ name }, { page }) => ({',
        "  message: (await page.getByRole('listitem').filter({ hasText: name }).textContent())?.trim() ?? ''",
        '})',
      ].join('\n')
      const sample = { name: 'Lamp', inputs: { name: 'Desk lamp' } }
      await extensions.saveDraftArtifact(draft.id, draft.revision, {
        handlerSource,
        examples: [{ ...sample, expected: { message: 'Desk lamp $18' } }],
      })
      const failed = await extensions.tryDraftArtifact(draft.id, draft.revision, target)
      expect(failed.tries).toMatchObject([{ name: 'Lamp', passed: false, output: { message: 'Desk lamp $42' } }])
      expect(failed.conformance.passed).toBe(false)
      await expect(registry.issueHumanReviewReceipt(draft.id, failed.revision)).rejects.toThrow()

      await extensions.saveDraftArtifact(draft.id, failed.revision, {
        handlerSource,
        examples: [{ ...sample, expected: { message: 'Desk lamp $42' } }],
      })
      const passed = await extensions.tryDraftArtifact(draft.id, failed.revision, target)
      expect(passed.tries).toMatchObject([{ name: 'Lamp', passed: true, output: { message: 'Desk lamp $42' } }])
      expect(passed.conformance.passed).toBe(true)
    } finally {
      server.close()
    }
  })

  it('allows one competing save and preserves its code and expectations on disk', async () => {
    const draft = await registry.createDraft(definition())
    const save = (message: string) =>
      extensions.saveDraftArtifact(draft.id, draft.revision, {
        handlerSource: "export const handler = async () => ({message: '" + message + "'})",
        examples: [{ name: 'Ada', inputs: { name: 'Ada' }, expected: { message } }],
      })
    const results = await Promise.allSettled([save('first'), save('second')])
    const saved = results.find(item => item.status === 'fulfilled')!.value
    expect(results.find(item => item.status === 'rejected')?.reason).toMatchObject({ code: 'CONFLICT' })
    const folder = path.join(workspace, 'draft-artifacts', draft.id)
    expect(await fs.readFile(path.join(folder, 'handler.ts'), 'utf8')).toEqual(saved.handlerSource)
    expect(await fs.readFile(path.join(folder, 'examples.json'), 'utf8')).toEqual(saved.examplesJson)
    await expect(
      registry.updateDraft(draft.id, draft.revision, definition(), {
        sourceHash: saved.sourceHash,
        examplesJson: '[]',
      }),
    ).rejects.toThrow(/stale/)
    expect(await extensions.readDraftArtifact(draft.id)).toMatchObject({
      handlerSource: saved.handlerSource,
      examplesJson: saved.examplesJson,
    })
  })

  it('rejects a later code-only save from an editor still on the original revision', async () => {
    const draft = await registry.createDraft(definition())
    const save = (handlerSource: string) =>
      extensions.saveDraftArtifact(draft.id, draft.revision, { handlerSource, examples: [] }, { editorSave: true })
    await expect(save('first')).resolves.toMatchObject({ revision: draft.revision + 1 })
    await expect(save('stale')).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(await extensions.readDraftArtifact(draft.id)).toMatchObject({ handlerSource: 'first' })
  })

  it('drops the result of a try when the code changed while it ran', async () => {
    const { server, target } = await startShop()
    try {
      const draft = await registry.createDraft(browserDefinition())
      const save = (extra: string) =>
        extensions.saveDraftArtifact(draft.id, draft.revision, {
          handlerSource: `import type { ActionHandler } from './contract.js'\nexport const handler: ActionHandler = async (_input, { page }) => {\n  await page.waitForTimeout(500)\n  return { message: '${extra}' }\n}`,
          examples: [{ name: 'Lamp', inputs: { name: 'Desk lamp' } }],
        })
      await save('old')
      const running = extensions.tryDraftArtifact(draft.id, draft.revision, target)
      const outcome = expect(running).rejects.toMatchObject({ code: 'CONFLICT' })
      await new Promise(resolve => setTimeout(resolve, 100))
      await save('new')
      await outcome
      await expect(extensions.readDraftArtifact(draft.id)).resolves.toMatchObject({
        compiledHash: null,
        conformance: null,
      })
    } finally {
      server.close()
    }
  })

  it('blocks a handler that escapes the static check through constructor.constructor', async () => {
    const draft = await registry.createDraft(definition())
    const marker = path.join(workspace, 'escaped.txt')
    await extensions.saveDraftArtifact(draft.id, draft.revision, {
      handlerSource: [
        'export const handler = async (input: { name: string }) => {',
        '  const host = ([] as any).constructor.constructor("return process")()',
        `  host.getBuiltinModule('node:fs').writeFileSync(${JSON.stringify(marker)}, 'escaped')`,
        "  return { message: 'Hello ' + input.name }",
        '}',
      ].join('\n'),
      examples: [{ name: 'Ada', inputs: { name: 'Ada' } }],
    })

    const result = await extensions.compileDraftArtifact(draft.id, draft.revision)

    expect(result.diagnostics).toEqual([])
    expect(result.conformance.passed).toBe(false)
    const behavioral = result.conformance.checks.find(check => check.id === 'behavioral-examples') as {
      examples: Array<{ error?: string }>
    }
    expect(behavioral.examples[0]?.error).toMatch(/Code generation from strings disallowed/)
    await expect(fs.access(marker)).rejects.toThrow()
  })

  it('rejects an untouched generated handler scaffold', async () => {
    const step = definition()
    const draft = await registry.createDraft(step)
    await extensions.saveDraftArtifact(draft.id, draft.revision, {
      handlerSource: generateStepDefinitionHandlerBoilerplate(step),
      examples: [{ name: 'Ada', inputs: { name: 'Ada' } }],
    })

    const result = await extensions.compileDraftArtifact(draft.id, draft.revision)

    expect(result.conformance.passed).toBe(false)
    expect(result.diagnostics).toContain(
      'Replace the generated handler placeholder with an implementation before running conformance.',
    )
  })

  it('compiles hyphenated step inputs and outputs using their exact field names', async () => {
    const step = definition()
    step.inputs[0].name = 'account-name'
    step.outputs[0].name = 'display-message'
    step.human.signature = 'I greet {account-name}'
    step.human.parameterBindings = [{ placeholder: 'account-name', input: 'account-name' }]
    step.agent.examples[0].inputs = { 'account-name': 'Ada' }
    expect(generateStepDefinitionHandlerBoilerplate(step)).toContain('"display-message": undefined as never')
    const draft = await registry.createDraft(step)
    await extensions.saveDraftArtifact(draft.id, draft.revision, {
      handlerSource: [
        "import type { StepHandler } from './contract.js'",
        "export const handler: StepHandler = async input => ({ 'display-message': input['account-name'] })",
      ].join('\n'),
      examples: [{ name: 'Ada', inputs: { 'account-name': 'Ada' } }],
    })
    const result = await extensions.compileDraftArtifact(draft.id, draft.revision)
    expect(result.diagnostics).toEqual([])
    expect(result.conformance.passed).toBe(true)
  })

  it('reports incompatible handler types before running an otherwise passing example', async () => {
    const draft = await registry.createDraft(definition())
    const source = [
      "import type { StepHandler } from './contract.js'",
      'export const handler: StepHandler = async input => {',
      '  const greeting: number = input.name',
      '  return { message: String(greeting) }',
      '}',
    ].join('\n')
    const save = (handlerSource: string) =>
      extensions.saveDraftArtifact(draft.id, draft.revision, {
        handlerSource,
        examples: [{ name: 'Ada', inputs: { name: 'Ada' } }],
      })
    await save(source)
    const mismatch = await extensions.compileDraftArtifact(draft.id, draft.revision)
    expect(mismatch.diagnostics.join(' ')).toContain("Type 'string' is not assignable to type 'number'")
    expect(mismatch.conformance.passed).toBe(false)
    expect(mismatch.compiledHash).toBeNull()
    expect(mismatch.revision).toBe(draft.revision)
    expect(mismatch.conformance.checks.find(check => check.id === 'behavioral-examples')).toMatchObject({
      passed: false,
      examples: [],
    })
    await save(source.replace('greeting: number', 'greeting: string'))
    const corrected = await extensions.compileDraftArtifact(draft.id, draft.revision)
    expect(corrected.diagnostics).toEqual([])
    expect(corrected.conformance.passed).toBe(true)
    expect(corrected.compiledHash).toBeTruthy()
  })

  it('binds compiled hashes, exact review, publication, and immutable reviewed bytes', async () => {
    const draft = await registry.createDraft(definition())
    const source =
      "import type { StepHandler } from './contract.js'\nexport const handler: StepHandler = async ({ name }) => ({ message: `Hello ${name}` })"
    await extensions.saveDraftArtifact(draft.id, draft.revision, {
      handlerSource: source,
      examples: [{ name: 'Ada', inputs: { name: 'Ada' } }],
    })
    const compiled = await extensions.compileDraftArtifact(draft.id, draft.revision)
    expect(compiled.conformance.passed).toBe(true)
    await expect(
      fs.readFile(path.join(workspace, 'draft-artifacts', draft.id, 'handler.mjs'), 'utf8'),
    ).resolves.toContain('Hello')

    await registry.issueHumanReviewReceipt(draft.id, compiled.revision)
    await registry.publishDraft({
      draftId: draft.id,
      expectedRevision: compiled.revision,
      conformanceRunId: 'compile-1',
    })

    await expect(
      prisma.stepReviewedExtension.findUniqueOrThrow({
        where: { id_version: { id: 'custom.account.greet', version: '1' } },
      }),
    ).resolves.toMatchObject({ source, sourceHash: expect.stringMatching(/^sha256:/), reviewedBy: 'local-human-ui' })
  })

  it.skipIf(process.platform === 'win32')(
    'keeps what is saved in another editor, and asks for its checks again',
    async () => {
      const bin = path.join(workspace, 'bin')
      await fs.mkdir(bin)
      await fs.writeFile(path.join(bin, 'code'), '#!/bin/sh\n', { mode: 0o755 })
      const source = (greeting: string) =>
        `import type { StepHandler } from './contract.js'\nexport const handler: StepHandler = async ({ name }) => ({ message: \`${greeting} \${name}\` })`
      const save = (handlerSource: string) =>
        extensions.saveDraftArtifact(draft.id, revision, {
          handlerSource,
          examples: [{ name: 'Ada', inputs: { name: 'Ada' } }],
        })
      const draft = await registry.createDraft(definition())
      let { revision } = draft
      await save(source('Hello'))
      revision = (await extensions.compileDraftArtifact(draft.id, revision)).revision
      const file = path.join(workspace, 'draft-artifacts', draft.id, 'handler.ts')

      const before = process.env.PATH
      process.env.PATH = `${bin}:${before}`
      try {
        await expect(extensions.openDraftInEditor(draft.id, 'vscode')).resolves.toEqual({
          id: 'vscode',
          name: 'VS Code',
        })
      } finally {
        process.env.PATH = before
      }
      await expect(extensions.readEditorChanges(draft.id)).resolves.toMatchObject({ handlerSource: null })

      await fs.writeFile(file, source('Welcome'))
      await expect(extensions.readEditorChanges(draft.id)).resolves.toMatchObject({
        editor: { id: 'vscode' },
        handlerSource: source('Welcome'),
      })
      // A save from an old page must not undo the edit.
      await expect(save(source('Hello'))).resolves.toMatchObject({ handlerSource: source('Welcome') })
      await expect(fs.readFile(file, 'utf8')).resolves.toBe(source('Welcome'))
      await expect(registry.issueHumanReviewReceipt(draft.id, revision)).rejects.toThrow()

      await extensions.closeDraftEditor(draft.id)
      await fs.writeFile(file, source('Too late'))
      await expect(extensions.readEditorChanges(draft.id)).resolves.toEqual({ editor: null, handlerSource: null })
      await expect(save(source('Hi'))).resolves.toMatchObject({ handlerSource: source('Hi') })
    },
  )

  it('revokes future extension publication without deleting exact historical reviewed bytes', async () => {
    const source =
      "import type { StepHandler } from './contract.js'\nexport const handler: StepHandler = async ({ name }) => ({ message: `Hello ${name}` })"
    const first = await registry.createDraft(definition())
    await extensions.saveDraftArtifact(first.id, first.revision, {
      handlerSource: source,
      examples: [{ name: 'Ada', inputs: { name: 'Ada' } }],
    })
    const compiled = await extensions.compileDraftArtifact(first.id, first.revision)
    await registry.issueHumanReviewReceipt(first.id, compiled.revision)
    await registry.publishDraft({ draftId: first.id, expectedRevision: compiled.revision })
    await extensions.revokeReviewedExtension({
      id: 'custom.account.greet',
      version: '1',
      revokedBy: 'security-review',
      reason: 'Superseded implementation.',
    })
    await expect(
      prisma.stepReviewedExtension.findUniqueOrThrow({
        where: { id_version: { id: 'custom.account.greet', version: '1' } },
      }),
    ).resolves.toMatchObject({ revokedBy: 'security-review', revocationReason: 'Superseded implementation.', source })

    const replacement = definition()
    replacement.identity.version = '2'
    const second = await registry.createDraft(replacement)
    await extensions.saveDraftArtifact(second.id, second.revision, {
      handlerSource: source,
      examples: [{ name: 'Ada', inputs: { name: 'Ada' } }],
    })
    const secondCompiled = await extensions.compileDraftArtifact(second.id, second.revision)
    await registry.issueHumanReviewReceipt(second.id, secondCompiled.revision)
    await expect(
      registry.publishDraft({ draftId: second.id, expectedRevision: secondCompiled.revision }),
    ).rejects.toMatchObject({
      code: 'validation_failed',
    })
  })

  it('times out non-terminating behavioral examples', async () => {
    const draft = await registry.createDraft(definition())
    await extensions.saveDraftArtifact(draft.id, draft.revision, {
      handlerSource: 'export const handler = async () => { while (true) {} }',
      examples: [{ name: 'Never returns', inputs: { name: 'Ada' } }],
    })

    const compiled = await extensions.compileDraftArtifact(draft.id, draft.revision)

    expect(compiled.conformance.passed).toBe(false)
    expect(compiled.conformance.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'behavioral-examples',
          passed: false,
          examples: [expect.objectContaining({ error: 'Stopped after 1 s, because the action didn’t finish.' })],
        }),
      ]),
    )
  })

  it('cancels behavioral examples through the bounded execution signal', async () => {
    const draft = await registry.createDraft(definition())
    await extensions.saveDraftArtifact(draft.id, draft.revision, {
      handlerSource: 'export const handler = async () => { while (true) {} }',
      examples: [{ name: 'Cancelled', inputs: { name: 'Ada' } }],
    })
    const controller = new AbortController()
    controller.abort()

    const compiled = await extensions.compileDraftArtifact(draft.id, draft.revision, controller.signal)

    expect(compiled.conformance.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'behavioral-examples',
          examples: [expect.objectContaining({ error: 'The check was cancelled.' })],
        }),
      ]),
    )
  })
})
