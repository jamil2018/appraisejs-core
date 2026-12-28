import { memoryRef, type ReviewedPlan } from '@/lib/quality-journey/memory-scope'
import type { JourneyAutonomy } from '@/lib/quality-journey/autonomy'
import type { QualityJourneyRequirement } from '@/lib/quality-journey/requirement-values'
import type {
  ManagedWorkerEffort,
  ManagedWorkerModel,
  ManagedWorkerProvider,
} from '@/lib/quality-journey/managed-worker-preferences'
import {
  getBriefFileContext,
  withBriefFileContext,
  withoutBriefFileContext,
  type BriefFile,
  type JourneyRecordContext,
} from '@/lib/quality-journey/record-context'

export type IntakeState = {
  memoryPlan?: ReviewedPlan
  environmentId?: string
  routedHref?: string
  objective: string
  managedWorkerProvider: ManagedWorkerProvider
  managedWorkerModel?: ManagedWorkerModel | null
  managedWorkerEffort?: ManagedWorkerEffort | null
  autonomy: JourneyAutonomy
  attachedFile: BriefFile | null
  currentStep: number
  error: string | null
}

export type DraftSnapshot = {
  id: string
  status?: 'ACTIVE' | 'ARCHIVED' | 'CONFIRMED'
  version: number
  draftHash: string
  currentStep: number
  requirement: Partial<QualityJourneyRequirement>
  predecessorJourneyId?: string
  managedWorkerProvider?: ManagedWorkerProvider
  managedWorkerModel?: ManagedWorkerModel
  managedWorkerEffort?: ManagedWorkerEffort
}

export function actionId(prefix: string) {
  return `${prefix}:${crypto.randomUUID()}`
}

/** Retain earlier structured intent while editing only the free-text brief. */
export function buildBriefRequirement(
  values: IntakeState,
  saved?: DraftSnapshot['requirement'],
  recordContext?: JourneyRecordContext,
): QualityJourneyRequirement {
  const sourceContext = saved?.context ?? (recordContext ? JSON.stringify(recordContext) : undefined)
  const context = withBriefFileContext(withoutBriefFileContext(sourceContext), values.attachedFile)
  const savedWithoutContext = { ...saved }
  delete savedWithoutContext.context
  // A reopened draft must not silently carry a prior evidence selection into a different account.
  if (values.memoryPlan || saved?.includedScope?.some(memoryRef)) {
    const ordinary = saved?.includedScope?.filter(line => !memoryRef(line)) ?? []
    const lines = [...ordinary, ...(values.memoryPlan?.scope ?? [])]
    if (lines.length) savedWithoutContext.includedScope = lines
    else delete savedWithoutContext.includedScope
  }
  return {
    ...savedWithoutContext,
    ...(values.environmentId ? { environmentIds: [values.environmentId] } : {}),
    ...(context ? { context } : {}),
    objective: values.objective.trim(),
  }
}

export function initialIntakeState(draft?: DraftSnapshot): IntakeState {
  return {
    objective: draft?.requirement.objective ?? '',
    managedWorkerProvider: draft?.managedWorkerProvider ?? 'CHATGPT',
    managedWorkerModel: draft?.managedWorkerModel,
    managedWorkerEffort: draft?.managedWorkerEffort,
    autonomy: 'ASK',
    attachedFile: getBriefFileContext(draft?.requirement.context)?.file ?? null,
    currentStep: Math.min(draft?.currentStep ?? 0, 3),
    error: null,
  }
}

export function focusIntakeField(id: string) {
  requestAnimationFrame(() => document.getElementById(id)?.focus())
}
