'use client'

import { useEffect } from 'react'

export function ReportEvidenceFocus({ stepId }: { stepId: string | undefined }) {
  useEffect(() => {
    const target = window.location.hash.slice(1)
    if (
      target === 'approved-assertion' ||
      target === 'step-evidence' ||
      target === 'report-outcome' ||
      target.startsWith('failed-report-step-')
    )
      document.getElementById(target)?.focus({ preventScroll: true })
  }, [stepId])

  return null
}
