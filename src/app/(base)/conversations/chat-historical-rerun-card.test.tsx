// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ChatHistoricalRerunCard } from './chat-historical-rerun-card'

const { refresh, progress } = vi.hoisted(() => ({ refresh: vi.fn(), progress: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))
vi.mock('@/services/conversation/chat-historical-rerun', () => ({
  readChatRerunReview: async () => ({ status: 'started', successorRunId: 'retry' }),
}))
vi.mock('@/services/test-run/historical-rerun-service', () => ({ readRerunProgress: progress }))
vi.mock('@/components/test-run/run-cockpit', () => ({ RunCockpit: () => null }))
vi.mock('../test-runs/[id]/historical-rerun-control', () => ({ RerunButton: () => null }))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('keeps refreshing a waiting rerun after page checks until the open card shows the final report', async () => {
  vi.useFakeTimers()
  const card = () =>
    ChatHistoricalRerunCard({
      projectId: 'shop',
      testRunId: 'original',
      binding: { reviewHash: 'review' },
      conversationId: 'chat',
      messageId: 'message',
    })
  progress.mockResolvedValueOnce({ stage: 'checking', journeyId: 'journey' })
  const { rerender } = render(await card())
  progress.mockResolvedValueOnce({ stage: 'waiting', journeyId: 'journey' })
  rerender(await card())
  vi.advanceTimersByTime(10_000)
  expect(refresh).toHaveBeenCalledTimes(1)

  progress.mockResolvedValueOnce({ stage: 'finished', result: 'PASSED', journeyId: 'journey', reportId: 'report' })
  rerender(await card())
  expect(screen.getByRole('status')).toHaveTextContent('The rerun passed.')
  expect(screen.getByRole('link', { name: 'Open report' })).toHaveAttribute('href', '/reports/report?project=shop')
  vi.advanceTimersByTime(20_000)
  expect(refresh).toHaveBeenCalledTimes(1)
})
