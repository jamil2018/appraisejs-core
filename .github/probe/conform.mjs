// The scripted fixture answers in the canonical shape. Claude Code checks replies against the stricter native schema.
import Ajv from 'ajv'
const ajv = new Ajv({ allErrors: true, format: false, unknownFormats: 'ignore' })
const kinds = { object: v => v && typeof v === 'object' && !Array.isArray(v), array: Array.isArray, null: v => v === null, integer: Number.isInteger }
const fits = (value, type) => (kinds[type] ? kinds[type](value) : typeof value === type)
const keyed = value => (Array.isArray(value) ? Object.fromEntries(value.map(row => [row.scenarioKey, row.steps])) : value)
const record = (value, schema, root) => {
  const source = keyed(value) ?? {}
  return Object.fromEntries(Object.entries(schema.properties ?? {}).map(([key, child]) => [key, conform(source[key], child, root)]))
}
const list = (value, schema, root) => value?.map(item => conform(item, schema.items, root))
const shapes = { object: record, array: list, string: value => value?.scenarioKey ?? value }
const resolve = (schema, root) => (schema.$ref ? root.$defs[schema.$ref.split('/').at(-1)] : schema)
export function conform(value, input, root = input) {
  const schema = resolve(input, root)
  if (schema.anyOf) return choose(value ?? null, schema.anyOf, root)
  return (shapes[schema.type] ?? (same => same))(value, schema, root)
}
const possible = value => option => option.anyOf || fits(value, option.type)
function choose(value, options, root) {
  const tried = options.filter(possible(value)).map(option => ({ option, reply: conform(value, option, root) }))
  const valid = tried.find(({ option, reply }) => ajv.validate({ ...option, $defs: root.$defs }, reply))
  return [valid, ...tried, { reply: value }].find(Boolean).reply
}
export function problems(value, schema) {
  return ajv.validate(schema, value) ? '' : JSON.stringify(ajv.errors).slice(0, 1500)
}
