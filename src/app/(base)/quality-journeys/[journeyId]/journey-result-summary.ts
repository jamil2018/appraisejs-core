import type { CoverageGap } from '@/lib/quality-journey/requirement-coverage'
import type { ConversationJourneyEvidenceRun as Run } from '@/services/conversation/conversation-journey-evidence'

import { unverifiedReasons } from './journey-outcomes'

/** Only PASSED counts as a pass. Every other state keeps its own name, icon and color. */
export type ResultState = 'PASSED' | 'FAILED' | 'PARTLY_RUN' | 'UNVERIFIED' | 'SKIPPED' | 'NOT_RUN'
export type CheckedItem = {
  id: string
  title: string
  state: ResultState
  reason?: string
  /** The run recorded no name for this test, so its title is only a number. */
  unnamed?: boolean
}

export type ReviewedRequirement = {
  requirementId: string
  statement: string
  outcome: string
  rationale: string
  testRunIds: string[]
  scenarioRevisionIds: string[]
}
export type RequirementGap = CoverageGap & { testRunIds: string[]; scenarioRevisionIds?: string[] }

export const unattributedFailure = 'A test failed, but the review could not tell whether the app is at fault.'

export function runsFor(row: { testRunIds: string[]; scenarioRevisionIds?: string[] }, runs: readonly Run[]) {
  return runs.filter(
    run =>
      row.testRunIds.includes(run.testRunId) &&
      (!run.scenarioRevisionId ||
        !row.scenarioRevisionIds?.length ||
        row.scenarioRevisionIds.includes(run.scenarioRevisionId)),
  )
}

function reviewedState(row: ReviewedRequirement, runs: readonly Run[], gap: boolean): ResultState {
  const outcomes = runs.map(run => run.outcome)
  if (!outcomes.length) return 'NOT_RUN'
  if (outcomes.includes('UNVERIFIED')) return 'UNVERIFIED'
  if (outcomes.includes('FAILED')) return row.outcome === 'FAILED' ? 'FAILED' : 'UNVERIFIED'
  if (outcomes.length < row.scenarioRevisionIds.length) return 'PARTLY_RUN'
  if (outcomes.includes('SKIPPED')) return 'SKIPPED'
  return row.outcome === 'PASSED' && !gap ? 'PASSED' : 'UNVERIFIED'
}

/** A reviewed pass still needs every one of its runs to have a verified pass, and no coverage gap. */
export function reviewedItems(
  requirements: readonly ReviewedRequirement[],
  runs: readonly Run[],
  gaps: readonly RequirementGap[],
): CheckedItem[] {
  return requirements.map(row => {
    const own = runsFor(row, runs)
    const gap = gaps.find(item => item.requirementId === row.requirementId)
    const state = reviewedState(row, own, Boolean(gap))
    const unread = own.find(run => run.reason)?.reason
    return {
      id: row.requirementId,
      title: row.statement,
      state,
      ...(state === 'UNVERIFIED' && {
        reason: unread
          ? unverifiedReasons[unread]
          : own.some(run => run.outcome === 'FAILED')
            ? unattributedFailure + ' ' + row.rationale
            : (gap?.reason ?? row.rationale),
      }),
    }
  })
}

/** Used until a review is available. A passing test that leaves a requirement open is not shown as passed. */
export function testItems(runs: readonly Run[], gaps: readonly RequirementGap[] = []): CheckedItem[] {
  return runs.map((run, index) => {
    const gap = run.outcome === 'PASSED' && gaps.find(item => runsFor(item, [run]).length)
    const reason = run.reason ? unverifiedReasons[run.reason] : gap ? gap.reason : undefined
    return {
      id: run.scenarioRevisionId ?? run.testRunId,
      title: run.title || 'Test ' + (index + 1),
      state: gap ? 'UNVERIFIED' : run.outcome,
      ...(!run.title && { unnamed: true }),
      ...(reason && { reason }),
    }
  })
}

export type ResultUnit = 'requirement' | 'test'

export function readResult(items: readonly CheckedItem[], unit: ResultUnit) {
  const total = items.length
  const count = (state: ResultState) => items.filter(item => item.state === state).length
  const passed = count('PASSED')
  const failed = count('FAILED')
  const open = total - passed - failed
  const some = (n: number) =>
    total === 1 ? `The ${unit}` : n === total ? `All ${total} ${unit}s` : `${n} of ${total} ${unit}s`
  if (!total) return { tone: 'warning', headline: 'No result to show', passed, failed, open } as const
  if (failed) return { tone: 'danger', headline: some(failed) + ' failed', passed, failed, open } as const
  if (open)
    return {
      tone: 'warning',
      headline:
        total > 1 && open === total
          ? `None of the ${total} ${unit}s confirmed`
          : some(open) + (total === 1 ? ' was not confirmed' : ' not confirmed'),
      passed,
      failed,
      open,
    } as const
  return { tone: 'success', headline: some(passed) + ' passed', passed, failed, open } as const
}

/**
 * Open items are saved with an internal code, such as “TARGET_DEFECT: …”, and a failed test is saved once for the test
 * and once for its requirement. Show each one once, in words. The saved record itself never changes.
 */
export function openItemTexts(items: readonly { summary: string }[]) {
  return Array.from(new Set(items.map(item => item.summary.replace(/^[A-Z]+(?:_[A-Z]+)*: /, ''))))
}
