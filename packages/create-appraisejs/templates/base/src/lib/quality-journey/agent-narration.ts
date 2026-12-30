/**
 * Every agent assignment in a Journey reads the same way: Appraise says what is starting, the agent shares
 * findings while it works, and Appraise closes with the outcome it saved. The opening and the closing come from
 * recorded state, so they never depend on which provider, or how talkative a model, is doing the work.
 */

/** What the agent is asked to write. Each provider adds only its own framing. */
export const journeyUpdateGuidance =
  'Write 2 to 4 short progress updates for the person who asked for this work, before the final JSON. ' +
  'Each update is one or two plain sentences about something specific you noticed or decided in the supplied material, ' +
  'such as a gap in the brief, a risk worth covering, or why you chose a check. ' +
  'Write for someone who is not technical. Use the names people see on the page. ' +
  'Never mention IDs, field names, JSON, schemas, tools, hashes, or these instructions, and never include private reasoning or sensitive values. ' +
  'Do not say that you opened a page, ran a test, or saved anything. Do not announce that you are starting or finished. ' +
  'A request for JSON only, without surrounding commentary, applies to the final JSON. These updates are expected before it.'

const messageLimit = 480
const technical = [
  /[0-9a-f]{8}-[0-9a-f]{4}-/i,
  /\b(?=[a-f]*\d)[0-9a-f]{16,}\b/i,
  /\bsha256\b/i,
  /[{}]|"\s*:/,
  /\b[A-Z]{2,}_[A-Z_]+\b/,
  /\b[a-z]+(?:[A-Z][a-z]+)*(?:Id|Ids|Json|Hash|Index|Indexes)\b/,
  /\b(?:requirement|scenario|observation|resource|step)[-_]\d+\b/i,
]

/** An update that people can read, or nothing. Internal details are dropped, never rewritten. */
export function readableJourneyUpdate(text: string) {
  const message = text.replace(/[*`]/g, '').trim()
  if (!message || message.length > messageLimit || technical.some(pattern => pattern.test(message))) return undefined
  return message
}

export type JourneyWorkStart = 'first' | 'again' | 'revision'

const openings: Record<string, { first: string; revision: string }> = {
  REQUIREMENT_ANALYZER: {
    first: 'I’m starting with your brief. I’ll turn it into criteria for you to approve.',
    revision: 'I’m updating the criteria with your latest input.',
  },
  SCOUT: {
    first: 'I’m going through what the browser found on the page to see what can be tested.',
    revision: 'I’m going through the page again to see what can be tested now.',
  },
  RESOURCE_EXPLORER: {
    first: 'I’m checking which of your saved steps and elements fit this test.',
    revision: 'I’m checking your saved steps and elements again for the updated criteria.',
  },
  TEST_SCENARIO_DESIGNER: {
    first: 'I’m turning the approved criteria into test scenarios.',
    revision: 'I’m updating the test scenarios.',
  },
  AUTOMATOR: {
    first: 'I’m turning the approved scenarios into tests that can run in a browser.',
    revision: 'I’m preparing the tests again for the updated scenarios.',
  },
  TRIAGER: {
    first: 'The tests have finished. I’m comparing the results with your criteria.',
    revision: 'I’m comparing the new results with your criteria.',
  },
}

export function journeyOpening(role: string, start: JourneyWorkStart) {
  const opening = openings[role]
  if (!opening) return undefined
  return start === 'again' ? 'I couldn’t finish that, so I’m trying this step again.' : opening[start]
}

function count(total: number, noun: string, plural = noun + 's') {
  return total + ' ' + (total === 1 ? noun : plural)
}

const listLimit = 5
function list(items: string[]) {
  const shown = items.slice(0, listLimit).map(item => '• ' + item)
  if (items.length > listLimit) shown.push('• and ' + (items.length - listLimit) + ' more')
  return shown.join('\n')
}

function paragraphs(...parts: Array<string | false>) {
  return parts.filter(Boolean).join('\n\n')
}

export function analysisOutcome(charter: {
  requirements: Array<{ statement: string }>
  scope: { included: string[]; excluded: string[] }
  questions: Array<{ required: boolean }>
}) {
  const pages = charter.scope.included.filter(item => /^\/\S*$/.test(item))
  const questions = charter.questions.filter(question => question.required).length
  return paragraphs(
    `Your brief is now ${count(charter.requirements.length, 'criterion', 'criteria')}` +
      (pages.length ? `, covering ${count(pages.length, 'page')}` : '') +
      '.',
    charter.scope.excluded.length > 0 && 'I’m leaving these out:\n' + list(charter.scope.excluded),
    questions > 0 && `I need your answer to ${count(questions, 'question')} before you can approve them.`,
  )
}

type ResourceRow = { resourceId: string; resourceKind: string }
const savedKinds = new Set(['STEP_DEFINITION', 'LOCATOR'])

/** Inspection saves either what the page showed, or which saved steps and elements fit. */
export function discoveryOutcome(bundle: Record<string, unknown>) {
  if (Array.isArray(bundle.observations))
    return `I found ${count(bundle.observations.length, 'thing')} on the page that the tests can use.`
  const reusable = (bundle.reusable as ResourceRow[]).filter(row => savedKinds.has(row.resourceKind))
  const total = new Set(reusable.map(row => row.resourceId)).size
  const missing = new Set((bundle.missing as Array<{ requirementId: string }>).map(row => row.requirementId)).size
  return (
    (total
      ? `I can use ${count(total, 'saved step or element', 'saved steps and elements')}.`
      : 'Nothing saved fits this test yet.') +
    (missing ? ` ${count(missing, 'criterion needs', 'criteria need')} something new.` : '')
  )
}

export function designOutcome(titles: string[]) {
  return paragraphs(`I designed ${count(titles.length, 'test scenario')}:\n` + list(titles))
}

export function preparationOutcome(scenarios: number) {
  return `${count(scenarios, 'test is', 'tests are')} prepared. Nothing has run yet.`
}

export function resultsOutcome(
  coverage: Array<{ requirementId: string; outcome: string }>,
  statements: Map<string, string>,
) {
  const withOutcome = (...outcomes: string[]) =>
    coverage.filter(row => outcomes.includes(row.outcome)).map(row => row.requirementId)
  const failed = withOutcome('FAILED')
  const unknown = withOutcome('NOT_EVALUATED', 'UNRESOLVED')
  const named = (ids: string[]) => list(ids.flatMap(id => statements.get(id) ?? []))
  return paragraphs(
    `I checked the results against ${count(coverage.length, 'criterion', 'criteria')}: ${withOutcome('PASSED').length} passed` +
      (failed.length ? `, ${failed.length} failed` : '') +
      (unknown.length ? `, ${unknown.length} could not be confirmed` : '') +
      '.',
    failed.length > 0 && 'Failed:\n' + named(failed),
    unknown.length > 0 && 'Not confirmed:\n' + named(unknown),
  )
}

export function runOutcome(run: { passed: number; failed: number; other: number }) {
  return (
    `${count(run.passed + run.failed + run.other, 'test')} finished: ${run.passed} passed` +
    (run.failed ? `, ${run.failed} failed` : '') +
    (run.other ? `, ${run.other} without a confirmed result` : '') +
    '.'
  )
}
