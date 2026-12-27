export const cucumberReportPath = 'test-results/cucumber-report.json'

/**
 * Runs inside the exported project. The report layout, its file name and the tags are a stable format:
 * AppraiseJS reads them later to match a CI failure to its test.
 */
export const cucumberReporter = `const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { dirname, join } = require('node:path')
const { scenarios } = require('./appraise-project.json')

const output = join(__dirname, '${cucumberReportPath}')
const plain = value => String(value).replace(/\\u001b\\[[0-9;]*m/g, '')

function attachment(result, name) {
  const found = result.attachments.find(item => item.name === name)
  if (!found) return
  try {
    return found.body || readFileSync(found.path)
  } catch { /* A missing file leaves the step without its attachment. */ }
}

function failure(row) {
  const reason = row.status === 'ERROR' ? 'The step could not finish.' : 'The check failed.'
  return [reason, row.expected && 'Expected: ' + row.expected, row.observed && 'Observed: ' + row.observed]
    .filter(Boolean)
    .join('\\n')
}

/** Problems outside the approved steps, such as a browser that did not start, are reported as hooks. */
function hook(keyword, status, message) {
  return { keyword, hidden: true, result: { status, duration: 0, error_message: message } }
}

function reportSteps(scenario, report, screenshot) {
  return scenario.steps.map((step, index) => {
    const row = (report && report.steps[index]) || { status: 'SKIPPED' }
    const failed = row.status === 'FAILED' || row.status === 'ERROR'
    return {
      keyword: step.keyword + ' ',
      name: step.name,
      line: step.line,
      match: { location: scenario.source + ':' + step.line },
      result: {
        status: failed ? 'failed' : row.status.toLowerCase(),
        duration: (row.durationMs || 0) * 1e6,
        ...(failed && { error_message: failure(row) }),
      },
      ...(failed &&
        screenshot && { embeddings: [{ data: screenshot.toString('base64'), mime_type: 'image/png' }] }),
    }
  })
}

function element(scenario, result) {
  const body = attachment(result, 'scenario-result')
  const report = body && JSON.parse(body.toString())
  const steps = reportSteps(scenario, report, attachment(result, 'failed-step'))
  if (report && report.status === 'SKIPPED') steps.unshift(hook('Before', 'skipped', report.reason))
  else if (result.status !== 'passed' && !steps.some(step => step.result.status === 'failed')) {
    const message = report
      ? 'The browser did not start or did not finish. Check the site address.'
      : plain((result.error && result.error.message) || 'The test did not finish.')
    if (steps.some(step => step.result.status === 'passed')) steps.push(hook('After', 'failed', message))
    else steps.unshift(hook('Before', 'failed', message))
  }
  return {
    id: scenario.scenarioRevisionId,
    keyword: 'Scenario',
    type: 'scenario',
    name: scenario.title,
    description: '',
    line: 1,
    tags: scenario.tags.map(name => ({ name, line: 1 })),
    steps,
  }
}

/** Writes one Cucumber JSON file. Each feature is one AppraiseJS brief, or the suite of tests made without one. */
module.exports = class CucumberReporter {
  results = new Map()

  onTestEnd(test, result) {
    this.results.set(test.title, result)
  }

  onEnd() {
    const features = new Map()
    for (const scenario of scenarios) {
      const result = this.results.get(scenario.scenarioRevisionId)
      if (!result) continue
      const id = scenario.journeyId || scenario.suiteId
      if (!features.has(id))
        features.set(id, {
          id,
          uri: (scenario.journeyId ? 'appraise://brief/' : 'appraise://suite/') + id,
          keyword: 'Feature',
          name: scenario.brief,
          description: '',
          line: 1,
          tags: scenario.journeyId ? [{ name: scenario.tags[0], line: 1 }] : [],
          elements: [],
        })
      features.get(id).elements.push(element(scenario, result))
    }
    mkdirSync(dirname(output), { recursive: true })
    writeFileSync(output, JSON.stringify([...features.values()], null, 2) + '\\n')
  }

  printsToStdio() {
    return false
  }
}
`
