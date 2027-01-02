export const evidenceLabels = {
  defect: 'Reproduced defect',
  validation: 'Test issue',
  environment: 'Environment issue',
  data: 'Data issue',
  intermittent: 'Intermittent behavior',
  verified: 'Verified',
  unconfirmed: 'Test passed · Coverage unconfirmed',
  inconclusive: 'Inconclusive',
  blocked: 'Verification blocked',
  regression: 'Potential regression',
  behavior: 'Expected behavior',
  fact: 'Observed facts',
} as const
export type EvidenceState = Exclude<keyof typeof evidenceLabels, 'behavior' | 'fact'>
type Evidence = {
  completedAt: Date
  state?: EvidenceState
  designWarning?: boolean
  investigation?: { verdict: string }
}

export function newestEvidence<T extends Evidence>(runs: T[]) {
  const priority = {
    validation: 2,
    environment: 2,
    data: 2,
    intermittent: 2,
    defect: 4,
    regression: 3,
    inconclusive: 2,
    blocked: 1,
    verified: 0,
    unconfirmed: 1,
  }
  return [...runs].sort(
    (a, b) =>
      b.completedAt.getTime() - a.completedAt.getTime() ||
      priority[b.state ?? 'verified'] - priority[a.state ?? 'verified'],
  )
}
export function evidenceState(item: { runs: Evidence[]; kind: 'behavior' | 'fact' }) {
  const latest = newestEvidence(item.runs)[0]
  if (!latest) return item.kind
  if (latest.investigation) {
    const labels: Record<string, EvidenceState> = {
      TARGET_DEFECT: 'defect',
      VALIDATION_DEFECT: 'validation',
      ENVIRONMENT: 'environment',
      DATA_ISSUE: 'data',
      INTERMITTENT: 'intermittent',
    }
    return labels[latest.investigation.verdict] ?? 'inconclusive'
  }
  return latest.designWarning ? 'regression' : (latest.state ?? 'verified')
}
