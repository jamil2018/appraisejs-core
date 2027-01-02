// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({
  signIn: vi.fn(),
  read: vi.fn(),
  resume: vi.fn(),
  refresh: vi.fn(),
  observation: vi.fn(),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }))
vi.mock('./journey-status-observation', () => ({ useJourneyStatusObservationContext: mocks.observation }))
vi.mock('../quality-journey-analysis-recovery-actions', () => ({
  signInForJourney: mocks.signIn,
  readJourneyAnalysisRecovery: mocks.read,
  resumeJourneyAnalysis: mocks.resume,
}))
import { AnalysisRecoveryControl } from './analysis-recovery-control'
const state = {
  lifecycle: { status: 'ACTIVE', stage: 'ANALYSIS', stateHash: 'hash' },
  activity: { id: 'failed', needsRecovery: true, role: 'REQUIREMENT_ANALYZER' },
}
it('warns about duplicate usage and waits for an explicit new request', async () => {
  const choice = { kind: 'interrupted', attemptId: 'failed', failureHash: 'proof' }
  mocks.observation.mockReturnValue({ snapshot: state })
  mocks.read.mockResolvedValueOnce(choice).mockResolvedValue(null)
  mocks.resume.mockReset().mockResolvedValue({ success: true })
  render(<AnalysisRecoveryControl journeyId="journey" />)
  const button = await screen.findByRole('button', { name: 'Start new analysis request' })
  expect(screen.getByText(/Both requests may count/)).toBeTruthy()
  expect(mocks.resume).not.toHaveBeenCalled()
  fireEvent.click(button)
  await waitFor(() =>
    expect(mocks.resume).toHaveBeenCalledWith({ journeyId: 'journey', expectedStateHash: 'hash', recovery: choice }),
  )
})
it('offers the verified recovery for the currently displayed attempt', async () => {
  const choice = { kind: 'replacement', attemptId: 'failed', failureHash: 'proof' }
  mocks.observation.mockReturnValue({ snapshot: state })
  mocks.read.mockResolvedValueOnce(choice).mockResolvedValue(null)
  mocks.resume.mockResolvedValue({ success: true })
  render(<AnalysisRecoveryControl journeyId="journey" />)
  fireEvent.click(await screen.findByRole('button', { name: 'Resume criteria revision' }))
  await waitFor(() =>
    expect(mocks.resume).toHaveBeenCalledWith({ journeyId: 'journey', expectedStateHash: 'hash', recovery: choice }),
  )
  await waitFor(() => expect(mocks.refresh).toHaveBeenCalled())
})
it('keeps recovery out of the way while the agent is working', () => {
  mocks.read.mockClear()
  mocks.observation.mockReturnValue({ snapshot: { ...state, activity: { ...state.activity, needsRecovery: false } } })
  render(<AnalysisRecoveryControl journeyId="journey" />)
  expect(mocks.read).not.toHaveBeenCalled()
  expect(screen.queryByRole('button')).toBeNull()
})

it('offers receipt recovery when canonical acceptance retired the assignment before publication', async () => {
  mocks.observation.mockReturnValue({ snapshot: { ...state, activity: null, runtimeStatus: 'RECOVERY' } })
  mocks.read.mockResolvedValue({ kind: 'saved', attemptId: 'accepted', candidateHash: 'proof' })
  render(<AnalysisRecoveryControl journeyId="journey" />)
  expect(await screen.findByRole('button', { name: 'Finish saving criteria' })).toBeTruthy()
})

it('explains that a taken revision ID can be repaired without another agent response', async () => {
  const choice = { kind: 'collision', attemptId: 'failed', failureHash: 'proof', reuseProposalHash: 'saved' }
  mocks.observation.mockReturnValue({ snapshot: state })
  mocks.read.mockResolvedValueOnce(choice).mockResolvedValue(null)
  mocks.resume.mockResolvedValue({ success: true })
  render(<AnalysisRecoveryControl journeyId="journey" />)
  expect(await screen.findByText(/without asking the agent again/)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Finish saving criteria' }))
  await waitFor(() =>
    expect(mocks.resume).toHaveBeenCalledWith({ journeyId: 'journey', expectedStateHash: 'hash', recovery: choice }),
  )
})

it('waits for a click on a failed inspection before requesting a new browser assignment', async () => {
  const choice = { kind: 'browser', attemptId: 'failed', failureHash: 'proof' }
  mocks.observation.mockReturnValue({ snapshot: state })
  mocks.resume.mockClear().mockResolvedValue({ success: true })
  mocks.read.mockResolvedValueOnce(choice).mockResolvedValue(null)
  render(<AnalysisRecoveryControl journeyId="journey" />)
  const button = await screen.findByRole('button', { name: 'Retry browser exploration' })
  expect(mocks.resume).not.toHaveBeenCalled()
  fireEvent.click(button)
  await waitFor(() =>
    expect(mocks.resume).toHaveBeenCalledWith({ journeyId: 'journey', expectedStateHash: 'hash', recovery: choice }),
  )
})

it('asks for sign-in only for the blocked page and keeps credentials out of the resumed assignment', async () => {
  const choice = { kind: 'browser', attemptId: 'failed', failureHash: 'proof' }
  mocks.observation.mockReturnValue({
    snapshot: { ...state, activity: { ...state.activity, browserIssue: 'SIGN_IN_REQUIRED' } },
  })
  mocks.read.mockResolvedValueOnce(choice).mockResolvedValue(null)
  mocks.resume.mockClear().mockResolvedValue({ success: true })
  const data = { environment: 'Local', origin: 'http://127.0.0.1:44081', account: 'available' }
  mocks.signIn
    .mockResolvedValueOnce({ data })
    .mockResolvedValueOnce({ data: { ...data, session: { id: 'session', ready: false } } })
    .mockResolvedValueOnce({ data: { ...data, session: { id: 'session', ready: true } } })
  render(<AnalysisRecoveryControl journeyId="journey" />)
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in to app' }))
  fireEvent.change(await screen.findByLabelText('Test username'), { target: { value: 'fixture-user' } })
  const password = screen.getByLabelText('Test password')
  expect(password).toHaveAttribute('type', 'password')
  fireEvent.change(password, { target: { value: 'fixture-pass' } })
  expect(mocks.resume).not.toHaveBeenCalled()
  // The form appears just before the previous action settles, and its button stays disabled until then.
  const allow = screen.getByRole('button', { name: 'Allow access and continue' })
  await waitFor(() => expect(allow).toBeEnabled())
  fireEvent.click(allow)
  await waitFor(() =>
    expect(mocks.resume).toHaveBeenCalledWith({ journeyId: 'journey', expectedStateHash: 'hash', recovery: choice }),
  )
  expect(mocks.signIn.mock.calls.at(-1)?.[0].command).toEqual({
    type: 'approve',
    id: 'session',
    account: { username: 'fixture-user', password: 'fixture-pass' },
  })
  expect(JSON.stringify(mocks.resume.mock.calls)).not.toContain('fixture-pass')
})
