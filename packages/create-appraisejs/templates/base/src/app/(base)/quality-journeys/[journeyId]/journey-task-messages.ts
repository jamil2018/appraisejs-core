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
  const messages: string[] = []
  const recheck = checkpoints.findLast(item => item.operation === 'preparation_recheck')
  if (recheck?.status === 'VERIFIED') messages.push('Rechecked the approved page against the scenario.')
  for (const [index, scenario] of prepared.entries()) {
    const actionById = new Map(scenario.steps.filter(step => !step.missingIntent).map(step => [step.id, step.action]))
    const counts = new Map<string, number>()
    for (const operation of scenario.operations) counts.set(operation.stepId, (counts.get(operation.stepId) ?? 0) + 1)
    const prefix = prepared.length > 1 ? 'Scenario ' + (index + 1) + ' · ' : ''
    for (const [stepId, total] of counts) {
      const action = actionById.get(stepId)
      messages.push(prefix + 'Prepared ' + count(total, 'action') + (action ? ' · ' + action : ''))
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

function stepMessage(index: number, label: string, state: Exclude<RunStepState, 'RUNNING'>) {
  return 'Step ' + (index + 1) + ' · ' + stepLabel(label) + ' · ' + stepStates[state]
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

export function executionMessages(cycle: Cycle | undefined, evidence: RunEvidence[]) {
  if (!cycle) return []
  const browser = browsers[cycle.browserEngine]
  const messages: string[] = []
  for (const [index, run] of cycle.testRuns.entries()) {
    const prefix = cycle.testRuns.length > 1 ? 'Run ' + (index + 1) + ' · ' : ''
    const report = evidence.find(
      item => item.executionCycleId === cycle.id && item.testRunId === run.testRunId && item.runId === run.runId,
    )
    if (run.status === 'CANCELLED') {
      messages.push(prefix + 'Test run cancelled.')
    } else if (run.status === 'COMPLETED') {
      if (!report || report.outcome === 'UNVERIFIED' || !report.steps.length) {
        messages.push(prefix + 'Test run finished. Step results could not be verified.')
        continue
      }
      messages.push(prefix + (browser ?? 'The runner') + ' reported ' + count(report.steps.length, 'step') + '.')
      for (const [i, step] of report.steps.entries()) messages.push(prefix + stepMessage(i, step.label, step.status))
    } else if (run.status === 'RUNNING' || run.status === 'CANCELLING') {
      messages.push(prefix + 'Started the test' + (browser ? ' in ' + browser : '') + '.')
    }
  }
  if (cycle.status === 'FAILED') messages.push('The test run failed.')
  if (!messages.length && cycle.status === 'CANCELLED') messages.push('The test run was cancelled.')
  if (!messages.length && cycle.status === 'COMPLETED') messages.push('Finished running the approved tests.')
  return messages
}

export function liveStepMessages(progress: RunProgress) {
  const selected = progress.selected
  if (progress.status !== 'RUNNING' || selected?.source !== 'live') return
  const completed: string[] = []
  let current: string | undefined
  for (const step of selected.steps) {
    if (step.state === 'RUNNING')
      current = 'Running step ' + (step.index + 1) + ' of ' + selected.totalSteps + ' · ' + stepLabel(step.label)
    else completed.push(stepMessage(step.index, step.label, step.state))
  }
  return { completed, current }
}
