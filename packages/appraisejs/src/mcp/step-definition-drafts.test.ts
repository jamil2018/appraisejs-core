import { describe, expect, it, vi } from 'vitest'

import { z } from './shared.js'
import { registerProjectOperations } from './domains/project.js'
import { registerStepDefinitionOperations } from './domains/step-definitions.js'
import type { McpRegistryContext } from './registry.js'

const draftId = '11111111-1111-4111-8111-111111111111'
const target = 'synthetic-project'
const agentDraft = {
  schemaVersion: '1',
  identity: { id: 'custom.synthetic.note', version: '1', status: 'draft' },
  provenance: {
    creationMethod: 'agent-command',
    createdBy: 'synthetic-agent',
    createdAt: '2026-12-21T00:00:00.000Z',
  },
  intent: {
    title: 'Note',
    description: 'Synthetic note',
    capabilities: ['browser.navigation'],
    searchTerms: [],
    examples: ['Note'],
  },
  inputs: [],
  outputs: [],
  human: {
    signature: 'I note a synthetic fact',
    keywordCompatibility: ['When'],
    parameterBindings: [],
    groupId: 'demo',
  },
  agent: { summary: 'Note', usageGuidance: 'Use for a synthetic note.', examples: [{ intent: 'Note', inputs: {} }] },
  execution: { kind: 'unbound' },
  lifecycle: {},
}
const reuseEvidence = {
  indexHash: `sha256:${'a'.repeat(64)}`,
  searchedAt: '2026-12-21T00:00:00.000Z',
  journeyId: 'synthetic-journey',
  correlationId: 'synthetic-search',
  candidateReferences: [],
  receiptId: '22222222-2222-4222-8222-222222222222',
  reuseJustification: 'The ready results do not cover this synthetic behavior.',
}

function draftTools() {
  const request = vi.fn(async () => ({ ok: true }))
  const tools = new Map<string, { inputSchema: z.ZodRawShape; handler: (input: never) => Promise<unknown> }>()
  const context = {
    server: {
      registerTool: (
        name: string,
        config: { inputSchema: z.ZodRawShape },
        handler: (input: never) => Promise<unknown>,
      ) => {
        tools.set(name, { inputSchema: config.inputSchema, handler })
      },
    },
    api: { request },
  } as unknown as McpRegistryContext
  registerStepDefinitionOperations(context)
  const call = async (name: string, input: Record<string, unknown>) => {
    const tool = tools.get(name)
    if (!tool) throw new Error(`Missing tool ${name}`)
    return tool.handler(z.object(tool.inputSchema).parse(input) as never)
  }
  return { tools, request, call }
}

describe('public Step Definition draft MCP tools', () => {
  it('can obtain target-scoped reuse evidence with or without Journey context', async () => {
    const request = vi.fn(async () => ({ reuseEvidence }))
    const tools = new Map<string, { inputSchema: z.ZodRawShape; handler: (input: never) => Promise<unknown> }>()
    registerProjectOperations({
      server: {
        registerTool: (
          name: string,
          config: { inputSchema: z.ZodRawShape },
          handler: (input: never) => Promise<unknown>,
        ) => {
          tools.set(name, { inputSchema: config.inputSchema, handler })
        },
      },
      api: { request },
    } as unknown as McpRegistryContext)
    const search = tools.get('step_search')!
    const call = async (input: Record<string, unknown>) =>
      search.handler(z.object(search.inputSchema).parse(input) as never)
    await call({ query: 'synthetic note', target, journeyId: 'synthetic-journey' })
    expect(request).toHaveBeenLastCalledWith(
      'step-definitions/search?query=synthetic%20note&parameterNames=&limit=5&surface=agent&target=synthetic-project&journeyId=synthetic-journey',
    )
    await call({ query: 'synthetic note', target })
    expect(request).toHaveBeenLastCalledWith(
      'step-definitions/search?query=synthetic%20note&parameterNames=&limit=5&surface=agent&target=synthetic-project',
    )
  })

  it('keeps only the six draft actions plus read and requires exact scoped reuse evidence on create', async () => {
    const { tools, request, call } = draftTools()
    expect([...tools.keys()]).toEqual([
      'step_definition_draft_create',
      'step_definition_draft_read',
      'step_definition_draft_update',
      'step_definition_draft_validate',
      'step_definition_draft_preview',
      'step_definition_draft_artifact_save',
      'step_definition_draft_compile',
    ])
    const create = z.object(tools.get('step_definition_draft_create')!.inputSchema)
    expect(create.safeParse({ target, definition: agentDraft, reuseEvidence }).success).toBe(true)
    expect(create.safeParse({ definition: agentDraft, reuseEvidence }).success).toBe(false)
    expect(
      create.safeParse({ target, definition: agentDraft, reuseEvidence: { ...reuseEvidence, journeyId: undefined } })
        .success,
    ).toBe(true)
    expect(
      create.safeParse({ target, definition: agentDraft, reuseEvidence: { ...reuseEvidence, planId: 'old-plan' } })
        .success,
    ).toBe(false)
    expect(
      create.safeParse({ target, definition: agentDraft, reuseEvidence: { ...reuseEvidence, reuseJustification: ' ' } })
        .success,
    ).toBe(false)
    expect(
      create.safeParse({
        target,
        definition: { ...agentDraft, provenance: { ...agentDraft.provenance, creationMethod: 'human-form' } },
        reuseEvidence,
      }).success,
    ).toBe(false)
    expect(
      create.safeParse({
        target,
        definition: { ...agentDraft, identity: { ...agentDraft.identity, version: '2' } },
        reuseEvidence,
      }).success,
    ).toBe(false)
    expect(
      create.safeParse({ target, definition: { ...agentDraft, lifecycle: { replacement: 'other' } }, reuseEvidence })
        .success,
    ).toBe(false)

    await call('step_definition_draft_create', { target, definition: agentDraft, reuseEvidence })
    expect(request).toHaveBeenCalledWith('step-definitions/drafts', {
      method: 'POST',
      body: JSON.stringify({ target, definition: agentDraft, reuseEvidence }),
    })
  })

  it('sends target and exact revision for every later action and preserves unbound read compatibility', async () => {
    const { tools, request, call } = draftTools()
    await call('step_definition_draft_read', { draftId, target })
    await call('step_definition_draft_read', { draftId })
    expect(request).toHaveBeenNthCalledWith(1, `step-definitions/drafts/${draftId}?target=${target}`)
    expect(request).toHaveBeenNthCalledWith(2, `step-definitions/drafts/${draftId}`)

    for (const [name, route, extra] of [
      ['step_definition_draft_update', 'update', { definition: agentDraft }],
      ['step_definition_draft_validate', 'validate', {}],
      ['step_definition_draft_preview', 'preview', {}],
      [
        'step_definition_draft_artifact_save',
        'artifact',
        { artifact: { handlerSource: 'export const handler = async () => ({})', examples: [] } },
      ],
      ['step_definition_draft_compile', 'compile', {}],
    ] as const) {
      const schema = z.object(tools.get(name)!.inputSchema)
      expect(schema.safeParse({ target, draftId, expectedRevision: 1, ...extra }).success).toBe(true)
      expect(schema.safeParse({ draftId, expectedRevision: 1, ...extra }).success).toBe(false)
      expect(schema.safeParse({ target, draftId, ...extra }).success).toBe(false)
      if (name === 'step_definition_draft_artifact_save')
        expect(schema.safeParse({ target, draftId, expectedRevision: 1 }).success).toBe(false)
      await call(name, { target, draftId, expectedRevision: 1, ...extra })
      expect(request).toHaveBeenLastCalledWith(`step-definitions/drafts/${draftId}/${route}`, {
        method: 'POST',
        body: JSON.stringify({ target, expectedRevision: 1, ...extra }),
      })
    }
  })
})
