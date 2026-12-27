import { z } from 'zod'
import { flowBlockSchema, testCaseStepSchema } from '@/constants/form-opts/test-case-step-form-opts'

const id = z.string().min(1).max(256)
const title = z.string().trim().min(3).max(160)

export const scenarioDraftContentSchema = z
  .object({
    title,
    description: z.string().trim().max(4000),
    tagIds: z.array(id).max(64).default([]),
    steps: z
      .array(testCaseStepSchema.extend({ nodeId: id }))
      .max(128)
      .default([]),
    flowBlocks: z.array(flowBlockSchema).max(128).default([]),
  })
  .strict()
  .superRefine((content, context) => {
    const nodeIds = new Set(content.steps.map(step => step.nodeId))
    if (
      nodeIds.size !== content.steps.length ||
      new Set(content.flowBlocks.map(block => block.id)).size !== content.flowBlocks.length ||
      content.flowBlocks.some(block => block.nodeIds.length > 128 || block.nodeIds.some(node => !nodeIds.has(node)))
    ) {
      context.addIssue({ code: 'custom', message: 'The draft contains invalid step or group references.' })
    }
    if (JSON.stringify(content).length > 256_000)
      context.addIssue({ code: 'custom', message: 'The scenario draft is too large.' })
  })

export const saveScenarioDraftSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('create'),
      projectId: id,
      requestId: z.guid(),
      moduleId: id.optional(),
      suite: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('existing'), id }).strict(),
        z.object({ kind: z.literal('new'), name: title }).strict(),
      ]),
      content: scenarioDraftContentSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal('update'),
      projectId: id,
      draftId: z.guid(),
      version: z.number().int().positive(),
      content: scenarioDraftContentSchema,
    })
    .strict(),
])

export const publishManualScenarioDraftSchema = z
  .object({
    projectId: id,
    draftId: z.guid(),
    draftVersion: z.number().int().positive(),
    suiteId: id,
    requestId: z.guid(),
    reviewHash: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict()
