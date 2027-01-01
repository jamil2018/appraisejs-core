import { isTestDraftRequest, parseJourneyTestRequest } from './workspace-request'
import { workspaceRecordLabel, type ConversationRecord } from './workspace-records'

// Derive navigation from the user's request. Provider Markdown cannot supply a URL or a command.
const editors = [
  ['TEST_SUITE', /\b(?:test )?suite\b/i],
  ['CASE_TEMPLATE', /\b(?:test )?(?:case|scenario) template\b/i],
  ['TEST_CASE', /\b(?:test case|scenario)\b/i],
  ['LOCATOR_GROUP', /\blocator group\b/i],
  ['LOCATOR', /\blocator\b/i],
  [
    'STEP_DEFINITION',
    /^(?:(?:a|an|the|my|our|new|custom|reusable) )*(?:step definition\b|action(?=$|\s+(?:named|called|for|to|that|which)\b))/i,
  ],
  ['MODULE', /\bmodule\b/i],
  ['ENVIRONMENT', /\benvironment\b/i],
  ['TAG', /\btag\b/i],
] as const

export function creationQuestion(kind: ConversationRecord['kind']) {
  if (kind === 'QUALITY_JOURNEY') return 'Would you like to start a Journey for these checks?'
  const label = workspaceRecordLabel(kind).toLowerCase()
  return 'Would you like to create ' + (/^[aeiou]/.test(label) ? 'an ' : 'a ') + label + '?'
}

export function chatNextStep(content: string) {
  const text = content.trim().replace(/[.!?]+$/, '')
  if (
    !text ||
    text.startsWith('/') ||
    /\b(?:not now|never|avoid|without starting|don’t|don't|do not|instead of|already|just explain|only explain|or)\b/i.test(
      text,
    )
  )
    return
  if (/^(?:no|not|skip|just|only)\b/i.test(text)) return
  const subject =
    /^(?:(?:we|i) (?:need|want|would like|have) (?:to )?|let['’]s |(?:can|could|should|shall) (?:you|we) |please |how (?:can|do|should|would) (?:we|i) )?(?:test|verify|evaluate|validate|start testing|write tests for|design tests for)\s+(.+)$/i.exec(
      text,
    )?.[1]
  if (
    subject &&
    subject.length <= 7995 &&
    parseJourneyTestRequest('Test ' + subject) === 'brief' &&
    !/^(?:if|whether|the latest|my|existing|saved|how many|results?\b)/i.test(subject)
  ) {
    return {
      kind: 'QUALITY_JOURNEY' as const,
      objective: 'Test ' + subject,
      question:
        subject.length <= 110
          ? 'Would you like to start a Journey to test ' + subject + '?'
          : creationQuestion('QUALITY_JOURNEY'),
    }
  }
  const request =
    /^(?:(?:we|i) (?:need|want|would like) (?:to )?|let['’]s |(?:can|could|should) (?:you|we) |please |how (?:can|do|should) (?:we|i) )?(?:add|draft|create|set up|make|save|build|write|plan)\s+(.+)$/i.exec(
      text,
    )?.[1]
  if (!request || /\b(?:to|into) (?:a |an |the )?(?:suite|module|group)\b/i.test(request)) return
  const kind = editors.find(([, pattern]) => pattern.test(request))?.[0]
  if (kind) return { kind, question: creationQuestion(kind) }
}

export function chatActionGuidance(content: string): string {
  if (isTestDraftRequest(content))
    return 'The user wants tests written. Offer them for review with save_drafted_tests from the scenarios group. Do not write them out in the reply. If the page or the expected result is missing, ask for it in one short question.'
  const step = chatNextStep(content)
  if (step)
    return (
      'Answer the request directly. Appraise will ask whether to ' +
      (step.kind === 'QUALITY_JOURNEY'
        ? 'start a Journey'
        : 'open the ' + workspaceRecordLabel(step.kind) + ' editor') +
      '. Do not repeat the offer, add a suggested Journey section, or ask for setup details that can wait for review.'
    )
  return 'When a concrete Appraise action would help, offer one relevant next step as a direct question about the user’s goal. Use available draft or review tools for supported handoffs. Ask for one missing detail if necessary. Do not offer unrelated actions, repeat an existing offer or treat a reply as authorization.'
}
