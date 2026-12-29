import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import type { ConversationRecord } from '@/lib/conversation/workspace-records'

export const coverageIntro = 'I checked the saved tests for possible replacements.'
export const historyIntro = 'Here are the repository changes since the last test of each matching test scenario.'
// Saved chats keep the earlier sentence, and their review still opens from it.
const historyIntros = [historyIntro, 'Here are the repository changes since the last test of each matching case.']
const factPrefix = 'Saved a project coverage note.'
export const normalized = (text: string) => text.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ')
export function coverageRequest(text: string) {
  const input = normalized(text).replace(/[.!?]+$/, '')
  const impact =
    /^(?:which|what) (?:features(?: and tests)?|tests|test cases|(?:test )?scenarios) (?:are (?:affected|impacted)|should (?:we|i) (?:retest|rerun|run))(?: by (?:these |the |recent |latest )*(?:code |repository |shared component )?changes)?(?: since (?:the )?last (?:test|run|journey))?(?: (?:in|for) (.+))?$/.exec(
      input,
    )
  if (impact) return { kind: 'review' as const, history: true, feature: impact[1] }
  const history =
    /^(?:what(?: has)? changed|show (?:me )?(?:the )?(?:repository |repo |code )?changes)(?: (?:in|for|to) (?:the )?(.+?))? since (?:we last tested|i last tested|the last (?:test|run|journey)(?: of| for)?|it was last tested|it was tested)(?: (.+))?$/.exec(
      input,
    )
  if (history)
    return {
      kind: 'review' as const,
      history: true,
      feature: (history[1] || history[2])?.replace(/^the /, '').replace(/ (?:feature|module)$/, ''),
    }
  const fact =
    /^(?:remember (?:that )?|(?:the )?(?:feature|test) )?["“]([^"”]{1,180})["”] (replaces|supersedes|belongs in) (?:the )?(?:module |test )?["“]([^"”]{1,180})["”]$/.exec(
      input,
    )
  if (fact)
    return {
      kind: fact[2] === 'belongs in' ? ('module' as const) : ('replacement' as const),
      subject: fact[1],
      object: fact[3],
    }
  if (
    /\b(?:obsolete|outdated|superseded|redundant|stale|duplicate|no longer needed)\b/.test(input) &&
    /\b(?:cases?|tests?|scenarios?|coverage)\b/.test(input)
  ) {
    const feature =
      /(?:\b(?:for|in|under) (?:the )?)([^,?!]{1,90}?)(?: feature| module)?(?: based on .*| using .*|$)/.exec(
        input,
      )?.[1]
    return {
      kind: 'review' as const,
      feature:
        feature && !/^(?:(?:this|my|the) )?(?:project|repository|repo|workspace)$/.test(feature) ? feature : undefined,
    }
  }
}

export async function coverageReply(db: Prisma.TransactionClient, targetProjectId: string, text: string) {
  const request = coverageRequest(text)
  if (!request) return
  if (request.kind === 'review')
    return {
      content: request.history
        ? historyIntro
        : coverageIntro + ' Review each suggestion below. No tests have been changed.',
    }
  const records: ConversationRecord[] = []
  if (request.kind === 'module') {
    const rows = await db.module.findMany({
      where: { targetProjectId, archivedAt: null },
      select: { id: true, name: true },
    })
    const matches = rows.filter(m => normalized(m.name) === request.object)
    if (matches.length !== 1) return { content: 'Name one active module in this project using its exact name.' }
    records.push({ kind: 'MODULE', id: matches[0].id, title: matches[0].name })
  } else {
    const cases = await db.testCase.findMany({
      where: { targetProjectId, archivedAt: null },
      select: { id: true, title: true },
    })
    for (const title of [request.object, request.subject]) {
      const matches = cases.filter(c => normalized(c.title) === title)
      if (matches.length !== 1 || records.some(record => record.id === matches[0].id))
        return { content: 'Use two different, unique active test titles in quotes to record a replacement.' }
      records.push({ kind: 'TEST_CASE', ...matches[0] })
    }
  }
  return {
    content:
      factPrefix +
      (request.kind === 'module'
        ? ' Future Journeys will use this feature mapping during setup.'
        : ' Review the suggested replacement below. Both tests remain active until you decide.'),
    records,
  }
}

// Only interpret explicit user statements paired with the exact locally resolved, scoped record IDs.
const record = z.object({ id: z.string(), kind: z.string(), title: z.string() })
export async function readCoverageNotes(db: Prisma.TransactionClient, targetProjectId: string) {
  const notes = await db.projectConversationMessage.findMany({
    where: {
      role: 'APPRAISE',
      content: { startsWith: factPrefix },
      conversation: { targetProjectId },
      recordsJson: { not: null },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 256,
    select: { turnId: true, recordsJson: true, conversationId: true, ordinal: true, id: true },
  })
  const modules = new Map<string, string>()
  const replacements = new Map<string, { id: string; note: string; oldTitle: string; newTitle: string }>()
  if (!notes.length) return { modules, replacements }
  const user = await db.projectConversationMessage.findMany({
    where: { conversation: { targetProjectId }, role: 'USER', turnId: { in: notes.map(n => n.turnId) } },
    select: { turnId: true, content: true, conversationId: true, ordinal: true },
  })
  for (const note of notes) {
    const prompt = user.find(
      u => u.turnId === note.turnId && u.conversationId === note.conversationId && u.ordinal + 1 === note.ordinal,
    )
    if (!prompt) continue
    const fact = coverageRequest(prompt.content)
    let records
    try {
      records = z.array(record).parse(JSON.parse(note.recordsJson!))
    } catch {
      continue
    }
    const [first, second] = records
    if (!first || !fact || fact.kind === 'review' || normalized(first.title) !== fact.object) continue
    if (fact.kind === 'module' && first.kind === 'MODULE' && !modules.has(fact.subject))
      modules.set(fact.subject, first.id)
    if (
      fact.kind === 'replacement' &&
      first.kind === 'TEST_CASE' &&
      second?.kind === 'TEST_CASE' &&
      normalized(second.title) === fact.subject &&
      !replacements.has(first.id)
    )
      replacements.set(first.id, { id: second.id, note: note.id, oldTitle: fact.object, newTitle: fact.subject })
  }
  return { modules, replacements }
}
/** The feature named by a saved history reply. */
export function historyReplyFeature(content: string) {
  const intro = historyIntros.find(value => content.startsWith(value + ' Feature — '))
  return intro && content.slice(intro.length + ' Feature — '.length).trim()
}

export function showCoverageReply(content: string) {
  return (
    historyIntros.some(value => content.startsWith(value)) ||
    content.startsWith(coverageIntro) ||
    content.startsWith(factPrefix + ' Review')
  )
}
