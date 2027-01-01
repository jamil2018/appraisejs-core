import { z } from 'zod'
import { nativeFlowEvidenceSchema, type NativeFlowEvidence } from './native-scenario-flow'

const id = z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/)
export const flowSkipReceiptSchema = z.object({ stepId: id, reason: z.enum(['branch', 'blocked']) }).strict()
export const flowDecisionReceiptSchema = z.object({ id, arm: z.enum(['then', 'else', 'error']) }).strict()
export type FlowSkipReceipt = z.infer<typeof flowSkipReceiptSchema>
export type FlowDecisionReceipt = z.infer<typeof flowDecisionReceiptSchema>
type Observed = { stepId: string; failed: boolean }

/** Flow-specific evidence is opt-in through retained metadata. A historical flat
 * case cannot acquire branch, blocked or cleanup exceptions by report alone. */
export function verifyNativeFlowEvidence(input: {
  expectedStepIds: string[]
  flow?: NativeFlowEvidence
  observed: Observed[]
  skips: unknown
  decisions: unknown
  outcome: 'passed' | 'failed' | 'skipped' | 'interrupted'
}) {
  const skipped = z.array(flowSkipReceiptSchema).max(128).parse(input.skips)
  const decisions = z.array(flowDecisionReceiptSchema).max(128).parse(input.decisions)
  if (!input.flow) {
    if (skipped.length || decisions.length) throw Error('Flat native case contains unexpected flow receipts.')
    return undefined
  }
  const flow = nativeFlowEvidenceSchema.parse(input.flow)
  if (JSON.stringify(flow.steps.map(s => s.stepId)) !== JSON.stringify(input.expectedStepIds))
    throw Error('Retained native flow occurrence order differs.')
  const stepsById = new Map(flow.steps.map((s, i) => [s.stepId, { ...s, index: i }]))
  const branchesById = new Map(flow.branches.map(b => [b.id, b]))
  const observedById = new Map(input.observed.map(o => [o.stepId, o]))
  const skipsById = new Map(skipped.map(s => [s.stepId, s]))
  const decisionsById = new Map(decisions.map(d => [d.id, d]))
  if (
    stepsById.size !== flow.steps.length ||
    branchesById.size !== flow.branches.length ||
    observedById.size !== input.observed.length ||
    skipsById.size !== skipped.length ||
    decisionsById.size !== decisions.length
  )
    throw Error('Duplicate native flow receipt or occurrence.')
  function ordered(values: string[], get: (id: string) => number | undefined) {
    let last = -1
    for (const value of values) {
      const index = get(value)
      if (index === undefined || index < last) throw Error('Native flow receipt has unknown or unordered identity.')
      last = index
    }
  }
  ordered(
    input.observed.map(s => s.stepId),
    key => stepsById.get(key)?.index,
  )
  ordered(
    skipped.map(s => s.stepId),
    key => stepsById.get(key)?.index,
  )
  ordered(
    decisions.map(d => d.id),
    key => branchesById.get(key)?.at,
  )
  if (input.outcome === 'skipped' && (input.observed.length || skipped.length || decisions.length))
    throw Error('Skipped native flow has contradictory execution receipts.')
  if (input.observed.some(s => skipsById.has(s.stepId)))
    throw Error('Native Action cannot be both executed and explicitly skipped.')
  function guardsState(guards: NativeFlowEvidence['steps'][number]['guards']) {
    for (const guard of guards) {
      const d = decisionsById.get(guard.id)
      if (d?.arm === 'error') return 'blocked'
      if (!d) return 'unknown'
      if (d.arm !== guard.arm) return 'inactive'
    }
    return 'active'
  }
  const failedMain = input.observed.find(s => s.failed && stepsById.get(s.stepId)?.phase !== 'teardown')
  const firstFailedMainAt = failedMain ? stepsById.get(failedMain.stepId)!.index : Infinity
  const failedDecisions = decisions.filter(d => d.arm === 'error')
  const firstMainDecisionErrorAt = Math.min(
    Infinity,
    ...failedDecisions.flatMap(d => (branchesById.get(d.id)?.phase !== 'teardown' ? [branchesById.get(d.id)!.at] : [])),
  )
  const mainBlockedAt = Math.min(firstFailedMainAt + 1, firstMainDecisionErrorAt)
  const cleanupFailed =
    input.observed.some(s => s.failed && stepsById.get(s.stepId)?.phase === 'teardown') ||
    failedDecisions.some(d => branchesById.get(d.id)?.phase === 'teardown')
  const complete =
    input.outcome === 'passed' ||
    (input.outcome === 'failed' && input.observed.length + skipped.length + decisions.length > 0)
  for (const branch of flow.branches) {
    const d = decisionsById.get(branch.id)
    const active =
      guardsState(branch.guards) === 'active' &&
      (branch.phase === 'teardown' || branch.at < mainBlockedAt || (d?.arm === 'error' && branch.at === mainBlockedAt))
    if (d && !active) throw Error('Native flow evaluated an inactive or blocked branch.')
    if (complete && active && !d) throw Error('Native flow is missing an active branch decision.')
  }
  let seenMissing = false
  for (const step of flow.steps) {
    const obs = observedById.get(step.stepId),
      sk = skipsById.get(step.stepId)
    const gs = guardsState(step.guards)
    const blocked =
      gs === 'blocked' ||
      (gs === 'unknown' && step.phase !== 'teardown' && stepsById.get(step.stepId)!.index >= mainBlockedAt) ||
      (step.phase !== 'teardown' && stepsById.get(step.stepId)!.index >= mainBlockedAt)
    if (obs && (gs !== 'active' || blocked)) throw Error('Native flow executed an inactive or blocked Action.')
    if (sk?.reason === 'branch' && gs !== 'inactive') throw Error('Native flow fabricated an inactive branch skip.')
    if (sk?.reason === 'blocked' && !blocked) throw Error('Native flow fabricated a blocked Action skip.')
    if (!obs && !sk) {
      if (complete) throw Error('Native flow is missing executed or explicit skipped Action evidence.')
      seenMissing = true
    } else if (seenMissing) throw Error('Interrupted native flow recorded evidence after a missing occurrence.')
  }
  if (
    input.outcome === 'passed' &&
    (failedMain || cleanupFailed || failedDecisions.length || skipped.some(s => s.reason === 'blocked'))
  )
    throw Error('Passing flow contains failed or blocked execution.')
  return { skips: skipsById, failedMain, cleanupFailed, hasBlocked: Number.isFinite(mainBlockedAt), complete }
}
