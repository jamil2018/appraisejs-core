// @vitest-environment jsdom
import { act, render, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { QualityJourneyStatusSnapshot } from '@/services/coordinator/quality-journey-query-service'
import { JourneyStatusObservationProvider } from './journey-status-observation'

const { read, refresh } = vi.hoisted(() => ({ read: vi.fn(), refresh: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))
vi.mock('../quality-journey-status-actions', () => ({ readQualityJourneyStatusAction: read }))

it('rechecks a saved chat after reconnect even while its older read is pending', async () => {
  const olderRead = Promise.withResolvers<{ success: boolean }>()
  read.mockReturnValueOnce(olderRead.promise).mockResolvedValueOnce({
    success: true,
    data: {
      journeyId: 'journey',
      targetProjectId: 'project',
      closed: false,
      observedAt: '2026-12-02T12:00:00Z',
      lifecycle: { version: 2, stage: 'ANALYSIS_REVIEW', status: 'ACTIVE', stateHash: 'new' },
      attention: { unresolvedQuestionCount: 0, awaitingExecutionConsent: false },
    },
  })
  const view = render(
    <JourneyStatusObservationProvider
      journeyId="journey"
      projectId="project"
      stage="ANALYSIS"
      version={1}
      stateHash="old"
      refreshChatSnapshot
    >
      <div>Saved chat</div>
    </JourneyStatusObservationProvider>,
  )
  try {
    expect(read).toHaveBeenCalledTimes(1)
    await act(async () => {
      window.dispatchEvent(new Event('online'))
      window.dispatchEvent(new Event('online'))
      expect(read).toHaveBeenCalledTimes(1)
      olderRead.resolve({ success: false })
    })
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
    expect(read).toHaveBeenCalledTimes(2)
    expect(read).toHaveBeenLastCalledWith({ journeyId: 'journey', projectId: 'project' })
  } finally {
    view.unmount()
  }
})

it.each([
  ['still shows the previous result', 2, 'same', false],
  // Preparation finished while the page loaded: the tests are current, but the Journey they belong to is not.
  ['shows prepared tests with the earlier Journey version', 1, 'old', true],
])('refreshes the prepared view when the page %s', async (_, version, stateHash, renderedPreparationReady) => {
  refresh.mockClear()
  read.mockResolvedValue({
    success: true,
    data: {
      journeyId: 'journey',
      targetProjectId: 'project',
      closed: false,
      observedAt: '2026-12-02T12:00:00Z',
      lifecycle: { version: 2, stage: 'AUTOMATION', status: 'ACTIVE', stateHash: 'same' },
      presentation: { stageLabel: 'Test preparation', statusLabel: 'Ready to run', preparationReady: true },
      attention: { unresolvedQuestionCount: 0 },
    },
  })
  const view = render(
    <JourneyStatusObservationProvider
      journeyId="journey"
      projectId="project"
      stage="AUTOMATION"
      version={version}
      stateHash={stateHash}
      renderedPreparationReady={renderedPreparationReady}
    >
      <main>
        <textarea defaultValue="Retained chat draft" aria-label="Draft" />
      </main>
    </JourneyStatusObservationProvider>,
  )
  try {
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
  } finally {
    view.unmount()
  }
})

it('loads the recovery control on a new stall even without a Journey version change', async () => {
  refresh.mockClear()
  read.mockResolvedValue({
    success: true,
    data: {
      journeyId: 'journey',
      targetProjectId: 'project',
      closed: false,
      observedAt: '2026-12-02T12:00:00Z',
      lifecycle: { version: 2, stage: 'DISCOVERY', status: 'ACTIVE', stateHash: 'same' },
      attention: { unresolvedQuestionCount: 0 },
      activity: { id: 'stalled', needsRecovery: true },
    },
  })
  const view = render(
    <JourneyStatusObservationProvider
      journeyId="journey"
      projectId="project"
      stage="DISCOVERY"
      version={2}
      stateHash="same"
    >
      <main>Inspection</main>
    </JourneyStatusObservationProvider>,
  )
  try {
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
  } finally {
    view.unmount()
  }
})

it('loads a question that arrived between reading the review and its status without replacing an open answer', async () => {
  const snapshot = {
    journeyId: 'journey',
    targetProjectId: 'project',
    closed: false,
    observedAt: '2026-12-02T12:00:00Z',
    lifecycle: { version: 2, stage: 'ANALYSIS', status: 'ACTIVE', stateHash: 'new' },
    attention: { unresolvedQuestionCount: 1, awaitingExecutionConsent: false },
  } as QualityJourneyStatusSnapshot
  read.mockResolvedValue({ success: true, data: snapshot })
  for (const renderedQuestionCount of [0, 1]) {
    refresh.mockClear()
    const view = render(
      <JourneyStatusObservationProvider
        journeyId="journey"
        projectId="project"
        stage="ANALYSIS"
        version={1}
        stateHash="old"
        initialSnapshot={snapshot}
        renderedQuestionCount={renderedQuestionCount}
      >
        <main>
          <textarea defaultValue="An unsent message" />
        </main>
      </JourneyStatusObservationProvider>,
    )
    try {
      await act(async () => {})
      expect(refresh).toHaveBeenCalledTimes(renderedQuestionCount === 0 ? 1 : 0)
    } finally {
      view.unmount()
    }
  }
})
