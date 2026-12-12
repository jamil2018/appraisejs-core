import { z } from 'zod'

import { scenarioReferenceSchema } from './scenario-thread'

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const identifier = z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/)
const scenarioProposalScope = z
  .object({
    projectId: identifier,
    view: z.enum(['staged', 'working']),
    revision: digest,
    scenarioId: identifier,
  })
  .strict()
export type ScenarioProposalScope = z.infer<typeof scenarioProposalScope>

export const scenarioExpectedEdit = z.object({ step: digest, expected: z.string().min(1).max(160) }).strict()
export type ScenarioExpectedEdit = z.infer<typeof scenarioExpectedEdit>
export const scenarioPreviewRequest = z
  .object({
    scope: scenarioProposalScope,
    references: z.array(scenarioReferenceSchema).max(16),
    edit: scenarioExpectedEdit.optional(),
  })
  .strict()
export type ScenarioPreviewRequest = z.infer<typeof scenarioPreviewRequest>

const path = z.string().regex(/^appraise-playwright\/scenarios\/\d{3}\.cjs$/)
const line = z.number().int().positive().max(999_999_999)
const target = z
  .object({
    path,
    line,
    step: digest,
    operation: z.enum(['title', 'route']),
    expected: z.string().min(1).max(160),
  })
  .strict()
export type ScenarioProposalTarget = z.infer<typeof target>

const change = z
  .object({
    kind: z.enum(['assertion', 'metadata']),
    line,
    before: z.string().max(512),
    after: z.string().max(512),
  })
  .strict()
export const scenarioProposalResult = z.object({ path, changes: z.array(change).min(2).max(3) }).strict()
export type ScenarioProposalResult = z.infer<typeof scenarioProposalResult>

export const scenarioProposalPreview = z.discriminatedUnion('status', [
  z.object({ status: z.literal('verified'), targets: z.array(target).min(1).max(2) }).strict(),
  z.object({ status: z.literal('compiled'), proposal: scenarioProposalResult }).strict(),
  z.object({ status: z.literal('unsupported'), reason: z.enum(['selection', 'shared', 'edit', 'unchanged']) }).strict(),
  z.object({ status: z.enum(['stale', 'invalid', 'unavailable']) }).strict(),
])
export type ScenarioProposalPreview = z.infer<typeof scenarioProposalPreview>
