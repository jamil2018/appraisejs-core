export type RepositorySnapshot = {
  head: string
  branch: string
  entries: Record<string, string>
}

export type Destination = {
  kind: 'local' | 'github'
  repository: string
  branch: string
  directory: string
}

export type Connection = {
  workflow?: boolean
  revision: string
  destination: Destination | null
  commit?: string
}

export type PublicationReview = {
  items: ReviewItem[]
  files: ReviewFile[]
  fingerprint: string
  head: string
  changeCount: number
  scenarios: { title: string; changesData: boolean; runtimeCollection?: string }[]
  omitted: { title: string; reason: string }[]
  definitions: number
}

export type ReviewFile = {
  path: string
  operation: 'add' | 'update' | 'remove'
  content: string | null
  before?: string
}
export type ReviewItem = {
  id: string
  title: string
  kind: string
  operation: ReviewFile['operation']
  fields: { label: string; before: string; after: string }[]
  paths: string[]
}
