'use client'

import { Check, ChevronLeft, ChevronRight, Network } from 'lucide-react'
import type { Edge, Node } from '@xyflow/react'
import dynamic from 'next/dynamic'

const ReadonlyFlow = dynamic(() => import('./scenario-dependency-flow'), { ssr: false })
import { useRouter } from 'next/navigation'
import { useRef, useState, useTransition } from 'react'

import { StatusBadge } from '@/components/ui/status-badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useHydrated } from '@/hooks/use-hydrated'
import { toast } from '@/hooks/use-toast'

import type { DesignerView } from '@/lib/quality-journey/designer'
import { designPinSchema } from '@/lib/quality-journey/designer-pin'
import { AsksDuringRun, EvidenceLinks } from './designer-evidence'
import { coverageSections, scenarioGaps, unresolvedStep } from '@/lib/quality-journey/scenario-clarification'
import { useJourneyStatusFreshness } from './journey-status-observation'
import { ScenarioClarification } from './scenario-clarification'
import { ScenarioCoverage, type CoverageScope } from './scenario-coverage'
import { ScenarioFlow, type ScenarioFlowStep } from './scenario-flow'

import {
  commentQualityJourneyScenarioPortfolioAction,
  decideQualityJourneyScenariosAction,
  disposeQualityJourneyScenarioCommentAction,
  requestQualityJourneyScenarioRevisionAction,
} from '../quality-journey-actions'

type Portfolio = {
  artifactId: string
  artifactRevisionId: string
  contentHash: string
  behavioralIntentHash: string
  enrichmentHash: string
  layoutHash: string
  coverageRationale: string
  graphJson: string
  reviewHash: string | null
  scenarios: Array<{
    stableScenarioId: string
    scenarioRevisionId: string
    behavioralIntentJson: string
    enrichmentJson: string
    layoutJson: string
    decisions: Array<{ decision: string }>
  }>
  comments: Array<{
    id: string
    scenarioRevisionId: string | null
    comment: string
    blocking: boolean
    disposition: string
  }>
}
type Scenario = Portfolio['scenarios'][number]

function read(value: string): Record<string, unknown> {
  try {
    return JSON.parse(value) as Record<string, unknown>
  } catch {
    return {}
  }
}
const list = (value: unknown) =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []

/** Read-only graph projection: the canonical records remain the sole authority;
 * coordinates and feasibility are shown separately from reviewed behavior. */
const actionId = (prefix: string) => `${prefix}:${crypto.randomUUID()}`

function SharedSetupList({ setup }: { setup: unknown }) {
  if (!Array.isArray(setup) || !setup.length) return null
  return (
    <section aria-label="Shared scenario setup" className="rounded-xl border border-border/35 bg-muted/25 p-3 text-sm">
      <p className="font-medium">Shared setup</p>
      <ul className="mt-1 list-disc pl-5 text-muted-foreground">
        {setup.map((item, index) => {
          const value = item && typeof item === 'object' ? (item as Record<string, unknown>) : {}
          const label = typeof value.label === 'string' ? value.label : `Setup ${index + 1}`
          return <li key={typeof value.setupId === 'string' ? value.setupId : `${label}:${index}`}>{label}</li>
        })}
      </ul>
    </section>
  )
}

function plannedSteps(intent: Record<string, unknown>): ScenarioFlowStep[] {
  if (!Array.isArray(intent.steps)) return []
  return intent.steps.flatMap(step => {
    if (!step || typeof step !== 'object') return []
    const record = step as Record<string, unknown>
    if (typeof record.action !== 'string' || typeof record.expected !== 'string') return []
    return [{ id: String(record.stepId ?? record.action), action: record.action, expected: record.expected }]
  })
}

function ScenarioStepsView({ steps, title }: { steps: ScenarioFlowStep[]; title: string }) {
  return (
    <div
      className="mt-4 overflow-x-auto rounded-xl border border-border/35 bg-muted/20"
      role="region"
      aria-label={`${title} steps`}
      tabIndex={0}
    >
      <table className="w-full min-w-[32rem] border-collapse text-left text-sm">
        <thead className="bg-muted/40 text-xs text-muted-foreground">
          <tr>
            <th className="w-10 p-3">#</th>
            <th className="p-3">Step</th>
            <th className="p-3">Expected outcome</th>
          </tr>
        </thead>
        <tbody>
          {steps.map((step, index) => (
            <tr className="border-t border-border/35" key={step.id}>
              <td className="p-3 text-muted-foreground">{index + 1}</td>
              <td className="p-3">{step.action}</td>
              <td className="p-3">{step.expected}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!steps.length && <p className="p-3 text-sm text-muted-foreground">No planned steps are recorded.</p>}
    </div>
  )
}

function ScenarioDesignEvidence({ design, enrichment }: { design: DesignerView; enrichment: Record<string, unknown> }) {
  const pin = designPinSchema.safeParse(read(list(enrichment.feasibilityNotes)[0] ?? '')).data
  const check =
    pin &&
    design.checks.find(
      item =>
        item.id === pin.verificationId &&
        item.claimRevisionId === pin.claimRevisionId &&
        item.observationIds.includes(pin.observationId),
    )
  if (!check || !pin)
    return <p className="mt-3 text-sm text-warning">This revision has no linked design evidence available.</p>
  const probe = design.probes.find(item => item.id === check.probeId)
  return (
    <div className="mt-4 space-y-2 text-sm [overflow-wrap:anywhere]">
      <AsksDuringRun request={check.asksBefore} />
      <details className="space-y-2">
        <summary className="app-focus w-fit cursor-pointer rounded text-selection">Evidence for these steps</summary>
        <p>
          {check.subject} · {check.signal}
        </p>
        <EvidenceLinks observations={design.observations} ids={check.observationIds} />
        <ul className="list-disc pl-4">
          {design.requirements
            .filter(item => probe?.requirementIds.includes(item.id))
            .map(item => (
              <li key={item.id}>{item.label}</li>
            ))}
        </ul>
        <details className="space-y-1 text-xs text-muted-foreground">
          <summary className="app-focus w-fit cursor-pointer rounded">Automation details</summary>
          <p>Claim revision · {pin.claimRevisionId}</p>
          <p>Verification · {pin.verificationId}</p>
          <p>Evidence · {pin.evidenceHash}</p>
          <p>Mapping · {pin.mappingHash}</p>
          <ol className="space-y-1">
            {pin.operations.map((operations, index) => (
              <li key={index}>
                Step {index + 1} · {operations.join(' → ')}
              </li>
            ))}
          </ol>
        </details>
      </details>
    </div>
  )
}

function ScenarioTechnicalDetails({
  scenario,
  intent,
  enrichment,
  layout,
}: {
  scenario: Scenario
  intent: Record<string, unknown>
  enrichment: Record<string, unknown>
  layout: Record<string, unknown>
}) {
  const [open, setOpen] = useState(false)
  return (
    <div className="mt-6">
      <button
        aria-expanded={open}
        className="app-focus group inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
        onClick={() => setOpen(!open)}
        type="button"
      >
        <ChevronRight
          aria-hidden="true"
          className="size-3.5 transition-transform duration-150 group-aria-expanded:rotate-90 motion-reduce:transition-none"
        />
        Technical details
      </button>
      <div
        aria-hidden={!open}
        className={`grid transition-[grid-template-rows,opacity] duration-200 motion-reduce:transition-none ${open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`}
      >
        <div className="overflow-hidden">
          <div className="mt-3 space-y-1 text-xs text-muted-foreground">
            <p className="break-all font-mono">
              {scenario.stableScenarioId} · {scenario.scenarioRevisionId}
            </p>
            <p>Requirements: {list(intent.requirementIds).join(', ') || 'Exploratory'}</p>
            {typeof intent.exploratoryRationale === 'string' && (
              <p>Exploratory rationale: {intent.exploratoryRationale}</p>
            )}
            <p>Signals: {list(intent.expectedSignals).join(', ')}</p>
            <p>Scout facts: {list(enrichment.observationIds).join(', ')}</p>
            <p>Resource assumptions: {list(enrichment.resourceAssumptionIds).join(', ')}</p>
            {list(enrichment.feasibilityNotes).length > 0 && (
              <p>Feasibility notes: {list(enrichment.feasibilityNotes).join(', ')}</p>
            )}
            <p>
              Sequence {String(layout.sequence ?? '?')} · Graph position: {String(layout.x ?? '?')},{' '}
              {String(layout.y ?? '?')}
            </p>
          </div>
        </div>
      </div>
    </div>
  )
}

function ScenarioReviewHeader({ title, decision }: { title: string; decision?: string }) {
  const tone = decision === 'APPROVED' ? 'success' : decision === 'REJECTED' ? 'danger' : 'warning'
  return (
    <div className="flex justify-between gap-2">
      <h3 className="min-w-0 text-base font-semibold text-foreground [overflow-wrap:anywhere]">{title}</h3>
      <StatusBadge label={decision ?? 'Pending review'} tone={tone} />
    </div>
  )
}

function ScenarioPlan({ steps, title }: { steps: ScenarioFlowStep[]; title: string }) {
  const [view, setView] = useState<'steps' | 'flow'>('steps')
  return (
    <>
      <div aria-label="Scenario view" className="mt-6 flex gap-2">
        <Button
          aria-pressed={view === 'steps'}
          onClick={() => setView('steps')}
          size="sm"
          variant={view === 'steps' ? 'default' : 'outline'}
        >
          Steps
        </Button>
        <Button
          aria-pressed={view === 'flow'}
          onClick={() => setView('flow')}
          size="sm"
          variant={view === 'flow' ? 'default' : 'outline'}
        >
          Flow
        </Button>
      </div>
      {view === 'steps' ? (
        <ScenarioStepsView steps={steps} title={title} />
      ) : (
        <div className="mt-4">
          <ScenarioFlow steps={steps} />
        </div>
      )}
    </>
  )
}

function ScenarioReviewCard({
  design,
  scenario,
  review,
  onDecide,
  onAddComment,
}: {
  scenario: Scenario
  design?: DesignerView | null
  review: { coverageBlocked: boolean; isPending: boolean; hasFeedback: boolean; hasComment: boolean } | null
  onDecide: (scenarioRevisionId: string, decision: 'APPROVED' | 'REJECTED') => void
  onAddComment: (scenarioRevisionId: string) => void
}) {
  const intent = read(scenario.behavioralIntentJson)
  const enrichment = read(scenario.enrichmentJson)
  const layout = read(scenario.layoutJson)
  const steps = plannedSteps(intent).map(step =>
    step.expected && unresolvedStep(step.expected) ? { ...step, expected: 'Pending review of this step' } : step,
  )
  const title = typeof intent.title === 'string' ? intent.title : 'Scenario intent unavailable'
  return (
    <article aria-label={title} className="rounded-xl border border-border/35 bg-muted/25 p-4 sm:p-5">
      <ScenarioReviewHeader decision={scenario.decisions[0]?.decision} title={title} />
      {typeof intent.narrative === 'string' && <p className="mt-4 text-sm text-foreground">{intent.narrative}</p>}
      <ScenarioPlan steps={steps} title={title} />
      {design && <ScenarioDesignEvidence design={design} enrichment={enrichment} />}
      <ScenarioTechnicalDetails
        enrichment={
          design ? { ...enrichment, feasibilityNotes: list(enrichment.feasibilityNotes).slice(1) } : enrichment
        }
        intent={intent}
        layout={layout}
        scenario={scenario}
      />
      {review && !scenario.decisions.length && (
        <ScenarioDecisionControls
          unresolved={review.coverageBlocked || scenarioGaps(scenario).blocked}
          hasComment={review.hasComment}
          hasFeedback={review.hasFeedback}
          isPending={review.isPending}
          onAddComment={onAddComment}
          onDecide={onDecide}
          scenarioRevisionId={scenario.scenarioRevisionId}
        />
      )}
    </article>
  )
}

function ScenarioDecisionControls({
  unresolved,
  scenarioRevisionId,
  isPending,
  hasFeedback,
  hasComment,
  onDecide,
  onAddComment,
}: {
  scenarioRevisionId: string
  unresolved: boolean
  isPending: boolean
  hasFeedback: boolean
  hasComment: boolean
  onDecide: (scenarioRevisionId: string, decision: 'APPROVED' | 'REJECTED') => void
  onAddComment: (scenarioRevisionId: string) => void
}) {
  return (
    <div className="mt-5 flex flex-wrap gap-2 border-t border-border/35 pt-4">
      <Button disabled={isPending || unresolved} onClick={() => onDecide(scenarioRevisionId, 'APPROVED')} size="sm">
        Approve exact scenario
      </Button>
      <Button
        disabled={isPending || !hasFeedback}
        onClick={() => onDecide(scenarioRevisionId, 'REJECTED')}
        size="sm"
        variant="outline"
      >
        Reject with feedback
      </Button>
      <Button
        disabled={isPending || !hasComment}
        onClick={() => onAddComment(scenarioRevisionId)}
        size="sm"
        variant="ghost"
      >
        Add comment
      </Button>
    </div>
  )
}

type ScenarioDependency = { source: string; target: string; relation: string }

function scenarioFlow(orderedScenarios: Portfolio['scenarios'], graphJson: string) {
  const nodes: Node[] = orderedScenarios.map(scenario => {
    const intent = read(scenario.behavioralIntentJson)
    const layout = read(scenario.layoutJson)
    const title = typeof intent.title === 'string' ? intent.title : scenario.stableScenarioId
    return {
      id: scenario.scenarioRevisionId,
      position: { x: Number(layout.x) || 0, y: Number(layout.y) || 0 },
      data: {
        label: (
          <span className="block [overflow-wrap:anywhere]" title={title}>
            {title}
          </span>
        ),
      },
      draggable: false,
      selectable: false,
    }
  })
  const graph = read(graphJson)
  const dependencies: ScenarioDependency[] = Array.isArray(graph.edges)
    ? graph.edges.flatMap(edge => {
        if (!edge || typeof edge !== 'object') return []
        const value = edge as Record<string, unknown>
        const source = value.sourceScenarioRevisionId
        const target = value.targetScenarioRevisionId
        if (typeof source !== 'string' || typeof target !== 'string') return []
        return [{ source, target, relation: String(value.relation ?? '') }]
      })
    : []
  const edges: Edge[] = dependencies.map((dependency, index) => ({
    id: `${dependency.source}:${dependency.target}:${index}`,
    source: dependency.source,
    target: dependency.target,
    label: dependency.relation,
  }))
  return { nodes, edges, dependencies, sharedSetup: graph.sharedSetup }
}

function ScenarioDependencyList({
  dependencies,
  scenarios,
}: {
  dependencies: ScenarioDependency[]
  scenarios: Portfolio['scenarios']
}) {
  const labels = new Map(
    scenarios.map(scenario => {
      const intent = read(scenario.behavioralIntentJson)
      return [scenario.scenarioRevisionId, typeof intent.title === 'string' ? intent.title : scenario.stableScenarioId]
    }),
  )
  return (
    <section aria-label="Linear scenario dependency view" className="space-y-2 rounded-lg border p-3">
      <h3 className="text-sm font-semibold">Linear scenario dependency view</h3>
      <p className="text-xs text-muted-foreground">
        Keyboard-equivalent reading order for the visual graph. Each relationship names its source, target, and kind.
      </p>
      {dependencies.length ? (
        <ol className="space-y-2 text-sm">
          {dependencies.map((dependency, index) => (
            <li
              className="rounded-lg border border-border p-2 [overflow-wrap:anywhere]"
              key={`${dependency.source}:${dependency.target}:${index}`}
              tabIndex={0}
            >
              <span className="font-medium">{labels.get(dependency.source) ?? dependency.source}</span>
              <span className="px-1 text-muted-foreground">— {dependency.relation || 'depends on'} →</span>
              <span className="font-medium">{labels.get(dependency.target) ?? dependency.target}</span>
              <p className="mt-1 break-all font-mono text-[11px] text-muted-foreground">
                {dependency.source} → {dependency.target}
              </p>
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-sm text-muted-foreground">No explicit dependencies are recorded between these scenarios.</p>
      )}
    </section>
  )
}

type ScenarioReviewState = {
  unresolved: boolean
  canReview: boolean
  isPending: boolean
  feedback: string
  comment: string
  blocking: boolean
  error: string | null
  pendingScenarioRevisionIds: string[]
  comments: Portfolio['comments']
}

type ScenarioReviewCallbacks = {
  onFeedbackChange: (value: string) => void
  onCommentChange: (value: string) => void
  onBlockingChange: (value: boolean) => void
  onDecidePending: (decision: 'APPROVED' | 'REJECTED') => void
  onAddComment: () => void
  onRequestRevision: () => void
  onDispose: (commentId: string) => void
}

function PendingScenarioDecisionControls({
  review,
  onDecidePending,
}: Pick<ScenarioReviewCallbacks, 'onDecidePending'> & { review: ScenarioReviewState }) {
  if (!review.canReview) return null
  const hasPendingScenarios = review.pendingScenarioRevisionIds.length > 0
  return (
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground" role="status">
        {hasPendingScenarios
          ? `${review.pendingScenarioRevisionIds.length} scenario${review.pendingScenarioRevisionIds.length === 1 ? ' is' : 's are'} pending. Existing durable decisions are preserved.`
          : 'Every scenario already has a durable decision. Refresh before recording another decision.'}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={review.isPending || !hasPendingScenarios || review.unresolved}
          onClick={() => onDecidePending('APPROVED')}
          size="sm"
        >
          <Check aria-hidden="true" className="size-3.5" />
          Approve pending scenarios
        </Button>
        <Button
          disabled={review.isPending || !hasPendingScenarios || !review.feedback.trim()}
          onClick={() => onDecidePending('REJECTED')}
          size="sm"
          variant="outline"
          className="h-auto min-h-8 max-w-full whitespace-normal py-1.5 text-left"
        >
          Reject pending scenarios with feedback
        </Button>
      </div>
    </div>
  )
}

function ScenarioCommentControls({
  review,
  onCommentChange,
  onBlockingChange,
  onAddComment,
  onDispose,
}: Pick<ScenarioReviewCallbacks, 'onCommentChange' | 'onBlockingChange' | 'onAddComment' | 'onDispose'> & {
  review: ScenarioReviewState
}) {
  return (
    <div className="mt-2 space-y-3 border-t border-border/70 pt-4">
      <label className="block text-sm font-medium" htmlFor="scenario-review-comment">
        Comment
      </label>
      <Textarea
        id="scenario-review-comment"
        onChange={event => onCommentChange(event.target.value)}
        value={review.comment}
      />
      <label className="flex items-center gap-2 text-sm">
        <input checked={review.blocking} onChange={event => onBlockingChange(event.target.checked)} type="checkbox" />
        Blocking comment
      </label>
      {review.canReview ? (
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={review.isPending || !review.comment.trim()}
            onClick={onAddComment}
            size="sm"
            variant="outline"
          >
            Add portfolio comment
          </Button>
        </div>
      ) : null}
      {review.comments.length ? (
        <ul className="space-y-2">
          {review.comments.map(item => (
            <li className="flex items-center justify-between gap-3 text-sm" key={item.id}>
              <span>
                {item.blocking ? 'Blocking: ' : ''}
                {item.comment} ({item.disposition})
              </span>
              {review.canReview && item.disposition === 'OPEN' ? (
                <Button disabled={review.isPending} onClick={() => onDispose(item.id)} size="sm" variant="ghost">
                  Dispose
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {review.error ? (
        <p className="text-sm text-destructive" role="alert">
          {review.error}
        </p>
      ) : null}
    </div>
  )
}

function ScenarioPortfolioReviewControls({
  review,
  ...callbacks
}: { review: ScenarioReviewState } & ScenarioReviewCallbacks) {
  return (
    <section className="space-y-3 rounded-lg border p-3" aria-label="Scenario review controls">
      <label className="text-sm font-medium" htmlFor="scenario-review-feedback">
        Review feedback
      </label>
      <Textarea
        id="scenario-review-feedback"
        onChange={event => callbacks.onFeedbackChange(event.target.value)}
        value={review.feedback}
      />
      {review.canReview && (
        <Button
          disabled={review.isPending || !review.feedback.trim()}
          onClick={callbacks.onRequestRevision}
          size="sm"
          variant="destructive"
        >
          Request changes
        </Button>
      )}
      <PendingScenarioDecisionControls onDecidePending={callbacks.onDecidePending} review={review} />
      <ScenarioCommentControls review={review} {...callbacks} />
    </section>
  )
}

function ScenarioPortfolioReviewContent({
  portfolio,
  coverageScope,
  design,
  journeyId,
  stage,
  stateHash,
}: {
  portfolio: Portfolio
  design?: DesignerView | null
  coverageScope?: CoverageScope
  journeyId: string
  stage: string
  stateHash: string
}) {
  const { refresh } = useRouter()
  const [feedback, setFeedback] = useState('')
  const [comment, setComment] = useState('')
  const [blocking, setBlocking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selectedScenarioId, setSelectedScenarioId] = useState<string | null>(null)
  const [dependenciesOpen, setDependenciesOpen] = useState(false)
  const hydrated = useHydrated()
  const [transitionPending, startTransition] = useTransition()
  const { newerVersionAvailable } = useJourneyStatusFreshness()
  const isPending = !hydrated || transitionPending || newerVersionAvailable
  const actionIds = useRef<Record<string, { commandId: string; idempotencyKey: string }>>({})
  const commentKeys = useRef(new Map<string, string>())
  const canReview = stage === 'SCENARIO_REVIEW' && Boolean(portfolio.reviewHash)
  const orderedScenarios = portfolio.scenarios.toSorted((left, right) => {
    const sequence = Number(read(left.layoutJson).sequence) - Number(read(right.layoutJson).sequence)
    return sequence || left.stableScenarioId.localeCompare(right.stableScenarioId)
  })
  const pendingScenarioRevisionIds = orderedScenarios.flatMap(scenario =>
    scenario.decisions.length ? [] : [scenario.scenarioRevisionId],
  )
  const coverageQuestions = [...coverageSections(portfolio.coverageRationale).questions, ...(coverageScope?.gaps ?? [])]
  const gaps = orderedScenarios
    .filter(row => !row.decisions.length)
    .map(scenarioGaps)
    .filter(gap => gap.blocked)
  const unresolved = gaps.length > 0 || (pendingScenarioRevisionIds.length > 0 && coverageQuestions.length > 0)
  const selectedIndex = Math.max(
    0,
    orderedScenarios.findIndex(scenario => scenario.scenarioRevisionId === selectedScenarioId),
  )
  const selectedScenario = orderedScenarios[selectedIndex]
  const selectAdjacent = (offset: -1 | 1) => {
    const count = orderedScenarios.length
    const index = (selectedIndex + offset + count) % count
    const scenario = orderedScenarios[index]
    if (scenario) setSelectedScenarioId(scenario.scenarioRevisionId)
  }
  const nextIds = (key: string) => {
    if (!actionIds.current[key])
      actionIds.current[key] = { commandId: actionId(`scenario-${key}`), idempotencyKey: actionId(`scenario-${key}`) }
    return actionIds.current[key]!
  }
  const fail = (message: string) => {
    setError(message)
    toast({ title: 'Scenario review update failed', description: message, variant: 'destructive' })
  }
  const recordDecision = (
    key: string,
    decision: 'APPROVED' | 'REJECTED',
    approvedScenarioRevisionIds: string[],
    rejectedScenarioRevisionIds: string[],
    label: string,
  ) => {
    if (!portfolio.reviewHash || (decision === 'REJECTED' && !feedback.trim())) return
    if (!approvedScenarioRevisionIds.length && !rejectedScenarioRevisionIds.length) {
      fail('Every scenario already has a durable decision. Refresh the portfolio before recording another decision.')
      return
    }
    const ids = nextIds(key)
    setError(null)
    startTransition(async () => {
      const response = await decideQualityJourneyScenariosAction({
        journeyId,
        portfolioId: portfolio.artifactId,
        portfolioRevisionId: portfolio.artifactRevisionId,
        portfolioHash: portfolio.contentHash,
        expectedReviewHash: portfolio.reviewHash,
        expectedStateHash: stateHash,
        commandId: ids.commandId,
        idempotencyKey: ids.idempotencyKey,
        approvedScenarioRevisionIds,
        rejectedScenarioRevisionIds,
        ...(decision === 'REJECTED' ? { feedback } : {}),
      })
      if (!response.success) return fail(response.error ?? `Unable to record the ${label} decision.`)
      toast({ title: `${label} decision recorded`, description: 'The review projection has been refreshed.' })
      refresh()
    })
  }
  const decide = (scenarioRevisionId: string, decision: 'APPROVED' | 'REJECTED') =>
    recordDecision(
      `${decision}:${scenarioRevisionId}`,
      decision,
      decision === 'APPROVED' ? [scenarioRevisionId] : [],
      decision === 'REJECTED' ? [scenarioRevisionId] : [],
      'Scenario',
    )
  const decidePortfolio = (decision: 'APPROVED' | 'REJECTED') => {
    recordDecision(
      `portfolio:${decision}`,
      decision,
      decision === 'APPROVED' ? pendingScenarioRevisionIds : [],
      decision === 'REJECTED' ? pendingScenarioRevisionIds : [],
      'Pending scenarios',
    )
  }
  const addComment = (scenarioRevisionId?: string) => {
    if (!portfolio.reviewHash || !comment.trim()) return
    // Keep the retry identity local. Only the opaque key belongs in the action's identifier field.
    const request = JSON.stringify([
      journeyId,
      portfolio.artifactRevisionId,
      portfolio.reviewHash,
      scenarioRevisionId,
      comment,
      blocking,
    ])
    const idempotencyKey = commentKeys.current.get(request) ?? actionId('scenario-comment')
    commentKeys.current.set(request, idempotencyKey)
    setError(null)
    startTransition(async () => {
      const response = await commentQualityJourneyScenarioPortfolioAction({
        journeyId,
        portfolioRevisionId: portfolio.artifactRevisionId,
        expectedReviewHash: portfolio.reviewHash,
        ...(scenarioRevisionId ? { scenarioRevisionId } : {}),
        comment,
        blocking,
        idempotencyKey,
      })
      if (!response.success) return fail(response.error ?? 'Unable to add the review comment.')
      setComment('')
      setBlocking(false)
      toast({ title: 'Comment added', description: 'The exact review identity has changed.' })
      refresh()
    })
  }
  const dispose = (commentId: string) => {
    if (!portfolio.reviewHash) return
    const ids = nextIds(`dispose:${commentId}`)
    setError(null)
    startTransition(async () => {
      const response = await disposeQualityJourneyScenarioCommentAction({
        journeyId,
        portfolioRevisionId: portfolio.artifactRevisionId,
        expectedReviewHash: portfolio.reviewHash,
        commentId,
        idempotencyKey: ids.idempotencyKey,
      })
      if (!response.success) return fail(response.error ?? 'Unable to dispose the comment.')
      toast({ title: 'Comment disposed', description: 'The blocking disposition is no longer active.' })
      refresh()
    })
  }
  const requestRevision = (answer = feedback) => {
    if (!portfolio.reviewHash || !answer.trim()) return
    if (answer.length > 8000) return fail('Please shorten your review feedback and answers to 8,000 characters.')
    const ids = nextIds('revision')
    setError(null)
    startTransition(async () => {
      const response = await requestQualityJourneyScenarioRevisionAction({
        journeyId,
        portfolioId: portfolio.artifactId,
        portfolioRevisionId: portfolio.artifactRevisionId,
        portfolioHash: portfolio.contentHash,
        expectedReviewHash: portfolio.reviewHash,
        expectedStateHash: stateHash,
        commandId: ids.commandId,
        idempotencyKey: ids.idempotencyKey,
        feedback: answer,
      })
      if (!response.success) return fail(response.error ?? 'Unable to request a successor portfolio.')
      toast({
        title: 'Revision requested',
        description: 'The designer will use your feedback to revise the scenarios.',
      })
      refresh()
    })
  }
  const { nodes, edges, dependencies, sharedSetup } = scenarioFlow(orderedScenarios, portfolio.graphJson)
  return (
    <Card className="journey-chat-surface">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Network className="size-4 text-primary" />
          Test scenarios
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        {canReview && portfolio.reviewHash && unresolved && (
          <ScenarioClarification
            key={portfolio.reviewHash}
            journeyId={journeyId}
            expectedStateHash={stateHash}
            expectedReviewHash={portfolio.reviewHash}
            actions={gaps.flatMap(gap => gap.actions)}
            questions={[
              ...coverageQuestions.map(prompt => ({ prompt, options: [] })),
              ...gaps.flatMap(gap => gap.questions),
            ]}
            pending={isPending}
            onRevise={answer => requestRevision([feedback.trim(), answer].filter(Boolean).join('\n'))}
          />
        )}
        <ScenarioCoverage
          rationale={portfolio.coverageRationale}
          scope={coverageScope}
          scenarios={orderedScenarios.map(scenario => {
            const intent = read(scenario.behavioralIntentJson)
            return {
              title: typeof intent.title === 'string' ? intent.title : '',
              coverageChecks: Array.isArray(intent.coverageChecks) ? intent.coverageChecks : [],
              requirementIds: list(intent.requirementIds),
              steps: plannedSteps(intent),
            }
          })}
        />
        <details className="text-muted-foreground">
          <summary className="app-focus w-fit cursor-pointer rounded text-xs">Technical details</summary>
          <p className="mt-2 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{portfolio.coverageRationale}</p>
          <p className="mt-1 break-all font-mono text-[11px]">
            {portfolio.artifactRevisionId} · {portfolio.contentHash}
          </p>
        </details>
        <details onToggle={event => setDependenciesOpen(event.currentTarget.open)}>
          <summary className="app-focus w-fit cursor-pointer rounded text-sm">
            Scenario dependencies and shared setup
          </summary>
          {dependenciesOpen && (
            <div
              aria-describedby="scenario-linear-dependency-view"
              aria-label="Visual scenario dependency graph. A keyboard-equivalent linear dependency view follows."
              className="mt-3 h-64 min-w-0 overflow-hidden rounded-lg border bg-background"
              data-testid="scenario-readonly-flow"
              role="region"
              tabIndex={0}
            >
              <ReadonlyFlow edges={edges} nodes={nodes} />
            </div>
          )}
          <div id="scenario-linear-dependency-view">
            <ScenarioDependencyList dependencies={dependencies} scenarios={orderedScenarios} />
          </div>
          <SharedSetupList setup={sharedSetup} />
        </details>
        <div className="space-y-4">
          {orderedScenarios.length > 1 && (
            <div
              role="group"
              aria-label="Choose scenario"
              aria-roledescription="carousel"
              className="flex items-center justify-between gap-3"
              onKeyDown={event => {
                if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
                event.preventDefault()
                selectAdjacent(event.key === 'ArrowLeft' ? -1 : 1)
              }}
            >
              <Button aria-label="Previous scenario" size="icon" variant="outline" onClick={() => selectAdjacent(-1)}>
                <ChevronLeft aria-hidden="true" />
              </Button>
              <span aria-live="polite" className="text-sm text-muted-foreground">
                Scenario {selectedIndex + 1} of {orderedScenarios.length}
              </span>
              <Button aria-label="Next scenario" size="icon" variant="outline" onClick={() => selectAdjacent(1)}>
                <ChevronRight aria-hidden="true" />
              </Button>
            </div>
          )}
          {selectedScenario && (
            <ScenarioReviewCard
              key={selectedScenario.scenarioRevisionId}
              onAddComment={addComment}
              onDecide={decide}
              review={
                canReview
                  ? {
                      isPending,
                      coverageBlocked: coverageQuestions.length > 0,
                      hasFeedback: Boolean(feedback.trim()),
                      hasComment: Boolean(comment.trim()),
                    }
                  : null
              }
              design={design}
              scenario={selectedScenario}
            />
          )}
        </div>
        <ScenarioPortfolioReviewControls
          onAddComment={() => addComment()}
          onBlockingChange={setBlocking}
          onCommentChange={setComment}
          onDecidePending={decidePortfolio}
          onDispose={dispose}
          onFeedbackChange={setFeedback}
          onRequestRevision={() => requestRevision()}
          review={{
            unresolved,
            canReview,
            isPending,
            feedback,
            comment,
            blocking,
            error,
            pendingScenarioRevisionIds,
            comments: portfolio.comments,
          }}
        />
      </CardContent>
    </Card>
  )
}

export function ScenarioPortfolioReview({
  portfolio,
  coverageScope,
  design,
  journeyId,
  stage,
  stateHash,
}: {
  portfolio: Portfolio | null
  design?: DesignerView | null
  coverageScope?: CoverageScope
  journeyId: string
  stage: string
  stateHash: string
}) {
  if (!portfolio) return null
  return (
    <ScenarioPortfolioReviewContent
      key={portfolio.artifactRevisionId}
      design={design}
      journeyId={journeyId}
      portfolio={portfolio}
      coverageScope={coverageScope}
      stage={stage}
      stateHash={stateHash}
    />
  )
}
