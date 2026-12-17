export function artifactParameters(projectId: string, filters?: { kind?: string; query?: string; offset?: string }) {
  const params = new URLSearchParams({ project: projectId })
  if (filters?.kind) params.set('kind', filters.kind)
  if (filters?.query) params.set('query', filters.query)
  if (filters?.offset) params.set('offset', filters.offset)
  return params.toString()
}
