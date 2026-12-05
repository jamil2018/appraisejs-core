export function entityQuery(value: unknown) {
  return typeof value === 'string' ? value.trim().slice(0, 120) : ''
}

export function matchesEntityQuery(query: string, ...fields: (string | null | undefined)[]) {
  const term = query.toLowerCase()
  return !term || fields.some(field => field?.toLowerCase().includes(term))
}
