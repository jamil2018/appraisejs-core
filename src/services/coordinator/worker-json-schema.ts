import { z } from 'zod'

type SchemaNode = Record<string, unknown>

// The worker gateway uses draft-07 references to the first occurrence of a
// shared field. Zod 4 instead generates a definitions table and allOf wrappers.
export function zodToJsonSchema(schema: z.ZodType, options?: { $refStrategy: 'none' }) {
  const { definitions, $schema, ...root } = z.toJSONSchema(schema, {
    target: 'draft-7',
    io: 'input',
    reused: options?.$refStrategy === 'none' ? 'inline' : 'ref',
    override({ jsonSchema }) {
      // Preserve the published schema. Enforce timestamps and safe integers at parse time.
      if (jsonSchema.format === 'date-time') delete jsonSchema.pattern
      if (jsonSchema.type === 'integer' && jsonSchema.maximum === Number.MAX_SAFE_INTEGER) delete jsonSchema.maximum
    },
  })
  const first = new Map<string, string>()
  function resolveReference(ref: string, path: string): unknown {
    const previous = first.get(ref)
    if (previous) return { $ref: previous }
    const name = ref.slice('#/definitions/'.length)
    if (!definitions || !Object.hasOwn(definitions, name)) throw new Error('Missing worker schema definition: ' + name)
    first.set(ref, path)
    return project((definitions as SchemaNode)[name], path)
  }
  function project(node: unknown, path: string): unknown {
    if (Array.isArray(node)) return node.map((item, i) => project(item, path + '/' + i))
    if (!node || typeof node !== 'object') return node
    const value = node as SchemaNode
    if (Array.isArray(value.allOf) && value.allOf.length === 1 && Object.keys(value).length === 1)
      return project(value.allOf[0], path)
    if (typeof value.$ref === 'string' && value.$ref.startsWith('#/definitions/')) {
      return resolveReference(value.$ref, path)
    }
    const entries = orderedEntries(value)
    return Object.fromEntries(
      entries.map(([key, item]) => [key, project(item, path + '/' + key.replaceAll('~', '~0').replaceAll('/', '~1'))]),
    )
  }
  return { ...(project(root, '#') as SchemaNode), $schema }
}

function orderedEntries(value: SchemaNode) {
  // Stable ordering also keeps serialized prompt fingerprints unchanged.
  const entries = Object.entries(value)
  if (value.type === 'array' || value.type === 'integer') {
    const trailing = new Set(['minItems', 'maxItems', 'default'])
    entries.sort(([a], [b]) => Number(trailing.has(a)) - Number(trailing.has(b)))
  }
  return entries
}
