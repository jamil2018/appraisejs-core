// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'

import type { QualityJourneyArtifactLibraryEntry } from '@/services/coordinator/quality-journey-artifact-library-service'

import { ArtifactDetailContent, artifactDisplayTitle } from './artifact-detail-content'

function entry(kind: string, data: unknown): QualityJourneyArtifactLibraryEntry {
  return {
    entryId: `${kind}:row`,
    kind,
    title: 'Saved artifact',
    artifactId: 'row',
    revisionId: '1',
    contentHash: null,
    sourceContentHash: null,
    projectionHash: 'hash',
    cycleId: null,
    createdAt: new Date(),
    lineage: {},
    data,
  }
}

it('shows a saved scenario as a test scenario with steps and expected results', () => {
  const scenario = entry('SCENARIO_REVISION', {
    behavioralIntent: {
      title: 'Guest checkout',
      narrative: 'Buy without signing in',
      steps: [{ stepId: 'step-1', action: 'Submit the cart', expected: 'The order number appears' }],
    },
  })
  render(<ArtifactDetailContent entry={scenario} projectId="project-a" />)
  expect(artifactDisplayTitle(scenario)).toBe('Guest checkout')
  expect(screen.getByText(/Submit the cart/)).toBeInTheDocument()
  expect(screen.getByText(/The order number appears/)).toBeInTheDocument()
})

it('shows a triage report as findings and outcomes', () => {
  const report = entry('TRIAGE_REPORT', {
    summary: 'The confirmation is missing an order number.',
    findings: [
      {
        findingId: 'finding-1',
        kind: 'TARGET_DEFECT',
        targetOutcome: 'FAILED',
        rationale: 'The expected text was absent.',
        testRunId: 'run-1',
      },
    ],
  })
  render(<ArtifactDetailContent entry={report} projectId="project-a" />)
  expect(screen.getByText('The confirmation is missing an order number.')).toBeInTheDocument()
  expect(screen.getByText('The expected text was absent.')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'View test run' })).toHaveAttribute(
    'href',
    '/test-runs/run-1?project=project-a',
  )
})
