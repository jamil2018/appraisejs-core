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
  coverageCompletedAt?: Date
  state?: EvidenceState
  designWarning?: boolean
  investigation?: { verdict: string }
}

export function newestEvidence<T extends Evidence>(runs: T[]) {
  const priority = {
    validation: 4,
    environment: 4,
    data: 4,
    intermittent: 4,
    defect: 6,
    regression: 5,
    inconclusive: 3,
    blocked: 2,
    verified: 0,
    unconfirmed: 1,
  }
  return [...runs].sort(
    (a, b) =>
      (b.coverageCompletedAt ?? b.completedAt).getTime() - (a.coverageCompletedAt ?? a.completedAt).getTime() ||
      priority[effectiveState(b)] - priority[effectiveState(a)],
  )
}
function effectiveState(latest: Evidence): EvidenceState {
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

export function evidenceState(item: { runs: Evidence[]; kind: 'behavior' | 'fact' }) {
  const latest = newestEvidence(item.runs)[0]
  return latest ? effectiveState(latest) : item.kind
}
