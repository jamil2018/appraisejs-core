import { readEffectiveDefaults } from '@/services/workspace-defaults/workspace-defaults-service'
import { environmentFirst, preferredEnvironment } from '@/lib/workspace-defaults/defaults'
import {
  listActionEditorsAction,
  listActionTryEnvironmentsAction,
  readStepDefinitionDraftAction,
  readStepDefinitionDraftArtifactAction,
} from '@/actions/step-definition/step-definition-actions'
import prisma from '@/config/db-config'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'
import { sharedTaskProviderDefault } from '@/lib/quality-journey/shared-task-provider-default'
import { readCurrentManagedJourneyProviderChoices } from '@/services/coordinator/app-managed-journey-provider-cache'
import { isChatGptReviewMode } from '@/services/provider-connection/chatgpt-connection-service'
import { StepDefinitionExtensionService } from '@/services/step-definition/step-definition-extension-service'
import type { ActionEditor } from '@/types/action-editor'
import type { ActionTryEnvironment } from './action-try-panel'
import type { ActionAgentSetup } from './use-action-chat'
import type { StepDefinitionEditorDraft } from './use-action-draft'

/** Who can do the work in Chat. Undefined when no project is open, or when this copy may not use AI providers. */
async function readAgentSetup(): Promise<ActionAgentSetup | undefined> {
  const project = isChatGptReviewMode() ? null : await requireActiveProjectForMutation().catch(() => null)
  if (!project || project.automationFramework === 'SELENIUM') return undefined
  const { availableModels, readiness, refreshing } = await readCurrentManagedJourneyProviderChoices({
    targetProjectId: project.id,
    returnTo: withProjectScope('/actions/create', project.id),
  })
  const selection = sharedTaskProviderDefault({ availableModels, readiness, refreshing })
  return { projectId: project.id, selection, setupNeeded: !selection && !refreshing }
}

/** What the create screen needs besides the draft: where to try the action and what to open its code in. */
export async function readActionEditorOptions() {
  const [environments, editors, agent, active] = await Promise.all([
    listActionTryEnvironmentsAction(),
    listActionEditorsAction(),
    readAgentSetup(),
    requireActiveProjectForMutation().catch(() => null),
  ])
  const projectId = active?.id
  const rows = (environments.data as ActionTryEnvironment[] | undefined) ?? []
  const defaults = projectId ? await readEffectiveDefaults(projectId) : {}
  return {
    agent,
    automationFramework: active?.automationFramework,
    editorKey: JSON.stringify([projectId, rows.map(row => row.id)]),
    environments: environmentFirst(rows, preferredEnvironment(rows, defaults, 'actionTrialEnvironmentId')),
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
  const extensions = new StepDefinitionExtensionService(prisma)
  const [{ editor }, initialChat] = await Promise.all([
    extensions.readEditorChanges(draftId),
    extensions.readDraftChat(draftId),
  ])
  return {
    initialChat: initialChat ?? undefined,
    initialEditor: editor,
    initialDraft: {
      ...(draft.data as StepDefinitionEditorDraft),
      artifact: artifact.success ? (artifact.data as StepDefinitionEditorDraft['artifact']) : null,
    },
  }
}
