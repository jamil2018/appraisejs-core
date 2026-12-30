import { z } from 'zod'
import { workspaceRecordLabel, workspaceRecordPlural } from './workspace-records'

export const editableKinds = [
  'TEST_CASE',
  'TEST_SUITE',
  'CASE_TEMPLATE',
  'MODULE',
  'TAG',
  'ENVIRONMENT',
  'LOCATOR',
  'LOCATOR_GROUP',
] as const
const sectionKinds = [
  ...editableKinds,
  'QUALITY_JOURNEY',
  'STEP_DEFINITION',
  'TEST_RUN',
  'REPORT',
  'PROJECT',
  'HELP',
  'KNOWLEDGE',
  'DASHBOARD',
  'COLLABORATION',
] as const
export const sectionParameters = z.object({ kind: z.enum(sectionKinds) }).strict()
export const editorParameters = z.object({ kind: z.enum(editableKinds) }).strict()
export const lookupParameters = editorParameters
  .extend({
    match: z.enum(['id', 'name', 'contains']),
    query: z.string().min(1).max(160),
  })
  .strict()
export type EntityLookup = z.infer<typeof lookupParameters>

// Saved chats and older guides say “test case”, “case template” and “step definition”. Keep understanding them.
const currentNoun = (noun?: string) =>
  noun
    ?.replace(/^(?:test )?case template(s?)$/, 'scenario template$1')
    .replace(/^test case(s?)$/, 'test scenario$1')
    .replace(/^step definitions$/, 'actions')

export function parseEntityCommand(text: string) {
  const open = /^open (?:the )?(.+)$/i.exec(text)
  const sectionName = currentNoun(open?.[1].toLowerCase())
  const section = sectionKinds.find(
    kind =>
      workspaceRecordPlural(kind).toLowerCase() === sectionName ||
      (kind === 'COLLABORATION' && sectionName === 'collaboration'),
  )
  if (section) return { id: 'OPEN_COLLECTION', parameters: { kind: section } } as const
  const parts = /^(create|add|edit|open|find|show) (?:(?:an?|the|new) )?(.+?)(?: (named|matching|id) (.+))?$/i.exec(
    text,
  )
  if (!parts) return
  const [, verb, spokenNoun, selector, raw] = parts.map(part => part?.toLowerCase())
  const noun = currentNoun(spokenNoun)!
  const kind = editableKinds.find(k => [workspaceRecordLabel(k).toLowerCase(), workspaceRecordPlural(k)].includes(noun))
  if (!kind) return
  if ((verb === 'create' || verb === 'add') && !selector)
    return { id: 'OPEN_CREATE_EDITOR', parameters: { kind } } as const
  if (verb === 'create' || verb === 'add') return
  if (!selector && verb !== 'edit') return
  const guide = {
    id: 'GUIDANCE',
    content:
      'Which record do you mean? Send “Edit ' +
      workspaceRecordLabel(kind).toLowerCase() +
      ' id” followed by one record ID, or use “named” with its exact name in quotes.',
  } as const
  if (!raw) return guide
  const name = /^(?:"([^"\r\n]+)"|“([^”\r\n]+)”|([^"“”\r\n]+))$/.exec(parts[4])
  if (!name || (name[3] && /\b(?:or|and then|then|and (?:run|delete|create|edit))\b/i.test(name[3]))) return guide
  const query = (name[1] ?? name[2] ?? name[3]).trim()
  if (!query || query.length > 160 || (selector === 'id' && /\s/.test(query))) return guide
  const match = selector === 'id' ? 'id' : verb === 'find' || verb === 'show' ? 'contains' : 'name'
  return { id: 'LOOK_UP_ENTITY', parameters: { kind, query, match } } as const
}
