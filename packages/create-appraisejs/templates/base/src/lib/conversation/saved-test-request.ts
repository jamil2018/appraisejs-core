import { z } from 'zod'

const name = z.string().min(1).max(160)
export const savedTestRunParameters = z
  .object({
    scope: z.enum(['all', 'suite', 'test', 'any']),
    /** Empty only when every saved test is meant. */
    name: name.or(z.literal('')),
    environmentName: name.optional(),
  })
  .strict()
export type SavedTestRunRequest = z.infer<typeof savedTestRunParameters>

/** Kept on the saved reply. The tests are read again each time, so the card never shows an old list. */
export const savedRunSchema = z
  .object({
    environmentId: z.string().regex(/^[\x21-\x7e]{1,200}$/),
    testRunId: z.guid().optional(),
    failure: z.string().min(1).max(500).optional(),
  })
  .strict()
export type SavedRun = z.infer<typeof savedRunSchema>

const opening =
  /^(?:please\s+)?(?:(?:can|could|would) you (?:please )?|let['’]s |i(?:['’]d like| want| need) (?:you )?to )?/i
const all =
  /^(?:all|every|each)?(?: ?of)? ?(?:(?:the|my|our) )?(?:saved )?(?:test|test case|test scenario)s?(?: in this project)?$/i
// These words point at an earlier run or an unnamed record. Other requests handle them.
const unnamed =
  /^(?:an?|another|new|any|some|last|latest|previous|recent|failed|failing|same|corrected|existing|approved|it|this|that|these|those|them)\b/i

/** The text inside one pair of quotes. A title can hold “quoted words” of its own. */
function insideQuotes(text: string) {
  const straight = /^"([^"\r\n]+)"$/.exec(text)?.[1]
  if (straight) return straight
  if (!/^“[^\r\n]+”$/.test(text)) return undefined
  let depth = 0
  const closesEarly = [...text].some((character, index, characters) => {
    if (character === '“') depth += 1
    if (character === '”') depth -= 1
    return depth === 0 && index < characters.length - 1
  })
  return closesEarly || depth !== 0 ? undefined : text.slice(1, -1)
}

function parseName(raw: string) {
  const text = raw.trim()
  const exact = insideQuotes(text)
  const value = (exact ?? text).trim()
  if (!value || value.length > 160 || (!exact && (/["“”]/.test(value) || unnamed.test(value)))) return undefined
  if (!exact && /\b(?:or|then|journeys?|projects?|checks?)\b/i.test(value)) return undefined
  return value
}

/** Split “the Checkout suite” or “suite Checkout” into the kind of record and its name. */
function splitSubject(subject: string): [noun: string, value: string] {
  const after = /^(.+?) (test suite|suite|test case|test scenario|test|scenario|tests)$/i.exec(subject)
  if (after) return [after[2]!, after[1]!]
  const before =
    /^(test suite|suite|test case|test scenario|test|scenario) (?:(?:named|called) )?(.+)$/i.exec(subject) ??
    /^(tests) (?:(?:named|called|for) )(.+)$/i.exec(subject)
  return before ? [before[1]!, before[2]!] : ['', subject]
}

function scopeOf(noun: string): SavedTestRunRequest['scope'] {
  if (/suite$/i.test(noun)) return 'suite'
  return !noun || /^tests$/i.test(noun) ? 'any' : 'test'
}

function parseSubject(raw: string): Pick<SavedTestRunRequest, 'scope' | 'name'> | undefined {
  const text = raw.trim()
  if (/^(?:all|every|each|the|my|our|saved|tests)\b/i.test(text) && all.test(text)) {
    // “Run the test” names nothing. “Run every test” and “Run my tests” mean all of them.
    return /^(?:all|every|each)\b|s(?: in this project)?$/i.test(text) ? { scope: 'all', name: '' } : undefined
  }
  const subject = text
    .replace(/^(?:all |every )?(?:of )?(?:(?:the|my|our) )?(?:saved )?tests (?:in|from) /i, '')
    .replace(/^(?:(?:the|my|our) )?(?:saved )?/i, '')
  const [noun, value] = splitSubject(subject)
  if (!noun && insideQuotes(value) === undefined) return undefined
  const parsed = parseName(value)
  return parsed ? { scope: scopeOf(noun), name: parsed } : undefined
}

/** Recognize a request to run tests that are already saved, by name. */
export function parseSavedTestRun(body: string): SavedTestRunRequest | undefined {
  const text = body
    .trim()
    .replace(/[.!?]+$/, '')
    .replace(opening, '')
  const request = /^(?:re-?run|run|execute) (.+?)(?: again)?$/i.exec(text)?.[1]
  if (!request) return undefined
  const place =
    /^(.+) (?:on|against) (?:the )?("[^"\r\n]+"|“[^”\r\n]+”|[^"“”\r\n]+?)(?: environment)?$/i.exec(request) ??
    /^(.+) in (?:the )?("[^"\r\n]+"|“[^”\r\n]+”|[^"“”\r\n]+?) environment$/i.exec(request)
  const subject = place && parseSubject(place[1]!)
  if (place && subject) {
    const environmentName = parseName(place[2]!)
    return environmentName ? { ...subject, environmentName } : undefined
  }
  return parseSubject(request)
}

/** Run the test attached to this message. */
export function parseAttachedTestRun(body: string): { environmentName?: string } | undefined {
  const match =
    /^(?:please )?run (?:this|it|that|the attached)(?: (?:saved )?(?:test case|test scenario|test|case|scenario))?(?: (?:on|against) (?:the )?(.+?)(?: environment)?)?[.!?]*$/i.exec(
      body.trim(),
    )
  if (!match) return undefined
  const environmentName = match[1] && parseName(match[1])
  return environmentName ? { environmentName } : match[1] ? undefined : {}
}

/** One export covers the whole project, so a named suite still gets the project export and an explanation. */
export function parseTestExport(body: string): { partial: boolean } | undefined {
  const text = body
    .trim()
    .replace(/[.!?]+$/, '')
    .replace(opening, '')
  const subject =
    /^(?:export|download) (.+?)(?: (?:as|to|into|for|in) (?:an? |the )?(?:standalone )?(?:playwright|zip|code|files?|github|ci)\b.*)?$/i.exec(
      text,
    )?.[1]
  if (!subject) return undefined
  if (/\b(?:reports?|results?|runs?|evidence|journeys?|selenium|projects)\b/i.test(subject)) return undefined
  if (
    /^(?:all )?(?:of )?(?:(?:the|my|our|these|this) )?(?:(?:saved|approved|playwright) )*tests?(?: in this project)?$/i.test(
      subject,
    )
  )
    return { partial: false }
  return /\b(?:suite|tests?|test case|scenario)\b/i.test(subject) ? { partial: true } : undefined
}
