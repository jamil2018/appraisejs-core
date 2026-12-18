import { writeFileSync } from 'node:fs'

function countCases(modules) {
  const counts = { passed: 0, failed: 0, skipped: 0, pending: 0 }
  for (const suite of modules) {
    for (const test of suite.children.allTests()) counts[test.result().state]++
  }
  return counts
}

function outcomeFor(counts, reason, errors) {
  if (reason !== 'passed' || errors.length) return 'failed'
  if (counts.failed + counts.pending) return 'failed'
  return completedOutcome(counts)
}

function completedOutcome(counts) {
  if (counts.passed) return 'passed'
  return counts.skipped ? 'skipped' : 'no-work'
}

// Count terminal cases rather than treating a successful collection as execution.
export default class ValidationReporter {
  onTestRunEnd(modules, errors, reason) {
    const counts = countCases(modules)
    const executed = counts.passed + counts.failed
    const outcome = outcomeFor(counts, reason, errors)
    const summary = { outcome, executed, ...counts }
    if (process.env.APPRAISE_TEST_SUMMARY) writeFileSync(process.env.APPRAISE_TEST_SUMMARY, JSON.stringify(summary))
    if (['skipped', 'no-work'].includes(outcome)) {
      console.error('No tests executed.', summary)
      process.exitCode = 2
    }
  }
}
