export type MemoryFact = {
  id: string
  feature: string
  kind: 'User assertion' | 'Test intent' | 'Approved requirement' | 'Observation'
  statement: string
  state: 'Provisional' | 'Established' | 'Disputed' | 'Superseded'
  freshness: 'Current' | 'Stale'
  source: string
  href: string
  revision: string
  recordedAt: string
  needsReview: boolean
  predecessorId?: string
  environment?: string
}

export type Feature = { id: string; name: string }
export type MemoryScope = { projectId: string; accountKey?: string }
export type MemoryResult = { facts: MemoryFact[]; limited: boolean }
