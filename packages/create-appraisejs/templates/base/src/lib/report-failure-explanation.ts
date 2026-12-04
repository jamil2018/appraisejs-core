export type ReportFailureExplanation = {
  expected: string
  observed: string
  nextStep: string
  hypothesis?: string
  uncertainty: string
  sources: {
    reportId: string
    reportStepId: string
    reportHash: string
    testRunId: string
    attemptId: string
    evidenceReceiptId: string
    scenarioRevisionId: string
    approvedStepId: string
    approvalId: string
    triageReportRevisionId?: string
    triageReportHash?: string
    findingId?: string
  }
}

export type ReportFailureExplanationView = {
  status: 'available' | 'saved' | 'unverified' | 'stale'
  evidenceKey: string | null
  annotationId: string | null
  explanation: ReportFailureExplanation | null
}
