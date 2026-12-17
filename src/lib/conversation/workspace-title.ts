// Labels are presentation only. The brief, conversation history, and approved
// requirements always keep the full, unmodified request.
export const titleInstruction =
  'Write a specific 3–7 word sidebar title in the user’s language. Name the feature or issue and the intent. Omit greetings, introductory words, secrets, URLs, identifiers and final punctuation. Do not quote or repeat the request.'

export function suggestedTitle(value: unknown, request: string) {
  if (typeof value !== 'string' || value.length > 100 || /[\r\n<>\u202a-\u202e\u2066-\u2069]/u.test(value)) return
  const title = value
    .trim()
    .replace(/^["“]|["”]$/gu, '')
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '')
  if (
    title.length < 3 ||
    title.length > 64 ||
    title.split(' ').length > 10 ||
    /https?:|www\.|@|[\x60{}]|\b(?:api[_ -]?key|password|secret|token)\s*[:=]|[\w-]{32}/iu.test(title)
  )
    return
  if (
    title.toLowerCase() ===
    request
      .trim()
      .replace(/[.!?]+$/, '')
      .toLowerCase()
  )
    return
  return title
}

// Instant local title for older requests, offline work and pending generation.
export function workspaceTitle(request: string, fallback = 'Chat', context?: string) {
  if (typeof request !== 'string') return fallback
  const text = request
    .slice(0, 1800)
    .replace(/(?:\b(?:at|on|via|from|to)\s+)?https?:\/\/\S+/gi, url => url.match(/[.!?]$/)?.[0] ?? '')
    .replace(/\b(?:password|api[_ -]?key|secret|token)\s*[:=]\s*\S+/gi, '')
  const sentences = text
    .split(/\n+|(?<=[.!?])\s+/)
    .map(s => s.trim().replace(/^#+\s*|[.!?]+$/g, ''))
    .filter(Boolean)
  let subject =
    sentences.find(s => !/^(?:hi|hey|hello|please help|i need help|can you help me)(?: there)?[!,]?$/i.test(s)) ?? ''
  subject = subject
    .replace(
      /^(?:(?:hi|hey|hello)[,!]?\s+)?(?:(?:please|(?:can|could|would) you|help me|let['’]s|(?:i|we)(?: need| want| would like|['’]d like) to|start|begin)\s+)+/i,
      '',
    )
    .replace(/\s+/g, ' ')
    .trim()

  const test =
    /^(?:(?:write|add|create|design) (?:some )?(?:test cases|tests|test scenarios) for|test(?:ing)?|check) (?:the )?(.+)$/i.exec(
      subject,
    )
  if (test) {
    const target = test[1]
      .replace(/^(?:that|whether) /i, '')
      .replace(/^(.+?) (?:feature|functionality) (?:of|in|for|on) ([\p{L}\d_.-]+)$/iu, '$2 $1')
      .replace(/ (?:feature|functionality)$/i, '')
    subject =
      /^(?:that|whether) /i.test(test[1]) ||
      /\b(?:is|are|can|should|works?|does|returns?|shows?|with|without)\b/i.test(target)
        ? 'Verify ' + target
        : target + ' tests'
  } else
    subject = subject
      .replace(/^how (?:can|do|should) (?:i|we) /i, 'How to ')
      .replace(/^what (?:is|are) (?:the )?/i, '')
      .replace(/^(?:show|give) me (?:the )?/i, '')
      .replace(/^why (?:did|does|is|are) (?:the )?(.+?) (?:fail|failing)$/i, '$1 failure diagnosis')
  if (context && /\b(?:this|it|that)\b/i.test(subject))
    subject = subject.replace(/\b(?:this|it|that)\b/i, () => context)
  if (!subject || !/[\p{L}\p{N}]/u.test(subject)) return fallback
  const concise = Array.from(subject).slice(0, 60).join('')
  const label = subject === concise ? subject : (concise.replace(/\s+\S*$/, '') || concise) + '…'
  return label.charAt(0).toUpperCase() + label.slice(1)
}
