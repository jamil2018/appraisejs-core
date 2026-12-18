import { writeFileSync } from 'node:fs'

export default class HarnessPlaywrightReporter {
  onBegin(_config, suite) {
    this.suite = suite
  }

  onEnd(result) {
    const cases = this.suite.allTests()
    const skipped = cases.filter(test => test.outcome() === 'skipped').length
    const executed = cases.length - skipped
    const outcome = result.status !== 'passed' ? 'failed' : caseOutcome(executed, skipped)
    writeFileSync(process.env.APPRAISE_TEST_SUMMARY, JSON.stringify({ outcome, executed, skipped }))
    if (!executed) return { status: 'failed' }
  }
}

function caseOutcome(executed, skipped) {
  if (executed) return 'passed'
  return skipped ? 'skipped' : 'no-work'
}
