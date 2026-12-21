// @vitest-environment jsdom
import { act, render, screen, fireEvent } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ continue: vi.fn(), refresh: vi.fn(), run: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }))
vi.mock('../quality-journey-managed-progression-actions', () => ({
  continueQualityJourneyManagedAction: mocks.continue,
  runChatGptJourneyStepAction: mocks.run,
}))
import { ManagedJourneyProgression } from './managed-journey-progression'
afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})
it('refreshes once for a changed browser status even with the same lifecycle hash', async () => {
  vi.useFakeTimers()
  mocks.continue.mockResolvedValue({ success: true, data: { scheduled: false, discoveryCaptureStatus: 'READY' } })
  render(<ManagedJourneyProgression journeyId="journey" stateHash="same-lifecycle" discoveryCaptureStatus="READY" />)
  await act(async () => {
    await Promise.resolve()
  })
  expect(mocks.refresh).not.toHaveBeenCalled()
  mocks.continue.mockResolvedValue({
    success: true,
    data: { scheduled: false, discoveryCaptureStatus: 'MANUAL_REQUIRED' },
  })
  await act(async () => {
    vi.advanceTimersByTime(10_000)
    await Promise.resolve()
  })
  expect(mocks.refresh).toHaveBeenCalledTimes(1)
  await act(async () => {
    vi.advanceTimersByTime(10_000)
    await Promise.resolve()
  })
  expect(mocks.refresh).toHaveBeenCalledTimes(1)
})

it('refreshes an open design just once when its assignments become stale', async () => {
  vi.useFakeTimers()
  mocks.continue.mockResolvedValue({ success: true, data: { scheduled: false, refreshDesign: true } })
  render(<ManagedJourneyProgression journeyId="journey" stateHash="same-lifecycle" />)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20000)
  })
  expect(mocks.refresh).toHaveBeenCalledTimes(1)
})

it('waits for the current continuation check before sending another after a timer or reconnect', async () => {
  vi.useFakeTimers()
  const reply = { success: true, data: { scheduled: false } }
  const pending = Promise.withResolvers<typeof reply>()
  mocks.continue.mockReturnValueOnce(pending.promise).mockResolvedValue(reply)
  render(<ManagedJourneyProgression journeyId="journey" stateHash="same-lifecycle" />)

  await act(async () => {
    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(20_000)
  })
  expect(mocks.continue).toHaveBeenCalledOnce()

  await act(async () => {
    pending.resolve(reply)
    await vi.advanceTimersByTimeAsync(10_000)
  })
  expect(mocks.continue).toHaveBeenCalledTimes(2)
})

it('offers one explicit ChatGPT step without starting it on reconnect', async () => {
  mocks.continue.mockResolvedValue({ success: true, data: { scheduled: false, chatGptStep: 'Analyze the brief' } })
  mocks.run.mockResolvedValue({ success: false, error: 'Reload to check the original attempt.' })
  render(<ManagedJourneyProgression journeyId="journey" stateHash="current" />)
  const button = await screen.findByRole('button', { name: 'Analyze the brief with ChatGPT' })
  await act(async () => {
    window.dispatchEvent(new Event('online'))
  })
  expect(mocks.run).not.toHaveBeenCalled()
  fireEvent.click(button)
  expect(await screen.findByRole('status')).toHaveTextContent('Reload to check the original attempt.')
  expect(mocks.run).toHaveBeenCalledWith({
    journeyId: 'journey',
    expectedStateHash: 'current',
    step: 'Analyze the brief',
  })
  expect(screen.queryByRole('button')).toBeNull()
})
