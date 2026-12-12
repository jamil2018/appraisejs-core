import { z } from 'zod'

import { scenarioExpectedEdit, scenarioPreviewRequest, scenarioProposalResult } from './scenario-proposal'
import { eligibleExpectedValue } from './scenario-proposal-expected'
import { scenarioNoteSchema, type ScenarioNote } from './scenario-thread'

const digest = z.string().regex(/^[a-f0-9]{64}$/)
export const savedScenarioProposalId = z.string().uuid()
const notes = z
  .array(scenarioNoteSchema)
  .min(1)
  .max(16)
  .refine(list => new Set(list.map(note => note.id)).size === list.length)
const scope = scenarioPreviewRequest.shape.scope

export const saveScenarioProposalRequest = z
  .object({
    confirm: z.literal('save-local-proposal'),
    preview: scenarioPreviewRequest.required({ edit: true }),
    proposal: scenarioProposalResult,
    notes,
    addressed: savedScenarioProposalId.optional(),
  })
  .strict()
export type SaveScenarioProposalRequest = z.infer<typeof saveScenarioProposalRequest>

const portableDigest = z.string().regex(/^sha256:[a-f0-9]{64}$/)
const portableScript = z
  .object({
    compilerVersion: z.string().regex(/^[1-9][0-9]{0,3}$/),
    planHash: portableDigest,
    sourceHash: portableDigest,
  })
  .strict()

// The portable script takes its deployment target separately. These are source
// identities, not execution or target approval.
const savedPortableRevisions = z
  .object({
    profile: z.literal('appraise-portable-playwright/v1'),
    approvedContentHash: portableDigest,
    editedStepId: z.string().regex(/^[a-zA-Z0-9._:-]{1,200}$/),
    approved: portableScript,
    proposal: portableScript,
  })
  .strict()
  .refine(
    ({ approved, proposal }) => approved.planHash !== proposal.planHash && approved.sourceHash !== proposal.sourceHash,
  )
export type SavedPortableRevisions = z.infer<typeof savedPortableRevisions>

export const savedScenarioProposalVersion = 2

export const savedScenarioProposalPayload = z
  .object({
    version: z.literal(savedScenarioProposalVersion),
    scope,
    ancestry: z
      .object({
        gitSnapshot: digest,
        head: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
      })
      .strict(),
    title: z.string().min(1).max(2000),
    proposal: scenarioProposalResult,
    field: z.enum(['title', 'route']),
    expected: scenarioExpectedEdit.shape.expected,
    portableRevisions: savedPortableRevisions,
    notes,
    evidence: z
      .array(
        z
          .object({
            note: savedScenarioProposalId,
            lines: z
              .array(z.object({ line: z.number().int().positive(), text: z.string().max(2000) }).strict())
              .min(1)
              .max(20),
          })
          .strict(),
      )
      .max(16),
    addressed: savedScenarioProposalId.optional(),
  })
  .strict()
  .refine(
    ({ field, expected, proposal }) =>
      eligibleExpectedValue(field, expected) &&
      proposal.changes.some(
        change => change.kind === 'assertion' && change.after === '    const expected = ' + JSON.stringify(expected),
      ),
  )

export type SavedScenarioProposalPayload = z.infer<typeof savedScenarioProposalPayload>

export const saveScenarioProposalResponse = z.discriminatedUnion('status', [
  z.object({ status: z.literal('saved'), id: savedScenarioProposalId }).strict(),
  z.object({ status: z.enum(['stale', 'invalid', 'unavailable']) }).strict(),
])
export type SaveScenarioProposalResponse = z.infer<typeof saveScenarioProposalResponse>

export function notesForProposedChange(notes: ScenarioNote[], proposal: z.infer<typeof scenarioProposalResult>) {
  return notes.filter(
    ({ source }) =>
      source?.path === proposal.path &&
      source.anchor.side === 'new' &&
      proposal.changes.some(
        change =>
          change.kind === 'assertion' &&
          change.line >= source.anchor.line &&
          change.line <= (source.end ?? source.anchor.line),
      ),
  )
}

export const savedProposalsPath = '/collaboration/changes/proposals'
