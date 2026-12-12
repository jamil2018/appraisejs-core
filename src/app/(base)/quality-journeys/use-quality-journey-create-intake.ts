'use client'

import { createElement, useCallback, useEffect, useReducer, useRef, useState, useTransition } from 'react'

import { Button } from '@/components/ui/button'
import { toast } from '@/hooks/use-toast'
import type { ChatReplySelection } from '@/lib/conversation/reply-selection'
import { getBriefFileContext, type JourneyRecordContext } from '@/lib/quality-journey/record-context'
import { hashQualityJourneyRequirementForBrowser } from '@/lib/quality-journey/requirement-browser'
import type { ActionResponse } from '@/types/form/actionHandler'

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

async function writeDepartingDraft(
  projectId: string,
  kind: 'create' | 'save',
  input: unknown,
): Promise<ActionResponse> {
  const body = JSON.stringify({ kind, input })
  const response = await fetch(`/api/quality-journeys/drafts?project=${encodeURIComponent(projectId)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    keepalive: new TextEncoder().encode(body).byteLength <= 60_000,
  })
  return response.json()
}

function warnBeforeUnload(event: BeforeUnloadEvent) {
  event.preventDefault()
  event.returnValue = ''
}

type BriefRevision = {
  requirement: ReturnType<typeof buildBriefRequirement>
  currentStep: IntakeState['currentStep']
  managedWorkerProvider: IntakeState['managedWorkerProvider']
  managedWorkerModel: IntakeState['managedWorkerModel']
  managedWorkerEffort: IntakeState['managedWorkerEffort']
}

export function useQualityJourneyCreateIntake({
  draft,
  predecessorJourneyId,
  conversationHref,
  preferredProvider,
  defaultSelection,
  projectId,
  push,
  refresh,
  recordContext,
}: {
  draft?: DraftSnapshot
  predecessorJourneyId?: string
  conversationHref?: string
  preferredProvider?: IntakeState['managedWorkerProvider']
  defaultSelection?: ChatReplySelection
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
  const saveQueue = useRef(Promise.resolve())
  const editRevision = useRef(0)
  const savedRevision = useRef(0)
  const conflictRef = useRef(false)
  const mounted = useRef(true)
  const confirmationRef = useRef<
    | {
        revision: number
        input: {
          draftId: string
          expectedVersion: number
          expectedDraftHash: string
          requirementHash: string
          templateVersionId?: string
        }
      }
    | undefined
  >(undefined)
  const [saveStatus, setSaveStatus] = useState<'idle' | 'dirty' | 'saving' | 'saved' | 'failed'>(
    draft ? 'saved' : 'idle',
  )
  const [saveConflict, setSaveConflict] = useState(false)
  const [isPending, startTransition] = useTransition()
  const requirement = buildBriefRequirement(state, draft?.requirement, recordContext)
  const snapshot = {
    requirement,
    currentStep: state.currentStep,
    managedWorkerProvider: state.managedWorkerProvider,
    managedWorkerModel: state.managedWorkerModel,
    managedWorkerEffort: state.managedWorkerEffort,
  }
  const latest = useRef(snapshot)
  latest.current = snapshot
  const canSaveDraft = Boolean(draftRef.current || requirement.objective || getBriefFileContext(requirement.context))
  const hasUnsavedBrief = canSaveDraft && editRevision.current !== savedRevision.current

  const downloadEdits = useCallback(() => {
    const blob = new Blob([JSON.stringify(latest.current, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'journey-brief-edits.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 0)
  }, [])

  const update = (patch: Partial<IntakeState>) => {
    editRevision.current += 1
    setSaveStatus('dirty')
    dispatch(patch)
  }

  const updateView = (patch: Partial<IntakeState>) => {
    dispatch(patch)
  }

  const enqueueSave = useCallback(
    function enqueueSave({
      departing = false,
      snapshot = latest.current,
    }: {
      departing?: boolean
      snapshot?: BriefRevision
    } = {}) {
      const {
        requirement: requirementToSave,
        currentStep: stepToSave,
        managedWorkerProvider: managedWorkerProviderToSave,
        managedWorkerModel: managedWorkerModelToSave,
        managedWorkerEffort: managedWorkerEffortToSave,
      } = snapshot
      const requestedRevision = editRevision.current
      const draftRequirement = draftRequirementForSave(requirementToSave)
      const operation = saveQueue.current
        .then(async () => {
          if (departing && requestedRevision === savedRevision.current) return true
          if (mounted.current) setSaveStatus('saving')
          let activeDraft = draftRef.current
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
            response = departing
              ? await writeDepartingDraft(projectId, 'create', pendingCreate.current)
              : await createQualityJourneyDraftAction(pendingCreate.current, projectId)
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
            response = departing
              ? await writeDepartingDraft(projectId, 'save', input)
              : await saveQualityJourneyDraftAction(input, projectId, true)
          }
          const saved = savedDraftFrom(response!)
          if (!saved) {
            conflictRef.current = response!.status === 409 || Boolean(response!.error?.includes('newer saved version'))
            if (mounted.current) {
              setSaveStatus('failed')
              setSaveConflict(conflictRef.current)
            }
            return false
          }
          draftRef.current = saved
          savedRevision.current = requestedRevision
          const isLatestEdit = editRevision.current === requestedRevision
          conflictRef.current = false
          if (mounted.current) setSaveStatus(isLatestEdit ? 'saved' : 'dirty')
          if (isLatestEdit && mounted.current) {
            setSaveConflict(false)
            const currentUrl = new URL(window.location.href)
            if (currentUrl.searchParams.has('assistant')) {
              currentUrl.searchParams.delete('assistant')
              window.history.replaceState(window.history.state, '', currentUrl)
            }
          }
          return isLatestEdit
        })
        .catch(() => {
          if (mounted.current) setSaveStatus('failed')
          return false
        })
      saveQueue.current = operation.then(() => undefined)
      return operation
    },
    [predecessorJourneyId, projectId],
  )

  useEffect(() => {
    mounted.current = true
    async function saveAfterLeaving() {
      const warnWhileSaving = (event: BeforeUnloadEvent) => warnBeforeUnload(event)
      window.addEventListener('beforeunload', warnWhileSaving)
      const stopWarning = () => window.removeEventListener('beforeunload', warnWhileSaving)
      if (await enqueueSave({ departing: true })) {
        stopWarning()
        refresh?.()
        return
      }
      const conflict = conflictRef.current
      const notification = toast({
        title: 'Couldn’t save your Journey brief',
        description:
          conflict && conversationHref
            ? 'Download your unsaved edits before closing this message.'
            : conflict
              ? 'A newer version is already saved.'
              : 'Retry to keep the changes you just made.',
        variant: 'destructive',
        duration: 0,
        onOpenChange: open => {
          if (!open) stopWarning()
        },
        action: createElement(
          Button,
          {
            size: 'sm',
            variant: 'outline',
            onClick: () => {
              if (conflict && conversationHref) {
                downloadEdits()
                return
              }
              stopWarning()
              notification?.dismiss()
              if (conflict) {
                draftRef.current = undefined
                idempotencyKey.current = actionId('quality-journey-draft')
                pendingCreate.current = undefined
                conflictRef.current = false
              }
              void saveAfterLeaving()
            },
          },
          conflict ? (conversationHref ? 'Download my edits' : 'Save as a new draft') : 'Retry save',
        ),
      })
    }
    return () => {
      mounted.current = false
      const { requirement } = latest.current
      if (editRevision.current === savedRevision.current) return
      if (!draftRef.current && !requirement.objective && !getBriefFileContext(requirement.context)) return
      void saveAfterLeaving()
    }
  }, [conversationHref, downloadEdits, enqueueSave, refresh])

  useEffect(() => {
    if (!hasUnsavedBrief) return
    function saveOnPageHide() {
      void enqueueSave({ departing: true })
    }
    window.addEventListener('beforeunload', warnBeforeUnload)
    window.addEventListener('pagehide', saveOnPageHide)
    return () => {
      window.removeEventListener('beforeunload', warnBeforeUnload)
      window.removeEventListener('pagehide', saveOnPageHide)
    }
  }, [hasUnsavedBrief, enqueueSave])

  async function verifyCurrentRequirement() {
    const revision = editRevision.current
    const snapshot = latest.current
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

  function submit(templateVersionId?: string) {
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
          confirmation.input.templateVersionId !== templateVersionId
        ) {
          const verified = await verifyCurrentRequirement()
          if (!verified) return
          const savedLatest = await enqueueSave({ snapshot: verified.snapshot })
          const activeDraft = draftRef.current
          if (!activeDraft || !savedLatest || saveConflict || editRevision.current !== verified.revision) {
            updateView({ error: 'Your brief has not been saved yet. Retry after it is saved.' })
            return
          }
          confirmation = {
            revision: verified.revision,
            input: {
              draftId: activeDraft.id,
              expectedVersion: activeDraft.version,
              expectedDraftHash: activeDraft.draftHash,
              requirementHash: verified.hash,
              ...(templateVersionId ? { templateVersionId } : {}),
            },
          }
          // Retain the exact request if the response is lost after confirmation commits.
          confirmationRef.current = confirmation
        }
        const response = await confirmQualityJourneyDraftAction(confirmation.input, projectId)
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
        if (conversationHref) {
          push(conversationHref)
          refresh?.()
        } else {
          push(`/quality-journeys/${journeyId}?project=${encodeURIComponent(projectId)}`)
        }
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

  function openProviderSetup(settingsHref: string) {
    startTransition(async () => {
      const revision = editRevision.current
      if (hasUnsavedBrief && !(await enqueueSave())) {
        updateView({ error: 'Save your brief before opening setup.' })
        return
      }
      if (revision !== editRevision.current) return
      const settings = new URL(settingsHref, window.location.origin)
      const saved = draftRef.current
      if (saved) {
        const returnTo = `/quality-journeys/drafts/${encodeURIComponent(saved.id)}?project=${encodeURIComponent(projectId)}`
        settings.searchParams.set('returnTo', conversationHref ?? returnTo)
      }
      push(`${settings.pathname}${settings.search}`)
    })
  }

  function saveAsNewDraft() {
    draftRef.current = undefined
    idempotencyKey.current = actionId('quality-journey-draft')
    pendingCreate.current = undefined
    setSaveConflict(false)
    void enqueueSave()
  }

  return {
    actions: { downloadEdits, enqueueSave, openProviderSetup, restore, saveAsNewDraft, submit },
    isPending,
    requirement,
    saveConflict,
    saveStatus: canSaveDraft ? saveStatus : 'idle',
    state,
    update,
    updateView,
  }
}
