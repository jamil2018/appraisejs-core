'use client'
import { repositoryTestDataSchema } from '@/lib/quality-journey/repository-test-data'
import type { ReviewPlacementData } from '@/services/coordinator/reviewed-placement'
import { ReviewPlacement } from './reviewed-placement'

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

import type { JourneyAutonomy } from '@/lib/quality-journey/autonomy'
import type { DesignerView } from '@/lib/quality-journey/designer'
import { readDesignPin } from '@/lib/quality-journey/designer-pin'
import { AsksDuringRun, EvidenceLinks } from './designer-evidence'
import { coverageSections, scenarioGaps, unresolvedStep } from '@/lib/quality-journey/scenario-clarification'
import { useJourneyStatusFreshness } from './journey-status-observation'
import { ScenarioClarification } from './scenario-clarification'
import { ScenarioCoverage, ScenarioProof, type CoverageScope } from './scenario-coverage'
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

function scenarioTitle(scenario: Scenario) {
  const { title } = read(scenario.behavioralIntentJson)
  return typeof title === 'string' ? title : undefined
}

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

function ScenarioSteps({ steps, title }: { steps: ScenarioFlowStep[]; title: string }) {
  if (!steps.length) return <p className="text-sm text-muted-foreground">No planned steps are recorded.</p>
  return (
    <div role="region" aria-label={`${title} steps`}>
      <ol className="space-y-3 text-sm [overflow-wrap:anywhere]">
        {steps.map((step, index) => (
          <li key={step.id} className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-2">
            <span aria-hidden="true" className="text-muted-foreground">
              {index + 1}
            </span>
            <div className="space-y-0.5">
              <p>{step.action}</p>
              {step.expected && <p className="text-muted-foreground">{step.expected}</p>}
            </div>
          </li>
        ))}
      </ol>
    </div>
  )
}

/** The design check this exact revision was drafted from. */
function pinnedCheck(scenario: Scenario, design?: DesignerView | null) {
  const pin = readDesignPin(scenario.enrichmentJson)
  const check =
    pin &&
    design?.checks.find(
      item =>
        item.id === pin.verificationId &&
        item.claimRevisionId === pin.claimRevisionId &&
        item.observationIds.includes(pin.observationId),
    )
  return check ? { pin, check } : null
}

function ScenarioDesignEvidence({ design, scenario }: { design: DesignerView; scenario: Scenario }) {
  const pinned = pinnedCheck(scenario, design)
  if (!pinned) return null
  const { pin, check } = pinned
  const probe = design.probes.find(item => item.id === check.probeId)
  return (
    <>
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
      <ol className="space-y-1">
        {pin.operations.map((operations, index) => (
          <li key={index}>
            Step {index + 1} · {operations.join(' → ')}
          </li>
        ))}
      </ol>
      <p className="break-all">
        Claim {pin.claimRevisionId} · Verification {pin.verificationId} · Evidence {pin.evidenceHash} · Mapping{' '}
        {pin.mappingHash}
      </p>
    </>
  )
}

function scenarioFacts(scenario: Scenario, pinned: boolean) {
  const intent = read(scenario.behavioralIntentJson)
  const enrichment = read(scenario.enrichmentJson)
  const facts: Array<[string, string]> = [
    ['Requirements', list(intent.requirementIds).join(', ') || 'Exploratory'],
    ['Exploratory rationale', typeof intent.exploratoryRationale === 'string' ? intent.exploratoryRationale : ''],
    ['Signals', list(intent.expectedSignals).join(', ')],
    ['Scout facts', list(enrichment.observationIds).join(', ')],
    ['Resource assumptions', list(enrichment.resourceAssumptionIds).join(', ')],
    // The first note is the design pin, which the design evidence already spells out.
    [
      'Feasibility notes',
      list(enrichment.feasibilityNotes)
        .slice(pinned ? 1 : 0)
        .join(', '),
    ],
  ]
  return facts.filter(([, value]) => value)
}

function ScenarioDetails({
  scenario,
  design,
  steps,
}: {
  scenario: Scenario
  design?: DesignerView | null
  steps: ScenarioFlowStep[]
}) {
  // The diagram measures itself, so it can only be drawn once it is visible.
  const [diagramOpen, setDiagramOpen] = useState(false)
  const layout = read(scenario.layoutJson)
  const facts = scenarioFacts(scenario, Boolean(design))
  return (
    <details className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
      <summary className="app-focus w-fit cursor-pointer rounded">Scenario details</summary>
      <div className="mt-2 space-y-2">
        {design && <ScenarioDesignEvidence design={design} scenario={scenario} />}
        {facts.map(([label, value]) => (
          <p key={label}>
            {label}: {value}
          </p>
        ))}
        <p className="break-all font-mono">
          {scenario.stableScenarioId} · {scenario.scenarioRevisionId} · Sequence {String(layout.sequence ?? '?')}
        </p>
        <details onToggle={event => setDiagramOpen(event.currentTarget.open)}>
          <summary className="app-focus w-fit cursor-pointer rounded">Step diagram</summary>
          {diagramOpen && (
            <div className="mt-3 text-foreground">
              <ScenarioFlow steps={steps} />
            </div>
          )}
        </details>
      </div>
    </details>
  )
}

/** The narrative, unless the title or a step already says the same. */
function ownNarrative(narrative: unknown, shown: string[]) {
  if (typeof narrative !== 'string') return ''
  const plain = (text: string) => text.trim().replace(/\.$/, '')
  return shown.some(text => plain(text) === plain(narrative)) ? '' : narrative
}

function DecisionBadge({ decision }: { decision?: string }) {
  if (!decision) return null
  return <StatusBadge label={decision} tone={decision === 'APPROVED' ? 'success' : 'danger'} />
}

function ScenarioReviewCard({
  design,
  scenario,
  autonomy,
}: {
  scenario: Scenario
  design?: DesignerView | null
  autonomy?: JourneyAutonomy
}) {
  const intent = read(scenario.behavioralIntentJson)
  const policy = repositoryTestDataSchema.safeParse(intent.repositoryTestData).data
  const steps = plannedSteps(intent).map(step =>
    step.expected && unresolvedStep(step.expected) ? { ...step, expected: 'Pending review of this step' } : step,
  )
  const title = scenarioTitle(scenario) ?? 'Scenario intent unavailable'
  const narrative = ownNarrative(intent.narrative, [title, ...steps.map(step => step.action)])
  const check = pinnedCheck(scenario, design)?.check
  return (
    <article aria-label={title} className="space-y-4 rounded-xl border border-border/35 bg-muted/25 p-4 sm:p-5">
      <div className="flex justify-between gap-2">
        <h3 className="min-w-0 text-base font-semibold text-foreground [overflow-wrap:anywhere]">{title}</h3>
        <DecisionBadge decision={scenario.decisions[0]?.decision} />
      </div>
      {narrative && <p className="text-sm text-foreground">{narrative}</p>}
      {policy && (
        <p className="text-sm text-muted-foreground">
          Repository test ·{' '}
          {policy.mode === 'live' ? (
            <>
              Live data from <code>{policy.referencePath}</code>
            </>
          ) : (
            'Fixed values'
          )}
        </p>
      )}
      <ScenarioSteps steps={steps} title={title} />
      <div className="text-sm [overflow-wrap:anywhere]">
        {design && !check && <p className="text-warning">This revision has no linked design evidence available.</p>}
        <AsksDuringRun request={check?.asksBefore} control={title} autonomy={autonomy} />
      </div>
      <ScenarioDetails design={design} scenario={scenario} steps={steps} />
    </article>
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
  placementUnavailable: boolean
  unresolved: boolean
  selected?: { scenarioRevisionId: string; unresolved: boolean }
  selectedScenarioRevisionId?: string
  changingData: string[]
  isPending: boolean
  feedback: string
  comment: string
  blocking: boolean
  pendingScenarioRevisionIds: string[]
  comments: Portfolio['comments']
}

type ScenarioReviewCallbacks = {
  onFeedbackChange: (value: string) => void
  onCommentChange: (value: string) => void
  onBlockingChange: (value: boolean) => void
  onDecide: (scenarioRevisionId: string, decision: 'APPROVED' | 'REJECTED') => void
  onDecidePending: (decision: 'APPROVED' | 'REJECTED') => void
  onAddComment: (scenarioRevisionId?: string) => void
  onRequestRevision: () => void
  onDispose: (commentId: string) => void
}

const summaryClass = 'app-focus w-fit cursor-pointer rounded text-sm'

function ChangingData({ titles }: { titles: string[] }) {
  if (!titles.length) return null
  return (
    <div className="text-sm text-warning [overflow-wrap:anywhere]">
      <p>{titles.length === 1 ? 'This one changes data:' : 'These change data:'}</p>
      <ul className="list-disc pl-5">
        {titles.map((title, index) => (
          <li key={index}>{title}</li>
        ))}
      </ul>
    </div>
  )
}

function ScenarioApproval({
  review,
  onDecide,
  onDecidePending,
}: Pick<ScenarioReviewCallbacks, 'onDecide' | 'onDecidePending'> & { review: ScenarioReviewState }) {
  const pending = review.pendingScenarioRevisionIds.length
  const { selected, changingData } = review
  const blocked = review.placementUnavailable || review.isPending
  return (
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground" role="status">
        {pending
          ? `${pending} ${pending === 1 ? 'scenario needs' : 'scenarios need'} your approval.`
          : 'Every scenario has a decision.'}
      </p>
      {pending > 1 && <ChangingData titles={changingData} />}
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={blocked || !pending || review.unresolved}
          onClick={() => onDecidePending('APPROVED')}
          size="sm"
        >
          <Check aria-hidden="true" className="size-3.5" />
          Approve pending scenarios
        </Button>
        {selected && (
          <Button
            disabled={blocked || selected.unresolved}
            onClick={() => onDecide(selected.scenarioRevisionId, 'APPROVED')}
            size="sm"
            variant="outline"
          >
            Approve this scenario
          </Button>
        )}
      </div>
    </div>
  )
}

function ScenarioFeedback({
  review,
  onFeedbackChange,
  onRequestRevision,
  onDecide,
  onDecidePending,
}: Pick<ScenarioReviewCallbacks, 'onFeedbackChange' | 'onRequestRevision' | 'onDecide' | 'onDecidePending'> & {
  review: ScenarioReviewState
}) {
  const { selected } = review
  const blocked = review.isPending || !review.feedback.trim()
  return (
    <details>
      <summary className={summaryClass}>Ask for changes</summary>
      <div className="mt-2 space-y-2">
        <label className="text-sm font-medium" htmlFor="scenario-review-feedback">
          Review feedback
        </label>
        <Textarea
          id="scenario-review-feedback"
          onChange={event => onFeedbackChange(event.target.value)}
          value={review.feedback}
        />
        <div className="flex flex-wrap gap-2">
          <Button disabled={blocked} onClick={onRequestRevision} size="sm">
            Request changes
          </Button>
          {selected && (
            <Button
              disabled={blocked}
              onClick={() => onDecide(selected.scenarioRevisionId, 'REJECTED')}
              size="sm"
              variant="outline"
            >
              Reject this scenario
            </Button>
          )}
          <Button
            disabled={review.placementUnavailable || blocked || !review.pendingScenarioRevisionIds.length}
            onClick={() => onDecidePending('REJECTED')}
            size="sm"
            variant="outline"
          >
            Reject pending scenarios
          </Button>
        </div>
      </div>
    </details>
  )
}

function CommentList({
  comments,
  isPending,
  onDispose,
}: {
  comments: Portfolio['comments']
  isPending?: boolean
  onDispose?: (commentId: string) => void
}) {
  return (
    <ul className="space-y-2">
      {comments.map(item => (
        <li className="flex items-center justify-between gap-3 text-sm" key={item.id}>
          <span className="min-w-0 [overflow-wrap:anywhere]">
            {item.blocking ? 'Blocking: ' : ''}
            {item.comment} ({item.disposition === 'OPEN' ? 'open' : 'resolved'})
          </span>
          {onDispose && item.disposition === 'OPEN' ? (
            <Button disabled={isPending} onClick={() => onDispose(item.id)} size="sm" variant="ghost">
              Resolve
            </Button>
          ) : null}
        </li>
      ))}
    </ul>
  )
}

function ScenarioComments({
  review,
  onCommentChange,
  onBlockingChange,
  onAddComment,
  onDispose,
}: Pick<ScenarioReviewCallbacks, 'onCommentChange' | 'onBlockingChange' | 'onAddComment' | 'onDispose'> & {
  review: ScenarioReviewState
}) {
  const open = review.comments.filter(item => item.disposition === 'OPEN').length
  const blocked = review.isPending || !review.comment.trim()
  return (
    <details open={open > 0}>
      <summary className={summaryClass}>Comments{review.comments.length > 0 && ` (${review.comments.length})`}</summary>
      <div className="mt-2 space-y-3">
        <CommentList comments={review.comments} isPending={review.isPending} onDispose={onDispose} />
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
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={blocked}
            onClick={() => onAddComment(review.selectedScenarioRevisionId)}
            size="sm"
            variant="outline"
          >
            Comment on this scenario
          </Button>
          <Button disabled={blocked} onClick={() => onAddComment()} size="sm" variant="ghost">
            Comment on all scenarios
          </Button>
        </div>
      </div>
    </details>
  )
}

function ScenarioReviewControls({
  error,
  review,
  comments,
  ...callbacks
}: {
  error: string | null
  review: ScenarioReviewState | null
  comments: Portfolio['comments']
} & ScenarioReviewCallbacks) {
  return (
    <>
      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
      {review && (
        <section className="space-y-4" aria-label="Scenario review controls">
          <ScenarioApproval review={review} {...callbacks} />
          <ScenarioFeedback review={review} {...callbacks} />
          <ScenarioComments review={review} {...callbacks} />
        </section>
      )}
      {!review && comments.length > 0 && (
        <details>
          <summary className={summaryClass}>Comments ({comments.length})</summary>
          <div className="mt-2">
            <CommentList comments={comments} />
          </div>
        </details>
      )}
    </>
  )
}

/** The scenario on screen can be decided alone. When it is the only one left, the main button already covers it. */
function decidableAlone(scenario: Scenario | undefined, pending: number, coverageBlocked: boolean) {
  if (!scenario || scenario.decisions.length || pending < 2) return undefined
  return {
    scenarioRevisionId: scenario.scenarioRevisionId,
    unresolved: coverageBlocked || scenarioGaps(scenario).blocked,
  }
}

function scenarioPlans(scenarios: Scenario[]) {
  return scenarios.map(scenario => {
    const intent = read(scenario.behavioralIntentJson)
    return {
      title: scenarioTitle(scenario) ?? '',
      coverageChecks: Array.isArray(intent.coverageChecks) ? intent.coverageChecks : [],
      requirementIds: list(intent.requirementIds),
      steps: plannedSteps(intent),
    }
  })
}

/** Undecided scenarios whose test sends a request that changes data. */
function pendingChanges(scenarios: Scenario[], design?: DesignerView | null) {
  return scenarios.flatMap(scenario => {
    if (scenario.decisions.length) return []
    const request = pinnedCheck(scenario, design)?.check.asksBefore
    return request ? [`${scenarioTitle(scenario) ?? scenario.stableScenarioId} (${request})`] : []
  })
}

function PortfolioDetails({
  portfolio,
  scenarios,
  plans,
  scope,
}: {
  portfolio: Portfolio
  scenarios: Scenario[]
  plans: ReturnType<typeof scenarioPlans>
  scope?: CoverageScope
}) {
  const [detailsOpen, setDetailsOpen] = useState(false)
  const { nodes, edges, dependencies, sharedSetup } = scenarioFlow(scenarios, portfolio.graphJson)
  const hasRelations = dependencies.length > 0 || (Array.isArray(sharedSetup) && sharedSetup.length > 0)
  return (
    <details className="text-sm text-muted-foreground" onToggle={event => setDetailsOpen(event.currentTarget.open)}>
      <summary className="app-focus w-fit cursor-pointer rounded text-xs">Details</summary>
      <div className="mt-2 space-y-4">
        <ScenarioProof scenarios={plans} scope={scope} />
        <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{portfolio.coverageRationale}</p>
        {hasRelations && (
          <>
            {detailsOpen && (
              <div
                aria-describedby="scenario-linear-dependency-view"
                aria-label="Visual scenario dependency graph. The same dependencies are listed below."
                className="h-64 min-w-0 overflow-hidden rounded-lg border bg-background"
                data-testid="scenario-readonly-flow"
                role="region"
                tabIndex={0}
              >
                <ReadonlyFlow edges={edges} nodes={nodes} />
              </div>
            )}
            <div id="scenario-linear-dependency-view">
              <ScenarioDependencyList dependencies={dependencies} scenarios={scenarios} />
            </div>
            <SharedSetupList setup={sharedSetup} />
          </>
        )}
        <p className="break-all font-mono text-[11px]">
          {portfolio.artifactRevisionId} · {portfolio.contentHash}
        </p>
      </div>
    </details>
  )
}

function ScenarioPortfolioReviewContent({
  placement,
  portfolio,
  coverageScope,
  design,
  autonomy,
  journeyId,
  stage,
  stateHash,
}: {
  placement?: ReviewPlacementData | null
  portfolio: Portfolio
  design?: DesignerView | null
  autonomy?: JourneyAutonomy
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
      fail('Every scenario already has a decision. Reload the page to see the latest.')
      return
    }
    const ids = nextIds(key)
    setError(null)
    startTransition(async () => {
      const finalRejection =
        decision === 'REJECTED' && pendingScenarioRevisionIds.length === rejectedScenarioRevisionIds.length
      const response = await decideQualityJourneyScenariosAction({
        placementHash: finalRejection ? placement?.remaining?.hash : placement?.hash,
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
      toast({ title: `${label} ${decision === 'APPROVED' ? 'approved' : 'rejected'}` })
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
      toast({ title: 'Comment added' })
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
      if (!response.success) return fail(response.error ?? 'Unable to resolve the comment.')
      toast({ title: 'Comment resolved' })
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
      if (!response.success) return fail(response.error ?? 'Unable to request changes.')
      toast({
        title: 'Changes requested',
        description: 'The designer will use your feedback to revise the scenarios.',
      })
      refresh()
    })
  }
  const plans = scenarioPlans(orderedScenarios)
  const changingData = pendingChanges(orderedScenarios, design)
  const review: ScenarioReviewState = {
    placementUnavailable: placement === null || Boolean(placement?.conflict),
    unresolved,
    selected: decidableAlone(selectedScenario, pendingScenarioRevisionIds.length, coverageQuestions.length > 0),
    selectedScenarioRevisionId: selectedScenario?.scenarioRevisionId,
    changingData,
    isPending,
    feedback,
    comment,
    blocking,
    pendingScenarioRevisionIds,
    comments: portfolio.comments,
  }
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
        <ScenarioCoverage rationale={portfolio.coverageRationale} scope={coverageScope} scenarios={plans} />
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
              autonomy={autonomy}
              design={design}
              scenario={selectedScenario}
            />
          )}
        </div>
        {placement !== undefined && <ReviewPlacement plan={placement} />}
        <ScenarioReviewControls
          error={error}
          review={canReview ? review : null}
          comments={portfolio.comments}
          onAddComment={addComment}
          onBlockingChange={setBlocking}
          onCommentChange={setComment}
          onDecide={decide}
          onDecidePending={decidePortfolio}
          onDispose={dispose}
          onFeedbackChange={setFeedback}
          onRequestRevision={() => requestRevision()}
        />
        <PortfolioDetails portfolio={portfolio} scenarios={orderedScenarios} plans={plans} scope={coverageScope} />
      </CardContent>
    </Card>
  )
}

export function ScenarioPortfolioReview({
  placement,
  portfolio,
  coverageScope,
  design,
  autonomy,
  journeyId,
  stage,
  stateHash,
}: {
  placement?: ReviewPlacementData | null
  portfolio: Portfolio | null
  design?: DesignerView | null
  autonomy?: JourneyAutonomy
  coverageScope?: CoverageScope
  journeyId: string
  stage: string
  stateHash: string
}) {
  if (!portfolio) return null
  return (
    <ScenarioPortfolioReviewContent
      placement={placement}
      key={portfolio.artifactRevisionId}
      design={design}
      autonomy={autonomy}
      journeyId={journeyId}
      portfolio={portfolio}
      coverageScope={coverageScope}
      stage={stage}
      stateHash={stateHash}
    />
  )
}
