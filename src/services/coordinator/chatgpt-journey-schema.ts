import { withJourneyUpdates } from '@/services/provider-connection/journey-commentary'
import { ServiceError } from '@/services/shared/errors'

/** Fail before the role claim if the exact typed schema exceeds Responses' published limits. */
export function assertChatGptJourneySchema(schema: object) {
  let enumMembers = 0
  let schemaNameCharacters = 0
  let properties = 0
  const reject = () => {
    throw new ServiceError(
      'The exact Journey schema exceeds ChatGPT’s structured output limits. Appraise kept all evidence and did not claim the work.',
      'CONFLICT',
    )
  }
  function visit(node: unknown, depth: number) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return
    const value = node as Record<string, unknown>
    if (Array.isArray(value.enum)) {
      enumMembers += value.enum.length
      const length = value.enum.reduce<number>((sum, item) => sum + (typeof item === 'string' ? item.length : 0), 0)
      schemaNameCharacters += length
      if (value.enum.length > 250 && length > 15_000) reject()
    }
    if (typeof value.const === 'string') schemaNameCharacters += value.const.length
    const nextDepth = depth + (value.type === 'object' || value.type === 'array' ? 1 : 0)
    if (nextDepth > 10) reject()
    for (const [key, child] of Object.entries(value.properties ?? {})) {
      properties++
      schemaNameCharacters += key.length
      visit(child, nextDepth)
    }
    for (const [key, child] of Object.entries(value.$defs ?? {})) {
      schemaNameCharacters += key.length
      visit(child, 0)
    }
    visit(value.items, nextDepth)
    if (Array.isArray(value.anyOf)) value.anyOf.forEach(child => visit(child, nextDepth))
  }
  // Measure what is really sent: the proposal with the agent's updates in front.
  visit(withJourneyUpdates(schema), 0)
  if (enumMembers > 1000 || schemaNameCharacters > 120_000 || properties > 5000) reject()
}
