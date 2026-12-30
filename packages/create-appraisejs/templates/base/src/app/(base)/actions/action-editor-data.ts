import {
  listActionEditorsAction,
  listActionTryEnvironmentsAction,
  readStepDefinitionDraftAction,
  readStepDefinitionDraftArtifactAction,
} from '@/actions/step-definition/step-definition-actions'
import prisma from '@/config/db-config'
import { StepDefinitionExtensionService } from '@/services/step-definition/step-definition-extension-service'
import type { ActionEditor } from '@/types/action-editor'
import type { ActionTryEnvironment } from './action-try-panel'
import type { StepDefinitionEditorDraft } from './use-action-draft'

/** What the create screen needs besides the draft: where to try the action and what to open its code in. */
export async function readActionEditorOptions() {
  const [environments, editors] = await Promise.all([listActionTryEnvironmentsAction(), listActionEditorsAction()])
  return {
    environments: (environments.data as ActionTryEnvironment[] | undefined) ?? [],
    editors: (editors.data as ActionEditor[] | undefined) ?? [],
  }
}

/** A saved draft with its code, or null when it was published or deleted. */
export async function readActionEditorDraft(draftId: string) {
  const [draft, artifact] = await Promise.all([
    readStepDefinitionDraftAction(draftId),
    readStepDefinitionDraftArtifactAction(draftId),
  ])
  if (!draft.success) return null
  const { editor } = await new StepDefinitionExtensionService(prisma).readEditorChanges(draftId)
  return {
    initialEditor: editor,
    initialDraft: {
      ...(draft.data as StepDefinitionEditorDraft),
      artifact: artifact.success ? (artifact.data as StepDefinitionEditorDraft['artifact']) : null,
    },
  }
}
