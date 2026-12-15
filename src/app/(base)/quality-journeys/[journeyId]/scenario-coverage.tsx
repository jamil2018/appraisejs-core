import { CircleHelp, Target } from 'lucide-react'
import type { ScenarioFlowStep } from './scenario-flow'

export type CoverageScope = {
  requirements: Array<{ requirementId: string; statement: string }>
  excluded: string[]
}

type Plan = {
  title: string
  requirementIds: string[]
  steps: ScenarioFlowStep[]
}

// Older drafts mix internal references and prose. Use their linked requirements and
// proposed steps for the overview, keeping the complete draft in Technical details.
const internal =
  /\b(?:req[-_:]|app-scout[-_:]|obs[-_:]|sha256:|frozen locator|locator IDs?|canonical|ACTIVE access|resource bindings?|observationIds|requirementIds|approved route\b|[a-f0-9]{32,})/i
function readable(text: string) {
  return text.trim().length > 0 && text.length <= 320 && !internal.test(text)
}

function reviewWording(text: string) {
  return text
    .replace(/\bFrom ([\w.-]+) path \/,/g, 'From the $1 home page,')
    .replace(/\bon \/(?=[.,]?$)/, 'on the home page')
    .replace(/^(Enter a search term) in (?:[\w.-]+ )?search entry\b/i, '$1')
    .replace(/^Confirm results that match the search term appear\b/i, 'Check that matching results appear')
}

function coverageSummary(rationale: string, scenarios: Plan[], scope?: CoverageScope) {
  const lines = rationale
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
  const goals: string[] = []
  const questions: string[] = []
  const excluded: string[] = []
  for (const line of lines) {
    const section = /^(Still unclear|Not covered)\s*[—–:-]\s*(.+)$/i.exec(line)
    if (!section) goals.push(line)
    else if (section[1].toLowerCase() === 'still unclear') questions.push(section[2])
    else excluded.push(section[2])
  }
  const linked = new Set(scenarios.flatMap(plan => plan.requirementIds))
  const plain =
    readable(goals.join(' ')) && ![...linked].some(id => id.length >= 4 && goals.some(line => line.includes(id)))
  const requirements = scope?.requirements.filter(row => linked.has(row.requirementId) && readable(row.statement))
  const titles = scenarios.map(plan => plan.title).filter(readable)
  const checks = plain ? goals : requirements?.length ? requirements.map(row => row.statement) : titles
  const unclear = questions.filter(readable)
  const flaggedSteps = !unclear.length
  const pending = scenarios
    .flatMap(plan => plan.steps)
    .filter(step => /^needs clarification\b/i.test(step.expected?.trim() ?? ''))
  const missingControls =
    flaggedSteps &&
    pending.length > 0 &&
    pending.every(step => /locator ID|no observed (?:\w+ )?control/i.test(step.expected ?? ''))
  if (flaggedSteps) unclear.push(...pending.map(step => step.action).filter(readable))
  if (pending.length && !unclear.length) unclear.push('Review the flagged steps in the scenarios below.')
  return {
    checks: checks.length ? checks : ['Review the proposed steps below.'],
    unclear: [...new Set(unclear)],
    flaggedSteps,
    missingControls,
    excluded: excluded.some(readable) ? excluded.filter(readable) : (scope?.excluded.filter(readable) ?? []),
  }
}

function Points({ items }: { items: string[] }) {
  if (items.length === 1) return <p>{reviewWording(items[0])}</p>
  const points = (values: string[]) => (
    <ul className="list-disc space-y-0.5 pl-4 marker:text-muted-foreground">
      {values.map((text, index) => (
        <li key={index}>{reviewWording(text)}</li>
      ))}
    </ul>
  )
  return (
    <>
      {points(items.slice(0, 3))}
      {items.length > 3 && (
        <details>
          <summary className="app-focus w-fit cursor-pointer text-muted-foreground">{items.length - 3} more</summary>
          {points(items.slice(3))}
        </details>
      )}
    </>
  )
}

export function ScenarioCoverage({
  rationale,
  scenarios,
  scope,
}: {
  rationale: string
  scenarios: Plan[]
  scope?: CoverageScope
}) {
  const { checks, unclear, excluded, flaggedSteps, missingControls } = coverageSummary(rationale, scenarios, scope)
  return (
    <section aria-label="Test coverage" className="space-y-3 text-sm leading-relaxed [overflow-wrap:anywhere]">
      <div className="flex gap-2.5">
        <Target aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" />
        <div className="min-w-0 space-y-1">
          <h3 className="font-semibold text-foreground">What we’ll check</h3>
          <Points items={checks} />
        </div>
      </div>
      {unclear.length > 0 && (
        <div className="flex gap-2.5">
          <CircleHelp aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
          <div className="min-w-0 space-y-1">
            <h3 className="font-medium text-warning">{flaggedSteps ? 'Steps to confirm' : 'Still unclear'}</h3>
            {missingControls && <p>Appraise couldn’t confirm which parts of the page to use for these steps.</p>}
            <Points items={unclear} />
          </div>
        </div>
      )}
      {excluded.length > 0 && (
        <details className="ml-6 text-muted-foreground">
          <summary className="app-focus w-fit cursor-pointer rounded">Not covered ({excluded.length})</summary>
          <div className="mt-1">
            <Points items={excluded} />
          </div>
        </details>
      )}
    </section>
  )
}
