type Item = { role?: string; content?: string; name?: string; call_id?: string; output?: string }

function call(name: string, args: object) {
  return { type: 'function_call', name, call_id: name, arguments: JSON.stringify(args) }
}

// A deterministic intent stand-in only. No project, expected amount, active account,
// prior request or shop state is available to this script.
function asksToCompare(input: Item[]) {
  const latest = input.filter(i => i.role === 'user').at(-1)?.content ?? ''
  const words = new Set(latest.toLowerCase().split(/[^a-z]+/))
  return (
    ['shipping', 'delivery', 'freight'].some(t => words.has(t)) &&
    ['compare', 'evidence', 'observed', 'boundary', 'contrast', 'checkpoints'].some(t => words.has(t))
  )
}
export function scriptedCall(input: Item[]) {
  if (!asksToCompare(input)) return
  const output = (key: string) => input.find(i => i.call_id === key && i.output)?.output
  if (!output('discover_tools')) return call('discover_tools', { categories: ['workspace'] })
  if (!JSON.parse(output('discover_tools')!).available.includes('read_project_memory')) throw Error('Discovery failed')
  const receipt = output('read_project_memory')
  if (!receipt) return call('read_project_memory', { feature: 'Free shipping', purpose: 'compare' })
  if (input.some(i => i.name === 'check_project_boundary')) return
  const result = JSON.parse(receipt)
  if (result.status !== 'ok') throw Error('Expected controlled projection')
  const { rules, quotes } = result.data
  if (rules.length !== 1 || quotes.length === 0) return
  const { id, dollars } = rules[0]
  console.info('Received controlled evidence', JSON.stringify({ id, quotes: quotes.map((q: { id: string }) => q.id) }))
  return call('check_project_boundary', {
    requirement: id,
    observations: quotes.map((q: { id: string }) => q.id),
    below: dollars - 1,
    at: dollars,
  })
}
