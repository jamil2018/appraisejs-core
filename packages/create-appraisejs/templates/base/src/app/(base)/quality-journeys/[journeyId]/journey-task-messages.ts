import { runOutcome } from '@/lib/quality-journey/agent-narration'
import type { StageTask } from './stage-messages'
import type { PreparedScenario } from './prepared-scenario-flow'
import type { DesignerView } from '@/lib/quality-journey/designer'
import type { getQualityJourneyExecution } from '@/services/coordinator/quality-journey-execution-service'
import type { ConversationJourneyEvidenceRun } from '@/services/conversation/conversation-journey-evidence'
import type { RunProgress, RunStepState } from '@/lib/test-run/run-progress'

type Cycle = Awaited<ReturnType<typeof getQualityJourneyExecution>>['cycles'][number]
type RunEvidence = Pick<
  ConversationJourneyEvidenceRun,
  'executionCycleId' | 'testRunId' | 'runId' | 'outcome' | 'steps'
>

export const browsers: Record<string, string> = { CHROMIUM: 'Chromium', FIREFOX: 'Firefox', WEBKIT: 'WebKit' }
const stepStates: Record<Exclude<RunStepState, 'RUNNING'>, string> = {
  PASSED: 'Passed',
  FAILED: 'Failed',
  SKIPPED: 'Skipped',
  PENDING: 'Pending',
  UNDEFINED: 'Undefined',
}

function count(total: number, noun: string) {
  return total + ' ' + noun + (total === 1 ? '' : 's')
}

// Use only the capsule selection already scoped to this Journey and execution.
// A planned step can expand into multiple operations. Never log their arguments.
export function preparationMessages(prepared: PreparedScenario[], checkpoints: DesignerView['checkpoints'] = []) {
  const messages: StageTask[] = []
  const recheck = checkpoints.findLast(item => item.operation === 'preparation_recheck')
  if (recheck?.status === 'VERIFIED') messages.push({ text: 'Checked the approved page again' })
  for (const [index, scenario] of prepared.entries()) {
    const actionById = new Map(scenario.steps.filter(step => !step.missingIntent).map(step => [step.id, step.action]))
    const counts = new Map<string, number>()
    for (const operation of scenario.operations) counts.set(operation.stepId, (counts.get(operation.stepId) ?? 0) + 1)
    const prefix = prepared.length > 1 ? 'Scenario ' + (index + 1) + ' · ' : ''
    for (const [stepId, total] of counts) {
      const action = actionById.get(stepId)
      messages.push({ text: prefix + 'Prepared ' + (action ?? count(total, 'action')) })
    }
  }
  return messages
}

// Generated report steps include a technical suffix when the approved action
// expands into several checks. Keep the distinct operation without its internal index.
export function stepLabel(label: string) {
  const clean = label.replace(/^(GIVEN|WHEN|THEN|AND|BUT)\s+/, '').trim()
  const suffix = / \[operation \d+: ([^\]]+)\]$/.exec(clean)
  if (!suffix) return clean
  const action = clean.slice(0, suffix.index)
  const operation = suffix[1]
  // Prefer the approved target in the standard public inspection templates.
  const target = /^Find (.+) on the page$/.exec(action)?.[1] ?? /^Find (the .+ field)$/.exec(action)?.[1]
  switch (operation.toLowerCase()) {
    case 'navigate to url':
      return action
    case 'assert url route equals':
      return 'Check the URL path'
    case 'wait for element state':
      return 'Wait for ' + (target ?? 'the element')
    case 'assert visible':
      return 'Check that ' + (target ?? 'the element') + ' is visible'
    case 'assert element equals text':
      return target ? 'Check that the text matches ' + target : 'Check the element text'
    default:
      return action + ' · ' + operation[0].toUpperCase() + operation.slice(1)
  }
}

function stepMessage(prefix: string, label: string, state: Exclude<RunStepState, 'RUNNING'>): StageTask {
  // The mark beside a step already says that it passed.
  const text = prefix + stepLabel(label) + (state === 'PASSED' ? '' : ' · ' + stepStates[state])
  return state === 'PASSED' ? { text } : { text, failed: true }
}

const inspectionOperations = new Set([
  'browser.navigation.goto',
  'browser.navigation.assertion.assert.url.route.equals',
  'browser.synchronization.wait.for.element.state',
  'browser.assertions.visible',
  'browser.text.assertion.assert.element.equals.text',
])

// Only describe inspection-only scope for a complete set of corroborated runs
// and the exact prepared actions selected for this execution cycle.
export function inspectionOnly(prepared: PreparedScenario[], runs: RunEvidence[], cycle: Cycle | undefined) {
  return Boolean(
    cycle &&
    runs.length > 0 &&
    runs.length === cycle.testRuns.length &&
    prepared.length === runs.length &&
    runs.every(
      run =>
        run.outcome === 'PASSED' &&
        run.executionCycleId === cycle.id &&
        cycle.testRuns.some(test => test.testRunId === run.testRunId && test.runId === run.runId),
    ) &&
    prepared.every(
      item =>
        item.operations.length > 0 &&
        item.operations.every(operation => inspectionOperations.has(operation.operationId)),
    ) &&
    prepared.reduce((total, item) => total + item.operations.length, 0) ===
      runs.reduce((total, item) => total + item.steps.length, 0),
  )
}

function finishedRun(prefix: string, report?: RunEvidence): StageTask[] {
  if (!report || report.outcome === 'UNVERIFIED' || !report.steps.length)
    return [{ text: prefix + 'Finished, but the step results could not be verified', failed: true }]
  return report.steps.map(step => stepMessage(prefix, step.label, step.status))
}

/** What the test run did. Appraise runs the tests itself, so it also opens and closes this stage. */
export function executionMessages(cycle: Cycle | undefined, evidence: RunEvidence[]) {
  const steps: StageTask[] = []
  const tally = { passed: 0, failed: 0, other: 0 }
  for (const [index, run] of cycle?.testRuns.entries() ?? []) {
    const prefix = cycle && cycle.testRuns.length > 1 ? 'Test ' + (index + 1) + ' · ' : ''
    const report = evidence.find(
      item => item.executionCycleId === cycle?.id && item.testRunId === run.testRunId && item.runId === run.runId,
    )
    if (run.status === 'CANCELLED') {
      steps.push({ text: prefix + 'Cancelled', failed: true })
      tally.other++
    } else if (run.status === 'COMPLETED') {
      steps.push(...finishedRun(prefix, report))
      if (report?.outcome === 'PASSED') tally.passed++
      else if (report?.outcome === 'FAILED') tally.failed++
      else tally.other++
    }
  }
  const messages: string[] = []
  if (!cycle?.testRuns.length) {
    if (cycle?.status === 'COMPLETED') messages.push('Finished running the approved tests.')
    return { messages, steps }
  }
  const browser = browsers[cycle.browserEngine]
  messages.push('I’m running the approved tests' + (browser ? ' in ' + browser : '') + '.')
  if (cycle.status === 'CANCELLED') messages.push('The test run was cancelled.')
  // Without a report there is nothing confirmed to count.
  else if (cycle.testRuns.length === tally.passed + tally.failed + tally.other && tally.passed + tally.failed)
    messages.push(runOutcome(tally))
  else if (cycle.status === 'FAILED') messages.push('The test run stopped before it finished.')
  else if (cycle.status === 'COMPLETED') messages.push('The tests finished. Their results still need to be confirmed.')
  return { messages, steps }
}

export function liveStepMessages(progress: RunProgress) {
  const selected = progress.selected
  if (progress.status !== 'RUNNING' || selected?.source !== 'live') return
  const completed: StageTask[] = []
  let current: string | undefined
  for (const step of selected.steps) {
    if (step.state === 'RUNNING')
      current = 'Running step ' + (step.index + 1) + ' of ' + selected.totalSteps + ' · ' + stepLabel(step.label)
    else completed.push(stepMessage('', step.label, step.state))
  }
  return { completed, current }
}
