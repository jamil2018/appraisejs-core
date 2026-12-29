import { promises as fs } from 'node:fs'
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
    expect(generateStepDefinitionHandlerBoilerplate(definition())).toContain('Implement the reviewed behavior here.')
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
        'Import "node:fs" is not allowed by the declared runtime.',
        'Global "process" is not allowed.',
      ]),
    )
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
          examples: [expect.objectContaining({ error: 'Timed out after 1000ms.' })],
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
          examples: [expect.objectContaining({ error: 'Conformance was cancelled.' })],
        }),
      ]),
    )
  })
})
