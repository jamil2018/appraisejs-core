import ts from 'typescript'
import type { ActionChecks, ActionTry } from '@/types/action-try'
import type { ActionRepair } from './action-agent-proposal'

export function firstReason(error = '') {
  const read = (name: string) => new RegExp(`^${name}[^:\\n]*:\\s*(.+)$`, 'm').exec(error)?.[1]?.trim().slice(0, 120)
  const [expected, received] = [read('Expected'), read('Received')]
  if (expected && received) return `it expected ${expected}, but found ${received}`
  return (error.split('\n').find(line => line.trim()) ?? 'it didn’t finish').trim().slice(0, 200)
}

function failures(item: ActionTry) {
  if (item.passed) return []
  const mismatches = item.comparisons?.filter(field => !field.passed)
  if (mismatches?.length)
    return mismatches.map(({ name, expected, actual }) =>
      Number.isFinite(Number(expected)) && Number.isFinite(Number(actual))
        ? `${item.name} expected ${name} to be ${expected} but got ${actual}.`
        : `${item.name} returned an unexpected value for ${name}.`,
    )
  const where = item.line ? ` on line ${item.line}` : ''
  return [`${item.name} failed${where} — ${firstReason(item.error)}`]
}

// Compare the handlers actually saved. Omit comments, strings and long numbers from chat history.
function codeTokens(source: string) {
  const file = ts.createSourceFile('handler.ts', source, ts.ScriptTarget.Latest)
  const tokens: string[] = []
  function visit(node: ts.Node) {
    if (ts.isToken(node)) {
      if (node.kind === ts.SyntaxKind.EndOfFileToken) return
      const text = node.getText(file)
      tokens.push(ts.isIdentifier(node) || /^\d{1,4}$/.test(text) ? text : (ts.tokenToString(node.kind) ?? '…'))
    } else {
      node.getChildren(file).forEach(visit)
    }
  }
  visit(file)
  return tokens
}

export function describeRepair(before: string, after: string, explanation?: ActionRepair) {
  if (before.trim() === after.trim()) return undefined
  const previous = codeTokens(before)
  const current = codeTokens(after)
  let start = 0
  while (start < previous.length && previous[start] === current[start]) start++
  const preview = (tokens: string[]) =>
    tokens
      .slice(Math.max(0, start - 3), start + 9)
      .join(' ')
      .replace(/\s*\.\s*/g, '.')
      .slice(0, 96)
  const from = preview(previous)
  const to = preview(current)
  const lines = after.split('\n')
  const line = before.split('\n').findIndex((value, index) => value !== lines[index])
  const evidence =
    from && to && from !== to
      ? 'Code change · `' + from + '` → `' + to + '`'
      : 'Implementation changed starting on line ' + (line < 0 ? before.split('\n').length + 1 : line + 1) + '.'
  return { evidence, explanation }
}

/** Keep only the evidence needed for the reply, without retaining screenshots, logs or page contents. */
export function actionAttempt(
  { passed, diagnostics, tries }: ActionChecks,
  total: number,
  typed: boolean,
  repair?: ReturnType<typeof describeRepair>,
) {
  const count = tries.filter(item => item.passed).length
  const noun = typed ? 'unit test' : 'example'
  const cases = total === 1 ? noun : noun + 's'
  const errors = [...diagnostics.map(message => firstReason(message)), ...tries.flatMap(failures)]
  if (!tries.length) return { passed: false, outcome: 'No tests ran.', errors, repair }
  const missing = total - tries.length
  const outcome =
    [
      `${count} of ${total} ${cases} passed`,
      ...(count < tries.length ? [`${tries.length - count} failed`] : []),
      ...(missing > 0 ? [`${missing} didn’t run`] : []),
    ].join(', ') + '.'
  return { passed, outcome, errors, repair }
}

type Attempt = ReturnType<typeof actionAttempt>

function issues(label: string, errors: string[]) {
  const unique = [...new Set(errors)]
  if (!unique.length) return ''
  const shown = unique.slice(0, 5).map(error => '- ' + error.replaceAll(/[\r\n]+/g, ' ').slice(0, 260))
  if (unique.length > shown.length) shown.push(`- Plus ${unique.length - shown.length} more.`)
  return `\n\n${label}\n\n${shown.join('\n')}`
}

// A repair describes code. Keep predictions and provider-written test verdicts out of the report.
function includesTestClaim(text: string) {
  return (
    /\b(?:unverified|untested|tested|verified)\b/i.test(text) ||
    /\b(?:tests?|cases?|checks?|examples?|suite|run)\b[^.!?]{0,45}\b(?:pass(?:ed|ing)?|fail(?:ed|ing)?|succeed(?:ed)?|ran|run|green)\b/i.test(
      text,
    ) ||
    /\b(?:pass(?:ed|ing)?|fail(?:ed|ing)?)\s+(?:all\s+)?(?:\d+\s+)?(?:unit )?tests?\b/i.test(text) ||
    /\b\d+\s*(?:of|\/)\s*\d+\s+(?:unit )?tests?\b/i.test(text)
  )
}

function explainRepairs(attempts: Attempt[]) {
  const notes = attempts.flatMap(({ repair, passed }, index) => {
    if (!repair) return []
    const { explanation, evidence } = repair
    if (!explanation || includesTestClaim(explanation.cause) || includesTestClaim(explanation.change))
      return [{ index, text: evidence }]
    const cause = explanation.cause.replace(/\s+/g, ' ')
    const change = explanation.change.replace(/\s+/g, ' ')
    const label = passed ? 'How I fixed it' : 'What I tried'
    return [
      { index, text: `**What went wrong (AI diagnosis)**  \n${cause}\n\n**${label}**  \n${change}\n\n${evidence}` },
    ]
  })
  return notes
    .map(({ index, text }) =>
      notes.length === 1 && index === attempts.length - 1 ? `\n\n${text}` : `\n\n**Attempt ${index + 1}**\n\n${text}`,
    )
    .join('')
}

/** A provider writes its proposal before execution. Only the runner can report how it went. */
export function actionResult(title: string, attempts: Attempt[]) {
  const last = attempts.at(-1)!
  const previous = attempts.slice(0, -1).flatMap(item => item.errors)
  const rerun = attempts.length > 1 ? ` on attempt ${attempts.length}` : ''
  const status = last.passed ? 'Verified' : 'Couldn’t verify'
  const explanation = explainRepairs(attempts)
  const earlier = explanation ? 'Earlier errors' : 'Fixed before the final run'
  return (
    `**${status} ${title}${rerun}.** ${last.outcome}` +
    explanation +
    issues('Current errors', last.errors) +
    issues(
      last.passed ? earlier : 'Earlier attempts',
      previous.filter(error => !last.errors.includes(error)),
    )
  )
}
