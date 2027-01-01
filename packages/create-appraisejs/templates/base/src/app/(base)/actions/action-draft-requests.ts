import {
  closeActionEditorAction,
  createStepDefinitionDraftAction,
  openActionInEditorAction,
  publishStepDefinitionDraftAction,
  readStepDefinitionDraftAction,
  reviewStepDefinitionDraftAction,
  reviseStepDefinitionDraftAction,
  saveStepDefinitionDraftArtifactAction,
  tryStepDefinitionDraftAction,
  validateStepDefinitionDraftAction,
} from '@/actions/step-definition/step-definition-actions'
import { toast } from '@/hooks/use-toast'
import type { StepDraftOffer } from '@/services/conversation/editor-handoff'
import type { ActionEditor, ActionEditorChanges } from '@/types/action-editor'
import type { ActionResponse } from '@/types/form/actionHandler'
import type { ActionChecks, ActionTry } from '@/types/action-try'
import type { ActionTryTarget } from './action-try-panel'
import {
  canonicalDraftDefinitionJson,
  draftExamples,
  definitionOnly,
  restoreExpectations,
  type DraftDefinition,
} from '@/lib/step-definition/action-draft-definition'

export type DraftRecord = { id: string; revision: number; definition: DraftDefinition }

function requestError(response: ActionResponse) {
  return response.error ?? response.message ?? 'The request failed.'
}

function failed(title: string, response: ActionResponse) {
  toast({ title, description: requestError(response), variant: 'destructive' })
  return null
}

/** What a save would store. The hashes of checked code are left out, because every check changes them. */
export function draftFingerprint(definition: DraftDefinition, handlerSource: string) {
  const { execution } = definition
  const stored =
    execution.kind === 'reviewed-extension'
      ? { ...definition, execution: { ...execution, sourceHash: 'sha256:', compiledHash: 'sha256:' } }
      : definition
  return `${canonicalDraftDefinitionJson(stored as DraftDefinition)}\n${handlerSource}`
}

export async function saveDefinition(
  draft: DraftRecord | null,
  definition: DraftDefinition,
  offer?: StepDraftOffer,
): Promise<DraftRecord | null> {
  if (draft && canonicalDraftDefinitionJson(draft.definition) === canonicalDraftDefinitionJson(definition)) return draft
  const publicDefinition = definitionOnly(definition)
  const response = draft
    ? await reviseStepDefinitionDraftAction({
        draftId: draft.id,
        expectedRevision: draft.revision,
        definition: publicDefinition,
      })
    : await createStepDefinitionDraftAction(publicDefinition, ...(offer ? [offer] : []))
  if (!response.success) return failed('Draft not saved', response)
  const { id, revision } = response.data as { id: string; revision: number }
  return { id, revision, definition }
}

/** Saves the code. While the draft is open in another editor, what comes back is that editor's last save. */
export async function saveCode(draft: DraftRecord, handlerSource: string) {
  const response = await saveStepDefinitionDraftArtifactAction({
    draftId: draft.id,
    expectedRevision: draft.revision,
    editorSave: true,
    artifact: { handlerSource, examples: draftExamples(draft.definition) },
  })
  if (!response.success) return failed('Code not saved', response)
  const saved = response.data as { handlerSource: string; revision: number }
  return { draft: { ...draft, revision: saved.revision }, handlerSource: saved.handlerSource }
}

async function validateDraft(draftId: string): Promise<ActionChecks> {
  const response = await validateStepDefinitionDraftAction(draftId)
  const report = response.data as { valid?: boolean; blockers?: Array<{ message: string }> } | undefined
  if (response.success && report?.valid) return { diagnostics: [], passed: true, tries: [] }
  const blockers = report?.blockers?.map(blocker => blocker.message) ?? []
  return { diagnostics: blockers.length ? blockers : [requestError(response)], passed: false, tries: [] }
}

/** Runs the saved draft's examples. An action without its own code can only have its settings checked. */
export async function tryDraft(
  draft: DraftRecord,
  target: ActionTryTarget,
): Promise<{ draft: DraftRecord; checks: ActionChecks } | null> {
  const { execution } = draft.definition
  if (execution.kind !== 'reviewed-extension') return { draft, checks: await validateDraft(draft.id) }
  const response = await tryStepDefinitionDraftAction({
    draftId: draft.id,
    expectedRevision: draft.revision,
    ...(execution.runtime === 'browser' ? { target } : {}),
  })
  if (!response.success) return failed('Couldn’t try the action', response)
  const result = response.data as {
    revision: number
    diagnostics?: string[]
    conformance?: { passed?: boolean }
    tries?: ActionTry[]
  }
  const current = (await readStepDefinitionDraftAction(draft.id)).data as DraftRecord | undefined
  return {
    draft: {
      id: draft.id,
      revision: result.revision,
      definition:
        current && current.revision === result.revision
          ? restoreExpectations(current.definition, draft.definition.agent.examples)
          : draft.definition,
    },
    checks: {
      diagnostics: result.diagnostics ?? [],
      passed: result.conformance?.passed === true,
      tries: result.tries ?? [],
    },
  }
}

export async function publishDraft({ id: draftId, revision: expectedRevision }: DraftRecord) {
  const review = await reviewStepDefinitionDraftAction({ draftId, expectedRevision })
  if (!review.success) return failed('Not published', review)
  const publication = await publishStepDefinitionDraftAction({ draftId, expectedRevision })
  if (!publication.success) return failed('Not published', publication)
  return publication.data as { step: { id: string; version: string }; definitionHash: string }
}

export async function readEditorChanges(draftId: string): Promise<ActionEditorChanges | null> {
  const response = await fetch(`/api/actions/drafts/${draftId}/editor`, { cache: 'no-store' }).catch(() => null)
  return response?.ok ? ((await response.json()) as ActionEditorChanges) : null
}

export async function openDraftIn(draftId: string, editor: ActionEditor) {
  const response = await openActionInEditorAction({ draftId, editorId: editor.id })
  return response.success ? (response.data as ActionEditor) : failed(`${editor.name} didn’t open`, response)
}

export async function closeOtherEditor(draftId: string) {
  const response = await closeActionEditorAction(draftId)
  if (!response.success) failed('Still open in the other editor', response)
  return response.success
}
