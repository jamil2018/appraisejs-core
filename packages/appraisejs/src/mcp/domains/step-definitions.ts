import type { McpRegistryContext } from '../registry.js'
import { text, z } from '../shared.js'

const draftMutationSchema = {
  target: z.string().min(1).max(1024),
  draftId: z.string().uuid(),
  expectedRevision: z.number().int().positive(),
}

const agentDraftDefinitionSchema = z
  .object({
    schemaVersion: z.literal('1'),
    identity: z.object({
      id: z.string().regex(/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/),
      version: z.literal('1'),
      status: z.literal('draft'),
    }),
    provenance: z
      .object({
        creationMethod: z.literal('agent-command'),
        createdBy: z.string().trim().min(1).max(200),
        createdAt: z.string().datetime(),
      })
      .passthrough(),
    intent: z.object({}).passthrough(),
    inputs: z.array(z.unknown()),
    outputs: z.array(z.unknown()),
    human: z.object({}).passthrough(),
    agent: z.object({}).passthrough(),
    execution: z.object({ kind: z.enum(['operation', 'composition', 'reviewed-extension', 'unbound']) }).passthrough(),
    lifecycle: z.object({}).strict(),
  })
  .passthrough()

const reviewedArtifactSchema = z.object({
  handlerSource: z.string().min(1),
  examples: z.array(z.object({ name: z.string().min(1).max(200), inputs: z.record(z.string(), z.unknown()) })).max(20),
})

const reuseEvidenceSchema = z
  .object({
    indexHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    searchedAt: z.string().datetime(),
    journeyId: z.string().min(1).max(200).optional(),
    correlationId: z.string().regex(/^[a-zA-Z0-9._:-]{1,100}$/),
    candidateReferences: z
      .array(z.object({ id: z.string().min(1).max(200), version: z.string().min(1).max(40) }))
      .max(25),
    receiptId: z.string().uuid(),
    reuseJustification: z.string().trim().min(1).max(2_000),
  })
  .strict()

export function registerStepDefinitionOperations({ server, api }: McpRegistryContext): void {
  server.registerTool(
    'step_definition_draft_create',
    {
      description:
        'Create a non-executable agent-command Step Definition draft for target. First call step_search with target (and journeyId when working in a Journey), copy its exact reuseEvidence receipt, and add reuseJustification explaining why no ready match fits. Definition uses schemaVersion 1, draft identity at version 1, agent-command provenance, intent, inputs, outputs, human, agent, execution, and lifecycle fields. Returns id, revision, and reviewPath; no review or publication occurs.',
      inputSchema: {
        target: draftMutationSchema.target,
        definition: agentDraftDefinitionSchema,
        reuseEvidence: reuseEvidenceSchema,
      },
    },
    async ({ target, definition, reuseEvidence }) =>
      text(
        await api.request('step-definitions/drafts', {
          method: 'POST',
          body: JSON.stringify({ target, definition, reuseEvidence }),
        }),
      ),
  )

  server.registerTool(
    'step_definition_draft_read',
    {
      description:
        'Read one exact Step Definition draft and its separate reviewed-extension artifact. Pass target for project-bound drafts; omit only for existing unbound drafts.',
      inputSchema: { draftId: z.string().uuid(), target: draftMutationSchema.target.optional() },
    },
    async ({ draftId, target }) =>
      text(
        await api.request(`step-definitions/drafts/${draftId}${target ? `?target=${encodeURIComponent(target)}` : ''}`),
      ),
  )

  server.registerTool(
    'step_definition_draft_update',
    {
      description:
        'Revise target-bound draft definition metadata at the exact revision returned by create, read, or the previous mutation. Returns the new revision and reviewPath; ready definitions are never changed.',
      inputSchema: { ...draftMutationSchema, definition: agentDraftDefinitionSchema },
    },
    async ({ draftId, ...body }) =>
      text(
        await api.request(`step-definitions/drafts/${draftId}/update`, {
          method: 'POST',
          body: JSON.stringify(body),
        }),
      ),
  )

  for (const action of ['validate', 'preview'] as const)
    server.registerTool(
      `step_definition_draft_${action}`,
      {
        description: `${action} the target-bound Step Definition draft at exact expectedRevision; this does not review, publish, or authorize execution.`,
        inputSchema: draftMutationSchema,
      },
      async ({ draftId, ...body }) =>
        text(
          await api.request(`step-definitions/drafts/${draftId}/${action}`, {
            method: 'POST',
            body: JSON.stringify(body),
          }),
        ),
    )

  server.registerTool(
    'step_definition_draft_artifact_save',
    {
      description:
        'Save artifact {handlerSource, examples: [{name, inputs}]} as a separate reviewed-extension artifact for target at exact expectedRevision. Returns incremented revision; this does not approve or publish it.',
      inputSchema: { ...draftMutationSchema, artifact: reviewedArtifactSchema },
    },
    async ({ draftId, ...body }) =>
      text(
        await api.request(`step-definitions/drafts/${draftId}/artifact`, {
          method: 'POST',
          body: JSON.stringify(body),
        }),
      ),
  )

  server.registerTool(
    'step_definition_draft_compile',
    {
      description:
        'Compile and run bounded conformance for a saved target-bound reviewed-extension artifact at exact expectedRevision. Returns current revision; this does not review or publish.',
      inputSchema: draftMutationSchema,
    },
    async ({ draftId, ...body }) =>
      text(
        await api.request(`step-definitions/drafts/${draftId}/compile`, {
          method: 'POST',
          body: JSON.stringify(body),
        }),
      ),
  )
}
