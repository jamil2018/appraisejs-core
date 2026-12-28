'use client'
import type { AnalysisBrowserGrant } from '@/lib/quality-journey/analysis-browser'

import { useReducer, useRef, useTransition } from 'react'

import type { JourneyAutonomy } from '@/lib/quality-journey/autonomy'
import { withRegressions } from '@/lib/quality-journey/regression-scope'
import { toast } from '@/hooks/use-toast'
import type { ChatReplySelection } from '@/lib/conversation/reply-selection'
import { type JourneyRecordContext } from '@/lib/quality-journey/record-context'
import { hashQualityJourneyRequirementForBrowser } from '@/lib/quality-journey/requirement-browser'

import {
  confirmQualityJourneyDraftAction,
  createQualityJourneyDraftAction,
  restoreQualityJourneyDraftAction,
  saveQualityJourneyDraftAction,
} from './quality-journey-actions'
import {
  actionId,
  buildBriefRequirement,
  focusIntakeField,
  initialIntakeState,
  type DraftSnapshot,
  type IntakeState,
} from './quality-journey-create-form-shared'

function journeyIdFrom(response: Awaited<ReturnType<typeof confirmQualityJourneyDraftAction>>) {
  if (!response.success || !isRecord(response.data)) return null
  return stringProperty(response.data, 'journeyId')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function stringProperty(record: Record<string, unknown>, key: string) {
  const value = record[key]
  return typeof value === 'string' ? value : null
}

function savedDraftFrom(response: Awaited<ReturnType<typeof createQualityJourneyDraftAction>>) {
  if (!response.success || !isRecord(response.data) || !isRecord(response.data.draft)) return null
  const { draft } = response.data
  return typeof draft.id === 'string' && typeof draft.version === 'number' && typeof draft.draftHash === 'string'
    ? (draft as DraftSnapshot)
    : null
}

function draftRequirementForSave(requirement: ReturnType<typeof buildBriefRequirement>) {
  return Object.fromEntries(Object.entries(requirement).filter(([, value]) => value !== undefined && value !== ''))
}

type BriefRevision = {
  requirement: ReturnType<typeof buildBriefRequirement>
  currentStep: IntakeState['currentStep']
  managedWorkerProvider: IntakeState['managedWorkerProvider']
  managedWorkerModel: IntakeState['managedWorkerModel']
  managedWorkerEffort: IntakeState['managedWorkerEffort']
}

export type ChatJourneyOffer = {
  objective: string
  question: string
  prepareAction: () => Promise<{ success: true; draftId: string } | { success: false; error: string }>
}

export function useQualityJourneyCreateIntake({
  chatOffer,
  environmentId,
  draft,
  predecessorJourneyId,
  conversationHref,
  preferredProvider,
  defaultSelection,
  defaultAutonomy,
  projectId,
  push,
  refresh,
  recordContext,
}: {
  chatOffer?: ChatJourneyOffer
  environmentId?: string
  draft?: DraftSnapshot
  predecessorJourneyId?: string
  conversationHref?: string
  preferredProvider?: IntakeState['managedWorkerProvider']
  defaultSelection?: ChatReplySelection
  defaultAutonomy?: JourneyAutonomy
  projectId: string
  push: (href: string) => void
  refresh?: () => void
  recordContext?: JourneyRecordContext
}) {
  const [state, dispatch] = useReducer(
    (current: IntakeState, patch: Partial<IntakeState>) => ({ ...current, ...patch }),
    draft,
    initialDraft => {
      const initial = initialIntakeState(initialDraft)
      initial.environmentId = environmentId
      initial.autonomy = defaultAutonomy ?? 'ASK'
      if (!initialDraft && chatOffer) initial.objective = chatOffer.objective
      if (!initialDraft && !preferredProvider && defaultSelection) {
        return {
          ...initial,
          managedWorkerProvider: defaultSelection.provider,
          managedWorkerModel: defaultSelection.model,
        }
      }
      return preferredProvider && preferredProvider !== initial.managedWorkerProvider
        ? { ...initial, managedWorkerProvider: preferredProvider, managedWorkerModel: null, managedWorkerEffort: null }
        : initial
    },
  )
  const idempotencyKey = useRef(actionId('quality-journey-draft'))
  const draftRef = useRef<DraftSnapshot | undefined>(draft)
  const pendingCreate = useRef<
    | {
        idempotencyKey: string
        requirement: ReturnType<typeof draftRequirementForSave>
        currentStep: number
        managedWorkerProvider: IntakeState['managedWorkerProvider']
        managedWorkerModel?: IntakeState['managedWorkerModel']
        managedWorkerEffort?: IntakeState['managedWorkerEffort']
        predecessorJourneyId?: string
      }
    | undefined
  >(undefined)
  const editRevision = useRef(0)
  const confirmationRef = useRef<
    | {
        revision: number
        input: {
          draftId: string
          expectedVersion: number
          expectedDraftHash: string
          requirementHash: string
          templateVersionId?: string
          browserGrant: AnalysisBrowserGrant
          autonomy: JourneyAutonomy
        }
      }
    | undefined
  >(undefined)
  const [isPending, startTransition] = useTransition()
  const requirement = buildBriefRequirement(state, draft?.requirement, recordContext)
  const reviewArgs: [string?] = state.memoryPlan ? [state.memoryPlan.token] : []
  const snapshot = {
    requirement,
    currentStep: state.currentStep,
    managedWorkerProvider: state.managedWorkerProvider,
    managedWorkerModel: state.managedWorkerModel,
    managedWorkerEffort: state.managedWorkerEffort,
  }
  const latest = useRef(snapshot)
  latest.current = snapshot
  const update = (patch: Partial<IntakeState>) => {
    editRevision.current += 1
    dispatch({ memoryPlan: undefined, ...patch })
  }

  const updateView = (patch: Partial<IntakeState>) => {
    dispatch(patch)
  }

  async function prepareStart(snapshot: BriefRevision) {
    const {
      requirement: requirementToSave,
      currentStep: stepToSave,
      managedWorkerProvider: managedWorkerProviderToSave,
      managedWorkerModel: managedWorkerModelToSave,
      managedWorkerEffort: managedWorkerEffortToSave,
    } = snapshot
    const requestedRevision = editRevision.current
    const draftRequirement = draftRequirementForSave(requirementToSave)
    let activeDraft: Pick<DraftSnapshot, 'id' | 'version' | 'predecessorJourneyId'> | undefined = draftRef.current
    if (!activeDraft && chatOffer) {
      const result = await chatOffer.prepareAction()
      if (!result.success) {
        updateView({ error: result.error })
        return false
      }
      // Only the original offer may be edited here. A newer revision belongs to the saved form.
      activeDraft = { id: result.draftId, version: 1 }
    }
    let response: Awaited<ReturnType<typeof createQualityJourneyDraftAction>>
    if (!activeDraft) {
      pendingCreate.current ??= {
        idempotencyKey: idempotencyKey.current,
        requirement: draftRequirement,
        currentStep: stepToSave,
        managedWorkerProvider: managedWorkerProviderToSave,
        ...(managedWorkerModelToSave !== undefined ? { managedWorkerModel: managedWorkerModelToSave } : {}),
        ...(managedWorkerEffortToSave !== undefined ? { managedWorkerEffort: managedWorkerEffortToSave } : {}),
        ...(predecessorJourneyId ? { predecessorJourneyId } : {}),
      }
      // Recover an interrupted creation with the original request identity and payload.
      response = await createQualityJourneyDraftAction(pendingCreate.current, projectId)
      const created = savedDraftFrom(response)
      if (created) {
        draftRef.current = created
        const captured = pendingCreate.current
        pendingCreate.current = undefined
        if (
          JSON.stringify(captured.requirement) !== JSON.stringify(draftRequirement) ||
          captured.currentStep !== stepToSave ||
          captured.managedWorkerProvider !== managedWorkerProviderToSave ||
          captured.managedWorkerModel !== managedWorkerModelToSave ||
          captured.managedWorkerEffort !== managedWorkerEffortToSave
        )
          activeDraft = created
      }
    }
    if (activeDraft) {
      const input = {
        draftId: activeDraft.id,
        expectedVersion: activeDraft.version,
        requirement: draftRequirement,
        currentStep: stepToSave,
        managedWorkerProvider: managedWorkerProviderToSave,
        ...(managedWorkerModelToSave !== undefined ? { managedWorkerModel: managedWorkerModelToSave } : {}),
        ...(managedWorkerEffortToSave !== undefined ? { managedWorkerEffort: managedWorkerEffortToSave } : {}),
        ...(activeDraft.predecessorJourneyId ? { predecessorJourneyId: activeDraft.predecessorJourneyId } : {}),
      }
      response = await saveQualityJourneyDraftAction(input, projectId, true)
    }
    const saved = savedDraftFrom(response!)
    if (!saved) {
      updateView({
        error:
          response!.status === 409
            ? 'This brief changed. Reload before starting the Journey.'
            : (response!.error ?? 'Unable to prepare this Journey. Try again.'),
      })
      return false
    }
    draftRef.current = saved
    if (requestedRevision !== editRevision.current) {
      updateView({ error: 'Your brief changed. Review it before starting the Journey.' })
      return false
    }
    return true
  }

  async function verifyCurrentRequirement(prepare?: () => Promise<string[] | undefined>) {
    const revision = editRevision.current
    const original = latest.current
    const selected = prepare ? await prepare() : []
    if (!selected || editRevision.current !== revision) return
    const snapshot = { ...original, requirement: withRegressions(original.requirement, selected) }
    if ((snapshot.requirement.includedScope?.length ?? 0) > 128) {
      updateView({ error: 'Too many scope items. Review the selection and include fewer tests.' })
      return
    }
    let hash: string
    try {
      hash = await hashQualityJourneyRequirementForBrowser(snapshot.requirement)
    } catch {
      updateView({ error: 'Unable to verify this brief. Retry before creating the Journey.' })
      return
    }
    if (editRevision.current !== revision) {
      updateView({ error: 'Your brief changed while it was being verified. Review it before creating the Journey.' })
      return
    }
    return {
      revision,
      snapshot,
      hash,
    }
  }

  function submit(
    browserGrant: AnalysisBrowserGrant,
    templateVersionId?: string,
    prepare?: () => Promise<string[] | undefined>,
  ) {
    if (!requirement.objective) {
      updateView({ error: 'Describe what you want to validate before starting.' })
      focusIntakeField('quality-journey-objective')
      return
    }
    startTransition(async () => {
      try {
        let confirmation = confirmationRef.current
        if (
          !confirmation ||
          confirmation.revision !== editRevision.current ||
          confirmation.input.templateVersionId !== templateVersionId ||
          JSON.stringify(confirmation.input.browserGrant) !== JSON.stringify(browserGrant)
        ) {
          const verified = await verifyCurrentRequirement(prepare)
          if (!verified) return
          const savedLatest = await prepareStart(verified.snapshot)
          const activeDraft = draftRef.current
          if (!activeDraft || !savedLatest) return
          confirmation = {
            revision: verified.revision,
            input: {
              draftId: activeDraft.id,
              expectedVersion: activeDraft.version,
              expectedDraftHash: activeDraft.draftHash,
              requirementHash: verified.hash,
              ...(templateVersionId ? { templateVersionId } : {}),
              browserGrant,
              autonomy: state.autonomy,
            },
          }
          // Retain the exact request if the response is lost after confirmation commits.
          confirmationRef.current = confirmation
        }
        const response = await confirmQualityJourneyDraftAction(confirmation.input, projectId, ...reviewArgs)
        const journeyId = journeyIdFrom(response)
        if (!journeyId) {
          const message = response.error ?? 'Unable to start this Quality Journey.'
          updateView({ error: message })
          toast({ title: 'Journey could not start', description: message, variant: 'destructive' })
          return
        }
        const continuationError = isRecord(response.data) ? stringProperty(response.data, 'continuationError') : null
        toast({
          title: 'Journey started',
          description: continuationError ?? 'Appraise is preparing Analysis from your brief.',
        })
        const href = `/quality-journeys/${encodeURIComponent(journeyId)}?project=${encodeURIComponent(projectId)}`
        if (chatOffer) updateView({ routedHref: href })
        push(href)
      } catch {
        updateView({ error: 'The start response was interrupted. Retry to recover the same Journey.' })
      }
    })
  }

  function restore() {
    startTransition(async () => {
      const activeDraft = draftRef.current
      if (!activeDraft) return
      const response = await restoreQualityJourneyDraftAction(
        {
          draftId: activeDraft.id,
          expectedVersion: activeDraft.version,
        },
        projectId,
      )
      if (!response.success) {
        updateView({ error: response.error ?? 'Unable to restore this draft.' })
        return
      }
      if (conversationHref) refresh?.()
      else push(`/quality-journeys/drafts/${activeDraft.id}?project=${encodeURIComponent(projectId)}`)
    })
  }

  return {
    actions: { restore, submit },
    isPending,
    requirement,
    state,
    update,
    updateView,
  }
}
