export type ScenarioQuestion = { prompt: string; options: string[] }
export const unresolvedStep = (value: string) => /^needs? clarification\b/i.test(value.trim())

// Read older drafts as well as questions explicitly left by the designer.
// Both the review screen and the decision command must agree on what is open.
export function scenarioGaps(row: { behavioralIntentJson: string; enrichmentJson: string }) {
  const steps = JSON.parse(row.behavioralIntentJson)?.steps
  const notes = JSON.parse(row.enrichmentJson)?.feasibilityNotes
  const actions: string[] = Array.isArray(steps)
    ? steps.flatMap(step =>
        typeof step?.expected === 'string' && unresolvedStep(step.expected) ? [String(step.action)] : [],
      )
    : []
  const questions: ScenarioQuestion[] = []
  if (Array.isArray(notes))
    for (const line of notes
      .filter(note => typeof note === 'string')
      .join('\n')
      .split('\n')) {
      const match = /^\s*(Question|Option)\s*[:—-]\s*(.+)/i.exec(line)
      if (!match) continue
      if (match[1].toLowerCase() === 'question') questions.push({ prompt: match[2].trim(), options: [] })
      else questions.at(-1)?.options.push(match[2].trim())
    }
  return { actions, questions, blocked: Boolean(actions.length || questions.length) }
}

export function coverageSections(rationale: string) {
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
  return { goals, questions, excluded }
}
